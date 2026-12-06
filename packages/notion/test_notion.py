import asyncio
from contextlib import asynccontextmanager, redirect_stderr, redirect_stdout
import io
import json
from pathlib import Path
import secrets
import selectors
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import httpx
from mcp.shared.auth import OAuthClientMetadata, OAuthToken
from mcp.types import CallToolResult, TextContent, Tool

from packages.device_state import files
from packages.notion import auth, client, cli, common, staged, storage, _keychain_helper, _keychain_process
from packages.notion.common import Deadline, NotionError

IDENTITY = {'email': 'person@example.com', 'workspace_id': '11111111-1111-4111-8111-111111111111',
            'user_id': '22222222-2222-4222-8222-222222222222', 'workspace_name': 'Personal'}


def material(expires=None):
    return {'client': {'client_id': 'synthetic-client', 'redirect_uris': ['http://127.0.0.1:3333/callback/notion'],
                       'token_endpoint_auth_method': 'none'},
            'token': {'access_token': 'synthetic-access', 'refresh_token': 'synthetic-refresh', 'token_type': 'Bearer'},
            'expires_at': expires or time.time() + 3600}


def self_result(identity=None, *, kind='person', structured=False):
    i = identity or IDENTITY
    value = {'self': {'workspace': {'id': i['workspace_id'], 'name': i['workspace_name']},
                      'user': {'type': kind, 'id': i['user_id'], 'email': i['email']},
                      'current_tool_access': {'search': {'status': 'available'}, 'ai_search': {'status': 'plan_required'}}}}
    return CallToolResult(content=[] if structured else [TextContent(type='text', text=json.dumps(value))],
                          structuredContent=value if structured else None)


def tool(name):
    return Tool(name=name, description='A short description.\nLong schema guidance.',
                inputSchema={'type': 'object', 'properties': {'id': {'type': 'string'}}, 'required': ['id'], 'additionalProperties': False})


class Memory:
    def __init__(self):
        self.values = {}
        self.calls = []

    def __call__(self, request, deadline):
        self.calls.append(request['operation'])
        key = (request['profile'], request['generation'])
        if request['operation'] == 'write':
            self.values[key] = request['material']
            return {'version': 1, 'status': 'written'}
        if key not in self.values:
            return {'version': 1, 'status': 'missing'}
        return {'version': 1, 'status': 'found', 'material': self.values[key]}


class Fixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.profiles = storage.Profiles(Path(self.tmp.name).resolve() / 'notion')
        self.memory = Memory()
        self.credentials = storage.Credentials(self.memory)
        self.profile = 'test_person'
        with self.profiles.locked(self.profile, create=True):
            store = storage.TokenStore(self.profiles, self.credentials, self.profile, None, Deadline(), login=True)
            store.value = material()
            store.promote(IDENTITY)
        self.binding = self.profiles.read(self.profile)


class StorageTests(Fixture):
    def test_metadata_contains_no_raw_identity_or_secrets(self):
        raw = self.profiles.path(self.profile).read_text()
        for value in [IDENTITY['email'], IDENTITY['workspace_id'], IDENTITY['user_id'], 'synthetic-access', 'synthetic-refresh']:
            self.assertNotIn(value, raw)
        self.assertEqual(self.profiles.path(self.profile).stat().st_mode & 0o777, 0o600)

    def test_binding_rejects_each_identity_change(self):
        for field in ['email', 'workspace_id', 'user_id']:
            changed = {**IDENTITY, field: 'other@example.com' if field == 'email' else '33333333-3333-4333-8333-333333333333'}
            self.assertFalse(storage.identity_matches(self.binding, changed))

    def test_status_and_listing_do_not_read_credentials(self):
        self.memory.calls.clear()
        self.assertEqual(self.profiles.list(), [self.profile])
        self.profiles.read(self.profile)
        self.assertEqual(self.memory.calls, [])

    def test_missing_profile_is_login_required_without_mkdir(self):
        with self.assertRaisesRegex(NotionError, 'sign-in'):
            with self.profiles.locked('missing'):
                self.fail('must not enter')
        self.assertFalse(self.profiles.path('missing').parent.exists())

    def test_profile_isolation_and_lock(self):
        with self.profiles.locked(self.profile):
            with self.assertRaises(files.BusyStateError):
                with self.profiles.locked(self.profile):
                    pass
            with self.profiles.locked('other', create=True):
                pass
        with self.assertRaises(NotionError):
            self.credentials.call('read', 'other', self.binding['generation'], Deadline())

    def test_symlink_and_public_state_rejected(self):
        path = self.profiles.path(self.profile)
        original = path.read_bytes()
        path.unlink()
        target = Path(self.tmp.name) / 'target'
        target.write_bytes(original)
        path.symlink_to(target)
        with self.assertRaises(files.StateError):
            self.profiles.read(self.profile)
        path.unlink(); path.write_bytes(original); path.chmod(0o644)
        with self.assertRaises(files.StateError):
            self.profiles.read(self.profile)

    def test_token_setter_journals_and_reuses_rotation(self):
        store = storage.TokenStore(self.profiles, self.credentials, self.profile, self.binding, Deadline())
        asyncio.run(store.set_tokens(OAuthToken(access_token='new-access', token_type='Bearer', expires_in=120)))
        pending = self.profiles.read(self.profile)
        self.assertEqual(pending['generation'], self.binding['generation'])
        self.assertIsNotNone(pending['pending'])
        again = storage.TokenStore(self.profiles, self.credentials, self.profile, pending, Deadline())
        self.assertEqual(again.value['token']['access_token'], 'new-access')
        self.assertEqual(again.value['token']['refresh_token'], 'synthetic-refresh')
        again.promote(IDENTITY)
        final = self.profiles.read(self.profile)
        self.assertEqual(final['generation'], pending['pending'])
        self.assertIsNone(final['pending'])

    def test_failed_publication_preserves_old_binding_and_candidate(self):
        store = storage.TokenStore(self.profiles, self.credentials, self.profile, self.binding, Deadline())
        with patch.object(self.profiles, 'write', side_effect=OSError('private detail')):
            with self.assertRaises(OSError):
                asyncio.run(store.set_tokens(OAuthToken(access_token='new', token_type='Bearer')))
        self.assertEqual(self.profiles.read(self.profile), self.binding)
        self.assertEqual(len(self.memory.values), 2)

    def test_login_stages_until_explicit_promotion(self):
        store = storage.TokenStore(self.profiles, self.credentials, self.profile, self.binding, Deadline(), login=True)
        old = self.profiles.read(self.profile)
        asyncio.run(store.set_client_info(asyncio.run(storage.TokenStore(self.profiles, self.credentials, self.profile, self.binding, Deadline()).get_client_info())))
        asyncio.run(store.set_tokens(OAuthToken(access_token='candidate', token_type='Bearer')))
        self.assertEqual(self.profiles.read(self.profile), old)
        self.assertEqual(len(self.memory.values), 1)


