"""Keep existing user-facing recovery and edit preview contracts covered."""
from contextlib import contextmanager, redirect_stderr, redirect_stdout
import io
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from packages.device_state import files
from packages.google_workspace import calendar_events as calendar
from packages.google_workspace.cli import main, render
from packages.google_workspace.credentials import CredentialStore
from packages.google_workspace.errors import GoogleError
from packages.google_workspace.oauth import CONSENT_SECONDS, AccessGrant, ConsentListener, TOKEN_URI
from packages.google_workspace.profiles import Binding, Candidate, _new_identity
from packages.google_workspace.session import SessionDependencies
from packages.google_workspace.test_infrastructure import ALL_SCOPES, FakeApi, FakeBackend, material
from packages.google_workspace.transport import Deadline

TIMEOUT_SENTENCE = ('Human login is still needed. This attempt timed out after 10 minutes. '
                    'Make sure the person is available to sign in before calling this tool again.')
ACCOUNT = 'person@example.com'
CLIENT = json.dumps({'installed': {
    'client_id': 'client.apps.googleusercontent.com', 'client_secret': 'client-private', 'project_id': 'project',
    'auth_uri': 'https://accounts.google.com/o/oauth2/auth', 'token_uri': TOKEN_URI,
}}).encode()


class CliContractTests(unittest.TestCase):
    def test_empty_compat_command_shows_local_help_without_auth(self):
        with patch('packages.google_workspace.session.with_session') as auth, redirect_stdout(io.StringIO()) as output:
            self.assertEqual(main(['raw']), 0)
        auth.assert_not_called()
        self.assertIn('compatibility', output.getvalue().lower())

    def test_account_recovery_includes_the_selected_profile(self):
        for command in (['gmail', 'search'], ['raw', 'gmail', 'users', 'labels', 'list']):
            for code, recovery in [('PROFILE_NOT_FOUND', 'profile setup'), ('LOGIN_REQUIRED', 'auth login'),
                                   ('SCOPE_REQUIRED', 'auth login'), ('REAUTHORIZATION_REQUIRED', 'auth login')]:
                with self.subTest(command=command, code=code):
                    with patch('packages.google_workspace.session.with_session', side_effect=GoogleError(code, 'Setup needed.')):
                        with redirect_stderr(io.StringIO()) as output:
                            result = main([*command, '--source', 'google', '--profile', 'sample'])
                    self.assertEqual(result, 1)
                    self.assertIn(f'./bin/google {recovery} --source google --profile sample', output.getvalue())
                    self.assertIn('profile: sample', output.getvalue())
                    if code == 'PROFILE_NOT_FOUND':
                        self.assertIn('primary Google email', output.getvalue())

    def test_dotted_profile_reaches_recovery_and_unsafe_dots_fail_before_authentication(self):
        with patch('packages.google_workspace.session.with_session', side_effect=GoogleError('LOGIN_REQUIRED', 'Login needed.')):
            with redirect_stderr(io.StringIO()) as output:
                self.assertEqual(main(['gmail', 'labels', '--source', 'google', '--profile', 'lifeng.wei']), 1)
        self.assertIn('./bin/google auth login --source google --profile lifeng.wei', output.getvalue())
        for profile in ('..', 'a..b', '.a', 'a.'):
            with self.subTest(profile=profile):
                with patch('packages.google_workspace.session.with_session') as auth, redirect_stderr(io.StringIO()) as output:
                    self.assertEqual(main(['gmail', 'labels', '--source', 'google', '--profile', profile]), 2)
                auth.assert_not_called()
                self.assertIn('INVALID_PROFILE', output.getvalue())
                self.assertNotIn('./bin/google', output.getvalue())

    def test_bad_dates_fail_before_authentication(self):
        with patch('packages.google_workspace.session.with_session') as auth, redirect_stderr(io.StringIO()) as output:
            code = main(['gmail', 'search', '--source', 'google', '--profile', 'sample',
                         '--after', '2026-02-30', '--timezone', 'UTC'])
        self.assertEqual(code, 2)
        self.assertIn('INVALID_INPUT', output.getvalue())
        auth.assert_not_called()

    def test_calendar_render_keeps_etag_and_exclusive_all_day_end(self):
        value = {'id': 'synthetic', 'etag': '"observed"', 'summary': 'Synthetic',
                 'start': {'date': '2026-09-14'}, 'end': {'date': '2026-09-15'}}
        text = render({'profile': 'sample', 'operation': 'calendar.get', 'event': calendar.normalize_event(value)})
        self.assertIn('Etag: "observed"', text)
        self.assertIn('exclusive', text)

    def test_consent_ends_600_seconds_after_the_prompt_with_the_timeout_sentence(self):
        # Two real 0.25 s polls: one at the start of the window and one at 599.9 s; at 600 s it ends.
        times = [0.0, 0.0, 0.0, 599.9, 599.9, 600.0]
        listener = ConsentListener(clock=lambda: times.pop(0) if times else 10_000.0)
        with self.assertRaises(GoogleError) as caught:
            listener.wait('state')
        self.assertEqual((times, caught.exception.code, caught.exception.message), ([], 'LOGIN_TIMEOUT', TIMEOUT_SENTENCE))
        self.assertEqual(CONSENT_SECONDS, 600)
        self.assertEqual(listener.socket.fileno(), -1)


