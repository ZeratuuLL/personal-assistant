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
from packages.google_workspace.oauth import ConsentListener, OAuthClient, TOKEN_URI
from packages.google_workspace.profiles import Binding, Candidate, _new_identity
from packages.google_workspace.session import SessionDependencies
from packages.google_workspace.test_infrastructure import FakeApi, FakeBackend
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


if __name__ == '__main__':
    unittest.main()
