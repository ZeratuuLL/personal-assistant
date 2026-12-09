"""CLI enrollment dispatch does not accept or print a secret."""
import contextlib
import io
import unittest
from unittest.mock import patch

from packages.agent import cli


class AuthCliTests(unittest.TestCase):
    def test_status_reports_enrollment_only_and_enroll_dispatches_without_key_argument(self):
        out = io.StringIO()
        with patch('packages.agent.credentials.credential_statuses', return_value={"openai": "enrolled", "anthropic": "not enrolled"}), contextlib.redirect_stdout(out):
            self.assertEqual(cli.main(["auth", "status"]), 0)
        self.assertEqual(out.getvalue(), "openai: enrolled\nanthropic: not enrolled\n")
        with patch('packages.agent.auth.enroll_api_key', return_value="enrolled") as enroll, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(cli.main(["auth", "enroll", "openai"]), 0)
        enroll.assert_called_once_with("openai")
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            cli.main(["auth", "enroll", "openai", "--key", "synthetic"])

    def test_nonterminal_enrollment_is_refused_without_reading_input(self):
        with patch('sys.stdin.isatty', return_value=False), patch('getpass.getpass') as prompt, contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(cli.main(["auth", "enroll", "anthropic"]), 1)
        prompt.assert_not_called()
