"""Bounded, per-request MCP discovery and invocation for one verified profile."""
import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta
import json

import httpx
from jsonschema import validators
from referencing import Registry
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.auth import OAuthClientMetadata

from . import staged
from .auth import Callback, OAuth, check_request
from .common import COMMAND_SECONDS, ENDPOINT, LOGIN_WINDOW, MAX_RESULT, NotionError, email, login_required, parse_json, uuid
from .storage import TokenStore, fingerprint, identity_matches

READ = {'search', 'ai-search', 'fetch', 'get-comments', 'get-users', 'get-teams',
        'query-data-sources', 'query-database-view', 'query-multiple-data-sources', 'get-async-task',
        'list-private-pages', 'list-shared-pages', 'list-recent-pages', 'list-favorite-pages'}
WRITE = {'create-pages', 'update-page', 'create-comment', 'create-database',
         'update-data-source', 'create-view', 'update-view'}
# Only these exact server spellings are aliases. No fuzzy matching.
ALIASES = {name: name for name in READ | WRITE}
ALIASES.update({'notion-' + name: name for name in READ | WRITE})


def policy(name, intent=None, arguments=None):
    canonical = ALIASES.get(name)
    if canonical is None:
        raise NotionError('UNSUPPORTED_TOOL', 'This tool is outside the initial Notion feature scope. Use tools to see supported operations.')
    expected = 'read' if canonical in READ else 'write'
    if intent is not None and intent != expected:
        raise NotionError('INTENT_MISMATCH', f'This Notion tool requires --intent {expected}.')
    def excluded(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key in {'is_skill', 'in_trash', 'archived', 'delete', 'delete_all', 'allow_deleting_content'} and item:
                    return True
                if key == 'command' and isinstance(item, str) and item in {'delete', 'trash', 'delete_page', 'convert_to_skill'}:
                    return True
                if excluded(item):
                    return True
        elif isinstance(value, list):
            return any(excluded(item) for item in value)
        return False
    if arguments and excluded(arguments):
        raise NotionError('UNSUPPORTED_OPERATION', 'This mode is outside the initial Notion feature scope; no call was made.')
    return expected


async def discover(session):
    tools, seen, cursor = {}, set(), None
    for _ in range(20):
        page = await session.list_tools(cursor=cursor)
        for tool in page.tools:
            if tool.name in tools:
                raise NotionError('INVALID_RESPONSE', 'Notion returned duplicate tool definitions.')
            tools[tool.name] = tool
        if len(tools) > 500 or len(json.dumps([t.model_dump(mode='json') for t in tools.values()]).encode()) > MAX_RESULT:
            raise NotionError('RESULT_LIMIT', 'Notion tool discovery exceeded its bounded size.')
        cursor = page.nextCursor
        if not cursor:
            return tools
        if cursor in seen:
            raise NotionError('INVALID_RESPONSE', 'Notion repeated a tool-list cursor.')
        seen.add(cursor)
    raise NotionError('RESULT_LIMIT', 'Notion tool discovery exceeded 20 pages.')


def result_data(result):
    value = result.model_dump(mode='json', by_alias=True, exclude_none=True)
    if len(json.dumps(value).encode()) > MAX_RESULT:
        raise NotionError('RESULT_LIMIT', 'Notion result is too large; narrow the request.')
    return value


def self_identity(result):
    data = result_data(result)
    if result.isError:
        raise NotionError('IDENTITY_UNAVAILABLE', 'Notion could not verify self; check profile consent and workspace access.')
    candidates = []
    if isinstance(data.get('structuredContent'), dict):
        candidates.append(data['structuredContent'])
    for block in data.get('content', []):
        if block.get('type') == 'text':
            try:
                parsed = parse_json(block['text'])
                if isinstance(parsed, dict):
                    candidates.append(parsed)
            except (ValueError, TypeError):
                pass
    identities = []
    accesses = []
    for payload in candidates:
        value = payload.get('self')
        if not isinstance(value, dict):
            continue
        try:
            user, workspace = value['user'], value['workspace']
            if user['type'] != 'person':
                raise ValueError
            identities.append({'email': email(user['email']), 'user_id': uuid(user['id']),
                               'workspace_id': uuid(workspace['id']),
                               'workspace_name': workspace.get('name', '')})
            accesses.append(value.get('current_tool_access', {}))
        except (KeyError, TypeError, ValueError, NotionError):
            raise NotionError('IDENTITY_UNAVAILABLE', 'Notion self did not provide a supported human account and workspace identity; bot identities cannot be used.') from None
    if not identities or any(i != identities[0] for i in identities):
        raise NotionError('IDENTITY_UNAVAILABLE', 'Notion returned missing or contradictory identity data; no content operation was performed.')
    return identities[0], accesses[0] if isinstance(accesses[0], dict) else {}


def validate_arguments(tool, arguments):
    def no_remote(uri):
        raise NotionError('UNSUPPORTED_SCHEMA', 'External schema retrieval is disabled.')
    def references(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key in {'$ref', '$dynamicRef'} and (not isinstance(item, str) or not item.startswith('#')):
                    raise NotionError('UNSUPPORTED_SCHEMA', 'Notion tool uses external schema references; no remote schema was loaded.')
                references(item)
        elif isinstance(value, list):
            for item in value:
                references(item)
    try:
        references(tool.inputSchema)
        validator = validators.validator_for(tool.inputSchema)
        validator.check_schema(tool.inputSchema)
        if not validator(tool.inputSchema, registry=Registry(retrieve=no_remote)).is_valid(arguments):
            raise NotionError('INVALID_ARGUMENTS', f'Arguments do not match the current schema. Run tools --tool {tool.name} with this source/profile.')
    except NotionError:
        raise
    except Exception:
        raise NotionError('UNSUPPORTED_SCHEMA', 'The current Notion schema could not be validated; no content call was made.') from None


@asynccontextmanager
async def connected(store, *, login=False):
    callback = Callback(store.profile, workspace=store.profiles.alias, deadline=store.deadline)
    try:
        uri = await callback.bind() if login else str((await store.get_client_info()).redirect_uris[0])
        auth = OAuth(server_url=ENDPOINT, storage=store,
                     client_metadata=OAuthClientMetadata(client_name='Personal Assistant Notion', redirect_uris=[uri],
                         grant_types=['authorization_code', 'refresh_token'], response_types=['code'],
                         token_endpoint_auth_method='none', scope='default'),
                     redirect_handler=callback.redirect, callback_handler=callback.receive)
        async with httpx.AsyncClient(auth=auth, timeout=60, follow_redirects=False, trust_env=False,
                                     event_hooks={'request': [check_request]}) as http:
            async with streamable_http_client(ENDPOINT, http_client=http) as (read, write, _):
                # Consent runs inside the first request; its read timeout outlasts
                # the longest command deadline, so it never ends consent early.
                read_timeout = COMMAND_SECONDS + LOGIN_WINDOW if login else 60
                async with ClientSession(read, write, read_timeout_seconds=timedelta(seconds=read_timeout)) as session:
                    await session.initialize()
                    auth.frozen = True
                    yield session
    finally:
        await callback.close()


def needs_login(error):
    """Only unambiguous auth expiry, including SDK task-group wrapping."""
    if isinstance(error, BaseExceptionGroup):
        return (any(needs_login(e) for e in error.exceptions)
                and all(needs_login(e) or isinstance(e, asyncio.CancelledError) for e in error.exceptions))
    return isinstance(error, NotionError) and error.code == 'LOGIN_REQUIRED'


@asynccontextmanager
async def verified_session(profiles, credentials, profile, deadline, *, login=False,
                           expected_email=None, expected_workspace=None, auto_login=True,
                           connect=connected):
    binding = profiles.read(profile)
    if login:
        expected_email, expected_workspace = email(expected_email), uuid(expected_workspace)
        profiles.check_login(expected_email, expected_workspace)
        if binding and binding['expected'] != fingerprint(binding['salt'], expected_email, expected_workspace):
            raise NotionError('ACCOUNT_MISMATCH', 'This profile is bound to another account/workspace. Use a different alias; no login was started.')
    elif binding is None:
        raise login_required(profile)
    consent = login
    for attempt in range(2):
        yielded = False
        try:
            # Reload a durably pending rotation before each preflight attempt.
            current_binding = profiles.read(profile)
            store = TokenStore(profiles, credentials, profile, current_binding, deadline, login=consent)
            async with connect(store, login=consent) as session:
                tools = await discover(session)
                fetches = [name for name in ('notion-fetch', 'fetch') if name in tools]
                if len(fetches) != 1:
                    raise NotionError('IDENTITY_UNAVAILABLE', 'Notion does not expose one supported fetch-self tool; no content was accessed.')
                identity, access = self_identity(await session.call_tool(fetches[0], {'id': 'self'}))
                access = {name: value for name, value in access.items() if name.replace('_', '-') in READ | WRITE}
                if (binding and not identity_matches(binding, identity)) or (login and (
                        identity['email'] != expected_email or identity['workspace_id'] != expected_workspace)):
                    raise NotionError('ACCOUNT_MISMATCH', 'Notion returned a different person or workspace. Reauthorize the correct profile; no content operation was performed.')
                profiles.check_account(identity)
                store.promote(identity)
                # Exceptions thrown through this yield belong to requested content
                # or cleanup and must never cause reauthorization/replay.
                yielded = True
                yield session, tools, identity, access
                return
        except BaseException as error:
            if yielded or consent or attempt or not auto_login or not needs_login(error):
                if not yielded and needs_login(error):
                    raise login_required(profile, profiles.alias) from None
                raise
            consent = True


async def execute(profiles, credentials, profile, deadline, *, command, expected_email=None,
                  expected_workspace=None, tool_name=None, intent=None, arguments=None,
                  workspace=None, auto_login=True, connect=connected):
    confirmed = None
    dispatched_write = False
    try:
        async with asyncio.timeout(deadline.remaining()) as timer:
            deadline.bind(timer)
            selected = profiles.select(profile, workspace, login=command == 'login')
            if command == 'login':
                expected_email, expected_workspace = email(expected_email), uuid(expected_workspace)
                original = profiles.read(profile)
                if original and original['version'] == 1 and selected.alias != 'default':
                    # Establish account metadata from the existing verified binding
                    # before enrolling another workspace. This performs no content call.
                    async with verified_session(profiles.select(profile, 'default'), credentials,
                            profile, deadline, auto_login=auto_login, connect=connect):
                        pass
                selected.check_login(expected_email, expected_workspace)
            async with verified_session(selected, credentials, profile, deadline,
                    login=command == 'login', expected_email=expected_email,
                    expected_workspace=expected_workspace, auto_login=auto_login,
                    connect=connect) as (session, tools, identity, access):
                base = {'source': 'notion', 'profile': profile, 'workspace': selected.alias, 'identity': identity}
                if command in {'login', 'check'}:
                    confirmed = {**base, 'status': 'ok', 'current_tool_access': access}
                elif command == 'tools':
                    if tool_name:
                        policy(tool_name)
                        if tool_name not in tools:
                            raise NotionError('TOOL_UNAVAILABLE', 'Notion did not advertise that tool for this connection. Run tools for current names.')
                        output = tools[tool_name].model_dump(mode='json', exclude_none=True)
                    else:
                        output = [{'name': t.name, 'intent': policy(t.name), 'description': t.description.split('\n')[0][:160] if t.description else ''}
                                  for t in tools.values() if t.name in ALIASES]
                    confirmed = {**base, 'status': 'ok', 'tools': output, 'current_tool_access': access}
                else:
                    policy(tool_name, intent, arguments)
                    if tool_name not in tools:
                        raise NotionError('TOOL_UNAVAILABLE', 'Notion did not advertise that tool. Run tools to discover current names.')
                    validate_arguments(tools[tool_name], arguments)
                    # Property names are checked against the target's current schema
                    # before the write; background work Notion queues is awaited here.
                    await staged.check_data_keys(session, tools, tool_name, arguments)
                    dispatched_write = intent == 'write'
                    result = await staged.settle(session, tools, await session.call_tool(tool_name, arguments))
                    data = result_data(result)
                    confirmed = {**base, 'status': 'tool_error' if result.isError else 'ok', 'tool': tool_name, 'result': data}
    except BaseException as error:
        if confirmed is not None:
            confirmed['warning'] = 'The result was received, but session cleanup failed. Do not repeat a mutation because of this warning.'
            return confirmed
        if dispatched_write:
            raise NotionError('WRITE_OUTCOME_UNKNOWN', f'Outcome of {tool_name} on profile {profile}, workspace {selected.alias} is unknown. Read the target there and reconcile before retrying; the tool did not repeat this write.') from None
        raise error
    return confirmed
