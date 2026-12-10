"""Public multi-workspace behavior and credential-preserving migration."""
import asyncio
from contextlib import asynccontextmanager
import io
import json
from unittest.mock import patch

from mcp.shared.auth import OAuthToken

from packages.notion import client, cli
from packages.notion.common import Deadline, NotionError
from packages.notion.test_notion import Fixture, FakeSession, IDENTITY, material

WORK = {**IDENTITY, 'workspace_id': '33333333-3333-4333-8333-333333333333',
        'user_id': '44444444-4444-4444-8444-444444444444', 'workspace_name': 'Work'}


class WorkspaceTests(Fixture):
    def request(self, *, command='check', workspace=None, connect=None, **kwargs):
        if connect is None:
            @asynccontextmanager
            async def connect(store, login=False):
                if login:
                    store.value = material()
                    store.value['token']['access_token'] = 'synthetic-' + store.profiles.alias
                yield FakeSession(WORK if store.profiles.alias == 'work' else IDENTITY)
        with self.profiles.locked(self.profile, create=True):
            return asyncio.run(client.execute(self.profiles, self.credentials, self.profile, Deadline(),
                command=command, workspace=workspace, connect=connect, **kwargs))

    def enroll(self):
        return self.request(command='login', workspace='work', expected_email=WORK['email'],
                            expected_workspace=WORK['workspace_id'])

    def test_legacy_local_list_does_not_migrate_or_read_secrets(self):
        before = self.profiles.path(self.profile).read_bytes()
        self.memory.calls.clear()
        self.assertEqual(self.profiles.workspaces(self.profile),
                         [{'alias': 'default', 'id': None, 'name': None, 'legacy': True}])
        self.assertEqual(self.memory.calls, [])
        self.assertEqual(self.profiles.path(self.profile).read_bytes(), before)

    def test_warm_migration_preserves_credentials_and_omission(self):
        self.memory.calls.clear()
        result = self.request()
        self.assertEqual(result['workspace'], 'default')
        self.assertEqual(self.memory.calls, ['read'])
        saved = self.profiles.read(self.profile)
        self.assertEqual(saved['version'], 2)
        self.assertEqual(saved['workspaces']['default']['binding'], self.binding)
        raw = json.dumps(saved)
        for secret in [IDENTITY['email'], IDENTITY['user_id'], 'synthetic-access', 'synthetic-refresh']:
            self.assertNotIn(secret, raw)
        self.assertEqual(self.profiles.workspaces(self.profile)[0]['id'], IDENTITY['workspace_id'])
        self.assertEqual(self.request()['identity'], IDENTITY)

    def test_new_workspace_migrates_legacy_and_binds_person_per_workspace(self):
        self.assertEqual(self.enroll()['workspace'], 'work')
        saved = self.profiles.read(self.profile)
        self.assertEqual(set(saved['workspaces']), {'default', 'work'})
        self.assertEqual(saved['workspaces']['default']['binding'], self.binding)
        self.assertEqual(self.request(workspace='work')['identity'], WORK)
        self.assertEqual(self.request(workspace='default')['identity'], IDENTITY)

    def test_ambiguity_and_unknown_workspace_stop_before_credentials_or_network(self):
        self.enroll()
        self.memory.calls.clear()
        def never_connect(*args, **kwargs):
            self.fail('must resolve workspace before any connection')
        for selector, code in [(None, 'WORKSPACE_REQUIRED'), ('missing', 'WORKSPACE_NOT_FOUND')]:
            with self.subTest(selector=selector), self.assertRaises(NotionError) as caught:
                self.request(workspace=selector, connect=never_connect)
            self.assertEqual(caught.exception.code, code)
        self.assertEqual(self.memory.calls, [])

    def test_read_and_write_use_selected_credential_and_label(self):
        self.enroll()
        seen = []
        @asynccontextmanager
        async def connect(store, login=False):
            alias = store.profiles.alias
            generation = self.profiles.read(self.profile)['workspaces'][alias]['binding']['generation']
            self.assertEqual(store.value, self.memory.values[(self.profile, generation)])
            seen.append((alias, login))
            yield FakeSession(WORK if alias == 'work' else IDENTITY)
        for alias in ('work', 'default'):
            for intent, tool in [('read', 'notion-fetch'), ('write', 'notion-update-page')]:
                result = self.request(command='call', workspace=alias, connect=connect,
                                      tool_name=tool, intent=intent, arguments={'id': 'example'})
                self.assertEqual(result['workspace'], alias)
                self.assertEqual(result['status'], 'ok')
        self.assertEqual(seen, [('work', False), ('work', False), ('default', False), ('default', False)])

    def test_duplicate_uuid_alias_rebind_and_wrong_email_reject_before_consent(self):
        self.enroll()
        before = self.profiles.read(self.profile)
        self.memory.calls.clear()
        def never_connect(*args, **kwargs):
            self.fail('invalid enrollment must not open consent')
        cases = [('another', WORK['email'], WORK['workspace_id'], 'WORKSPACE_EXISTS'),
                 ('default', WORK['email'], WORK['workspace_id'], 'ACCOUNT_MISMATCH'),
                 ('another', 'other@example.com', '55555555-5555-4555-8555-555555555555', 'ACCOUNT_MISMATCH')]
        for alias, email, workspace_id, code in cases:
            with self.subTest(alias=alias), self.assertRaises(NotionError) as caught:
                self.request(command='login', workspace=alias, expected_email=email,
                             expected_workspace=workspace_id, connect=never_connect)
            self.assertEqual(caught.exception.code, code)
        self.assertEqual(self.memory.calls, [])
        self.assertEqual(self.profiles.read(self.profile), before)

    def test_wrong_identity_after_new_consent_preserves_successful_migration(self):
        for field, changed in [('email', 'wrong@example.com'), ('workspace_id', IDENTITY['workspace_id'])]:
            @asynccontextmanager
            async def connect(store, login=False):
                if login:
                    store.value = material()
                yield FakeSession({**WORK, field: changed} if login else IDENTITY)
            with self.subTest(field=field), self.assertRaises(NotionError) as caught:
                self.request(command='login', workspace='work', expected_email=WORK['email'],
                             expected_workspace=WORK['workspace_id'], connect=connect)
            self.assertEqual(caught.exception.code, 'ACCOUNT_MISMATCH')
            saved = self.profiles.read(self.profile)
            self.assertEqual(saved['version'], 2)
            self.assertEqual(set(saved['workspaces']), {'default'})
            self.assertEqual(saved['workspaces']['default']['binding'], self.binding)

    def test_established_workspace_person_change_blocks_content(self):
        self.enroll()
        before = self.profiles.read(self.profile)
        session = FakeSession({**WORK, 'user_id': IDENTITY['user_id']})
        @asynccontextmanager
        async def connect(store, login=False):
            yield session
        with self.assertRaises(NotionError) as caught:
            self.request(command='call', workspace='work', tool_name='notion-update-page', intent='write',
                         arguments={'id': 'example'}, connect=connect)
        self.assertEqual(caught.exception.code, 'ACCOUNT_MISMATCH')
        self.assertEqual(len(session.calls), 1)
        self.assertEqual(self.profiles.read(self.profile), before)

    def test_refresh_and_consent_only_change_selected_workspace(self):
        self.enroll()
        other = self.profiles.read(self.profile)['workspaces']['default']
        @asynccontextmanager
        async def refresh(store, login=False):
            await store.set_tokens(OAuthToken(access_token='work-rotated', token_type='Bearer', expires_in=120))
            yield FakeSession(WORK)
        self.request(workspace='work', connect=refresh)
        self.assertEqual(self.profiles.read(self.profile)['workspaces']['default'], other)

        attempts, session = [], FakeSession(WORK)
        @asynccontextmanager
        async def consent(store, login=False):
            attempts.append((store.profiles.alias, login))
            if not login:
                raise NotionError('LOGIN_REQUIRED', 'Expired')
            store.value = material()
            yield session
        result = self.request(command='call', workspace='work', tool_name='notion-update-page', intent='write',
                              arguments={'id': 'example'}, connect=consent)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(attempts, [('work', False), ('work', True)])
        self.assertEqual(len(session.calls), 2)
        self.assertEqual(self.profiles.read(self.profile)['workspaces']['default'], other)

    def test_no_login_error_identifies_selected_workspace(self):
        self.enroll()
        @asynccontextmanager
        async def connect(store, login=False):
            self.assertFalse(login)
            raise NotionError('LOGIN_REQUIRED', 'Expired')
            yield
        with self.assertRaises(NotionError) as caught:
            self.request(workspace='work', auto_login=False, connect=connect)
        self.assertEqual(caught.exception.code, 'LOGIN_REQUIRED')
        self.assertIn('--workspace work', caught.exception.message)

    def test_rotation_and_migration_share_one_promotion_write(self):
        writes, original_write = [], self.profiles.write
        def write(profile, value):
            writes.append(value)
            original_write(profile, value)
        @asynccontextmanager
        async def connect(store, login=False):
            await store.set_tokens(OAuthToken(access_token='rotated', token_type='Bearer', expires_in=120))
            yield FakeSession()
        with patch.object(self.profiles, 'write', side_effect=write):
            self.request(connect=connect)
        self.assertEqual([v['version'] for v in writes], [1, 2])
        candidate = writes[0]['pending']
        final = writes[1]['workspaces']['default']['binding']
        self.assertEqual(final['generation'], candidate)
        self.assertIsNone(final['pending'])

    def test_failed_migration_publication_retains_durable_rotation(self):
        original_write = self.profiles.write
        def write(profile, value):
            if value['version'] == 2:
                raise OSError('Publication failed')
            original_write(profile, value)
        @asynccontextmanager
        async def connect(store, login=False):
            await store.set_tokens(OAuthToken(access_token='rotated', token_type='Bearer', expires_in=120))
            yield FakeSession()
        with patch.object(self.profiles, 'write', side_effect=write), self.assertRaises(OSError):
            self.request(connect=connect)
        saved = self.profiles.read(self.profile)
        self.assertEqual(saved['version'], 1)
        self.assertEqual(saved['generation'], self.binding['generation'])
        candidate = saved['pending']
        self.assertIsNotNone(candidate)
        self.memory.calls.clear()
        self.request()
        self.assertEqual(self.memory.calls, ['read'])
        self.assertEqual(self.profiles.select(self.profile).read(self.profile)['generation'], candidate)

    def test_cli_workspace_listing_is_local_only(self):
        self.enroll()
        self.memory.calls.clear()
        output = io.StringIO()
        with patch.object(cli, 'Profiles', return_value=self.profiles), patch.object(cli, 'Credentials') as secure, patch('sys.stdout', output):
            code = cli.main(['workspace', 'list', '--source', 'notion', '--profile', self.profile, '--json'])
        self.assertEqual(code, 0)
        secure.assert_not_called()
        self.assertEqual([w['alias'] for w in json.loads(output.getvalue())['workspaces']], ['default', 'work'])
        self.assertEqual(self.memory.calls, [])

    def test_new_profile_default_and_sole_workspace_login_are_compatible(self):
        self.profile = 'fresh_person'
        result = self.request(command='login', expected_email=IDENTITY['email'], expected_workspace=IDENTITY['workspace_id'])
        self.assertEqual(result['workspace'], 'default')
        self.assertEqual(self.profiles.read(self.profile)['version'], 2)
        self.assertEqual(self.request()['workspace'], 'default')

    def test_workspace_alias_is_validated_before_network(self):
        for alias in ['../work', WORK['workspace_id'], '', 'Work', 'work.home']:
            with self.subTest(alias=alias), self.assertRaises(NotionError) as caught:
                self.request(workspace=alias)
            self.assertEqual(caught.exception.code, 'INVALID_WORKSPACE')

    def test_invalid_v2_metadata_is_rejected_locally(self):
        self.enroll()
        value = self.profiles.read(self.profile)
        value['workspaces']['work']['id'] = IDENTITY['workspace_id']
        self.profiles.write(self.profile, value)
        self.memory.calls.clear()
        with self.assertRaises(NotionError) as caught:
            self.profiles.workspaces(self.profile)
        self.assertEqual(caught.exception.code, 'STATE_ERROR')
        self.assertEqual(self.memory.calls, [])