class FakeSession:
    def __init__(self, identity=None, error=None, result=None):
        self.identity, self.error = identity, error
        self.result = result if result is not None else CallToolResult(content=[TextContent(type='text', text='confirmed')])
        self.calls = []

    async def list_tools(self, cursor=None):
        return SimpleNamespace(tools=[tool('notion-fetch'), tool('notion-update-page'), tool('notion-create-comment')], nextCursor=None)

    async def call_tool(self, name, arguments):
        self.calls.append((name, arguments))
        if arguments == {'id': 'self'}:
            if self.error == 'identity':
                raise TimeoutError
            return self_result(self.identity)
        if self.error:
            raise TimeoutError
        return self.result


class DispatchTests(Fixture):
    def run_request(self, session, *, cleanup_error=False, refresh=False, **kwargs):
        @asynccontextmanager
        async def connect(store, login=False):
            if refresh:
                await store.set_tokens(OAuthToken(access_token='rotated', token_type='Bearer', expires_in=120))
            yield session
            if cleanup_error:
                raise OSError
        with self.profiles.locked(self.profile):
            return asyncio.run(client.execute(self.profiles, self.credentials, self.profile, Deadline(), connect=connect, **kwargs))

    def test_wrong_account_prevents_content(self):
        session = FakeSession({**IDENTITY, 'email': 'wrong@example.com'})
        with self.assertRaisesRegex(NotionError, 'different person'):
            self.run_request(session, command='call', tool_name='notion-update-page', intent='write', arguments={'id': 'page'})
        self.assertEqual(len(session.calls), 1)

    def test_transient_self_failure_retains_pending(self):
        with self.assertRaises(TimeoutError):
            self.run_request(FakeSession(error='identity'), command='check', refresh=True)
        self.assertIsNotNone(self.profiles.read(self.profile)['pending'])
        self.run_request(FakeSession(), command='check')
        self.assertIsNone(self.profiles.select(self.profile).read(self.profile)['pending'])

    def test_default_catalog_has_no_schemas(self):
        result = self.run_request(FakeSession(), command='tools')
        self.assertIsInstance(result['tools'], list)
        self.assertNotIn('inputSchema', json.dumps(result))
        selected = self.run_request(FakeSession(), command='tools', tool_name='notion-update-page')
        self.assertEqual(selected['tools']['name'], 'notion-update-page')
        self.assertIn('inputSchema', selected['tools'])

    def test_write_once_and_cleanup_does_not_hide_confirmed_success(self):
        session = FakeSession()
        result = self.run_request(session, command='call', tool_name='notion-create-comment', intent='write', arguments={'id': 'page'}, cleanup_error=True)
        self.assertEqual(result['status'], 'ok')
        self.assertIn('warning', result)
        self.assertEqual(len(session.calls), 2)

    def test_write_timeout_is_unknown_and_not_replayed(self):
        session = FakeSession(error='write')
        with self.assertRaises(NotionError) as caught:
            self.run_request(session, command='call', tool_name='notion-create-comment', intent='write', arguments={'id': 'page'})
        self.assertEqual(caught.exception.code, 'WRITE_OUTCOME_UNKNOWN')
        self.assertEqual(len(session.calls), 2)

    def test_any_failure_after_a_sent_write_is_write_outcome_unknown(self):
        request = httpx.Request('POST', 'https://mcp.notion.com/mcp')
        for failure in (TimeoutError(), httpx.ConnectError('down', request=request),
                        NotionError('INVALID_RESPONSE', 'bad'), NotionError('TIMEOUT', 'late'), RuntimeError('x')):
            with self.subTest(failure=type(failure).__name__):
                class Session(FakeSession):
                    async def call_tool(self, name, arguments):
                        if arguments == {'id': 'self'}:
                            return await super().call_tool(name, arguments)
                        self.calls.append((name, arguments))
                        raise failure
                session = Session()
                with self.assertRaises(NotionError) as caught:
                    self.run_request(session, command='call', tool_name='notion-create-comment', intent='write', arguments={'id': 'page'})
                self.assertEqual(caught.exception.code, 'WRITE_OUTCOME_UNKNOWN')
                self.assertEqual(len(session.calls), 2)

    def test_provider_rejection_preserved(self):
        session = FakeSession(result=CallToolResult(isError=True, content=[TextContent(type='text', text='permission denied')]))
        result = self.run_request(session, command='call', tool_name='notion-create-comment', intent='write', arguments={'id': 'page'})
        self.assertEqual(result['status'], 'tool_error')
        self.assertTrue(result['result']['isError'])

    def test_schema_rejection_before_mutation(self):
        session = FakeSession()
        with self.assertRaises(NotionError) as caught:
            self.run_request(session, command='call', tool_name='notion-create-comment', intent='write', arguments={'id': 123})
        self.assertEqual(caught.exception.code, 'INVALID_ARGUMENTS')
        self.assertEqual(len(session.calls), 1)


