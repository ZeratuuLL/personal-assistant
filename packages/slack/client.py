"""Repository-owned Slack OAuth and MCP client, shared by every agent."""
import argparse
import asyncio
from contextlib import asynccontextmanager
import json
import logging
import os
from pathlib import Path
import re
import secrets
import sys
import tempfile
import time
from urllib.parse import parse_qs, urlsplit
import webbrowser

import httpx
from filelock import FileLock, Timeout
from mcp import ClientSession
from mcp.client.auth import OAuthClientProvider
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.auth import OAuthClientInformationFull, OAuthClientMetadata, OAuthToken

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / '.data' / 'slack'
DEPENDENCY = json.loads(Path(__file__).with_name('dependency.json').read_text())
ENDPOINT = DEPENDENCY['url']
SCOPES = DEPENDENCY['scopes']
DEFAULT_CALLBACK = 'http://127.0.0.1:3119/callback/slack'


class SlackError(Exception):
    pass


def private_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.parent.is_symlink() or path.is_symlink():
        raise SlackError('Slack private files must not be symlinks.')
    os.chmod(path.parent, 0o700)
    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix='.pending-')
    try:
        with os.fdopen(descriptor, 'w') as stream:
            os.fchmod(stream.fileno(), 0o600)
            json.dump(data, stream, indent=2)
            stream.write('\n')
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def validate_config(config):
    if not isinstance(config, dict) or not isinstance(config.get('client_id'), str) or not re.fullmatch(r'[0-9]+\.[0-9]+', config['client_id']):
        raise SlackError('A Slack client ID is required, not a client secret or token.')
    callback = urlsplit(config.get('redirect_uri', ''))
    if (callback.scheme != 'http' or callback.hostname != '127.0.0.1'
            or not callback.port or not callback.path.startswith('/callback/')
            or callback.query or callback.fragment or callback.username or callback.password):
        raise SlackError('Use a fixed loopback callback: http://127.0.0.1:PORT/callback/NAME.')
    return config


def load_config(directory=DATA):
    path = directory / 'config.json'
    if not path.exists():
        raise SlackError('Slack setup is incomplete. Guide the user to create or choose an approved Slack app, then run ./bin/slack configure --client-id ID. See skills/slack/references/setup.md.')
    return validate_config(json.loads(path.read_text()))


class Store:
    def __init__(self, directory, config, force_login=False):
        self.directory, self.config, self.force_login = directory, config, force_login
        self.expires_at = None

    async def get_tokens(self):
        path = self.directory / 'tokens.json'
        if self.force_login or not path.exists():
            return None
        saved = json.loads(path.read_text())
        if saved.get('client_id') != self.config['client_id']:
            raise SlackError('Saved Slack credentials belong to another app; preserve them and resolve the intended connection.')
        self.expires_at = saved.get('expires_at')
        return OAuthToken.model_validate(saved['token'])

    async def set_tokens(self, tokens):
        self.expires_at = time.time() + tokens.expires_in if tokens.expires_in is not None else None
        private_write(self.directory / 'tokens.json', {
            'client_id': self.config['client_id'], 'expires_at': self.expires_at,
            'token': tokens.model_dump(mode='json', exclude_none=True),
        })

    async def get_client_info(self):
        return OAuthClientInformationFull(
            client_id=self.config['client_id'], token_endpoint_auth_method='none',
            redirect_uris=[self.config['redirect_uri']], grant_types=['authorization_code', 'refresh_token'],
            response_types=['code'], scope=' '.join(SCOPES),
        )

    async def set_client_info(self, info):
        raise SlackError('Use the registered Slack app; dynamic client registration is not supported by this harness.')


class OAuth(OAuthClientProvider):
    allow_reauthorization = True

    async def _refresh_token(self):
        # Discovery metadata is transient; refresh must also work in a new process.
        request = await super()._refresh_token()
        request.url = httpx.URL('https://slack.com/api/oauth.v2.user.access')
        return request

    async def async_auth_flow(self, request):
        if self.allow_reauthorization:
            flow = super().async_auth_flow(request)
            try:
                outgoing = await flow.__anext__()
                while True:
                    response = yield outgoing
                    try:
                        outgoing = await flow.asend(response)
                    except StopAsyncIteration:
                        return
            finally:
                await flow.aclose()
        if not self.context.is_token_valid():
            raise SlackError('Slack authorization expired. Run ./bin/slack ensure before retrying the task.')
        self._add_auth_header(request)
        response = yield request
        if response.status_code in (401, 403):
            raise SlackError('Slack rejected access. Check authorization and scopes with ./bin/slack ensure; the operation was not replayed.')

    async def _initialize(self):
        await super()._initialize()
        # The SDK loads tokens but does not restore an expiry across processes.
        self.context.token_expiry_time = self.context.storage.expires_at

    async def _perform_authorization_code_grant(self):
        # Slack advertises tools beyond this feature. Never broaden to all server scopes.
        self.context.client_metadata.scope = ' '.join(SCOPES)
        return await super()._perform_authorization_code_grant()


