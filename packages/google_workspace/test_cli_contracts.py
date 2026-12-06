"""Keep existing user-facing recovery and edit preview contracts covered."""
from contextlib import contextmanager, redirect_stderr, redirect_stdout
import http.client
import io
import json
from pathlib import Path
import re
import socket
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import httpx

from packages.device_state import files
from packages.google_workspace import calendar_events as calendar
from packages.google_workspace.cli import main, render
from packages.google_workspace.credentials import CredentialStore
from packages.google_workspace.errors import GoogleError
from packages.google_workspace.oauth import AccessGrant, ConsentListener, OAuthClient, TOKEN_URI
from packages.google_workspace.profiles import Binding, Candidate, _new_identity
from packages.google_workspace.session import SessionDependencies
from packages.google_workspace.test_infrastructure import ALL_SCOPES, FakeApi, FakeBackend, material
from packages.google_workspace.transport import Deadline

TIMEOUT_SENTENCE = ('Human login is still needed. This attempt timed out after 10 minutes. '
                    'Make sure the person is available to sign in before calling this tool again.')
ACCOUNT = 'person@example.com'
GRANTED = 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar'
CLIENT = json.dumps({'installed': {
    'client_id': 'client.apps.googleusercontent.com', 'client_secret': 'client-private', 'project_id': 'project',
    'auth_uri': 'https://accounts.google.com/o/oauth2/auth', 'token_uri': TOKEN_URI,
}}).encode()
EARLIER = 180.0  # simulated earlier work in the command before the consent prompt
WINDOW = 600.0  # A1: ten minutes after the consent prompt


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


class Clock:
    """Controlled monotonic clock shared by the consent listener and every Deadline."""
    def __init__(self):
        self.value = 0.0

    def __call__(self):
        return self.value


class PromptStream(io.StringIO):
    """Standard error that records the simulated time of each consent prompt."""
    def __init__(self, clock):
        super().__init__()
        self.clock, self.prompts = clock, []

    def write(self, text):
        if 'Open Google consent' in text:
            self.prompts.append(self.clock())
        return super().write(text)


class PolledSocket:
    """The listener's accept polling on the controlled clock.

    Each idle poll advances the clock by the listener's own poll timeout. At a
    scheduled simulated time a real HTTP request reaches the real loopback socket,
    so callback parsing, replies and closing remain the listener's own code.
    """
    def __init__(self, real, host, clock, events):
        self.real, self.host, self.clock, self.events = real, host, clock, list(events)
        self.state, self.timeout, self.polls, self.threads, self.replies = None, None, 0, [], []

    def settimeout(self, value):
        self.timeout = value

    def accept(self):
        if self.events and self.clock() >= self.events[0][0]:
            _, action = self.events.pop(0)
            if action == 'interrupt':
                raise KeyboardInterrupt
            target = action if isinstance(action, str) else '/oauth2/callback?' + '&'.join(
                f'{key}={value}' for key, value in {'state': self.state, **action}.items())
            thread = threading.Thread(target=self._send, args=(target,), daemon=True)
            thread.start()
            self.threads.append(thread)
            self.real.settimeout(5)
            return self.real.accept()
        self.polls += 1
        self.clock.value += self.timeout
        raise socket.timeout

    def _send(self, target):
        client = http.client.HTTPConnection(self.host, timeout=5)
        try:
            client.request('GET', target)
            self.replies.append(client.getresponse().status)
        except OSError:
            self.replies.append(None)
        finally:
            client.close()

    def close(self):
        self.real.close()


class FakeStore:
    """In-memory profile metadata with an observable device lock."""
    def __init__(self):
        self.lock_held, self.lock_entries = False, 0
        self.promoted, self.cleaned = [], []

    @contextmanager
    def locked(self):
        if self.lock_held:
            raise GoogleError('BUSY', 'Synthetic lock is already held.')
        self.lock_held, self.lock_entries = True, self.lock_entries + 1
        try:
            yield
        finally:
            self.lock_held = False

    def reserve(self, profile, account):
        return Binding('google', profile, 'pending', None, None, _new_identity(account))

    def require(self, profile, *, established=True):
        return Binding('google', profile, 'pending', None, None, _new_identity(ACCOUNT))

    def create_candidate(self, profile):
        return Candidate('0' * 32, Path('candidate'))

    def reusable_client(self, binding=None):
        return Path('client_secret.json')

    def install_client(self, candidate, source):
        pass

    def cleanup_candidate(self, profile, candidate):
        self.cleaned.append(candidate.identifier)

    def read(self, profile):
        return None

    def promote(self, profile, candidate, account):
        self.promoted.append(account)
        return SimpleNamespace(mode='isolated')


