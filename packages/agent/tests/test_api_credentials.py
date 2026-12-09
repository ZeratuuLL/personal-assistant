"""Credential boundary checks with synthetic stores only; no real key reads."""
import io
import json
import os
import pickle
import select
import subprocess
import sys
import time
import traceback
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from packages.agent import auth, credentials

SENTINEL = "synthetic-api-secret-never-display-7f91"
REPLACEMENT = "synthetic-api-secret-replacement-9ba2"


class MemoryStore:
    def __init__(self):
        self.values = {}
        self.references = []

    def get_password(self, service, account):
        self.references.append((service, account))
        return self.values.get(account)

    def set_password(self, service, account, value):
        self.references.append((service, account))
        self.values[account] = value


class CredentialsTests(unittest.TestCase):
    def setUp(self):
        self.store = MemoryStore()
        self.backend = patch.object(credentials, "_secure_backend", return_value=self.store).start()
        self.addCleanup(patch.stopall)

    def assert_safe_error(self, operation, error_type):
        with self.assertRaises(error_type) as caught:
            operation()
        error = caught.exception
        visible = "".join(traceback.format_exception(error)) + repr(error) + repr(vars(error))
        self.assertNotIn(SENTINEL, visible)
        self.assertIsNone(error.__context__)
        self.assertIsNone(error.__cause__)
        return error

    def test_missing_key_ignores_environment_and_has_required_outcome(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": SENTINEL, "ANTHROPIC_API_KEY": SENTINEL}):
            for provider in credentials.PROVIDERS:
                error = self.assert_safe_error(lambda: credentials.get_api_key(provider), credentials.ApiKeyRequired)
                self.assertEqual((error.code, str(error)), ("api_key_required", "API key required"))
        self.assertEqual(self.store.references, [(credentials.SERVICE, p) for p in credentials.PROVIDERS])

    def test_status_and_key_representation_never_display_or_serialize_secret(self):
        self.store.values["openai"] = SENTINEL
        output = io.StringIO()
        with redirect_stdout(output), redirect_stderr(output):
            statuses = credentials.credential_statuses()
            key = credentials.get_api_key("openai")
            print(key, repr(key), statuses)
        self.assertEqual(statuses, {"openai": "enrolled", "anthropic": "not enrolled"})
        self.assertNotIn(SENTINEL, output.getvalue() + json.dumps(statuses))
        self.assertEqual(key.reveal(), SENTINEL)
        for serialize in (json.dumps, pickle.dumps, vars):
            with self.subTest(serialize=serialize.__name__), self.assertRaises(TypeError) as caught:
                serialize(key)
            self.assertNotIn(SENTINEL, str(caught.exception))

    def test_next_read_sees_replacement_and_providers_remain_separate(self):
        self.store.values.update(openai=SENTINEL, anthropic=REPLACEMENT)
        first = credentials.get_api_key("openai")
        self.store.values["openai"] = REPLACEMENT
        self.assertEqual(credentials.get_api_key("openai").reveal(), REPLACEMENT)
        self.assertEqual(first.reveal(), SENTINEL)
        self.assertEqual(credentials.get_api_key("anthropic").reveal(), REPLACEMENT)
        self.assertEqual(self.backend.call_count, 3)

    def test_private_binding_is_versioned_and_stable_after_process_restart(self):
        expected = "api-key-binding-v1:c676924c83ef1db3bd21407d285ad40a2a70696a8c5dd0117b01a45e62d68a43"
        self.assertEqual(credentials.ApiKey(SENTINEL).private_binding("openai"), expected)
        # Fresh interpreters must agree without a process-local salt/hash seed.
        # Synthetic input travels on stdin; no key is put in argv/environment.
        script = """
import json, sys
from packages.agent.credentials import ApiKey
provider, value = json.load(sys.stdin)
print(ApiKey(value).private_binding(provider))
"""
        for _ in range(2):
            result = subprocess.run([sys.executable, "-c", script],
                                    input=json.dumps(["openai", SENTINEL]), text=True,
                                    capture_output=True, check=True, timeout=5,
                                    cwd=Path(__file__).resolve().parents[3])
            self.assertEqual(result.stdout.strip(), expected)
            self.assertEqual(result.stderr, "")
            self.assertNotIn(SENTINEL, result.stdout)

    def test_private_binding_changes_on_rotation_and_separates_providers(self):
        self.store.values["openai"] = SENTINEL
        first = credentials.get_api_key("openai").private_binding("openai")
        self.store.values["openai"] = REPLACEMENT
        rotated = credentials.get_api_key("openai").private_binding("openai")
        other_provider = credentials.ApiKey(SENTINEL).private_binding("anthropic")
        self.assertEqual(len({first, rotated, other_provider}), 3)
        self.store.values["openai"] = SENTINEL
        self.assertEqual(credentials.get_api_key("openai").private_binding("openai"), first)

    def test_private_binding_uses_no_reveal_or_store_and_stays_out_of_public_values(self):
        key = credentials.ApiKey(SENTINEL)
        output = io.StringIO()
        with patch.object(credentials.ApiKey, "reveal", side_effect=AssertionError("HTTP only")), \
                redirect_stdout(output), redirect_stderr(output):
            binding = key.private_binding("openai")
            print(key, repr(key))
        self.backend.assert_not_called()
        self.assertNotIn(SENTINEL, binding)
        self.store.values["openai"] = SENTINEL
        visible = output.getvalue() + json.dumps(credentials.credential_statuses())
        self.assertNotIn(binding, visible)
        self.assertNotIn(SENTINEL, visible)
        with self.assertRaises(TypeError) as caught:
            pickle.dumps(key)
        self.assertNotIn(binding, str(caught.exception))
        self.assertNotIn(SENTINEL, str(caught.exception))

    def test_private_binding_rejects_invalid_provider_without_secret_error(self):
        key = credentials.ApiKey(SENTINEL)
        for provider in (SENTINEL, "OpenAI", "openai-api", "openai\0", "", None, [], {}):
            with self.subTest(provider_type=type(provider).__name__):
                self.assert_safe_error(lambda: key.private_binding(provider), credentials.InvalidProvider)
        self.backend.assert_not_called()

    def test_invalid_providers_fail_before_store_or_prompt(self):
        for provider in (SENTINEL, "OpenAI", "openai-api", "", None, [], {}):
            for operation in (credentials.get_api_key, credentials.credential_status, auth.enroll_api_key):
                with self.subTest(operation=operation.__name__):
                    self.assert_safe_error(lambda: operation(provider), credentials.InvalidProvider)
        self.backend.assert_not_called()

    def test_rejected_key_error_cannot_accept_provider_exception_text(self):
        error = credentials.ApiKeyRejected()
        self.assertEqual((error.code, str(error)), ("api_key_rejected", "API key rejected"))
        with self.assertRaises(TypeError):
            credentials.ApiKeyRejected(SENTINEL)

    def test_backend_failure_has_no_secret_exception_chain_or_fallback(self):
        self.backend.side_effect = RuntimeError(SENTINEL)
        self.assert_safe_error(lambda: credentials.get_api_key("openai"), credentials.CredentialError)
        self.assert_safe_error(credentials.credential_statuses, credentials.CredentialError)
        self.assert_safe_error(lambda: credentials._store_api_key("openai", SENTINEL), credentials.CredentialError)
        self.assertEqual(self.store.values, {})

    def test_read_and_write_failures_drop_secret_backend_errors(self):
        self.store.get_password = Mock(side_effect=RuntimeError(SENTINEL))
        self.store.set_password = Mock(side_effect=RuntimeError(SENTINEL))
        self.assert_safe_error(lambda: credentials.get_api_key("openai"), credentials.CredentialError)
        self.assert_safe_error(lambda: credentials._store_api_key("openai", SENTINEL), credentials.CredentialError)

    def test_malformed_store_values_fail_without_exposing_them(self):
        for value in ("", SENTINEL + "\n", SENTINEL + " ", "é", 123, {"key": SENTINEL}):
            self.store.values["openai"] = value
            self.assert_safe_error(lambda: credentials.get_api_key("openai"), credentials.InvalidApiKey)


class BackendSelectionTests(unittest.TestCase):
    def test_explicit_os_backends_without_discovery(self):
        cases = (("darwin", "keyring.backends.macOS", "Keyring"),
                 ("win32", "keyring.backends.Windows", "WinVaultKeyring"),
                 ("linux", "keyring.backends.SecretService", "Keyring"))
        for platform, module, name in cases:
            factory = Mock()
            with self.subTest(platform=platform), patch.dict(os.environ, {}, clear=True), \
                    patch.object(sys, "platform", platform), \
                    patch.dict(sys.modules, {module: SimpleNamespace(**{name: factory})}), \
                    patch("keyring.get_keyring") as discover:
                self.assertIs(credentials._secure_backend(), factory.return_value)
                factory.assert_called_once_with()
                discover.assert_not_called()
                if platform == "darwin":
                    self.assertIsNone(factory.return_value.keychain)

    def test_no_fallback_when_os_backend_is_unavailable(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(sys, "platform", "darwin"), \
                patch.dict(sys.modules, {"keyring.backends.macOS": SimpleNamespace(
                    Keyring=Mock(side_effect=RuntimeError(SENTINEL)))}), \
                patch("keyring.get_keyring") as discover:
            with self.assertRaises(credentials.CredentialError) as caught:
                credentials._secure_backend()
            discover.assert_not_called()
            self.assertIsNone(caught.exception.__context__)
            self.assertNotIn(SENTINEL, repr(caught.exception))
        with patch.object(sys, "platform", "unsupported-os"), self.assertRaises(credentials.CredentialError):
            credentials._secure_backend()

    def test_ambient_backend_selectors_are_refused_before_construction(self):
        for name in ("PYTHON_KEYRING_BACKEND", "KEYRING_PATH", "KEYCHAIN_PATH", "KEYRING_PROPERTY_KEYCHAIN"):
            factory = Mock()
            with patch.dict(os.environ, {name: SENTINEL}, clear=True), \
                    patch.dict(sys.modules, {"keyring.backends.macOS": SimpleNamespace(Keyring=factory)}), \
                    self.assertRaises(credentials.CredentialError) as caught:
                credentials._secure_backend()
            factory.assert_not_called()
            self.assertNotIn(SENTINEL, repr(caught.exception))


class EnrollmentTests(unittest.TestCase):
    def setUp(self):
        self.store = MemoryStore()
        patch.object(credentials, "_secure_backend", return_value=self.store).start()
        self.addCleanup(patch.stopall)

    def test_hidden_prompt_stores_only_selected_provider_and_returns_status(self):
        with patch.object(sys.stdin, "isatty", return_value=True), \
                patch.object(sys.stderr, "isatty", return_value=True), \
                patch.object(auth.getpass, "getpass", return_value=SENTINEL) as prompt:
            status = auth.enroll_api_key("anthropic")
        prompt.assert_called_once_with("anthropic API key: ")
        self.assertEqual(status, "enrolled")
        self.assertEqual(self.store.values, {"anthropic": SENTINEL})
        self.assertEqual(self.store.references, [(credentials.SERVICE, "anthropic")])

    def test_redirected_input_or_prompt_never_reads_key(self):
        for stdin_tty, stderr_tty in ((False, True), (True, False), (False, False)):
            with patch.object(sys.stdin, "isatty", return_value=stdin_tty), \
                    patch.object(sys.stderr, "isatty", return_value=stderr_tty), \
                    patch.object(auth.getpass, "getpass") as prompt, self.assertRaises(auth.EnrollmentError):
                auth.enroll_api_key("openai")
            prompt.assert_not_called()
        self.assertEqual(self.store.values, {})

    def test_getpass_echoed_fallback_is_stopped_before_reading(self):
        with patch.object(sys.stdin, "isatty", return_value=True), \
                patch.object(sys.stderr, "isatty", return_value=True), \
                patch.object(auth.getpass, "getpass", side_effect=auth.getpass.fallback_getpass), \
                patch.object(auth.getpass, "_raw_input") as read, self.assertRaises(auth.EnrollmentError):
            auth.enroll_api_key("openai")
        read.assert_not_called()
        self.assertEqual(self.store.values, {})

    def test_prompt_failure_and_cancel_leave_store_untouched(self):
        for failure in (EOFError(SENTINEL), OSError(SENTINEL), KeyboardInterrupt):
            with patch.object(sys.stdin, "isatty", return_value=True), \
                    patch.object(sys.stderr, "isatty", return_value=True), \
                    patch.object(auth.getpass, "getpass", side_effect=failure), \
                    self.assertRaises(auth.EnrollmentError) as caught:
                auth.enroll_api_key("openai")
            self.assertIsNone(caught.exception.__context__)
            self.assertNotIn(SENTINEL, repr(caught.exception))
        self.assertEqual(self.store.values, {})

    def test_no_public_key_argument_and_no_empty_enrollment(self):
        with self.assertRaises(TypeError):
            auth.enroll_api_key("openai", SENTINEL)
        with patch.object(sys.stdin, "isatty", return_value=True), \
                patch.object(sys.stderr, "isatty", return_value=True), \
                patch.object(auth.getpass, "getpass", return_value=""), \
                self.assertRaises(credentials.InvalidApiKey):
            auth.enroll_api_key("openai")
        self.assertEqual(self.store.values, {})

    @unittest.skipUnless(os.name == "posix", "PTY hidden-input test requires POSIX")
    def test_real_terminal_prompt_disables_echo_and_restores_it(self):
        import pty
        import termios

        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        # The child has no real store and receives its synthetic key only on the
        # terminal after echo is off, never in argv/environment or a file.
        script = """
from unittest.mock import Mock, patch
from packages.agent import auth, credentials
with patch.object(credentials, '_secure_backend', return_value=Mock()) as backend:
    print(auth.enroll_api_key('openai'), flush=True)
    assert backend.return_value.set_password.call_count == 1
"""
        process = subprocess.Popen([sys.executable, "-c", script], stdin=slave, stdout=slave, stderr=slave,
                                   cwd=Path(__file__).resolve().parents[3], start_new_session=True)
        self.addCleanup(lambda: process.kill() if process.poll() is None else None)
        output = b""
        deadline = time.monotonic() + 5
        while b"openai API key: " not in output and time.monotonic() < deadline:
            if select.select([master], [], [], 0.1)[0]:
                output += os.read(master, 4096)
        self.assertIn(b"openai API key: ", output)
        self.assertFalse(termios.tcgetattr(slave)[3] & termios.ECHO)
        os.write(master, (SENTINEL + "\n").encode())
        self.assertEqual(process.wait(timeout=5), 0)
        while select.select([master], [], [], 0.1)[0]:
            output += os.read(master, 4096)
        self.assertTrue(termios.tcgetattr(slave)[3] & termios.ECHO)
        self.assertIn(b"enrolled", output)
        self.assertNotIn(SENTINEL.encode(), output)


if __name__ == "__main__":
    unittest.main()
