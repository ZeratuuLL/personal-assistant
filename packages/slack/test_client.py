import asyncio
from contextlib import asynccontextmanager, contextmanager, redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import shutil
import socket
import tempfile
import time
from datetime import timedelta
import unittest
import uuid
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit

import httpx
from mcp.types import CallToolResult, ErrorData, TextContent
from filelock import FileLock
from mcp.shared.auth import OAuthClientMetadata, OAuthToken
import client
from packages.device_state import files
from packages.device_state.files import private_directory
from packages.slack import storage

CONFIG = {'client_id': '123.456', 'redirect_uri': client.DEFAULT_CALLBACK}


def provider(directory, redirect=None, callback=None):
    return client.OAuth(
        server_url=client.ENDPOINT, storage=client.Store(directory, CONFIG),
        client_metadata=OAuthClientMetadata(redirect_uris=[CONFIG['redirect_uri']],
            token_endpoint_auth_method='none', scope=' '.join(client.SCOPES)),
        redirect_handler=redirect or AsyncMock(), callback_handler=callback or AsyncMock())


class PersistenceTests(unittest.IsolatedAsyncioTestCase):
    async def test_expiry_and_refresh_survive_new_client(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            await client.Store(directory, CONFIG).set_tokens(OAuthToken(
                access_token='test-access', token_type='Bearer', refresh_token='test-refresh', expires_in=-5))
            auth = provider(directory)
            await auth._initialize()
            self.assertFalse(auth.context.is_token_valid())
            self.assertLess(auth.context.token_expiry_time, time.time())
            request = await auth._refresh_token()
            self.assertEqual(str(request.url), 'https://slack.com/api/oauth.v2.user.access')
            self.assertEqual(parse_qs(request.content.decode())['refresh_token'], ['test-refresh'])
            self.assertEqual((directory / 'tokens.json').stat().st_mode & 0o777, 0o600)
            self.assertEqual(directory.stat().st_mode & 0o777, 0o700)

    async def test_other_app_cannot_reuse_tokens(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            await client.Store(directory, CONFIG).set_tokens(OAuthToken(access_token='test', token_type='Bearer'))
            with self.assertRaises(client.SlackError):
                await client.Store(directory, {**CONFIG, 'client_id': '789.012'}).get_tokens()
            self.assertIsNone(await client.Store(directory, CONFIG, force_login=True).get_tokens())
            self.assertIsNotNone(await client.Store(directory, CONFIG).get_tokens())

    async def test_new_checkout_has_no_implicit_credentials(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(client.SlackError):
                client.load_config(Path(tmp))
            self.assertIsNone(await client.Store(Path(tmp), CONFIG).get_tokens())

    async def test_atomic_failure_preserves_old_credentials(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'tokens.json'
            client.private_write(path, {'old': True})
            with patch('packages.device_state.files.os.replace', side_effect=OSError('failed')):
                with self.assertRaises(OSError):
                    client.private_write(path, {'new': True})
            self.assertEqual(path.read_text().strip(), '{\n  "old": true\n}')
            self.assertEqual(list(Path(tmp).iterdir()), [path])

    async def test_symlink_write_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'tokens.json'
            target = Path(tmp) / 'other'
            target.write_text('preserve')
            path.symlink_to(target)
            with self.assertRaises(client.SlackError):
                client.private_write(path, {'new': True})
            self.assertEqual(target.read_text(), 'preserve')


class CallbackTests(unittest.IsolatedAsyncioTestCase):
    def test_callback_requires_exact_path_and_state(self):
        path = '/callback/slack'
        for target in (path, path + '?code=c', path + '?state=wrong&code=c',
                       '/callback/other?state=s&code=c', path + '?state=s&state=s&code=c'):
            self.assertIsNone(client.callback_result(target, path, 's'))
        self.assertEqual(client.callback_result(path + '?state=s&code=c', path, 's'), ('c', 's'))
        with self.assertRaises(client.SlackError):
            client.callback_result(path + '?state=s&error=access_denied', path, 's')

    async def test_noninteractive_auth_guides_login(self):
        callback = client.Callback(CONFIG, False)
        with self.assertRaises(client.SlackError):
            await callback.redirect('https://slack.com/oauth?state=s')
        self.assertIsNone(callback.server)

    async def test_discovery_consent_block_prevents_browser_and_callback_server(self):
        callback = client.Callback(CONFIG, True, 'Discovery unavailable; choose explicit login.')
        with patch.object(client.webbrowser, 'open') as browser:
            with self.assertRaisesRegex(client.SlackError, 'explicit login'):
                await callback.redirect('https://slack.com/oauth?state=synthetic')
        browser.assert_not_called()
        self.assertIsNone(callback.server)

    def test_config_rejects_missing_id_and_non_loopback(self):
        for config in ({}, {**CONFIG, 'client_id': None}, {**CONFIG, 'redirect_uri': 'https://example.com/callback/slack'}):
            with self.assertRaises(client.SlackError):
                client.validate_config(config)


class OAuthTests(unittest.IsolatedAsyncioTestCase):
    async def test_unavailable_discovery_allows_explicit_login_but_blocks_automatic_consent(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            repo = root / 'repo'
            repo.mkdir()
            (repo / '.git').write_text('gitdir: unavailable\n')
            with patch.object(files.subprocess, 'run', side_effect=FileNotFoundError):
                store = storage.DeviceStore(repo, root / 'device')
            with store.open() as directory:
                client.private_write(directory / 'config.json', CONFIG)
            class StopBeforeNetwork(Exception):
                pass
            for explicit in (False, True):
                with patch.object(storage, 'DeviceStore', return_value=store), \
                     patch.object(client, 'Callback', wraps=client.Callback) as callback, \
                     patch.object(client, 'streamable_http_client', side_effect=StopBeforeNetwork), \
                     redirect_stderr(io.StringIO()):
                    with self.assertRaises(StopBeforeNetwork):
                        async with client.session(interactive=True, force_login=explicit):
                            self.fail('must stop before network')
                    block = callback.call_args.args[2]
                    if explicit:
                        self.assertIsNone(block)
                    else:
                        self.assertIn('Automatic Slack consent is paused', block)

    async def test_discovery_pkce_exact_scopes_and_saved_reuse(self):
        redirects = []
        async def redirect(url):
            redirects.append(url)
        async def callback():
            return 'test-code', parse_qs(urlsplit(redirects[-1]).query)['state'][0]
        def transport(request):
            if 'oauth-protected-resource' in request.url.path:
                return httpx.Response(200, json={'resource': client.ENDPOINT,
                    'authorization_servers': ['https://slack.com'], 'scopes_supported': ['admin:write']})
            if '.well-known' in request.url.path:
                return httpx.Response(200, json={'issuer': 'https://slack.com',
                    'authorization_endpoint': 'https://slack.com/oauth/v2_user/authorize',
                    'token_endpoint': 'https://slack.com/api/oauth.v2.user.access',
                    'response_types_supported': ['code'], 'code_challenge_methods_supported': ['S256'],
                    'token_endpoint_auth_methods_supported': ['none']})
            if request.url.path == '/api/oauth.v2.user.access':
                body = parse_qs(request.content.decode())
                self.assertEqual(body['client_id'], ['123.456'])
                self.assertTrue(body['code_verifier'][0])
                self.assertNotIn('client_secret', body)
                return httpx.Response(200, json={'access_token': 'test-access', 'token_type': 'Bearer', 'expires_in': 3600})
            if request.headers.get('Authorization') == 'Bearer test-access':
                return httpx.Response(200, json={'ok': True})
            return httpx.Response(401, headers={'WWW-Authenticate': 'Bearer resource_metadata="https://mcp.slack.com/.well-known/oauth-protected-resource"'})
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            for _ in range(2):
                auth = provider(directory, redirect, callback)
                async with httpx.AsyncClient(auth=auth, transport=httpx.MockTransport(transport)) as http:
                    self.assertEqual((await http.post(client.ENDPOINT)).status_code, 200)
            self.assertEqual(len(redirects), 1)
            query = parse_qs(urlsplit(redirects[0]).query)
            self.assertEqual(set(query['scope'][0].split()), set(client.SCOPES))
            self.assertEqual(query['redirect_uri'], [CONFIG['redirect_uri']])
            self.assertEqual(query['code_challenge_method'], ['S256'])

    async def test_content_operation_is_not_replayed_after_access_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            await client.Store(directory, CONFIG).set_tokens(OAuthToken(access_token='test', token_type='Bearer'))
            for status in (401, 403):
                requests = []
                def transport(request):
                    requests.append(request)
                    return httpx.Response(status)
                auth = provider(directory)
                await auth._initialize()
                auth.allow_reauthorization = False
                async with httpx.AsyncClient(auth=auth, transport=httpx.MockTransport(transport)) as http:
                    with self.assertRaises(client.SlackError):
                        await http.post(client.ENDPOINT, json={'method': 'tools/call'})
                self.assertEqual(len(requests), 1)

    async def test_busy_connection_stops_before_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            client.private_write(directory / 'config.json', CONFIG)
            with FileLock(directory / 'connection.lock'):
                with self.assertRaises(client.SlackError):
                    async with client.session(directory=directory):
                        self.fail('should not connect')

    def test_error_does_not_expose_raw_token(self):
        self.assertNotIn('secret-token', client.safe_error(ValueError('secret-token')))


class VirtualLoop(asyncio.SelectorEventLoop):
    """Event loop with a controlled clock: idle waits jump the clock instead of sleeping."""
    def __init__(self):
        super().__init__()
        self.now = 0.0
        loop, real = self, self._selector

        class Selector:
            def select(self, timeout=None):
                if timeout is None:
                    return real.select(30)
                events = real.select(min(timeout, 0.05)) if timeout else real.select(0)
                if events or not timeout:
                    return events
                loop.now += timeout
                return []

            def __getattr__(self, name):
                return getattr(real, name)
        self._selector = Selector()

    def time(self):
        return self.now


ROOT = Path(__file__).resolve().parents[2]
PROMPT_DELAY = 180  # earlier work in the same command: 3 simulated minutes
WINDOW = 600
SENTENCE = ('Human login is still needed. This attempt timed out after 10 minutes. '
            'Make sure the person is available to sign in before calling this tool again.')


def oauth_transport(requests, network_failure=False, world=None):
    """A stand-in Slack. ``world``: valid (MCP access tokens), issue (token a consent code buys),
    refresh_issue, identities (access token to (user, team) for auth.test; by default the issued 'test-access' is U1/T1)."""
    world = world if world is not None else {}
    valid = world.get('valid', {'test-access'})

    def handler(request):
        requests.append(request)
        if request.url.path == '/api/auth.test':
            who = world.get('identities', {'test-access': ('U1', 'T1')}).get(request.headers.get('Authorization', '')[7:])
            if who is None:
                return httpx.Response(200, json={'ok': False, 'error': 'invalid_auth'})
            return httpx.Response(200, json={'ok': True, 'user_id': who[0], 'team_id': who[1]})
        if 'oauth-protected-resource' in request.url.path:
            return httpx.Response(200, json={'resource': client.ENDPOINT,
                'authorization_servers': ['https://slack.com'], 'scopes_supported': ['admin:write']})
        if '.well-known' in request.url.path:
            return httpx.Response(200, json={'issuer': 'https://slack.com',
                'authorization_endpoint': 'https://slack.com/oauth/v2_user/authorize',
                'token_endpoint': 'https://slack.com/api/oauth.v2.user.access',
                'response_types_supported': ['code'], 'code_challenge_methods_supported': ['S256'],
                'token_endpoint_auth_methods_supported': ['none']})
        if request.url.path == '/api/oauth.v2.user.access':
            if network_failure:
                raise httpx.ConnectError('synthetic network failure')
            if parse_qs(request.content.decode()).get('grant_type') == ['refresh_token']:
                if 'refresh_issue' not in world:
                    return httpx.Response(400, json={'error': 'invalid_grant'})
                return httpx.Response(200, json={'access_token': world['refresh_issue'], 'token_type': 'Bearer',
                                                 'expires_in': 3600, 'refresh_token': 'next-refresh'})
            return httpx.Response(200, json={'access_token': world.get('issue', 'test-access'), 'token_type': 'Bearer', 'expires_in': 3600})
        if request.headers.get('Authorization', '')[7:] in valid:
            return httpx.Response(200, json={'ok': True})
        return httpx.Response(401, headers={'WWW-Authenticate': 'Bearer resource_metadata="https://mcp.slack.com/.well-known/oauth-protected-resource"'})
    return handler


class ClientHarness(unittest.TestCase):
    """Runs client.main on a controlled-clock loop against a stand-in Slack."""

    def setUp(self):
        base = ROOT / '.dev' / 'ls-tests' / uuid.uuid4().hex
        base.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, base, True)
        repo = base / 'repo'
        repo.mkdir()
        # The scratch folder lives under the ignored .dev folder, which is inside a checkout.
        outside = patch.object(storage, 'outside_checkout', Path)
        outside.start()
        self.addCleanup(outside.stop)
        self.legacy_root, self.device_root = repo, base / 'device'
        self.store = storage.DeviceStore(repo, base / 'device')
        with self.store.open() as directory:
            client.private_write(directory / 'config.json', CONFIG)

    def run_main(self, action, events=None, network_failure=False, args=(), world=None, call_error=None, hang_list=False):
        """Run main(action); `events(loop, prompt_time, state)` runs once the sign-in link is shown."""
        info = {'loop': None, 'opened': [], 'requests': [], 'list_tools': 0, 'prompt_at': None, 'clients': [], 'calls': [], 'call_timeouts': []}
        ready = {}

        def make_loop():
            info['loop'] = VirtualLoop()
            return info['loop']

        def run(coro):
            with asyncio.Runner(loop_factory=make_loop) as runner:
                return runner.run(coro)

        def browser_open(url):
            info['opened'].append(url)
            info['prompt_at'] = info['loop'].now
            info['loop'].call_soon_threadsafe(ready['event'].set)

        class FakeSession:
            def __init__(self, read, write):
                pass
            async def __aenter__(self):
                return self
            async def __aexit__(self, *exc):
                return False
            async def initialize(self):
                pass
            async def list_tools(self, cursor=None):
                info['list_tools'] += 1
                if hang_list:
                    await asyncio.Event().wait()
                return type('Page', (), {'tools': [], 'nextCursor': None})()
            async def call_tool(self, name, arguments, read_timeout_seconds=None):
                info['calls'].append((name, arguments))
                info['call_timeouts'].append(read_timeout_seconds)
                if call_error is not None:
                    raise call_error
                return CallToolResult(content=[TextContent(type='text', text='ok')])

        @asynccontextmanager
        async def fake_stream(url, http_client):
            ready['event'] = asyncio.Event()
            await asyncio.sleep(PROMPT_DELAY)

            async def drive():
                await ready['event'].wait()
                state = parse_qs(urlsplit(info['opened'][-1]).query)['state'][0]
                await events(info['loop'], info['prompt_at'], state)
            task = asyncio.ensure_future(drive()) if events is not None else None
            try:
                await http_client.post(client.ENDPOINT)
                yield None, None, None
            finally:
                if task:
                    task.cancel()

        real_client = httpx.AsyncClient

        def make_http(**kwargs):
            info['clients'].append(kwargs)
            return real_client(transport=httpx.MockTransport(oauth_transport(info['requests'], network_failure, world)), **kwargs)

        output, error = io.StringIO(), io.StringIO()
        with patch.object(storage, 'DeviceStore', return_value=self.store), \
             patch.object(client.sys, 'argv', ['slack', action, *args]), \
             patch.object(client.asyncio, 'run', run), \
             patch.object(client.webbrowser, 'open', browser_open), \
             patch.object(client, 'streamable_http_client', fake_stream), \
             patch.object(client, 'ClientSession', FakeSession), \
             patch.object(client.httpx, 'AsyncClient', make_http), \
             redirect_stdout(output), redirect_stderr(error):
            code = client.main()
        info.update(code=code, out=output.getvalue(), err=error.getvalue(), end=info['loop'].now)
        return info

    @staticmethod
    async def callback(state, query=None, path='/callback/slack'):
        query = query if query is not None else f'state={state}&code=synthetic-code'
        reader, writer = await asyncio.open_connection('127.0.0.1', 3119)
        try:
            writer.write(f'GET {path}?{query} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'.encode())
            await writer.drain()
            return (await reader.readline()).decode()
        finally:
            writer.close()

    def assert_timeout_outcome(self, info):
        self.assertEqual(info['code'], 1)
        self.assertTrue(info['err'].endswith('LOGIN_TIMEOUT: ' + SENTENCE + '\n'), info['err'])
        self.assertEqual(info['err'].count(SENTENCE), 1)
        self.assertEqual(info['err'].count('LOGIN_TIMEOUT'), 1)
        self.assertEqual(info['out'], '')
        for limit in ('5 minutes', 'five minutes', '15 minutes', '20 minutes', 'expired'):
            self.assertNotIn(limit, info['err'])

    def saved(self):
        """The bytes of the two saved-connection files (None when absent)."""
        with self.store.open() as directory:
            return tuple((directory / name).read_bytes() if (directory / name).exists() else None
                         for name in ('tokens.json', 'identity.json'))

    def seed(self, access='saved-access', identity=('U1', 'T1'), refresh=None, expires_at=None):
        with self.store.open() as directory:
            token = {'access_token': access, 'token_type': 'Bearer', **({'refresh_token': refresh} if refresh else {})}
            client.private_write(directory / 'tokens.json', {'client_id': CONFIG['client_id'], 'expires_at': expires_at, 'token': token})
            if identity:
                client.private_write(directory / 'identity.json', {'client_id': CONFIG['client_id'], 'user_id': identity[0], 'team_id': identity[1]})

    def assert_port_free(self):
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind(('127.0.0.1', 3119))



class LoginWindowTests(ClientHarness):
    """A1 LW-6: T21 to T24 through client.main with a controlled clock."""

    def test_t21a_login_accepted_at_9_59_for_login_ensure_and_tools(self):
        for action in ('login', 'ensure', 'tools'):
            seen = {}
            async def events(loop, prompt, state):
                await asyncio.sleep(WINDOW - 1)
                seen['at'] = loop.now - prompt
                await self.callback(state)
            info = self.run_main(action, events)
            self.assertEqual(seen['at'], WINDOW - 1, action)
            self.assertEqual(info['code'], 0, (action, info['err']))
            self.assertNotIn('LOGIN_TIMEOUT', info['err'] + info['out'])
            self.assertEqual(info['list_tools'], 1)
            with self.store.open() as directory:
                self.assertTrue((directory / 'tokens.json').exists())
                os.remove(directory / 'tokens.json')

    def test_t21b_t22_t24_timeout_at_exactly_10_minutes(self):
        for action in ('login', 'ensure', 'tools'):
            probe = {}
            async def events(loop, prompt, state):
                await asyncio.sleep(WINDOW - 1)
                probe['pending'] = loop.now - prompt
                with socket.socket() as busy:  # listener still open before the end
                    probe['listening'] = busy.connect_ex(('127.0.0.1', 3119)) == 0
                await asyncio.sleep(10)
            info = self.run_main(action, events)
            self.assertEqual(probe['pending'], WINDOW - 1)
            self.assertTrue(probe['listening'])
            self.assertEqual(info['prompt_at'], PROMPT_DELAY)
            self.assertEqual(info['end'] - info['prompt_at'], WINDOW, action)
            self.assert_timeout_outcome(info)
            # T24: nothing further, everything closed.
            self.assertEqual(len(info['opened']), 1)
            self.assertEqual(info['list_tools'], 0)
            self.assertFalse([r for r in info['requests'] if r.url.path == '/api/oauth.v2.user.access'])
            self.assertFalse([r for r in info['requests'] if r.headers.get('Authorization')])
            with self.store.open() as directory:
                self.assertFalse((directory / 'tokens.json').exists())
            self.assert_port_free()
            self.assertEqual(info['clients'][0]['timeout'], 60)  # the HTTP limit stays in effect

    def test_t21c_polling_and_page_changes_do_not_move_the_window(self):
        results = []
        async def events(loop, prompt, state):
            await asyncio.sleep(60)
            results.append(await self.callback(state, 'state=wrong&code=c'))      # not this sign-in
            await asyncio.sleep(120)
            results.append(await self.callback(state, 'code=missing-state'))      # an error page
            await asyncio.sleep(60)
            results.append(await self.callback(state, path='/favicon.ico'))       # unrelated page
            await asyncio.sleep(300)
            results.append(await self.callback(state, 'state=wrong&code=again'))  # repeated, late
            await asyncio.sleep(1000)
        info = self.run_main('login', events)
        self.assertEqual(len(results), 4)
        self.assertTrue(all('400' in status for status in results), results)
        self.assertEqual(info['end'] - info['prompt_at'], WINDOW)
        self.assert_timeout_outcome(info)

    def test_t23a_interrupt_inside_window_is_not_a_timeout(self):
        async def events(loop, prompt, state):
            def interrupt():
                raise KeyboardInterrupt
            loop.call_later(120, interrupt)
            await asyncio.sleep(1000)
        info = self.run_main('login', events)
        self.assertEqual(info['code'], 130)
        self.assertIn('Slack sign-in cancelled', info['err'])
        self.assertNotIn('LOGIN_TIMEOUT', info['err'])

    def test_t23b_declined_consent_keeps_its_message(self):
        async def events(loop, prompt, state):
            await asyncio.sleep(120)
            await self.callback(state, f'state={state}&error=access_denied')
        info = self.run_main('login', events)
        self.assertEqual(info['code'], 1)
        self.assertIn('Slack declined authorization', info['err'])
        self.assertNotIn('LOGIN_TIMEOUT', info['err'])
        self.assertNotIn(SENTENCE, info['err'])

    def test_t23c_network_failure_keeps_its_message(self):
        async def events(loop, prompt, state):
            await asyncio.sleep(120)
            await self.callback(state)
        info = self.run_main('login', events, network_failure=True)
        self.assertEqual(info['code'], 1)
        self.assertIn('Slack connection failed', info['err'])
        self.assertNotIn('LOGIN_TIMEOUT', info['err'])
        self.assertNotIn(SENTENCE, info['err'])


class RecoveryTests(ClientHarness):
    """Node 6e: identity-preserving recovery, verification before content, and the no-login check."""
    ARGS = ['slack_send_message', '--arguments-file', '-']

    def task(self, *flags, events=None, **kwargs):
        with patch.object(client, 'read_arguments', return_value={'channel_id': 'C1', 'message': 'synthetic'}):
            return self.run_main('call', events, args=[*self.ARGS, *flags], **kwargs)

    @staticmethod
    def consent(delay=120):
        async def events(loop, prompt, state):
            await asyncio.sleep(delay)
            await ClientHarness.callback(state)
        return events

    def content_requests(self, info, token):
        return [r for r in info['requests'] if r.url.path != '/api/auth.test' and r.headers.get('Authorization') == f'Bearer {token}']

    def assert_nothing_dispatched(self, info, before):
        self.assertEqual(info['calls'], [])
        self.assertEqual(self.saved(), before)
        self.assertNotIn('LOGIN_TIMEOUT', info['err'])

    def test_recovery_with_matching_user_and_workspace_promotes_and_dispatches_once(self):
        self.seed()
        _, identity = before = self.saved()
        info = self.task('--recover', events=self.consent(),
                         world={'valid': {'new-access'}, 'issue': 'new-access', 'identities': {'new-access': ('U1', 'T1')}})
        self.assertEqual(info['code'], 0, info['err'])
        self.assertEqual(len(info['calls']), 1)
        self.assertEqual(len(info['opened']), 1)
        tokens, after_identity = self.saved()
        self.assertIn(b'new-access', tokens)
        self.assertEqual(after_identity, identity)
        self.assertTrue(self.content_requests(info, 'new-access'))

    def test_mismatch_or_failed_read_keeps_both_files_and_sends_no_content_request(self):
        for who, text in ((('U2', 'T1'), 'different user or workspace'), (('U1', 'T9'), 'different user or workspace'), (None, 'could not confirm')):
            with self.subTest(who=who):
                self.seed()
                before = self.saved()
                identities = {'new-access': who} if who else {}
                info = self.task('--recover', events=self.consent(),
                                 world={'valid': {'new-access'}, 'issue': 'new-access', 'identities': identities})
                self.assertEqual(info['code'], 1)
                self.assertIn(text, info['err'])
                self.assert_nothing_dispatched(info, before)
                self.assertEqual(self.content_requests(info, 'new-access'), [])
                self.assert_port_free()

    def test_saved_usable_token_of_another_user_is_refused_before_content(self):
        for flags in ((), ('--recover',)):
            with self.subTest(flags=flags):
                self.seed()
                before = self.saved()
                info = self.task(*flags, world={'valid': {'saved-access'}, 'identities': {'saved-access': ('U2', 'T1')}})
                self.assertEqual(info['code'], 1)
                self.assertIn('different user or workspace', info['err'])
                self.assert_nothing_dispatched(info, before)
                self.assertEqual(info['opened'], [])

    def test_saved_usable_token_of_the_bound_user_runs_and_rewrites_nothing(self):
        self.seed()
        before = self.saved()
        info = self.task(world={'valid': {'saved-access'}, 'identities': {'saved-access': ('U1', 'T1')}})
        self.assertEqual(info['code'], 0, info['err'])
        self.assertEqual(len(info['calls']), 1)
        self.assertEqual(self.saved(), before)

    def test_recovery_without_a_bound_identity_is_refused_without_consent(self):
        self.seed(identity=None)
        before = self.saved()
        info = self.task('--recover', world={'valid': set(), 'identities': {}})
        self.assertEqual(info['code'], 1)
        self.assertIn('Slack sign-in is required', info['err'])
        self.assert_nothing_dispatched(info, before)
        self.assertEqual(info['opened'], [])
        self.assert_port_free()

    def test_task_without_recover_never_opens_consent(self):
        self.seed()
        before = self.saved()
        info = self.task(world={'valid': set(), 'identities': {}})
        self.assertEqual(info['code'], 1)
        self.assertIn('Slack sign-in is required', info['err'])
        self.assert_nothing_dispatched(info, before)
        self.assertEqual(info['opened'], [])

    def test_recovery_follows_the_migration_pause(self):
        self.seed()
        before = self.saved()
        with patch.object(client, 'connection_directory', self.paused_directory):
            info = self.task('--recover', world={'valid': set(), 'identities': {}})
        self.assertEqual(info['code'], 1)
        self.assertIn('Automatic Slack consent is paused', info['err'])
        self.assert_nothing_dispatched(info, before)
        self.assertEqual(info['opened'], [])

    def paused_directory(self, directory=client.DATA, *, info=None):
        @contextmanager
        def opened():
            with self.store.open() as selected:
                if info is not None:
                    info['legacy_discovery'] = {'status': 'incomplete'}
                yield selected
        return opened()

    def test_recovery_timeout_is_login_timeout_once_and_changes_nothing(self):
        self.seed()
        before = self.saved()
        async def idle(loop, prompt, state):
            await asyncio.sleep(2000)
        info = self.task('--recover', events=idle, world={'valid': set(), 'identities': {}})
        self.assertEqual(info['end'] - info['prompt_at'], WINDOW)
        self.assertEqual(info['code'], 1)
        self.assertEqual(info['err'].count(SENTENCE), 1)
        self.assertEqual(info['calls'], [])
        self.assertEqual(self.saved(), before)
        self.assert_port_free()

    def test_nothing_is_replayed_after_content_started(self):
        self.seed()
        before = self.saved()
        failure = httpx.HTTPStatusError('x', request=httpx.Request('POST', client.ENDPOINT),
                                        response=httpx.Response(401, request=httpx.Request('POST', client.ENDPOINT)))
        info = self.task('--recover', call_error=failure,
                         world={'valid': {'saved-access'}, 'identities': {'saved-access': ('U1', 'T1')}})
        self.assertEqual(info['code'], 1)
        self.assertEqual(len(info['calls']), 1)
        self.assertEqual(info['opened'], [])
        self.assertEqual(self.saved(), before)
        self.assertEqual([r for r in info['requests'] if r.url.path == '/api/oauth.v2.user.access'], [])

    def test_a_tool_call_gets_five_minutes_and_a_timed_out_write_is_uncertain_and_not_replayed(self):
        self.seed()
        before = self.saved()
        timeout = client.McpError(ErrorData(code=408, message='Timed out while waiting for response'))
        info = self.task('--recover', call_error=timeout,
                         world={'valid': {'saved-access'}, 'identities': {'saved-access': ('U1', 'T1')}})
        self.assertEqual(info['call_timeouts'], [timedelta(seconds=300)])
        self.assertEqual(len(info['calls']), 1)  # not repeated
        self.assertEqual(info['code'], 1)
        self.assertIn('outcome is unknown', info['err'])
        self.assertIn('Nothing was replayed', info['err'])
        self.assertEqual(info['opened'], [])
        self.assertEqual(self.saved(), before)

    def test_a_tool_listing_that_never_finishes_ends_after_five_minutes(self):
        self.seed()
        world = {'valid': {'saved-access'}}
        info = self.run_main('tools', args=['--no-login'], world=world, hang_list=True)
        value = json.loads(info['out'])
        self.assertEqual(value['connection'], 'could_not_check')
        self.assertIn('did not answer the tool listing within 5 minutes', value['reason'])
        self.assertEqual(info['end'], PROMPT_DELAY + 300)
        info = self.run_main('tools', world=world, hang_list=True)
        self.assertEqual(info['code'], 1)
        self.assertIn('within 5 minutes', info['err'])

    def test_silent_refresh_is_verified_before_it_is_written(self):
        for who, ok in ((('U1', 'T1'), True), (('U2', 'T1'), False)):
            with self.subTest(who=who):
                self.seed(refresh='r1', expires_at=time.time() - 100)
                before = self.saved()
                info = self.task(world={'valid': {'fresh-access'}, 'refresh_issue': 'fresh-access',
                                        'identities': {'fresh-access': who}})
                if ok:
                    self.assertEqual(info['code'], 0, info['err'])
                    self.assertIn(b'fresh-access', self.saved()[0])
                    self.assertEqual(self.saved()[1], before[1])
                else:
                    self.assertEqual(info['code'], 1)
                    self.assertIn('different user or workspace', info['err'])
                    self.assert_nothing_dispatched(info, before)
                self.assertEqual(info['opened'], [])

    def test_lazy_binding_happens_once_on_a_task_session_and_is_never_rewritten(self):
        self.seed(identity=None)
        info = self.task(world={'valid': {'saved-access'}, 'identities': {'saved-access': ('U1', 'T1')}})
        self.assertEqual(info['code'], 0, info['err'])
        _, bound = self.saved()
        self.assertEqual(json.loads(bound), {'client_id': CONFIG['client_id'], 'user_id': 'U1', 'team_id': 'T1'})
        info = self.task(world={'valid': {'saved-access'}, 'identities': {'saved-access': ('U2', 'T2')}})
        self.assertEqual(info['code'], 1)
        self.assertEqual(info['calls'], [])
        self.assertEqual(self.saved()[1], bound)

    def test_explicit_login_binds_when_none_and_verifies_when_bound(self):
        info = self.run_main('login', self.consent(), world={'valid': {'new-access'}, 'issue': 'new-access',
                                                              'identities': {'new-access': ('U1', 'T1')}})
        self.assertEqual(info['code'], 0, info['err'])
        tokens, bound = self.saved()
        self.assertEqual(json.loads(bound)['user_id'], 'U1')
        before = self.saved()
        info = self.run_main('login', self.consent(), world={'valid': {'other'}, 'issue': 'other',
                                                              'identities': {'other': ('U2', 'T1')}})
        self.assertEqual(info['code'], 1)
        self.assertIn('different user or workspace', info['err'])
        self.assertEqual(self.saved(), before)
        info = self.run_main('login', self.consent(), world={'valid': {'again'}, 'issue': 'again',
                                                              'identities': {'again': ('U1', 'T1')}})
        self.assertEqual(info['code'], 0, info['err'])
        self.assertIn(b'again', self.saved()[0])
        self.assertEqual(self.saved()[1], before[1])

    def test_first_login_that_cannot_confirm_the_identity_fails_and_writes_nothing(self):
        for saved in (False, True):  # no saved connection, and an existing unbound saved connection
            with self.subTest(saved=saved):
                if saved:
                    self.seed(identity=None)
                before = self.saved()
                info = self.run_main('login', self.consent(), world={'valid': {'new-access'}, 'issue': 'new-access',
                                                                      'identities': {}})
                self.assertEqual(info['code'], 1)
                self.assertIn('SLACK_IDENTITY_UNCONFIRMED', info['err'])
                self.assertEqual(self.saved(), before)
                self.assertIsNone(self.saved()[1])
                self.assertEqual(len([r for r in info['requests'] if r.url.path == '/api/auth.test']), 1)  # read once
                self.assertEqual(self.content_requests(info, 'new-access'), [])
                with self.store.open() as directory:
                    for name in ('tokens.json', 'identity.json'):
                        if (directory / name).exists():
                            (directory / name).unlink()

    def test_a_task_session_with_a_saved_token_stays_unbound_when_the_identity_cannot_be_read(self):
        self.seed(identity=None)
        before = self.saved()
        info = self.task(world={'valid': {'saved-access'}, 'identities': {}})
        self.assertEqual(info['code'], 0, info['err'])
        self.assertEqual(len(info['calls']), 1)
        self.assertEqual(self.saved(), before)
        self.assertIsNone(self.saved()[1])

    def test_malformed_identity_or_another_app_is_refused_without_rewriting(self):
        for content in (b'not json', b'{"client_id": "123.456", "user_id": "U1"}',
                        json.dumps({'client_id': '999.999', 'user_id': 'U1', 'team_id': 'T1'}).encode()):
            with self.subTest(content=content):
                self.seed()
                with self.store.open() as directory:
                    (directory / 'identity.json').write_bytes(content)
                before = self.saved()
                info = self.task('--recover', events=self.consent(), world={'valid': {'saved-access'}})
                self.assertEqual(info['code'], 1)
                self.assertRegex(info['err'], 'malformed|another app')
                self.assert_nothing_dispatched(info, before)
                self.assertEqual(info['opened'], [])

    def test_connection_check_never_opens_consent_or_binds(self):
        cases = (
            ('rejected saved token', dict(valid=set()), True, 'needs_sign_in'),
            ('no saved token', dict(valid=set()), False, 'needs_sign_in'),
            ('working', dict(valid={'saved-access'}), True, 'working'),
        )
        for label, world, saved, expected in cases:
            with self.subTest(label):
                if saved:
                    self.seed(identity=None)
                before = self.saved()
                info = self.run_main('tools', args=['--no-login'], world=world)
                self.assertEqual(info['code'], 0, info['err'])
                self.assertEqual(json.loads(info['out'])['connection'], expected)
                self.assertEqual(info['opened'], [])
                self.assertEqual(self.saved(), before)
                self.assertIsNone(self.saved()[1])
                self.assertEqual([r for r in info['requests'] if r.url.path == '/api/auth.test'], [])
                self.assert_port_free()
                with self.store.open() as directory:
                    for name in ('tokens.json', 'identity.json'):
                        if (directory / name).exists():
                            (directory / name).unlink()

    def test_connection_check_reports_why_it_could_not_check(self):
        self.seed()
        failure = httpx.ConnectError('synthetic')
        with patch.object(client, 'streamable_http_client', side_effect=failure):
            output = io.StringIO()
            with patch.object(storage, 'DeviceStore', return_value=self.store), \
                 patch.object(client.sys, 'argv', ['slack', 'tools', '--no-login']), redirect_stdout(output):
                code = client.main()
        value = json.loads(output.getvalue())
        self.assertEqual((code, value['connection']), (0, 'could_not_check'))
        self.assertIn('Slack connection failed', value['reason'])

    def test_flags_are_only_accepted_on_their_commands(self):
        for args in (['status', '--recover'], ['tools', '--recover'], ['call', 'x', '--no-login'], ['login', '--no-login']):
            error = io.StringIO()
            with patch.object(client.sys, 'argv', ['slack', *args]), redirect_stderr(error):
                self.assertEqual(client.main(), 1, args)

    def test_identity_file_is_not_a_migration_conflict_and_is_not_archived(self):
        self.seed()
        legacy = self.legacy_root / '.data' / 'slack'
        private_directory(legacy)
        device = self.store.directory
        client.private_write(legacy / 'config.json', json.loads((device / 'config.json').read_text()))
        client.private_write(legacy / 'tokens.json', json.loads((device / 'tokens.json').read_text()))
        before = (device / 'tokens.json').read_bytes(), (device / 'identity.json').read_bytes()
        with storage.DeviceStore(self.legacy_root, self.device_root).open() as directory:  # migrates the legacy copy
            self.assertEqual((directory / 'identity.json').read_bytes(), before[1])
        self.assertEqual(((device / 'tokens.json').read_bytes(), (device / 'identity.json').read_bytes()), before)
        self.assertTrue((self.device_root / 'archives' / 'slack').exists())
        archived = [path.name for path in (self.device_root / 'archives' / 'slack').rglob('*') if path.is_file()]
        self.assertNotIn('identity.json', archived)


class LocalInterfaceTests(unittest.TestCase):
    def test_configure_manifest_and_status_work_with_unavailable_discovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            repo = root / 'repo'
            repo.mkdir()
            (repo / '.git').write_text('gitdir: unavailable\n')
            with patch.object(files.subprocess, 'run', side_effect=FileNotFoundError):
                store = storage.DeviceStore(repo, root / 'device')
            def invoke(*args):
                output, error = io.StringIO(), io.StringIO()
                with patch.object(storage, 'DeviceStore', return_value=store), \
                     patch.object(client.sys, 'argv', ['slack', *args]), \
                     redirect_stdout(output), redirect_stderr(error):
                    code = client.main()
                return code, output.getvalue(), error.getvalue()
            code, output, _ = invoke('status')
            self.assertEqual(code, 0)
            value = json.loads(output)
            self.assertFalse(value['configured'])
            self.assertEqual(value['legacy_discovery']['status'], 'incomplete')
            with patch.object(client.httpx, 'AsyncClient') as http:
                code, _, error = invoke('tools')
            self.assertEqual(code, 1)
            self.assertIn('setup is incomplete', error)
            http.assert_not_called()
            self.assertEqual(invoke('configure', '--client-id', CONFIG['client_id'])[0], 0)
            self.assertEqual(invoke('manifest')[0], 0)
            code, output, _ = invoke('status')
            self.assertEqual(code, 0)
            self.assertTrue(json.loads(output)['configured'])
            self.assertFalse(json.loads(output)['live_access_verified'])

    def test_argument_file_errors_are_local_and_do_not_expose_contents(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'arguments.json'
            with self.assertRaises(client.SlackError) as caught:
                client.read_arguments(path)
            self.assertIn(str(path), str(caught.exception))
            self.assertNotIn('consent', str(caught.exception))
            path.write_text('secret-invalid-json')
            with self.assertRaises(client.SlackError) as caught:
                client.read_arguments(path)
            self.assertNotIn('secret-invalid-json', str(caught.exception))
            path.write_text('{"synthetic": true}')
            previous = Path.cwd()
            try:
                os.chdir(tmp)
                self.assertEqual(client.read_arguments(Path('arguments.json')), {'synthetic': True})
            finally:
                os.chdir(previous)

    def test_arguments_file_dash_reads_json_object_from_stdin(self):
        with patch.object(client.sys, 'stdin', io.StringIO('{"synthetic": true}')):
            self.assertEqual(client.read_arguments(Path('-')), {'synthetic': True})
        for text in ('[1]', 'not-json'):
            with patch.object(client.sys, 'stdin', io.StringIO(text)), self.assertRaises(client.SlackError) as caught:
                client.read_arguments(Path('-'))
            self.assertIn('standard input', str(caught.exception))
            self.assertNotIn('not-json', str(caught.exception))
        args = client.build_parser().parse_args(['call', 'tool', '--arguments-file', '-'])
        self.assertEqual(str(args.arguments_file), '-')

    def test_arguments_file_path_still_works(self):
        folder = Path(__file__).resolve().parents[2] / '.dev' / 'slack-test-arguments'
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / 'arguments.json'
        try:
            path.write_text('{"synthetic": 1}')
            with patch.object(client.sys, 'stdin', io.StringIO('{"wrong": true}')):
                self.assertEqual(client.read_arguments(path), {'synthetic': 1})
        finally:
            path.unlink(missing_ok=True)
            folder.rmdir()


if __name__ == '__main__':
    unittest.main()
