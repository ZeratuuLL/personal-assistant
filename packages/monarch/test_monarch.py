"""Small parts with known input and output. All values are made up; nothing is contacted."""
import contextlib
import io
import json
import logging
from pathlib import Path
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit

import httpx
from mcp.client.auth import OAuthClientProvider, OAuthTokenError
from mcp.client.auth.utils import create_oauth_metadata_request
from mcp.types import Tool

from packages.monarch import cli, login
from packages.monarch.common import ENDPOINT, TOKEN_URL, MonarchError, check_url
from packages.monarch.connection import Connection, renewal_client

SCRATCH = Path(__file__).resolve().parents[2] / '.dev'
WIDE = 'mcp:read mcp:write'
RECORD = {'client_id': 'client-1', 'resource': ENDPOINT, 'access_token': 'old-key-secret',
          'refresh_token': 'old-refresh-secret', 'expires_at': 0}
RENEWED = {'access_token': 'new-key-secret', 'refresh_token': 'new-refresh-secret', 'token_type': 'Bearer',
           'expires_in': 3600, 'scope': 'mcp:read'}


class MemoryKeyring:
    def __init__(self, record=None):
        self.raw = None if record is None else json.dumps(record)

    def get_password(self, service, account): return self.raw
    def set_password(self, service, account, raw): self.raw = raw


class WithFolder:
    def setUp(self):
        SCRATCH.mkdir(exist_ok=True)
        folder = tempfile.TemporaryDirectory(dir=SCRATCH)
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def connection(self, record=None, answer=None):
        self.sent = []

        def post(data):
            self.sent.append(data)
            if isinstance(answer, Exception):
                raise answer
            return answer
        return Connection(MemoryKeyring(record), self.root, post)

    def failure(self, call):
        with self.assertRaises(MonarchError) as caught:
            call()
        return caught.exception.code


class SavedConnectionTests(WithFolder, unittest.TestCase):
    def test_round_trip_and_nothing_saved(self):
        connection = self.connection()
        self.assertEqual(self.failure(connection.read), 'NOT_CONNECTED')
        connection.save(RECORD)
        self.assertEqual(connection.read(), RECORD)

    def test_renews_only_when_due_or_asked(self):
        for remaining, asked, renewals in [(3600, False, 0), (200, False, 1), (-5, False, 1), (3600, True, 1)]:
            with self.subTest(remaining=remaining, asked=asked):
                connection = self.connection({**RECORD, 'expires_at': time.time() + remaining}, httpx.Response(200, json=RENEWED))
                record = connection.current(renew=asked)
                self.assertEqual(len(self.sent), renewals)
                self.assertEqual(record['access_token'], 'new-key-secret' if renewals else 'old-key-secret')
                self.assertEqual(connection.read(), record)

    def test_a_key_without_a_refresh_token_is_used_until_it_ends(self):
        def ending_in(seconds, refresh_token=None):
            record = {**RECORD, 'refresh_token': refresh_token, 'expires_at': time.time() + seconds}
            return self.connection(record, httpx.Response(200, json=RENEWED))
        self.assertEqual(ending_in(299).current()['access_token'], 'old-key-secret')
        self.assertEqual(self.failure(ending_in(-1).current), 'LOGIN_REQUIRED')
        self.assertEqual(self.sent, [])
        self.assertEqual(ending_in(299, 'old-refresh-secret').current()['access_token'], 'new-key-secret')

    def test_renewal_request_and_kept_refresh_token(self):
        answer = {name: value for name, value in RENEWED.items() if name not in ('refresh_token', 'scope')}
        connection = self.connection(RECORD, httpx.Response(200, json=answer))
        self.assertEqual(connection.current()['refresh_token'], 'old-refresh-secret')
        self.assertEqual(self.sent, [{'grant_type': 'refresh_token', 'refresh_token': 'old-refresh-secret',
                                      'client_id': 'client-1', 'resource': ENDPOINT}])

    def test_simultaneous_commands_spend_one_refresh_token(self):
        spent, keyring = [], MemoryKeyring(RECORD)

        def post(data):
            spent.append(data['refresh_token'])
            time.sleep(.2)  # Long enough for the second command to arrive.
            return httpx.Response(200, json=RENEWED)
        results = []
        commands = [threading.Thread(target=lambda: results.append(Connection(keyring, self.root, post).current()['access_token']))
                    for _ in range(2)]
        for command in commands: command.start()
        for command in commands: command.join()
        self.assertEqual(spent, ['old-refresh-secret'])
        self.assertEqual(results, ['new-key-secret'] * 2)

    def test_failed_renewals_keep_the_saved_record(self):
        wide = httpx.Response(200, json={**RENEWED, 'scope': WIDE})
        for answer, code in [(httpx.Response(400, json={'error': 'invalid_grant'}), 'LOGIN_REQUIRED'),
                             (httpx.Response(401, json={'error': 'invalid_client'}), 'REFUSED'),
                             (httpx.Response(403, text='<html>'), 'REFUSED'),
                             (httpx.Response(503), 'UNAVAILABLE'), (wide, 'SCOPE_REFUSED'),
                             (httpx.Response(200, text='{}'), 'INVALID_RESPONSE'),
                             (httpx.ConnectError('old-refresh-secret'), 'CONNECTION_ERROR')]:
            with self.subTest(code=code), patch('webbrowser.open') as browser:
                connection = self.connection(RECORD, answer)
                self.assertEqual(self.failure(connection.current), code)
                self.assertEqual(connection.read(), RECORD)
                browser.assert_not_called()

    def test_an_unsaved_renewal_is_not_used(self):
        connection = self.connection(RECORD, httpx.Response(200, json=RENEWED))
        with patch.object(connection.keyring, 'set_password', side_effect=OSError):
            self.assertEqual(self.failure(connection.current), 'KEYCHAIN_ERROR')


