"""Real synthetic subprocess regressions; never access OS credentials."""
from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

from packages.google_workspace._keychain_helper import perform
from packages.google_workspace._keychain_process import MAX_PROTOCOL_BYTES, run_helper, _command, _environment, _kill_and_reap
from packages.google_workspace.credentials import CredentialStore
from packages.google_workspace.errors import GoogleError
from packages.google_workspace.session import _CandidateCleanup, _cleanup, _dependencies, profile_action
from packages.google_workspace import test_infrastructure as infrastructure
from packages.google_workspace.test_infrastructure import FakeBackend, FakeOAuth, material
from packages.google_workspace.transport import Deadline


def request(operation="read"):
    result = {"version": 1, "operation": operation, "profile": "alpha", "generation": "a" * 32}
    if operation == "write":
        result["material"] = material("synthetic-private-secret")
    return result


class KeychainProtocolTests(unittest.TestCase):
    def test_helper_accepts_only_exact_profile_generation_protocol(self):
        backend = FakeBackend()
        good = request("write")
        self.assertEqual(perform(good, backend=backend)["status"], "written")
        self.assertEqual(perform(request(), backend=backend)["material"]["refresh_token"], "synthetic-private-secret")
        self.assertEqual(perform(request("delete"), backend=backend)["status"], "deleted")
        self.assertEqual(perform(request(), backend=backend)["status"], "missing")
        original_calls = (len(backend.reads), len(backend.writes), len(backend.deletes))
        for value in (None, {**good, "service": "other-account"}, {**good, "backend": "plaintext"},
                      {**good, "version": True}, {**good, "profile": "../alpha"}, {**good, "generation": "not-random"},
                      {**good, "operation": "export"}, {**good, "material": {**good["material"], "access_token": "never-store"}}):
            self.assertEqual(perform(value, backend=backend), {"version": 1, "status": "error"})
        self.assertEqual(original_calls, (len(backend.reads), len(backend.writes), len(backend.deletes)))

    def test_corrupt_saved_material_requires_login_while_backend_errors_remain_keychain_errors(self):
        backend = Mock()
        credentials = CredentialStore(backend=backend)
        for raw in ("{private-value", json.dumps({"refresh_token": "private-value"}),
                    json.dumps({**material(), "scopes": []})):
            backend.get_password.return_value = raw
            with self.assertRaises(GoogleError) as caught:
                credentials.read("alpha", "a" * 32, deadline=Deadline())
            self.assertEqual(caught.exception.code, "LOGIN_REQUIRED")
            self.assertIn("auth login", str(caught.exception))
            self.assertNotIn("private-value", str(caught.exception))
        backend.get_password.side_effect = RuntimeError("private-value")
        with self.assertRaises(GoogleError) as caught:
            credentials.read("alpha", "a" * 32, deadline=Deadline())
        self.assertEqual(caught.exception.code, "KEYCHAIN_ERROR")
        self.assertNotIn("private-value", str(caught.exception))

    def test_ambiguous_delete_error_has_no_followup_lookup(self):
        from keyring.errors import PasswordDeleteError
        backend = Mock()
        backend.delete_password.side_effect = PasswordDeleteError("private-value")
        result = perform(request("delete"), backend=backend)
        self.assertEqual(result, {"version": 1, "status": "error"})
        backend.delete_password.assert_called_once()
        backend.get_password.assert_not_called()

    def test_parent_validates_entire_response_and_no_secret_error_details(self):
        for value in ({"version": True, "status": "missing"}, {"version": 1, "status": []}, {"version": 1, "status": {}},
                      {"version": 1, "status": "missing", "message": "private-value"},
                      {"version": 1, "status": "found", "material": "private-value"},
                      {"version": 1, "status": "found", "material": {**material(), "access_token": "private-value"}},
                      {"version": 2, "status": "written"}):
            credentials = CredentialStore(runner=lambda payload, deadline, response=value: response)
            with self.assertRaises(GoogleError) as caught:
                credentials.read("alpha", "a" * 32, deadline=Deadline())
            self.assertEqual(caught.exception.code, "KEYCHAIN_ERROR")
            self.assertNotIn("private-value", str(caught.exception))
        for status in ("deleted", "missing"):
            runner = Mock(return_value={"version": 1, "status": status})
            self.assertTrue(CredentialStore(runner=runner).delete_candidate("alpha", "a" * 32, deadline=Deadline()))
            runner.assert_called_once()

    def test_fixed_interpreter_and_controlled_environment_have_no_credential_override(self):
        command = _command()
        self.assertEqual(command[:6], [sys.executable, "-I", "-B", "-X", "utf8", "-c"])
        self.assertIn("_keychain_helper", command[-1])
        self.assertEqual(_environment({"HOME": "/device", "DBUS_SESSION_BUS_ADDRESS": "session", "PYTHONPATH": "private", "PYTHONHOME": "private",
                                       "KEYCHAIN_PATH": "private", "GOOGLE_APPLICATION_CREDENTIALS": "private", "ANY_SECRET": "private", "HTTPS_PROXY": "private"}),
                         {"HOME": "/device", "DBUS_SESSION_BUS_ADDRESS": "session"})