class ProtocolTests(unittest.IsolatedAsyncioTestCase):
    def oauth(self):
        return auth.OAuth(server_url='https://mcp.notion.com/mcp',
            storage=SimpleNamespace(profile='test', login=False),
            client_metadata=OAuthClientMetadata(redirect_uris=['http://127.0.0.1:1234/callback/notion']),
            redirect_handler=None, callback_handler=None)

    async def test_refresh_errors_only_invalid_grant_requires_login(self):
        cases = [(400, {'error': 'invalid_grant'}, 'LOGIN_REQUIRED'),
                 (400, {'error': 'invalid_client'}, 'OAUTH_ERROR'),
                 (401, {'error': 'invalid_client'}, 'OAUTH_ERROR'),
                 (403, {}, 'ACCESS_DENIED'), (429, {}, 'RATE_LIMITED'),
                 (503, {}, 'CONNECTION_ERROR'), (200, {'bad': 'token'}, 'CREDENTIAL_ERROR')]
        for status, body, code in cases:
            with self.subTest(status=status, body=body):
                with self.assertRaises(NotionError) as caught:
                    await self.oauth()._handle_refresh_response(httpx.Response(status, json=body))
                self.assertEqual(caught.exception.code, code)

    async def test_initial_401_and_403_do_not_enter_sdk_consent_or_retry(self):
        for status, code in [(401, 'LOGIN_REQUIRED'), (403, 'ACCESS_DENIED')]:
            with self.subTest(status=status):
                oauth = self.oauth()
                oauth._initialized = True
                oauth.context.current_tokens = OAuthToken(access_token='test', token_type='Bearer')
                calls = []
                async with httpx.AsyncClient(auth=oauth, transport=httpx.MockTransport(
                        lambda r: (calls.append(r), httpx.Response(status, headers={'WWW-Authenticate': 'Bearer error="insufficient_scope"'}))[1])) as http:
                    with self.assertRaises(NotionError) as caught:
                        await http.post('https://mcp.notion.com/mcp')
                self.assertEqual(caught.exception.code, code)
                self.assertEqual(len(calls), 1)

    async def test_expiry_restore_and_refresh_omission(self):
        class Store:
            expires_at = time.time() - 20
            login = False
            profile = 'test'
            async def get_tokens(self): return OAuthToken(access_token='old', refresh_token='refresh', token_type='Bearer')
            async def get_client_info(self):
                from mcp.shared.auth import OAuthClientInformationFull
                return OAuthClientInformationFull(client_id='client', token_endpoint_auth_method='none', redirect_uris=['http://127.0.0.1:1234/callback/notion'])
            async def set_tokens(self, token): self.saved = token
        store = Store()
        oauth = auth.OAuth(server_url='https://mcp.notion.com/mcp', storage=store,
                           client_metadata=OAuthClientMetadata(redirect_uris=['http://127.0.0.1:1234/callback/notion']),
                           redirect_handler=None, callback_handler=None)
        calls = []
        def handle(request):
            calls.append(str(request.url))
            if request.url.path == '/token':
                return httpx.Response(200, json={'access_token': 'new', 'token_type': 'Bearer', 'expires_in': 300})
            self.assertEqual(request.headers['Authorization'], 'Bearer new')
            return httpx.Response(200, json={})
        async with httpx.AsyncClient(auth=oauth, transport=httpx.MockTransport(handle)) as http:
            await http.post('https://mcp.notion.com/mcp')
        self.assertEqual(calls, ['https://mcp.notion.com/token', 'https://mcp.notion.com/mcp'])

    async def test_frozen_403_sent_once(self):
        oauth = auth.OAuth(server_url='https://mcp.notion.com/mcp', storage=None,
                           client_metadata=OAuthClientMetadata(redirect_uris=['http://127.0.0.1:1234/callback/notion']), redirect_handler=None, callback_handler=None)
        oauth.context.current_tokens = OAuthToken(access_token='test', token_type='Bearer')
        oauth.frozen = True
        calls = []
        async with httpx.AsyncClient(auth=oauth, transport=httpx.MockTransport(lambda r: (calls.append(r), httpx.Response(403))[1])) as http:
            with self.assertRaises(NotionError):
                await http.post('https://mcp.notion.com/mcp')
        self.assertEqual(len(calls), 1)

    async def test_repeated_cursor_is_bounded(self):
        class Session:
            async def list_tools(self, cursor=None): return SimpleNamespace(tools=[], nextCursor='same')
        with self.assertRaisesRegex(NotionError, 'cursor'):
            await client.discover(Session())

    async def test_noninteractive_callback_never_opens_browser(self):
        with patch.object(auth.webbrowser, 'open') as browser:
            with self.assertRaises(NotionError):
                await auth.Callback('test').redirect('https://mcp.notion.com/authorize?state=x')
            browser.assert_not_called()

    async def test_consent_timeout_closes_listener(self):
        callback = auth.Callback('test')
        callback.future = asyncio.get_running_loop().create_future()
        from unittest.mock import AsyncMock, Mock
        server = SimpleNamespace(close=Mock(), wait_closed=AsyncMock())
        callback.server = server
        with patch.object(auth.asyncio, 'wait_for', side_effect=asyncio.TimeoutError):
            with self.assertRaises(NotionError) as caught:
                await callback.receive()
        self.assertEqual(caught.exception.code, 'LOGIN_TIMEOUT')
        server.close.assert_called_once()
        server.wait_closed.assert_awaited_once()
        self.assertIsNone(callback.server)