class SignInTests(WithFolder, unittest.IsolatedAsyncioTestCase):
    """Steps the installed SDK's own sign-in by hand with Monarch's advertised scopes."""
    def setUp(self):
        super().setUp()
        logging.disable(logging.CRITICAL)  # As the command does; the SDK logs every refusal.
        self.addCleanup(logging.disable, logging.NOTSET)

    def callback(self):
        self.links = []

        async def redirect(url): self.links.append(url)
        async def receive(): return 'code-1', parse_qs(urlsplit(self.links[-1]).query)['state'][0]
        return SimpleNamespace(uri='http://127.0.0.1:4567/callback', redirect=redirect, receive=receive)

    async def until_token_request(self, flow):
        base = 'https://api.monarch.com'
        request = await anext(flow)
        self.assertNotIn('Authorization', request.headers)
        await flow.asend(httpx.Response(401, headers={'WWW-Authenticate': f'Bearer scope="{WIDE}"'}))
        await flow.asend(httpx.Response(200, json={'resource': ENDPOINT, 'authorization_servers': [base], 'scopes_supported': WIDE.split()}))
        registration = await flow.asend(httpx.Response(200, json={
            'issuer': base, 'authorization_endpoint': f'{base}/oauth/authorize/', 'token_endpoint': f'{base}/oauth/token/',
            'registration_endpoint': f'{base}/oauth/register', 'scopes_supported': WIDE.split()}))
        token = await flow.asend(httpx.Response(201, json={'client_id': 'client-1', 'redirect_uris': ['http://127.0.0.1:4567/callback']}))
        return registration, token

    def link_scope(self):
        return parse_qs(urlsplit(self.links[-1]).query)['scope']

    async def test_sign_in_asks_for_read_only_and_saves_before_use(self):
        connection = self.connection()
        async with contextlib.aclosing(login.OAuth(connection, self.callback()).async_auth_flow(httpx.Request('POST', ENDPOINT))) as flow:
            registration, token = await self.until_token_request(flow)
            registered = json.loads(registration.content)
            self.assertEqual((registered['scope'], registered['client_name'], registered['token_endpoint_auth_method']),
                             ('mcp:read', 'Personal Assistant', 'none'))
            self.assertEqual(self.link_scope(), ['mcp:read'])
            self.assertEqual(str(token.url), 'https://api.monarch.com/oauth/token/')
            first_use = await flow.asend(httpx.Response(200, json=RENEWED))
            self.assertEqual(connection.read()['refresh_token'], 'new-refresh-secret')
            self.assertEqual(connection.read()['resource'], ENDPOINT)
            self.assertEqual(first_use.headers['Authorization'], 'Bearer new-key-secret')

    async def test_sdk_step_up_after_403_stays_read_only(self):
        callback = self.callback()
        sdk = OAuthClientProvider(ENDPOINT, login.metadata(callback.uri), login.NoStorage(), callback.redirect, callback.receive)
        async with contextlib.aclosing(sdk.async_auth_flow(httpx.Request('POST', ENDPOINT))) as flow:
            await self.until_token_request(flow)
        self.links.clear()
        async with contextlib.aclosing(sdk.async_auth_flow(httpx.Request('POST', ENDPOINT))) as flow:
            await anext(flow)
            await flow.asend(httpx.Response(403, headers={'WWW-Authenticate': f'Bearer error="insufficient_scope", scope="{WIDE}"'}))
            self.assertEqual(self.link_scope(), ['mcp:read'])

    async def test_wider_grant_is_not_saved(self):
        connection = self.connection()
        async with contextlib.aclosing(login.OAuth(connection, self.callback()).async_auth_flow(httpx.Request('POST', ENDPOINT))) as flow:
            await self.until_token_request(flow)
            with self.assertRaises(MonarchError) as caught:
                await flow.asend(httpx.Response(200, json={**RENEWED, 'scope': WIDE}))
            self.assertEqual(caught.exception.code, 'SCOPE_REFUSED')
            self.assertEqual(self.failure(connection.read), 'NOT_CONNECTED')

    async def test_a_403_stops_the_sign_in(self):
        async with contextlib.aclosing(login.OAuth(self.connection(), self.callback()).async_auth_flow(httpx.Request('POST', ENDPOINT))) as flow:
            await anext(flow)
            with self.assertRaises(MonarchError) as caught:
                await flow.asend(httpx.Response(403, headers={'WWW-Authenticate': 'Bearer error="insufficient_scope"'}))
            self.assertEqual(caught.exception.code, 'REFUSED')
            self.assertEqual(self.links, [])

    async def test_requests_leave_only_for_monarch(self):
        check_url('https://api.monarch.com/oauth/register')
        for url in ['http://api.monarch.com/mcp', 'https://api.monarch.com.example/mcp', 'https://monarch.com/mcp',
                    'https://api.monarch.com:8443/mcp', 'https://api.monarch.com@example.com/mcp']:
            with self.subTest(url=url), self.assertRaises(MonarchError):
                await cli.check_request(httpx.Request('POST', url))


    async def test_every_request_names_this_app(self):
        sent = []

        def keep(request):  # Takes the place of the network.
            sent.append(request)
            return httpx.Response(204)
        async with cli.http_client(headers={'Authorization': 'Bearer made-up'}, transport=httpx.MockTransport(keep)) as http:
            await http.post(ENDPOINT)
            await http.send(create_oauth_metadata_request('https://api.monarch.com/.well-known/oauth-protected-resource'))
        with renewal_client(transport=httpx.MockTransport(keep)) as http:
            http.post(TOKEN_URL)
        self.assertEqual([request.headers['User-Agent'] for request in sent], ['PersonalAssistant/0.1'] * 3)
        self.assertEqual(sent[0].headers['Authorization'], 'Bearer made-up')