class GoogleLoginWindowTests(unittest.TestCase):
    """A1 LW-5 through cli.main: consent ends 10 minutes after the consent prompt.

    The real OAuthClient, InstalledAppFlow and ConsentListener (with its loopback
    socket) run; the clock, the listener's accept polling, the opener, the OAuth
    transport, the credential backend, the profile metadata and the Gmail identity
    read are the existing test seams. Every Deadline shares the controlled clock.
    """
    COMMANDS = {
        'auth login': ['auth', 'login', '--source', 'google', '--profile', 'sample'],
        'profile setup': ['profile', 'setup', '--source', 'google', '--profile', 'sample', '--account', ACCOUNT],
    }

    def run_command(self, command, events, *, json_output=False, token=None, signed_in=ACCOUNT):
        clock = Clock()
        store, backend = FakeStore(), FakeBackend()
        listeners, sockets, openings, token_requests, deadlines = [], [], [], [], []

        def deadline(*args, **kwargs):
            value = Deadline(*args, clock=clock, **kwargs)
            deadlines.append(value)
            return value

        def make_listener():
            listener = ConsentListener(clock=clock)
            polled = PolledSocket(listener.socket, listener.host, clock, events)
            listener.socket = polled
            wait = listener.wait

            def recorded_wait(state):
                polled.state = state
                return wait(state)
            listener.wait = recorded_wait
            listeners.append(listener)
            sockets.append(polled)
            return listener

        def handler(request):
            token_requests.append(request)
            if token:
                return token(request)
            return httpx.Response(200, json={'access_token': 'access-alpha', 'refresh_token': 'refresh-private',
                                             'token_type': 'Bearer', 'expires_in': 3600, 'scope': GRANTED})

        def read_client(path, limit=None, **_):
            clock.value += EARLIER  # earlier work in this command, after its 120-second budget began
            return CLIENT

        components = SessionDependencies(
            store=store, credentials=CredentialStore(backend=backend),
            oauth_factory=lambda budget: OAuthClient(deadline=budget, transport=httpx.MockTransport(handler),
                                                     opener=openings.append, listener_factory=make_listener),
            api_factory=lambda value, budget: FakeApi(value, {'access-alpha': signed_in}))
        stderr, stdout = PromptStream(clock), io.StringIO()
        with patch('packages.google_workspace.session._dependencies', return_value=components), \
                patch('packages.google_workspace.session.Deadline', deadline), \
                patch('packages.google_workspace.oauth.Deadline', deadline), \
                patch('packages.google_workspace.session.files',
                      SimpleNamespace(read_private=read_client, StateError=files.StateError)), \
                redirect_stdout(stdout), redirect_stderr(stderr):
            code = main([*self.COMMANDS[command], *(['--json'] if json_output else [])])
        for polled in sockets:
            for thread in polled.threads:
                thread.join(5)
        return SimpleNamespace(code=code, stdout=stdout.getvalue(), stderr=stderr.getvalue(), clock=clock,
                               prompts=stderr.prompts, store=store, backend=backend, listeners=listeners,
                               sockets=sockets, openings=openings, token_requests=token_requests,
                               deadlines=deadlines)

    def assert_released(self, result):
        self.assertEqual(len(result.listeners), 1)
        self.assertEqual(result.sockets[0].real.fileno(), -1)
        self.assertFalse(result.store.lock_held)
        self.assertEqual(result.store.lock_entries, 1)
        self.assertEqual(len(result.prompts), 1)
        self.assertEqual(len(result.openings), 1)

    def assert_timed_out(self, result):
        self.assertEqual(result.code, 1)
        self.assertEqual(result.prompts, [EARLIER])
        elapsed = result.clock() - result.prompts[0]
        self.assertGreaterEqual(elapsed, 599.0)
        self.assertEqual(elapsed, WINDOW)
        self.assertEqual(result.stderr.count(TIMEOUT_SENTENCE), 1)
        self.assertNotIn('DEADLINE_EXCEEDED', result.stderr)
        self.assertIsNone(re.search(r'\b(5|15|20|five|fifteen|twenty)[ -]minute', result.stderr, re.I))
        self.assertEqual(result.stdout, '')
        # T24: nothing further for this profile, and everything owned is released.
        self.assertEqual(result.token_requests, [])
        self.assertEqual(result.backend.writes, [])
        self.assertEqual(result.store.promoted, [])
        self.assert_released(result)

    def test_t21a_consent_completed_at_9_59_is_accepted_after_outer_budget_ended(self):
        for command in self.COMMANDS:
            with self.subTest(command=command):
                result = self.run_command(command, [(EARLIER + 599.0, {'code': 'authorization-private'})])
                self.assertEqual(result.code, 0, result.stderr)
                self.assertEqual(result.prompts, [EARLIER])
                self.assertEqual(result.clock() - result.prompts[0], 599.0)
                self.assertEqual(result.sockets[0].replies, [200])
                self.assertIn('established', result.stdout)
                # The command's 120-second budget that began before the prompt had
                # ended long before consent; it did not end consent.
                self.assertLess(result.deadlines[0].ends, EARLIER + 599.0)
                self.assertEqual(len(result.token_requests), 1)
                self.assertEqual(len(result.backend.writes), 1)
                self.assertEqual(result.store.promoted, [ACCOUNT])
                for text in (result.stdout, result.stderr):
                    self.assertNotIn('LOGIN_TIMEOUT', text)
                    self.assertNotIn(TIMEOUT_SENTENCE, text)
                    self.assertNotIn('DEADLINE_EXCEEDED', text)
                self.assert_released(result)

    def test_t21b_t22_t24_no_consent_times_out_ten_minutes_after_prompt(self):
        for command in self.COMMANDS:
            for json_output in (False, True):
                with self.subTest(command=command, json=json_output):
                    result = self.run_command(command, [], json_output=json_output)
                    self.assert_timed_out(result)
                    if json_output:
                        payload = json.loads(result.stderr[result.stderr.index('{\n'):])
                        self.assertEqual(payload['error']['code'], 'LOGIN_TIMEOUT')
                        self.assertEqual(payload['error']['message'], TIMEOUT_SENTENCE)
                    else:
                        self.assertIn('| LOGIN_TIMEOUT: ' + TIMEOUT_SENTENCE + '\n', result.stderr)

    def test_t21c_polling_and_rejected_callbacks_never_reset_the_window(self):
        stray = [(EARLIER + 60, '/favicon.ico'),
                 (EARLIER + 120, {'code': 'private', 'state': 'wrong'}),
                 (EARLIER + 240, {'error': 'access_denied', 'state': 'wrong'}),
                 (EARLIER + 360, {}),
                 (EARLIER + 480, {'code': 'again', 'state': 'stale'})]
        for command in self.COMMANDS:
            with self.subTest(command=command):
                result = self.run_command(command, stray)
                self.assertEqual(result.sockets[0].replies, [400] * 5)
                self.assertGreater(result.sockets[0].polls, 2000)  # normal 0.25-second polling throughout
                self.assertIn('LOGIN_TIMEOUT: ' + TIMEOUT_SENTENCE, result.stderr)
                self.assert_timed_out(result)

    def test_t23_other_endings_keep_their_codes(self):
        def network(request):
            raise httpx.ConnectError('offline')
        consent = {'code': 'authorization-private'}
        cases = [
            ('cancelled', [(EARLIER + 300, 'interrupt')], {}, 'LOGIN_CANCELLED'),
            ('declined', [(EARLIER + 300, {'error': 'access_denied'})], {}, 'LOGIN_DENIED'),
            ('network', [(EARLIER + 300, consent)], {'token': network}, 'NETWORK_ERROR'),
            ('wrong account', [(EARLIER + 599, consent)], {'signed_in': 'other@example.com'}, 'ACCOUNT_MISMATCH'),
        ]
        for name, events, options, expected in cases:
            for command in self.COMMANDS:
                with self.subTest(case=name, command=command):
                    result = self.run_command(command, events, **options)
                    self.assertEqual(result.code, 1)
                    self.assertIn(f'| {expected}: ', result.stderr)
                    self.assertNotIn('LOGIN_TIMEOUT', result.stderr)
                    self.assertNotIn(TIMEOUT_SENTENCE, result.stderr)
                    self.assertLess(result.clock() - result.prompts[0], WINDOW)
                    self.assertEqual(result.store.promoted, [])
                    self.assert_released(result)