class RecoveryTests(Fixture):
    def run_connected(self, connect, **kwargs):
        with self.profiles.locked(self.profile):
            return asyncio.run(client.execute(self.profiles, self.credentials, self.profile, Deadline(),
                command='call', tool_name='notion-update-page', intent='write', arguments={'id': 'page'},
                connect=connect, **kwargs))

    def test_expired_preflight_reauthorizes_and_writes_once(self):
        attempts, session = [], FakeSession()
        @asynccontextmanager
        async def connect(store, login=False):
            attempts.append(login)
            if not login:
                raise ExceptionGroup('SDK task group', [NotionError('LOGIN_REQUIRED', 'Expired')])
            store.value = material()
            yield session
        result = self.run_connected(connect)
        self.assertEqual(attempts, [False, True])
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(session.calls, [('notion-fetch', {'id': 'self'}), ('notion-update-page', {'id': 'page'})])
        saved = self.profiles.select(self.profile).read(self.profile)
        self.assertNotEqual(saved['generation'], self.binding['generation'])
        self.assertEqual(saved['expected'], self.binding['expected'])
        self.assertEqual(saved['person'], self.binding['person'])

    def test_missing_saved_secret_uses_existing_binding_for_consent(self):
        self.memory.values.clear()
        attempts = []
        @asynccontextmanager
        async def connect(store, login=False):
            attempts.append(login)
            self.assertTrue(login)
            store.value = material()
            yield FakeSession()
        self.assertEqual(self.run_connected(connect)['status'], 'ok')
        self.assertEqual(attempts, [True])

    def test_wrong_identity_after_consent_never_dispatches_or_rebinds(self):
        attempts = []
        session = FakeSession({**IDENTITY, 'user_id': '33333333-3333-4333-8333-333333333333'})
        @asynccontextmanager
        async def connect(store, login=False):
            attempts.append(login)
            if not login: raise NotionError('LOGIN_REQUIRED', 'Expired')
            store.value = material()
            yield session
        with self.assertRaises(NotionError) as caught:
            self.run_connected(connect)
        self.assertEqual(caught.exception.code, 'ACCOUNT_MISMATCH')
        self.assertEqual(attempts, [False, True])
        self.assertEqual(len(session.calls), 1)
        self.assertEqual(self.profiles.read(self.profile), self.binding)

    def test_no_login_flag_and_non_auth_errors_do_not_start_consent(self):
        for code, auto in [('LOGIN_REQUIRED', False), ('RATE_LIMITED', True), ('OAUTH_ERROR', True),
                           ('ACCESS_DENIED', True), ('KEYCHAIN_ERROR', True), ('CONNECTION_ERROR', True)]:
            with self.subTest(code=code, auto_login=auto):
                attempts = []
                @asynccontextmanager
                async def connect(store, login=False):
                    attempts.append(login)
                    raise NotionError(code, 'Test failure')
                    yield
                with self.assertRaises(NotionError) as caught:
                    self.run_connected(connect, auto_login=auto)
                self.assertEqual(caught.exception.code, code)
                self.assertEqual(attempts, [False])

    def test_repeated_auth_failure_stops_after_one_consent_attempt(self):
        attempts = []
        @asynccontextmanager
        async def connect(store, login=False):
            attempts.append(login)
            raise NotionError('LOGIN_REQUIRED', 'Still rejected')
            yield
        with self.assertRaises(NotionError): self.run_connected(connect)
        self.assertEqual(attempts, [False, True])

    def test_post_dispatch_auth_failure_does_not_recover(self):
        attempts = []
        class Session(FakeSession):
            async def call_tool(self, name, arguments):
                if arguments != {'id': 'self'}:
                    self.calls.append((name, arguments))
                    raise NotionError('LOGIN_REQUIRED', 'Expired after preflight')
                return await super().call_tool(name, arguments)
        session = Session()
        @asynccontextmanager
        async def connect(store, login=False):
            attempts.append(login)
            yield session
        with self.assertRaises(NotionError) as caught:
            self.run_connected(connect)
        self.assertEqual(caught.exception.code, 'WRITE_OUTCOME_UNKNOWN')
        self.assertEqual(attempts, [False])
        self.assertEqual(len(session.calls), 2)

    def test_cleanup_auth_failure_preserves_success_without_consent(self):
        attempts = []
        @asynccontextmanager
        async def connect(store, login=False):
            attempts.append(login)
            yield FakeSession()
            raise NotionError('LOGIN_REQUIRED', 'Expired during cleanup')
        result = self.run_connected(connect)
        self.assertEqual(result['status'], 'ok')
        self.assertIn('warning', result)
        self.assertEqual(attempts, [False])

    def test_requested_read_auth_failure_is_not_replayed(self):
        attempts = []
        class Session(FakeSession):
            async def call_tool(self, name, arguments):
                if arguments != {'id': 'self'}:
                    self.calls.append((name, arguments))
                    raise NotionError('LOGIN_REQUIRED', 'Expired after preflight')
                return await super().call_tool(name, arguments)
        session = Session()
        @asynccontextmanager
        async def connect(store, login=False):
            attempts.append(login)
            yield session
        with self.profiles.locked(self.profile):
            with self.assertRaises(NotionError) as caught:
                asyncio.run(client.execute(self.profiles, self.credentials, self.profile, Deadline(),
                    command='call', tool_name='notion-fetch', intent='read', arguments={'id': 'page'}, connect=connect))
        self.assertEqual(caught.exception.code, 'LOGIN_REQUIRED')
        self.assertEqual(attempts, [False])
        self.assertEqual(len(session.calls), 2)

    def test_no_login_cli_is_explicit_opt_out(self):
        args = cli.parser().parse_args(['tools', '--source', 'notion', '--profile', self.profile, '--no-login'])
        self.assertTrue(args.no_login)
        args = cli.parser().parse_args(['tools', '--source', 'notion', '--profile', self.profile])
        self.assertFalse(args.no_login)

    def test_mixed_exception_group_is_not_login_recovery(self):
        self.assertFalse(client.needs_login(ExceptionGroup('mixed', [NotionError('LOGIN_REQUIRED', 'Expired'), OSError('Network')])) )


REAL_SLEEP = asyncio.sleep  # staged.asyncio is this module; patches replace its sleep
DATA_SOURCE = 'collection://f336d0bc-b841-465b-8045-024475c079dd'
SCHEMA_TEXT = ('<data-source url="%s"><data-source-state>{"name":"Trips","schema":{"Name":{"type":"title"},'
               '"Status":{"type":"status"}}}</data-source-state></data-source>' % DATA_SOURCE)


def open_tool(name):
    return Tool(name=name, description='Synthetic.', inputSchema={'type': 'object'})


class StagedSession:
    """A verified session whose create-pages answers with a background task."""
    def __init__(self, statuses=('succeeded',)):
        self.statuses, self.calls = list(statuses), []

    async def list_tools(self, cursor=None):
        return SimpleNamespace(tools=[open_tool(name) for name in ('notion-fetch', 'notion-create-pages', 'notion-get-async-task')],
                               nextCursor=None)

    async def call_tool(self, name, arguments):
        self.calls.append((name, arguments))
        if name == 'notion-fetch':
            return self_result() if arguments == {'id': 'self'} else CallToolResult(content=[TextContent(type='text', text=SCHEMA_TEXT)])
        if name == 'notion-create-pages':
            return CallToolResult(content=[TextContent(type='text', text=json.dumps(
                {'async_task': {'task_id': 'task_1', 'status': 'queued', 'suggested_backoff_ms': 1000}}))])
        status = self.statuses.pop(0) if len(self.statuses) > 1 else self.statuses[0]
        return CallToolResult(content=[TextContent(type='text', text=json.dumps(
            {'status': status, 'result': {'pages': [{'url': 'https://app.notion.com/p/new'}]}}))])