class SmallPartTests(WithFolder, unittest.TestCase):
    def test_callback_needs_our_state(self):
        line = 'GET /callback?code=code-1&state=state-1 HTTP/1.1'
        self.assertEqual(login.callback_result(line, 'state-1'), ('code-1', 'state-1'))
        for other, state in [(line, 'state-2'), (line, None), (line.replace('GET', 'POST'), 'state-1'),
                             ('GET /callback?code=code-1 HTTP/1.1', 'state-1'), ('GET /favicon.ico HTTP/1.1', 'state-1'),
                             ('GET /callback?error=access_denied&state=other HTTP/1.1', 'state-1')]:
            with self.subTest(other=other, state=state):
                self.assertIsNone(login.callback_result(other, state))
        self.assertEqual(self.failure(lambda: login.callback_result('GET /callback?error=access_denied&state=state-1 HTTP/1.1', 'state-1')),
                         'CONSENT_DENIED')

    def test_only_the_eight_read_tools_are_kept(self):
        offered = [Tool(name=name, description='d', inputSchema={'type': 'object'}, annotations={'title': 'x'})
                   for name in (*cli.WANTED[:-1], 'CreateTransaction', 'GetAccounts')]
        chosen, missing = cli.wanted(offered)
        self.assertEqual([tool['name'] for tool in chosen], list(cli.WANTED[:-1]))
        self.assertEqual(chosen[0], {'name': 'GetTransactions', 'description': 'd', 'inputSchema': {'type': 'object'}})
        self.assertEqual(missing, ['GetTags'])

    def command(self, *argv, connection):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cli.main(list(argv), connection)
        self.assertEqual(err.getvalue(), '')
        return code, json.loads(out.getvalue()), out.getvalue()

    def test_commands_without_a_connection(self):
        for name in ('status', 'renew', 'tools'):
            with self.subTest(command=name):
                code, output, _ = self.command(name, connection=self.connection())
                self.assertEqual((code, output['code'], output['connected']), (1, 'NOT_CONNECTED', False))

    def test_login_and_status_say_when_the_sign_in_cannot_renew(self):
        for refresh_token in ('old-refresh-secret', None):
            record = {**RECORD, 'refresh_token': refresh_token, 'expires_at': time.time() + 3600}
            for name in ('login', 'status'):
                with self.subTest(command=name, refresh_token=refresh_token), patch.object(cli, 'login', AsyncMock(return_value=record)):
                    code, output, _ = self.command(name, connection=self.connection(record))
                    self.assertEqual((code, output['connected']), (0, True))
                    if refresh_token:
                        self.assertNotIn('message', output)
                    else:
                        self.assertIn('no way to renew', output['message'])
                        self.assertIn(output['key_expires_at'], output['message'])
                        self.assertIn('bin/monarch login', output['message'])

    def test_no_credential_reaches_the_output(self):
        private = ['old-key-secret', 'old-refresh-secret', 'new-key-secret', 'new-refresh-secret', 'client-1']
        cases = [('status', None), ('renew', httpx.Response(200, json=RENEWED)),
                 ('renew', httpx.Response(200, json={'refresh_token': 'new-refresh-secret'})),
                 ('renew', httpx.Response(400, json={'error': 'old-refresh-secret'})),
                 ('renew', RuntimeError('old-refresh-secret')),
                 ('renew', ExceptionGroup('old-key-secret', [OAuthTokenError('new-key-secret')]))]
        for name, answer in cases:
            with self.subTest(command=name, answer=answer):
                _, _, text = self.command(name, connection=self.connection(RECORD, answer))
                for value in private:
                    self.assertNotIn(value, text)


if __name__ == '__main__':
    unittest.main()