class SavedStore(FakeStore):
    """One saved profile, ``sample``, bound to ACCOUNT; requirements mirror ProfileStore.require."""
    def __init__(self, state='established', version=2):
        super().__init__()
        self.binding = Binding('google', 'sample', state, 'isolated', '1' * 32, _new_identity(ACCOUNT), version)

    def read(self, profile):
        return self.binding if profile == self.binding.profile else None

    def require(self, profile, *, established=True):
        binding = self.read(profile)
        if binding is None:
            raise GoogleError('PROFILE_NOT_FOUND', 'The selected Google profile is not set up.')
        if established and binding.state != 'established':
            raise GoogleError('LOGIN_REQUIRED', 'This Google profile has no verified saved login; run auth login for it.')
        if established and binding.version == 1:
            raise GoogleError('REAUTHORIZATION_REQUIRED', 'Retired credentials; run auth login.')
        return binding

    def list_bindings(self):
        return [self.binding]

    def selected_config(self, binding):
        return Path('client_secret.json')

    def promote(self, profile, candidate, account):
        self.promoted.append(account)
        self.binding = Binding('google', profile, 'established', 'isolated', candidate.identifier,
                               self.binding.expected)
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
    """Node 6d: a task renews a registered profile's saved login once, before it starts.

    Through cli.main with the session's dependency seam: the real session, selection,
    verification, login and promotion code runs; refresh, login, the Gmail identity read and
    the task body are stand-ins that record what happened.
    """
    LABELS = ['gmail', 'labels', '--source', 'google', '--json']

    def run_cli(self, argv, *, store=None, refresh_errors=(), login_error=None, account=ACCOUNT, task_error=None):
        store = store or SavedStore()
        backend, log, tasks = FakeBackend(), [], []
        credentials = CredentialStore(backend=backend)
        credentials.write('sample', store.binding.generation, material())

        def execute(session, selected):
            tasks.append((session.profile, session.account, selected['action']))
            if task_error:
                raise task_error
            return {'operation': 'gmail.labels', 'labels': []}

        scripted = list(refresh_errors)
        components = SessionDependencies(
            store=store, credentials=credentials,
            oauth_factory=lambda budget: ScriptedOAuth(log, scripted, login_error),
            api_factory=lambda token, budget: FakeApi(token, {'access-alpha': account}))
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch('packages.google_workspace.session._dependencies', return_value=components), \
                patch('packages.google_workspace.session.files',
                      SimpleNamespace(read_private=lambda *a, **k: CLIENT, StateError=files.StateError)), \
                patch('packages.google_workspace.cli._execute', execute), \
                redirect_stdout(stdout), redirect_stderr(stderr):
            code = main(argv)
        return SimpleNamespace(code=code, stdout=stdout.getvalue(), stderr=stderr.getvalue(), log=log,
                               tasks=tasks, store=store, writes=backend.writes)

    def expired(self, code='LOGIN_REQUIRED'):
        return [GoogleError(code, 'The saved Google login expired; run auth login for this profile.')]

    def test_expired_saved_login_is_renewed_once_then_the_task_runs_once(self):
        for code in ('LOGIN_REQUIRED', 'SCOPE_REQUIRED'):
            with self.subTest(code=code):
                result = self.run_cli([*self.LABELS, '--profile', 'sample'], refresh_errors=self.expired(code))
                self.assertEqual(result.code, 0, result.stderr)
                self.assertEqual(result.log, ['refresh', 'login', 'refresh'])
                self.assertEqual(result.tasks, [('sample', ACCOUNT, 'labels')])
                self.assertEqual(result.store.promoted, [ACCOUNT])
                self.assertFalse(result.store.lock_held)

    def test_pending_and_retired_profiles_are_renewed_through_the_same_login(self):
        for store in (SavedStore(state='pending'), SavedStore(version=1)):
            with self.subTest(state=store.binding.state, version=store.binding.version):
                result = self.run_cli([*self.LABELS, '--profile', 'sample'], store=store)
                self.assertEqual(result.code, 0, result.stderr)
                self.assertEqual(result.log, ['login', 'refresh'])
                self.assertEqual(len(result.tasks), 1)

    def test_login_timeout_or_failure_ends_the_task_without_retry(self):
        for error in (GoogleError('LOGIN_TIMEOUT', TIMEOUT_SENTENCE), GoogleError('LOGIN_DENIED', 'Declined.'),
                      GoogleError('LOGIN_CANCELLED', 'Cancelled.')):
            with self.subTest(code=error.code):
                result = self.run_cli([*self.LABELS, '--profile', 'sample'], refresh_errors=self.expired(),
                                      login_error=error)
                self.assertEqual(result.code, 1)
                self.assertEqual(json.loads(result.stderr)['error']['code'], error.code)
                self.assertEqual(result.log, ['refresh', 'login'])
                self.assertEqual(result.tasks, [])
                self.assertEqual(result.store.promoted, [])

    def test_renewed_login_for_another_account_is_refused_and_nothing_runs(self):
        result = self.run_cli([*self.LABELS, '--profile', 'sample'], refresh_errors=self.expired(),
                              account='other@example.com')
        self.assertEqual(result.code, 1)
        self.assertEqual(json.loads(result.stderr)['error']['code'], 'ACCOUNT_MISMATCH')
        self.assertEqual(result.tasks, [])
        self.assertEqual(result.store.promoted, [])

    def test_other_failures_and_task_failures_never_start_login(self):
        network = self.run_cli([*self.LABELS, '--profile', 'sample'],
                               refresh_errors=[GoogleError('NETWORK_ERROR', 'Offline.')])
        self.assertEqual(json.loads(network.stderr)['error']['code'], 'NETWORK_ERROR')
        self.assertEqual((network.log, network.tasks), (['refresh'], []))
        # A failure after the task started is reported, never followed by login or a replay.
        dispatched = self.run_cli([*self.LABELS, '--profile', 'sample'],
                                  task_error=GoogleError('LOGIN_REQUIRED', 'Expired during the task.'))
        self.assertEqual(json.loads(dispatched.stderr)['error']['code'], 'LOGIN_REQUIRED')
        self.assertEqual(dispatched.log, ['refresh'])
        self.assertEqual(len(dispatched.tasks), 1)

    def test_connection_check_never_starts_login(self):
        result = self.run_cli(['auth', 'check', '--source', 'google', '--profile', 'sample', '--json'],
                              refresh_errors=self.expired())
        self.assertEqual(result.code, 1)
        self.assertEqual(json.loads(result.stderr)['error']['code'], 'LOGIN_REQUIRED')
        self.assertEqual(result.log, ['refresh'])
        pending = self.run_cli(['auth', 'check', '--source', 'google', '--profile', 'sample', '--json'],
                               store=SavedStore(state='pending'))
        self.assertEqual(json.loads(pending.stderr)['error']['code'], 'LOGIN_REQUIRED')
        self.assertEqual(pending.log, [])

    def test_unregistered_account_or_alias_is_the_missing_profile_error_without_login(self):
        for selector in ('unregistered.person@example.org', 'other_alias'):
            with self.subTest(selector='address' if '@' in selector else 'alias'):
                result = self.run_cli([*self.LABELS, '--profile', selector])
                self.assertEqual(result.code, 1)
                payload = json.loads(result.stderr)
                self.assertEqual(payload['error']['code'], 'PROFILE_NOT_FOUND')
                self.assertNotIn(selector if '@' in selector else 'unregistered', result.stderr)
                self.assertEqual((result.log, result.tasks, result.writes[1:]), ([], [], []))
                self.assertEqual(result.store.promoted, [])

    def test_registered_account_address_selects_its_own_profile(self):
        result = self.run_cli([*self.LABELS, '--profile', ACCOUNT.upper()])
        self.assertEqual(result.code, 0, result.stderr)
        self.assertEqual(result.tasks, [('sample', ACCOUNT, 'labels')])
        status = self.run_cli(['auth', 'status', '--source', 'google', '--profile', ACCOUNT, '--json'])
        self.assertEqual(json.loads(status.stdout)['profile'], 'sample')

    def test_setup_and_login_still_require_a_profile_alias(self):
        result = self.run_cli(['auth', 'login', '--source', 'google', '--profile', ACCOUNT, '--json'])
        self.assertEqual(result.code, 2)
        self.assertEqual(json.loads(result.stderr)['error']['code'], 'INVALID_PROFILE')
        self.assertEqual(result.log, [])


if __name__ == '__main__':
    unittest.main()
