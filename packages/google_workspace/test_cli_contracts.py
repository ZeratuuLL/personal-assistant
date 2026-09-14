"""Keep existing user-facing recovery and edit preview contracts covered."""
from contextlib import redirect_stderr, redirect_stdout
import io
import unittest
from unittest.mock import patch

from packages.google_workspace import calendar_events as calendar
from packages.google_workspace.cli import main, render
from packages.google_workspace.errors import GoogleError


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


if __name__ == '__main__':
    unittest.main()