class StagedExecuteTests(Fixture):
    """The staged steps inside the real execute() path: check, write once, await."""
    def run_create(self, session, properties, deadline=None):
        @asynccontextmanager
        async def connect(store, login=False):
            yield session
        arguments = {'pages': [{'properties': properties}], 'parent': {'data_source_id': DATA_SOURCE}, 'allow_async': False}
        with self.profiles.locked(self.profile):
            return asyncio.run(client.execute(self.profiles, self.credentials, self.profile, deadline or Deadline(),
                command='call', tool_name='notion-create-pages', intent='write', arguments=arguments, connect=connect))

    def written(self, session):
        return [name for name, _ in session.calls].count('notion-create-pages')

    def test_unknown_property_is_refused_with_nothing_written(self):
        session = StagedSession()
        with self.assertRaises(NotionError) as caught:
            self.run_create(session, {'Name': 'Lisbon', 'Budget': 5})
        self.assertEqual(caught.exception.code, 'PROPERTY_NOT_IN_SCHEMA')
        self.assertNotIn('Budget', caught.exception.message)
        self.assertEqual(self.written(session), 0)
        self.assertEqual([name for name, _ in session.calls], ['notion-fetch', 'notion-fetch'])

    def test_background_task_is_settled_inside_the_call(self):
        session, pauses = StagedSession(['running', 'succeeded']), []
        async def sleep(seconds):
            pauses.append(seconds)
        with patch.object(staged.asyncio, 'sleep', sleep):
            result = self.run_create(session, {'Name': 'Lisbon', 'Status': 'Planned'})
        self.assertEqual(result['status'], 'ok')
        self.assertIn('succeeded', json.dumps(result['result']))
        self.assertEqual(self.written(session), 1)
        self.assertEqual([name for name, _ in session.calls].count('notion-get-async-task'), 2)
        self.assertEqual(pauses, [1.0, 2.0])

    def test_failed_background_task_is_a_tool_error(self):
        with patch.object(staged.asyncio, 'sleep', lambda seconds: REAL_SLEEP(0)):
            result = self.run_create(StagedSession(['failed']), {'Name': 'Lisbon'})
        self.assertEqual(result['status'], 'tool_error')

    def test_deadline_during_the_wait_is_write_outcome_unknown(self):
        session = StagedSession(['running'])
        with patch.object(staged.asyncio, 'sleep', lambda seconds: REAL_SLEEP(.05)):
            with self.assertRaises(NotionError) as caught:
                self.run_create(session, {'Name': 'Lisbon'}, deadline=Deadline(.5))
        self.assertEqual(caught.exception.code, 'WRITE_OUTCOME_UNKNOWN')
        self.assertEqual(self.written(session), 1)
        self.assertGreater([name for name, _ in session.calls].count('notion-get-async-task'), 1)


class CatchAllTests(unittest.TestCase):
    def test_unclassified_exceptions_have_their_own_code(self):
        for error in (RuntimeError('secret'), KeyError('secret'), ValueError('secret'), OSError('disk')):
            with self.subTest(error=type(error).__name__):
                failure = cli.safe_error(error)
                self.assertEqual(failure.code, 'NOTION_INTERNAL_ERROR')
                self.assertNotIn('secret', failure.message)

    def test_network_and_session_failures_stay_connection_errors(self):
        from mcp.shared.exceptions import McpError
        from mcp.types import ErrorData
        request = httpx.Request('POST', 'https://mcp.notion.com/mcp')
        for error in (httpx.ConnectError('down', request=request), httpx.ReadError('reset', request=request),
                      ConnectionResetError(), McpError(ErrorData(code=-32001, message='Timed out')),
                      httpx.HTTPStatusError('bad', request=request, response=httpx.Response(503, request=request))):
            with self.subTest(error=type(error).__name__):
                self.assertEqual(cli.safe_error(error).code, 'CONNECTION_ERROR')

    def test_known_codes_and_groups_keep_their_meaning(self):
        request = httpx.Request('POST', 'https://mcp.notion.com/mcp')
        self.assertEqual(cli.safe_error(NotionError('LOGIN_TIMEOUT', 'x')).code, 'LOGIN_TIMEOUT')
        self.assertEqual(cli.safe_error(TimeoutError()).code, 'TIMEOUT')
        self.assertEqual(cli.safe_error(KeyboardInterrupt()).code, 'CANCELLED')
        cases = [([httpx.ConnectError('down', request=request), asyncio.CancelledError()], 'CONNECTION_ERROR'),
                 ([RuntimeError('x'), asyncio.CancelledError()], 'NOTION_INTERNAL_ERROR'),
                 ([RuntimeError('x'), httpx.ConnectError('down', request=request)], 'CONNECTION_ERROR'),
                 ([RuntimeError('x'), NotionError('LOGIN_REQUIRED', 'y')], 'LOGIN_REQUIRED')]
        for members, code in cases:
            with self.subTest(code=code):
                self.assertEqual(cli.safe_error(BaseExceptionGroup('group', members)).code, code)


