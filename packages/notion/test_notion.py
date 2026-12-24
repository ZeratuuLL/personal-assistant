import json
from types import SimpleNamespace
import unittest

import httpx
from mcp.shared.auth import OAuthClientMetadata
from mcp.types import CallToolResult, TextContent

from packages.notion import auth, client, cli
from packages.notion.common import NotionError

IDENTITY = {'email': 'person@example.com', 'workspace_id': '11111111-1111-4111-8111-111111111111',
            'user_id': '22222222-2222-4222-8222-222222222222', 'workspace_name': 'Personal'}


def self_result(identity=None, *, kind='person', structured=False):
    i = identity or IDENTITY
    value = {'self': {'workspace': {'id': i['workspace_id'], 'name': i['workspace_name']},
                      'user': {'type': kind, 'id': i['user_id'], 'email': i['email']},
                      'current_tool_access': {'search': {'status': 'available'}, 'ai_search': {'status': 'plan_required'}}}}
    return CallToolResult(content=[] if structured else [TextContent(type='text', text=json.dumps(value))],
                          structuredContent=value if structured else None)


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


class BoundaryTests(unittest.TestCase):
    def test_mixed_exception_group_is_not_login_recovery(self):
        self.assertFalse(client.needs_login(ExceptionGroup('mixed', [NotionError('LOGIN_REQUIRED', 'Expired'), OSError('Network')])))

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

    def test_policy_excludes_unknown_modes_and_intent_mismatch(self):
        for name, intent, arguments in [('notion-spawn-session', 'write', {}), ('notion-fetch', 'write', {}),
                                         ('notion-update-page', 'write', {'data': {'in_trash': True}})]:
            with self.assertRaises(NotionError): client.policy(name, intent, arguments)

    def test_errors_never_echo_raw_exception(self):
        self.assertNotIn('token-secret', cli.safe_error(RuntimeError('token-secret')).message)
        group = ExceptionGroup('private', [RuntimeError('secret'), NotionError('LOGIN_REQUIRED', 'Login required')])
        self.assertEqual(cli.safe_error(group).code, 'LOGIN_REQUIRED')


if __name__ == '__main__':
    unittest.main()