def callback_result(target, expected_path, expected_state):
    parsed = urlsplit(target)
    query = parse_qs(parsed.query)
    states = query.get('state', [])
    if parsed.path != expected_path or len(states) != 1 or not expected_state or not secrets.compare_digest(states[0], expected_state):
        return None
    if 'error' in query:
        raise SlackError('Slack declined authorization. Resolve the app scopes, workspace approval, or consent error before retrying.')
    code = query.get('code')
    return (code[0], expected_state) if code and len(code) == 1 and code[0] else None


class Callback:
    def __init__(self, config, interactive):
        self.config, self.interactive = config, interactive
        self.server = None
        self.future = None
        self.state = None
        self.started = False

    async def redirect(self, url):
        if not self.interactive or self.started:
            raise SlackError('Slack sign-in is required. Run ./bin/slack login, complete consent, then resume the task. No operation has been replayed by the harness.')
        self.started = True
        self.state = parse_qs(urlsplit(url).query)['state'][0]
        callback = urlsplit(self.config['redirect_uri'])
        self.future = asyncio.get_running_loop().create_future()
        self.server = await asyncio.start_server(self.handle, '127.0.0.1', callback.port)
        print('Register this exact Redirect URL in the Slack app and save it:\n' + self.config['redirect_uri'], file=sys.stderr)
        print('\nOpen this Slack sign-in link (not the callback address):\n' + url, file=sys.stderr, flush=True)
        await asyncio.to_thread(webbrowser.open, url)

    async def handle(self, reader, writer):
        status, text = '400 Bad Request', 'Open the Slack sign-in link printed in the terminal; this is only its callback receiver.'
        try:
            header = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 5)
            method, target, _ = header.split(b'\r\n', 1)[0].decode('ascii').split(' ', 2)
            if method == 'GET':
                value = callback_result(target, urlsplit(self.config['redirect_uri']).path, self.state)
                if value and not self.future.done():
                    self.future.set_result(value)
                    status, text = '200 OK', 'Authorization received. Return to the assistant while it verifies Slack access.'
        except SlackError as error:
            if self.future and not self.future.done():
                self.future.set_exception(error)
            text = 'Slack declined authorization. Return to the assistant.'
        except (ValueError, UnicodeError, asyncio.TimeoutError, asyncio.LimitOverrunError, asyncio.IncompleteReadError):
            pass
        finally:
            body = text.encode()
            writer.write(f'HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n'.encode() + body)
            await writer.drain()
            writer.close()
            await writer.wait_closed()

    async def receive(self):
        try:
            return await asyncio.wait_for(self.future, 300)
        except asyncio.TimeoutError as error:
            raise SlackError('Slack sign-in expired. Run login again for a fresh link; the registered callback stays the same.') from error
        finally:
            await self.close()

    async def close(self):
        if self.server:
            self.server.close()
            await self.server.wait_closed()


@asynccontextmanager
async def session(interactive=False, force_login=False, directory=DATA):
    config = load_config(directory)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock = FileLock(directory / 'connection.lock', timeout=0)
    try:
        lock.acquire()
    except Timeout as error:
        raise SlackError('Another agent is using this Slack connection. Retry after that operation finishes.') from error
    callback = Callback(config, interactive)
    try:
        store = Store(directory, config, force_login)
        auth = OAuth(
            server_url=ENDPOINT, storage=store,
            client_metadata=OAuthClientMetadata(
                client_name='Personal Assistant', redirect_uris=[config['redirect_uri']],
                grant_types=['authorization_code', 'refresh_token'], response_types=['code'],
                token_endpoint_auth_method='none', scope=' '.join(SCOPES)),
            redirect_handler=callback.redirect, callback_handler=callback.receive,
        )
        async with httpx.AsyncClient(auth=auth, timeout=60) as http:
            async with streamable_http_client(ENDPOINT, http_client=http) as (read, write, _):
                async with ClientSession(read, write) as connected:
                    await connected.initialize()
                    # SDK auth retries include 403 responses. Never replay content operations.
                    auth.allow_reauthorization = False
                    yield connected
    finally:
        await callback.close()
        lock.release()