class SavedStore:
    """One saved profile, ``sample``, bound to ACCOUNT; requirements mirror ProfileStore.require."""
    def __init__(self):
        self.binding = Binding('google', 'sample', 'established', 'isolated', '1' * 32, _new_identity(ACCOUNT))
        self.promoted = []

    @contextmanager
    def locked(self):
        yield

    def read(self, profile):
        return self.binding if profile == self.binding.profile else None

    def require(self, profile, *, established=True):
        if self.read(profile) is None:
            raise GoogleError('PROFILE_NOT_FOUND', 'The selected Google profile is not set up.')
        return self.binding

    def list_bindings(self):
        return [self.binding]

    def selected_config(self, binding):
        return Path('client_secret.json')

    def create_candidate(self, profile):
        return Candidate('0' * 32, Path('candidate'))

    def reusable_client(self, binding=None):
        return Path('client_secret.json')

    def install_client(self, candidate, source):
        pass

    def cleanup_candidate(self, profile, candidate):
        pass

    def promote(self, profile, candidate, account):
        self.promoted.append(account)
        self.binding = Binding('google', profile, 'established', 'isolated', candidate.identifier, self.binding.expected)
        return self.binding


class ScriptedOAuth:
    """Saved-login refresh and identity-bound login, scripted per test."""
    def __init__(self, log, refresh_errors, login_error):
        self.log, self.refresh_errors, self.login_error = log, refresh_errors, login_error
        self.deadline = Deadline()

    def refresh(self, values):
        self.log.append('refresh')
        if self.refresh_errors:
            raise self.refresh_errors.pop(0)
        return AccessGrant('access-alpha', ALL_SCOPES, values)

    def login(self, config):
        self.log.append('login')
        if self.login_error:
            raise self.login_error
        return AccessGrant('access-alpha', ALL_SCOPES, material('renewed'))

    def close(self):
        pass


class GoogleTaskRecoveryTests(unittest.TestCase):
    """A task renews a registered profile's saved login once, through cli.main, before it starts."""
    LABELS = ['gmail', 'labels', '--source', 'google', '--json']
    EXPIRED = 'LOGIN_REQUIRED'

    def run_command(self, argv, *, expired=False, login_error=None):
        store, backend, log, tasks = SavedStore(), FakeBackend(), [], []
        credentials = CredentialStore(backend=backend)
        credentials.write('sample', store.binding.generation, material())
        refresh_errors = [GoogleError(self.EXPIRED, 'The saved Google login expired.')] if expired else []
        components = SessionDependencies(
            store=store, credentials=credentials,
            oauth_factory=lambda budget: ScriptedOAuth(log, refresh_errors, login_error),
            api_factory=lambda token, budget: FakeApi(token, {'access-alpha': ACCOUNT}))
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch('packages.google_workspace.session._dependencies', return_value=components), \
                patch('packages.google_workspace.session.files',
                      SimpleNamespace(read_private=lambda *a, **k: CLIENT, StateError=files.StateError)), \
                patch('packages.google_workspace.cli._execute', lambda session, selected: tasks.append(session.profile) or {}), \
                redirect_stdout(stdout), redirect_stderr(stderr):
            code = main(argv)
        error = json.loads(stderr.getvalue())['error']['code'] if code else None
        return SimpleNamespace(code=code, error=error, log=log, tasks=tasks, promoted=store.promoted)

    def test_expired_login_is_renewed_once_then_the_task_runs(self):
        result = self.run_command([*self.LABELS, '--profile', 'sample'], expired=True)
        self.assertEqual((result.code, result.log, result.tasks, result.promoted),
                         (0, ['refresh', 'login', 'refresh'], ['sample'], [ACCOUNT]))

    def test_login_timeout_is_not_retried_and_the_task_does_not_run(self):
        result = self.run_command([*self.LABELS, '--profile', 'sample'], expired=True,
                                  login_error=GoogleError('LOGIN_TIMEOUT', TIMEOUT_SENTENCE))
        self.assertEqual((result.error, result.log, result.tasks), ('LOGIN_TIMEOUT', ['refresh', 'login'], []))

    def test_connection_check_never_starts_login(self):
        result = self.run_command(['auth', 'check', '--source', 'google', '--profile', 'sample', '--json'], expired=True)
        self.assertEqual((result.error, result.log), (self.EXPIRED, ['refresh']))

    def test_unregistered_address_is_the_missing_profile_error_without_login(self):
        result = self.run_command([*self.LABELS, '--profile', 'unregistered.person@example.org'])
        self.assertEqual((result.error, result.log, result.tasks), ('PROFILE_NOT_FOUND', [], []))


if __name__ == '__main__':
    unittest.main()