class KeychainProcessTests(unittest.TestCase):
    def child(self, program, payload=None, seconds=1):
        handles = []
        original_popen = subprocess.Popen
        def launch(*args, **kwargs):
            handle = original_popen(*args, **kwargs)
            handles.append(handle)
            self.assertTrue(kwargs["close_fds"])
            self.assertEqual(list(Path(kwargs["cwd"]).iterdir()), [])
            self.assertNotIn("synthetic-private-secret", repr(args))
            self.assertNotIn("synthetic-private-secret", repr(kwargs["env"]))
            return handle
        with patch("packages.google_workspace._keychain_process._command", return_value=[sys.executable, "-I", "-c", program]), patch("packages.google_workspace._keychain_process.subprocess.Popen", side_effect=launch):
            started = time.monotonic()
            try:
                result = run_helper(payload or request(), Deadline(seconds))
                return result
            finally:
                self.assertLess(time.monotonic() - started, seconds + .3)
                self.assertEqual(len(handles), 1)
                self.assertIsNotNone(handles[0].poll(), "Owned helper must be reaped before returning")
                self.assertTrue(all(stream.closed for stream in (handles[0].stdin, handles[0].stdout, handles[0].stderr)))

    def test_private_stdin_stdout_roundtrip_and_single_process(self):
        value = self.child("import json,sys; v=json.load(sys.stdin); print(json.dumps({'version':1,'status':'found','material':v['material']}))", request("write"))
        self.assertEqual(value["material"]["refresh_token"], "synthetic-private-secret")

    def test_blocked_native_call_and_blocked_stdin_are_bounded(self):
        for payload in (request(), {"pad": "x" * (MAX_PROTOCOL_BYTES - 100)}):
            with self.assertRaises(GoogleError) as caught:
                self.child("import time; time.sleep(30)", payload, seconds=.45)
            self.assertEqual(caught.exception.code, "KEYCHAIN_TIMEOUT")

    def test_oversized_stdout_stderr_malformed_and_failure_are_bounded_redacted(self):
        programs = ["import os,time; os.write(1,b'private-value'*50000); time.sleep(30)",
                    "import os,time; os.write(2,b'private-value'*50000); time.sleep(30)",
                    "print('private-value')", "print('{\"version\":NaN}')", "raise RuntimeError('private-value')"]
        for program in programs:
            output, error = io.StringIO(), io.StringIO()
            with redirect_stdout(output), redirect_stderr(error), self.assertRaises(GoogleError) as caught:
                self.child(program)
            self.assertEqual(caught.exception.code, "KEYCHAIN_ERROR")
            self.assertNotIn("private-value", str(caught.exception))
            self.assertEqual(output.getvalue() + error.getvalue(), "")

    @unittest.skipIf(os.name == "nt", "POSIX flock and killpg process ownership check")
    def test_descendant_holding_both_pipes_is_killed_without_inherited_pipe_hang(self):
        import fcntl
        with tempfile.TemporaryDirectory() as directory:
            marker, lock = Path(directory) / "child", Path(directory) / "lock"
            child = f"import fcntl,time,os; from pathlib import Path; f=open({str(lock)!r},'w'); fcntl.flock(f,fcntl.LOCK_EX); Path({str(marker)!r}).write_text(str(os.getpid())); time.sleep(30)"
            parent = f"import subprocess,sys,time; from pathlib import Path; subprocess.Popen([sys.executable,'-c',{child!r}]);\nwhile not Path({str(marker)!r}).exists(): time.sleep(.005)\n"
            try:
                with self.assertRaises(GoogleError) as caught:
                    self.child(parent, seconds=.7)
                self.assertEqual(caught.exception.code, "KEYCHAIN_TIMEOUT")
                self.assertTrue(marker.exists())
                with lock.open("a") as stream:
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                if marker.exists():
                    try:
                        os.kill(int(marker.read_text()), signal.SIGKILL)
                    except ProcessLookupError:
                        pass

    def test_cancellation_kills_and_reaps_running_child(self):
        real_sleep = time.sleep
        signalled = [False]
        def cancel(seconds):
            if not signalled[0]:
                signalled[0] = True
                raise KeyboardInterrupt
            return real_sleep(seconds)
        with patch("packages.google_workspace._keychain_process.time.sleep", side_effect=cancel), self.assertRaises(GoogleError) as caught:
            self.child("import time; time.sleep(30)", seconds=.8)
        self.assertEqual(caught.exception.code, "KEYCHAIN_CANCELLED")

    def test_real_private_helper_rejects_protocol_before_loading_any_backend(self):
        # This is the real shipped helper in the locked runtime, but an invalid
        # operation guarantees no backend construction or credential access.
        self.assertEqual(run_helper({"version": 1, "operation": "invalid"}, Deadline(5)), {"version": 1, "status": "error"})