async def list_tools(interactive=False, force_login=False):
    async with session(interactive, force_login) as connected:
        tools, cursor = [], None
        while True:
            page = await connected.list_tools(cursor=cursor)
            tools.extend(page.tools)
            cursor = page.nextCursor
            if not cursor:
                return tools


async def call_tool(name, arguments):
    # Establish/refresh auth before a write; no automatic interactive login here.
    async with session() as connected:
        return await connected.call_tool(name, arguments)


def safe_error(error):
    if isinstance(error, BaseExceptionGroup):
        return '; '.join(dict.fromkeys(safe_error(child) for child in error.exceptions))
    if isinstance(error, SlackError):
        return str(error)
    if isinstance(error, httpx.HTTPStatusError):
        return f'Slack HTTP {error.response.status_code}. Check app approval, scopes, and network access. Any uncertain write must be reconciled before retrying.'
    return f'Slack connection failed ({type(error).__name__}). Check the consent page, callback registration, network access, and app approval. No tokens or raw exceptions are printed; do not blindly retry writes.'


async def serve():
    from mcp.server.lowlevel import Server
    from mcp.server.stdio import stdio_server
    from mcp.types import CallToolResult, TextContent
    server = Server('personal-assistant-slack')

    @server.list_tools()
    async def tools():
        try:
            return await list_tools()
        except Exception as error:
            raise SlackError(safe_error(error)) from None

    @server.call_tool()
    async def call(name, arguments):
        try:
            return await call_tool(name, arguments)
        except Exception as error:
            return CallToolResult(isError=True, content=[TextContent(type='text', text=safe_error(error))])

    async with stdio_server() as (read, write):
        await server.run(read, write, server.create_initialization_options())


def configure(client_id, redirect_uri):
    config = validate_config({'client_id': client_id, 'redirect_uri': redirect_uri})
    if (DATA / 'config.json').exists() and load_config() != config:
        raise SlackError('Different Slack settings already exist in this checkout. Preserve them and resolve the intended app before replacing them.')
    private_write(DATA / 'config.json', config)
    print('Slack app settings saved in .data/slack/config.json. Register Redirect URL: ' + redirect_uri)


def main():
    logging.disable(logging.CRITICAL)  # SDK/HTTP debug logs can include OAuth parameters.
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['configure', 'status', 'ensure', 'login', 'manifest', 'tools', 'call', 'serve'])
    parser.add_argument('tool', nargs='?')
    parser.add_argument('--client-id')
    parser.add_argument('--redirect-uri', default=DEFAULT_CALLBACK)
    parser.add_argument('--arguments-file', type=Path)
    args = parser.parse_args()
    try:
        if args.action == 'configure':
            configure(args.client_id, args.redirect_uri)
        elif args.action == 'status':
            if not (DATA / 'config.json').exists():
                print(json.dumps({'configured': False, 'saved_credentials': False, 'live_access_verified': False, 'next_step': 'configure'}))
                return 0
            config = load_config()
            print(json.dumps({'configured': True, 'redirect_uri': config['redirect_uri'],
                              'saved_credentials': (DATA / 'tokens.json').exists(), 'live_access_verified': False}))
        elif args.action == 'manifest':
            callback = load_config()['redirect_uri'] if (DATA / 'config.json').exists() else DEFAULT_CALLBACK
            print(json.dumps({'display_information': {'name': 'Personal Assistant'},
                'oauth_config': {'redirect_urls': [callback], 'scopes': {'user': SCOPES}, 'pkce_enabled': True},
                'settings': {'is_mcp_enabled': True}}, indent=2))
        elif args.action == 'serve':
            asyncio.run(serve())
        elif args.action == 'call':
            if not args.tool or not args.arguments_file:
                raise SlackError('Use call TOOL --arguments-file PATH; write exact tool arguments as JSON without shell interpolation.')
            arguments = json.loads(args.arguments_file.read_text())
            if not isinstance(arguments, dict):
                raise SlackError('Tool arguments must be a JSON object.')
            value = asyncio.run(call_tool(args.tool, arguments))
            print(value.model_dump_json(exclude_none=True))
            return 1 if value.isError else 0
        else:
            tools = asyncio.run(list_tools(interactive=True, force_login=args.action == 'login'))
            if args.action == 'tools':
                print(json.dumps([tool.model_dump(mode='json', exclude_none=True) for tool in tools]))
            else:
                print(f'Slack MCP access verified; {len(tools)} tools available. Credentials belong to this checkout, not an agent framework.')
        return 0
    except KeyboardInterrupt:
        print('Slack sign-in cancelled; saved files were preserved.', file=sys.stderr)
        return 130
    except Exception as error:
        print(safe_error(error), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