class BoundaryTests(unittest.TestCase):
    def test_callback_checks_host_method_state_and_cardinality(self):
        target = '/callback/notion?state=state&code=code'
        self.assertEqual(auth.callback_result('GET', target, '127.0.0.1:99', '127.0.0.1:99', 'state'), ('code', 'state'))
        for method, url, host in [('POST', target, '127.0.0.1:99'), ('GET', target, 'evil.example'),
                                  ('GET', target + '&code=second', '127.0.0.1:99'), ('GET', target + '&state=state', '127.0.0.1:99')]:
            self.assertIsNone(auth.callback_result(method, url, host, '127.0.0.1:99', 'state'))

    def test_identity_parser_accepts_json_text_and_structured_but_not_bot(self):
        self.assertEqual(client.self_identity(self_result())[0], IDENTITY)
        self.assertEqual(client.self_identity(self_result(structured=True))[0], IDENTITY)
        with self.assertRaises(NotionError): client.self_identity(self_result(kind='bot'))
        with self.assertRaises(NotionError): client.self_identity(CallToolResult(content=[]))

    def test_external_schema_reference_never_fetched(self):
        t = Tool(name='notion-fetch', inputSchema={'$ref': 'https://example.com/schema'})
        with self.assertRaises(NotionError): client.validate_arguments(t, {})

    def test_policy_excludes_unknown_modes_and_intent_mismatch(self):
        for name, intent, arguments in [('notion-spawn-session', 'write', {}), ('notion-fetch', 'write', {}),
                                         ('notion-update-page', 'write', {'data': {'in_trash': True}})]:
            with self.assertRaises(NotionError): client.policy(name, intent, arguments)

    def test_argument_files_private_regular_and_duplicate_free(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'args.json'
            path.write_text('{"id":"page"}'); path.chmod(0o600)
            self.assertEqual(cli.read_arguments(str(path)), {'id': 'page'})
            path.chmod(0o644)
            with self.assertRaises(NotionError): cli.read_arguments(str(path))
            path.chmod(0o600); path.write_text('{"id":1,"id":2}')
            with self.assertRaises(NotionError): cli.read_arguments(str(path))

    def test_errors_never_echo_raw_exception(self):
        self.assertNotIn('token-secret', cli.safe_error(RuntimeError('token-secret')).message)
        group = ExceptionGroup('private', [RuntimeError('secret'), NotionError('LOGIN_REQUIRED', 'Login required')])
        self.assertEqual(cli.safe_error(group).code, 'LOGIN_REQUIRED')

    def test_helper_protocol_explicit_backend_and_no_fallback(self):
        class Store:
            def set_password(self, service, generation, value): self.key = (service, generation); self.value = value
            def get_password(self, service, generation): return self.value
        store = Store()
        request = {'version': 1, 'operation': 'write', 'profile': 'test', 'generation': 'a' * 32, 'material': material()}
        self.assertEqual(_keychain_helper.perform(request, store=store)['status'], 'written')
        self.assertEqual(store.key, ('personal-assistant.notion.test', 'a' * 32))
        del request['material']; request['operation'] = 'read'
        self.assertEqual(_keychain_helper.perform(request, store=store)['status'], 'found')
        with patch.object(_keychain_helper, 'backend', side_effect=RuntimeError('secret')):
            self.assertEqual(_keychain_helper.perform(request), {'version': 1, 'status': 'error'})

    def test_private_helper_timeout_and_output_bound(self):
        with patch.object(_keychain_process, '_command', return_value=[sys.executable, '-c', 'import time; time.sleep(30)']):
            with self.assertRaises(NotionError): _keychain_process.run_helper({}, Deadline(.2))
        with patch.object(_keychain_process, '_command', return_value=[sys.executable, '-c', 'print("x" * 150000)']):
            with self.assertRaises(NotionError): _keychain_process.run_helper({}, Deadline(3))


S = ('Human login is still needed. This attempt timed out after 10 minutes. '
     'Make sure the person is available to sign in before calling this tool again.')
FRESH = 'fresh_person'
WORK = {**IDENTITY, 'workspace_id': '33333333-3333-4333-8333-333333333333',
        'user_id': '44444444-4444-4444-8444-444444444444', 'workspace_name': 'Work'}
STATE_ROOT = Path(__file__).resolve().parents[2] / '.dev' / 'test-notion-login-window'


class VirtualSelector(selectors.DefaultSelector):
    """Polls real descriptors without blocking; idle waits advance simulated time."""
    now = 0.0

    def select(self, timeout=None):
        events = super().select(0)
        if not events and timeout:
            self.now += timeout
        return events


class VirtualLoop(asyncio.SelectorEventLoop):
    def __init__(self):
        self.virtual = VirtualSelector()
        super().__init__(self.virtual)

    def time(self):
        return self.virtual.now


class FakeNotion:
    """In-memory official endpoint: OAuth discovery, registration, token and MCP JSON-RPC."""
    def __init__(self, before_prompt=180, identity=None, token_error=False):
        self.before_prompt, self.identity, self.token_error = before_prompt, identity, token_error
        self.log, self.delayed = [], False

    async def __call__(self, request):
        path = request.url.path
        self.log.append((request.method, path))
        if path == '/.well-known/oauth-protected-resource/mcp':
            return httpx.Response(200, json={'resource': 'https://mcp.notion.com/mcp',
                                             'authorization_servers': ['https://mcp.notion.com']})
        if path == '/.well-known/oauth-authorization-server':
            return httpx.Response(200, json={'issuer': 'https://mcp.notion.com',
                'authorization_endpoint': 'https://mcp.notion.com/authorize', 'token_endpoint': 'https://mcp.notion.com/token',
                'registration_endpoint': 'https://mcp.notion.com/register', 'response_types_supported': ['code'],
                'code_challenge_methods_supported': ['S256']})
        if path == '/register':
            body = json.loads(request.content)
            return httpx.Response(201, json={**body, 'client_id': 'synthetic-registered'})
        if path == '/token':
            if self.token_error:
                raise httpx.ConnectError('synthetic network failure')
            return httpx.Response(200, json={'access_token': 'consented-access', 'token_type': 'Bearer',
                                             'expires_in': 3600, 'refresh_token': 'consented-refresh'})
        if path == '/mcp' and request.method == 'POST':
            if request.headers.get('Authorization') != 'Bearer consented-access':
                if not self.delayed and 'Authorization' not in request.headers:
                    # auth login: earlier work in the same request before the consent prompt.
                    self.delayed = True
                    await asyncio.sleep(self.before_prompt)
                return httpx.Response(401, headers={'WWW-Authenticate':
                    'Bearer resource_metadata="https://mcp.notion.com/.well-known/oauth-protected-resource/mcp"'})
            message = json.loads(request.content)
            self.log.append(('rpc', message.get('method'), (message.get('params') or {}).get('name')))
            if 'id' not in message:
                return httpx.Response(202)
            if message['method'] == 'initialize':
                result = {'protocolVersion': message['params']['protocolVersion'], 'capabilities': {'tools': {}},
                          'serverInfo': {'name': 'synthetic', 'version': '1'}}
            elif message['method'] == 'tools/list':
                result = {'tools': [tool(name).model_dump(mode='json', exclude_none=True)
                                    for name in ('notion-fetch', 'notion-update-page')]}
            elif message['params']['arguments'] == {'id': 'self'}:
                identity = self.identity.pop(0) if isinstance(self.identity, list) else self.identity
                result = self_result(identity).model_dump(mode='json', exclude_none=True)
            else:
                result = CallToolResult(content=[TextContent(type='text', text='confirmed')]).model_dump(mode='json', exclude_none=True)
            return httpx.Response(200, json={'jsonrpc': '2.0', 'id': message['id'], 'result': result})
        return httpx.Response(405)

    def dispatched(self):
        return [entry[2] for entry in self.log if entry[0] == 'rpc' and entry[1] == 'tools/call']


class Writer:
    def write(self, data): pass
    async def drain(self): pass
    def close(self): pass


class LoginWindowTests(unittest.TestCase):
    """A1 LW-7 through cli.main with the command deadline and MCP read timeout in effect.

    Time is simulated: the event loop's clock and the command deadline's clock
    advance only when every task is idle, so ten minutes run in milliseconds."""

    COMMANDS = {
        'login': ['auth', 'login', '--profile', FRESH, '--email', IDENTITY['email'], '--workspace-id', IDENTITY['workspace_id']],
        'check': ['auth', 'check', '--profile', 'test_person'],
        'tools': ['tools', '--profile', 'test_person'],
        'call': ['call', 'notion-update-page', '--intent', 'write', '--arguments-file', '-', '--profile', 'test_person'],
    }
    # Legacy (version 1) profile: verifying the default connection may need consent,
    # then enrolling another workspace needs a second consent, in one command.
    ENROLL = ['auth', 'login', '--profile', 'test_person', '--workspace', 'work', '--email', WORK['email'],
              '--workspace-id', WORK['workspace_id']]

    def setUp(self):
        root = STATE_ROOT / secrets.token_hex(8)
        root.mkdir(parents=True, mode=0o700)
        self.addCleanup(__import__('shutil').rmtree, root, True)
        guard = patch.object(storage.files, 'outside_checkout', lambda path: Path(path))
        guard.start(); self.addCleanup(guard.stop)
        self.root = root

    def reset_state(self):
        """Each run starts from an established profile whose saved access is no longer accepted."""
        __import__('shutil').rmtree(self.root / 'notion', True)
        self.profiles = storage.Profiles(self.root / 'notion')
        self.memory = Memory()
        self.credentials = storage.Credentials(self.memory)
        with self.profiles.locked('test_person', create=True):
            store = storage.TokenStore(self.profiles, self.credentials, 'test_person', None, Deadline(), login=True)
            store.value = material()
            store.promote(IDENTITY)
        self.memory.calls.clear()
        return self.profiles.read('test_person')

    def run_cli(self, command, server, actions=(), as_json=False, per_prompt=None):
        """actions: (seconds after the prompt, kind); kinds: 'consent', 'decline', 'bad-state',
        'bad-host', 'malformed', 'interrupt'. per_prompt: one such list for each successive prompt."""
        saved = self.reset_state()
        loop = VirtualLoop()
        prompts, callbacks, ended, extensions = [], [], [], []

        class RecordingDeadline(Deadline):
            def extend(self, seconds):
                extensions.append(seconds)
                super().extend(seconds)

        class Recording(auth.Callback):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, **kwargs)
                callbacks.append(self)

        def deliver(kind):
            callback = callbacks[-1]  # the consent attempt's listener
            if kind == 'interrupt':
                raise KeyboardInterrupt
            state, host = callback.state, callback.host
            target = {'consent': f'/callback/notion?code=c&state={state}', 'decline': f'/callback/notion?error=access_denied&state={state}',
                      'bad-state': '/callback/notion?code=c&state=wrong', 'bad-host': f'/callback/notion?code=c&state={state}',
                      'malformed': '/elsewhere'}[kind]
            reader = asyncio.StreamReader()
            reader.feed_data(f'GET {target} HTTP/1.1\r\nHost: {"evil.example" if kind == "bad-host" else host}\r\n\r\n'.encode())
            reader.feed_eof()
            loop.create_task(callback.handle(reader, Writer()))

        def opened(url):
            prompts.append(loop.time())
            for delay, kind in (per_prompt[len(prompts) - 1] if per_prompt else actions):
                loop.call_later(delay, deliver, kind)

        def runner(coroutine):
            try:
                return loop.run_until_complete(coroutine)
            finally:
                ended.append(loop.time())
                pending = [task for task in asyncio.all_tasks(loop) if not task.done()]
                for task in pending:
                    task.cancel()
                async def drain():
                    await asyncio.gather(*pending, return_exceptions=True)
                loop.run_until_complete(drain())
                loop.close()

        def slow_read(request, deadline):
            # Fallback commands: earlier work (a slow saved-credential read) before
            # the first request, which has a 60 s read timeout of its own.
            if request['operation'] == 'read' and not server.delayed:
                server.delayed = True
                loop.virtual.now += server.before_prompt
            return self.memory(request, deadline)
        self.credentials.runner = slow_read
        real_client = httpx.AsyncClient
        argv = (self.ENROLL if command == 'enroll' else self.COMMANDS[command]) + ['--source', 'notion'] + (['--json'] if as_json else [])
        out, err = io.StringIO(), io.StringIO()
        stdin = SimpleNamespace(buffer=io.BytesIO(b'{"id": "page"}'))
        with patch.object(common, 'clock', loop.time), patch.object(cli.asyncio, 'run', runner), \
                patch.object(cli, 'Profiles', lambda: self.profiles), patch.object(cli, 'Credentials', lambda: self.credentials), \
                patch.object(client, 'Callback', Recording), patch.object(auth.webbrowser, 'open', opened), \
                patch.object(client.httpx, 'AsyncClient', lambda **kw: real_client(transport=httpx.MockTransport(server), **kw)), \
                patch.object(cli.sys, 'stdin', stdin), patch.object(cli, 'Deadline', RecordingDeadline), redirect_stdout(out), redirect_stderr(err):
            code = cli.main(argv)
        return SimpleNamespace(code=code, out=out.getvalue(), err=err.getvalue(), prompts=prompts,
                               ended=ended[0], callbacks=callbacks, saved=saved, extensions=extensions)

    def assert_lock_free(self, command):
        with self.profiles.locked(FRESH if command == 'login' else 'test_person', create=True):
            pass

    def test_t21a_consent_at_9m59s_is_accepted_and_command_continues(self):
        for command in self.COMMANDS:
            for before in (180, 410):  # 410 s: prompt just before the 420 s working deadline
                with self.subTest(command=command, before_prompt=before):
                    server = FakeNotion(before_prompt=before)
                    result = self.run_cli(command, server, [(599, 'consent')])
                    self.assertEqual(result.code, 0, result.out)
                    self.assertEqual(result.prompts, [before])
                    self.assertGreaterEqual(result.ended, before + 599)
                    self.assertNotIn('TIMEOUT', result.out + result.err)
                    self.assertIn('within ten minutes', result.err)
                    self.assertEqual(server.dispatched(), ['notion-fetch'] + (['notion-update-page'] if command == 'call' else []))

    def test_t21b_t22_t24_no_consent_times_out_at_ten_minutes(self):
        for command in self.COMMANDS:
            for as_json in (False, True):
                with self.subTest(command=command, json=as_json):
                    server = FakeNotion(before_prompt=180)
                    result = self.run_cli(command, server, as_json=as_json)
                    # T21b: ends exactly 10 minutes after the prompt, at simulated 13:00.
                    self.assertEqual(result.prompts, [180])
                    self.assertEqual(result.ended - result.prompts[0], 600)
                    # T22: exit 1, LOGIN_TIMEOUT with S verbatim once, no other login limit named.
                    self.assertEqual(result.code, 1)
                    if as_json:
                        value = json.loads(result.out)
                        self.assertEqual(value['status'], 'error')
                        self.assertEqual(value['error'], {'code': 'LOGIN_TIMEOUT', 'message': S + ' No content operation was performed.'})
                    else:
                        self.assertIn('LOGIN_TIMEOUT: ' + S + ' No content operation was performed.\n', result.out)
                    self.assertEqual((result.out + result.err).count(S), 1)
                    for other in ('five', '5 minutes', '15 minutes', '20 minutes', 'expired'):
                        self.assertNotIn(other, result.out + result.err)
                    # T24: nothing dispatched, no credential submitted or saved, one prompt, listener closed, lock free.
                    self.assertEqual(server.dispatched(), [])
                    self.assertNotIn(('POST', '/token'), server.log)
                    self.assertNotIn('write', self.memory.calls)
                    listeners = [callback for callback in result.callbacks if callback.uri]
                    self.assertEqual(len(listeners), 1)
                    self.assertIsNone(listeners[0].server)
                    self.assertEqual(self.profiles.read('test_person'), result.saved)
                    self.assertIsNone(self.profiles.read(FRESH))
                    self.assert_lock_free(command)

    def test_t21b_late_prompt_is_not_cut_by_deadline_or_read_timeout(self):
        for command in ('login', 'call'):
            with self.subTest(command=command):
                server = FakeNotion(before_prompt=410)
                result = self.run_cli(command, server, as_json=True)
                self.assertEqual(json.loads(result.out)['error']['code'], 'LOGIN_TIMEOUT')
                self.assertEqual(result.ended - result.prompts[0], 600)
                self.assertEqual(server.dispatched(), [])

    def test_t21c_callback_traffic_does_not_reset_or_extend_window(self):
        for command in ('login', 'call'):
            with self.subTest(command=command):
                server = FakeNotion()
                result = self.run_cli(command, server, [(100, 'bad-state'), (200, 'bad-host'), (300, 'malformed'), (400, 'bad-state')])
                self.assertEqual(result.code, 1)
                self.assertIn('LOGIN_TIMEOUT: ' + S, result.out)
                self.assertEqual(result.prompts, [180])
                self.assertEqual(result.ended - result.prompts[0], 600)
                self.assertEqual(server.dispatched(), [])

    def test_two_consents_in_one_command_share_one_window(self):
        # Legacy-profile verification consent, then enrollment consent for another workspace.
        # Earlier work: 180 s before the first prompt. Times are seconds of simulated command time.
        cases = [
            # (first consent after its prompt, second consent after its prompt, outcome, end time)
            (120, 100, 'ok', 400),
            (300, None, 'LOGIN_TIMEOUT', 780),
            (599, None, 'LOGIN_TIMEOUT', 780),
        ]
        for first, second, outcome, end in cases:
            with self.subTest(first=first, second=second):
                server = FakeNotion(identity=[IDENTITY, WORK])
                result = self.run_cli('enroll', server, as_json=True,
                                      per_prompt=[[(first, 'consent')], [(second, 'consent')] if second else []])
                value = json.loads(result.out)
                self.assertEqual(result.prompts, [180, 180 + first])
                # Exact prompt wording: the second prompt shares the first prompt's window.
                prompts = [line for line in result.err.splitlines() if line.startswith('Authorize Notion')]
                self.assertEqual(prompts, [
                    'Authorize Notion for profile test_person, workspace default within ten minutes:',
                    "Authorize Notion for profile test_person, workspace work within what is left of the ten minutes since this attempt's first prompt:"])
                self.assertEqual(result.ended, end)
                # The command deadline is extended once, by the one window, at the first prompt.
                self.assertEqual(result.extensions, [600])
                # Identity checks only; after a timeout the second connection dispatches nothing.
                self.assertEqual(server.dispatched(), ['notion-fetch'] * (2 if outcome == 'ok' else 1))
                saved = self.profiles.read('test_person')
                if outcome == 'ok':
                    self.assertEqual(result.code, 0)
                    self.assertEqual(value['identity'], WORK)
                    self.assertEqual(set(saved['workspaces']), {'default', 'work'})
                else:
                    self.assertEqual(result.code, 1)
                    self.assertEqual(value['error'], {'code': 'LOGIN_TIMEOUT', 'message': S + ' No content operation was performed.'})
                    self.assertEqual((result.out + result.err).count(S), 1)
                    # The completed first consent upgraded the default connection; no workspace was added.
                    self.assertEqual(set(saved['workspaces']), {'default'})
                    self.assertEqual(server.log.count(('POST', '/token')), 1)
                self.assertTrue(all(callback.server is None for callback in result.callbacks))
                self.assert_lock_free('enroll')

    def test_t23_other_endings_keep_their_outcome(self):
        cases = [('interrupt', FakeNotion(), 'CANCELLED'), ('decline', FakeNotion(), 'CONSENT_DENIED'),
                 ('consent', FakeNotion(token_error=True), 'CONNECTION_ERROR'),
                 ('consent', FakeNotion(identity={**IDENTITY, 'email': 'other@example.com'}), 'ACCOUNT_MISMATCH')]
        for command in ('login', 'call'):
            for kind, server, code in cases:
                with self.subTest(command=command, ending=code):
                    server.log.clear(); server.delayed = False
                    result = self.run_cli(command, server, [(60, kind)], as_json=True)
                    self.assertEqual(result.code, 1)
                    self.assertEqual(json.loads(result.out)['error']['code'], code)
                    self.assertNotIn(S, result.out + result.err)
                    self.assertLess(result.ended - result.prompts[0], 600)
                    self.assertNotIn('notion-update-page', server.dispatched())
                    self.assert_lock_free(command)


if __name__ == '__main__':
    unittest.main()
