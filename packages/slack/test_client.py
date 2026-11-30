import asyncio
from contextlib import asynccontextmanager, redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import shutil
import socket
import tempfile
import time
import unittest
import uuid
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit

import httpx
from filelock import FileLock
from mcp.shared.auth import OAuthClientMetadata, OAuthToken
import client
from packages.device_state import files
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


def oauth_transport(requests, network_failure=False):
    def handler(request):
        requests.append(request)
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
            return httpx.Response(200, json={'access_token': 'test-access', 'token_type': 'Bearer', 'expires_in': 3600})
        if request.headers.get('Authorization') == 'Bearer test-access':
            return httpx.Response(200, json={'ok': True})
        return httpx.Response(401, headers={'WWW-Authenticate': 'Bearer resource_metadata="https://mcp.slack.com/.well-known/oauth-protected-resource"'})
    return handler


class LoginWindowTests(unittest.TestCase):
    """A1 LW-6: T21 to T24 through client.main with a controlled clock."""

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
        self.store = storage.DeviceStore(repo, base / 'device')
        with self.store.open() as directory:
            client.private_write(directory / 'config.json', CONFIG)

    def run_main(self, action, events, network_failure=False):
        """Run main(action); `events(loop, prompt_time, state)` runs once the sign-in link is shown."""
        info = {'loop': None, 'opened': [], 'requests': [], 'list_tools': 0, 'prompt_at': None, 'clients': []}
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
                return type('Page', (), {'tools': [], 'nextCursor': None})()

        @asynccontextmanager
        async def fake_stream(url, http_client):
            ready['event'] = asyncio.Event()
            await asyncio.sleep(PROMPT_DELAY)

            async def drive():
                await ready['event'].wait()
                state = parse_qs(urlsplit(info['opened'][-1]).query)['state'][0]
                await events(info['loop'], info['prompt_at'], state)
            task = asyncio.ensure_future(drive())
            try:
                await http_client.post(client.ENDPOINT)
                yield None, None, None
            finally:
                task.cancel()

        real_client = httpx.AsyncClient

        def make_http(**kwargs):
            info['clients'].append(kwargs)
            return real_client(transport=httpx.MockTransport(oauth_transport(info['requests'], network_failure)), **kwargs)

        output, error = io.StringIO(), io.StringIO()
        with patch.object(storage, 'DeviceStore', return_value=self.store), \
             patch.object(client.sys, 'argv', ['slack', action]), \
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

    def assert_port_free(self):
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind(('127.0.0.1', 3119))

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