class KeychainCleanupTests(unittest.TestCase):
    setUp = infrastructure.InfrastructureTest.setUp
    tearDown = infrastructure.InfrastructureTest.tearDown
    establish = infrastructure.InfrastructureTest.establish
    kwargs = infrastructure.InfrastructureTest.kwargs
    manifest = infrastructure.InfrastructureTest.manifest

    def test_cancelled_write_returns_without_native_cleanup(self):
        first = self.establish()
        original_popen = subprocess.Popen
        handles, calls = [], []
        real_sleep = time.sleep
        signalled = False
        def cancel_once(seconds):
            nonlocal signalled
            if not signalled:
                signalled = True
                raise KeyboardInterrupt
            return real_sleep(seconds)
        def launch(*args, **kwargs):
            child = original_popen(*args, **kwargs)
            handles.append(child)
            return child
        def runner(value, deadline):
            calls.append(value["operation"])
            with patch("packages.google_workspace._keychain_process._command", return_value=[sys.executable, "-I", "-c", "import time; time.sleep(30)"]), patch("packages.google_workspace._keychain_process.subprocess.Popen", side_effect=launch), patch("packages.google_workspace._keychain_process.time.sleep", side_effect=cancel_once):
                return run_helper(value, deadline)
        kwargs = self.kwargs()
        kwargs["credentials"] = CredentialStore(runner=runner)
        with self.assertRaises(GoogleError) as caught:
            profile_action("login", source="google", profile="alpha", **kwargs)
        self.assertEqual(caught.exception.code, "KEYCHAIN_CANCELLED")
        self.assertEqual(calls, ["write"])
        self.assertIsNotNone(handles[0].poll())
        self.assertEqual(self.store.require("alpha"), first)
        self.assertEqual(len(list((self.manifest().parent / "candidates").iterdir())), 1)

    @unittest.skipIf(os.name == "nt", "POSIX session ownership of the inherited pipes")
    def test_first_interrupt_during_pipe_drain_is_cancellation_without_native_cleanup(self):
        first = self.establish()
        calls = []
        real_sleep = time.sleep
        draining = signalled = False
        # The write fails on oversized stderr while a descendant outside the helper's process group
        # still holds both pipes, so the drain is waiting when the only interrupt arrives.
        program = ("import os,subprocess,sys,time\n"
                   "subprocess.Popen([sys.executable,'-c','import time; time.sleep(.3)'], start_new_session=True)\n"
                   "os.write(2,b'x'*9000)\ntime.sleep(30)\n")
        def reap(process, ends):
            nonlocal draining
            draining = True
            return _kill_and_reap(process, ends)
        def interrupt_drain_once(seconds):
            nonlocal signalled
            if draining and not signalled:
                signalled = True
                raise KeyboardInterrupt
            return real_sleep(seconds)
        def runner(value, deadline):
            calls.append(value["operation"])
            with patch("packages.google_workspace._keychain_process._command", return_value=[sys.executable, "-I", "-c", program]), patch("packages.google_workspace._keychain_process._kill_and_reap", side_effect=reap), patch("packages.google_workspace._keychain_process.time.sleep", side_effect=interrupt_drain_once):
                return run_helper(value, deadline)
        kwargs = self.kwargs()
        kwargs["credentials"] = CredentialStore(runner=runner)
        with self.assertRaises(GoogleError) as caught:
            profile_action("login", source="google", profile="alpha", **kwargs)
        self.assertTrue(signalled)
        self.assertEqual(caught.exception.code, "KEYCHAIN_CANCELLED")
        self.assertEqual(calls, ["write"])
        self.assertEqual(self.store.require("alpha"), first)
        self.assertEqual(len(list((self.manifest().parent / "candidates").iterdir())), 1)

    def test_failed_delete_retains_metadata_and_outer_login_cannot_erase_it(self):
        first = self.establish()
        self.backend.failure = "write"
        self.backend.delete_password = Mock(side_effect=RuntimeError("locked-private"))
        with self.assertRaises(GoogleError):
            profile_action("login", source="google", profile="alpha", **self.kwargs())
        candidates = list((self.manifest().parent / "candidates").iterdir())
        self.assertEqual(len(candidates), 1)
        self.assertEqual(self.store.require("alpha"), first)
        self.assertEqual(len(self.backend.values), 2)
        self.backend.delete_password.assert_called_once()

    def test_repeated_cleanup_with_same_owner_and_expired_budget_retains_candidate(self):
        self.establish()
        candidate = self.store.create_candidate("alpha")
        owner = _CandidateCleanup()
        credentials = CredentialStore(runner=Mock(side_effect=GoogleError("KEYCHAIN_TIMEOUT", "Storage unavailable.")))
        components = _dependencies(store=self.store, credentials=credentials)
        deadline = Deadline()
        self.assertFalse(_cleanup(components, "alpha", candidate, deadline, secret_attempted=True, ownership=owner))
        self.assertFalse(_cleanup(components, "alpha", candidate, deadline, secret_attempted=False, ownership=owner))
        self.assertTrue(candidate.path.exists())
        credentials._runner.assert_called_once()
        expired = Deadline(.001)
        time.sleep(.002)
        self.assertFalse(_cleanup(components, "alpha", candidate, expired, secret_attempted=True))
        credentials._runner.assert_called_once()
        self.assertTrue(candidate.path.exists())

    def test_write_before_timeout_retains_unconfirmed_candidate_and_old_selection(self):
        first = self.establish()
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / "committed"
            program = ("import json,sys,time; from pathlib import Path; v=json.load(sys.stdin); "
                       f"Path({str(marker)!r}).write_text('committed'); time.sleep(30)")
            calls, handles = [], []
            original_popen = subprocess.Popen
            def launch(*args, **kwargs):
                child = original_popen(*args, **kwargs)
                handles.append(child)
                return child
            def runner(value, deadline):
                calls.append(value["operation"])
                with patch("packages.google_workspace._keychain_process._command", return_value=[sys.executable, "-I", "-c", program]), patch("packages.google_workspace._keychain_process.subprocess.Popen", side_effect=launch):
                    return run_helper(value, deadline)
            oauth = FakeOAuth()
            oauth.deadline = Deadline(.6)
            kwargs = self.kwargs(oauth)
            kwargs["credentials"] = CredentialStore(runner=runner)
            with self.assertRaises(GoogleError) as caught:
                profile_action("login", source="google", profile="alpha", **kwargs)
            self.assertEqual(caught.exception.code, "KEYCHAIN_TIMEOUT")
            self.assertTrue(marker.exists())
            self.assertEqual(self.store.require("alpha"), first)
            self.assertEqual(len(list((self.manifest().parent / "candidates").iterdir())), 1)
            self.assertEqual(calls[0], "write")
            self.assertLessEqual(len(calls), 2)  # At most one exact candidate cleanup.
            self.assertTrue(all(child.poll() is not None for child in handles))
            self.assertEqual(len(self.backend.values), 1)


if __name__ == "__main__":
    unittest.main()
