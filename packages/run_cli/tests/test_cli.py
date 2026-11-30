"""The executable: request modes, administrative modes and the check pass-through."""
import io
import json
import os
import subprocess
import sys
import types

from packages.run_cli import cli, results, store

from . import REPO_ROOT
from .fixtures.exec.support import ExecTestCase

REJ_U = results.unsupported_command()
PAYLOAD_WORDS = ["./bin/fixture-tool", "call", "some-tool", "--intent", "read", "--arguments-file", "-"]


class TtyInput(io.StringIO):
    def isatty(self):
        return True


class ExplodingInput(io.StringIO):
    def read(self, *args):
        raise AssertionError("standard input must not be read")


class CliTestCase(ExecTestCase):
    def run_cli(self, argv, stdin_text="", stdin=None):
        out, err = io.StringIO(), io.StringIO()
        code = cli.main(argv, stdin=stdin if stdin is not None else io.StringIO(stdin_text),
                        stdout=out, stderr=err, backend=self.backend)
        return code, out.getvalue(), err.getvalue()

    def request(self, argv, stdin_text="", stdin=None) -> dict:
        code, out, _err = self.run_cli(argv, stdin_text, stdin)
        self.assertEqual(code, 0)
        self.assertTrue(out.endswith("\n"))
        self.assertEqual(out.count("\n"), 1, out)
        result = json.loads(out)
        self.assertEqual(out, results.dumps(result) + "\n")
        return result


class RequestModeTest(CliTestCase):
    def test_words_run_the_command_and_print_one_canonical_line(self):
        result = self.request(["bin/fixture-tool", "record", "a b", "--name", "it's", "--flag"])
        self.assertEqual(result, {"status": "completed", "exit_code": 0, "output": {"probe": True}})
        self.assertEqual([launch["argv"] for launch in self.launches()],
                         [["record", "a b", "--name", "it's", "--flag"]])

    def test_rejections_print_the_exact_baseline_text(self):
        code, out, _ = self.run_cli(["bin/fixture-tool", "nope"])
        self.assertEqual((code, out), (0, results.dumps(REJ_U) + "\n"))
        self.assertEqual(self.request(["bin/fixture-tool", "record", "--bogus"]),
                         results.invalid_parameter("--bogus"))
        self.assertEqual(self.request([]), REJ_U)
        self.assertEqual(self.request(["--help"]), REJ_U)
        self.assertEqual(self.launches(), [])

    def test_payload_from_standard_input(self):
        result = self.request(PAYLOAD_WORDS, '{"id": "PAGE", "text": "東京"}\n')
        self.assertEqual(result["status"], "completed")
        self.assertEqual(json.loads(self.launches()[0]["stdin"]), {"id": "PAGE", "text": "東京"})

    def test_payload_rules_hold_for_empty_non_json_and_terminal_input(self):
        rej = results.invalid_parameter("--arguments-file")
        self.assertEqual(self.request(PAYLOAD_WORDS, ""), rej)
        self.assertEqual(self.request(PAYLOAD_WORDS, "not json"), rej)
        self.assertEqual(self.request(PAYLOAD_WORDS, "[1, 2]"), rej)
        self.assertEqual(self.request(PAYLOAD_WORDS, stdin=TtyInput('{"id": 1}')), rej)
        self.assertEqual(self.launches(), [])

    def test_standard_input_is_not_read_without_a_payload_value(self):
        result = self.request(["bin/fixture-tool", "record"], stdin=ExplodingInput())
        self.assertEqual(result["status"], "completed")
        self.assertEqual(self.launches()[0]["stdin"], "")

    def test_request_mode_reads_one_request_object(self):
        request = {"command": " ".join(PAYLOAD_WORDS), "payload": {"id": "PAGE"}}
        self.assertEqual(self.request(["--request"], json.dumps(request))["status"], "completed")
        self.assertEqual(json.loads(self.launches()[0]["stdin"]), {"id": "PAGE"})
        for text in ("", "not json", "5", '{"command": ""}', '{"command": "bin/fixture-tool record", "x": 1}'):
            with self.subTest(text=text):
                self.assertEqual(self.request(["--request"], text), REJ_U)
        self.assertEqual(self.request(["--request", "extra"], json.dumps(request)), REJ_U)
        self.assertEqual(len(self.launches()), 1)

    def test_job_status_and_cancel(self):
        self.backend = self.make_backend(wait_limit=0.3)
        running = self.request(["bin/fixture-tool", "slow", "--seconds", "30"])
        self.assertEqual(running["status"], "running")
        self.assertEqual(self.request(["--job", running["job"]])["status"], "running")
        cancelled = self.request(["--job", running["job"], "--cancel"])
        self.assertEqual((cancelled["status"], cancelled["job"]), ("cancelled", running["job"]))
        self.assertEqual(self.request(["--job", "j-000000000000"]), results.invalid_parameter("job"))
        for argv in (["--job"], ["--job", running["job"], "--stop"], ["--job", running["job"], "--cancel", "x"]):
            with self.subTest(argv=argv):
                self.assertEqual(self.request(argv), REJ_U)

    def test_diagnostic_read(self):
        path = self.scratch / "diag.json"
        path.write_text('{"code": "X"}\n', encoding="utf-8")
        self.request(["bin/fixture-tool", "emit", "--stderr", f"Diagnostic: {path}\n", "--exit", "1"])
        self.assertEqual(self.request(["--diagnostic", str(path)]),
                         {"status": "completed", "exit_code": 0, "output": {"code": "X"}})
        self.assertEqual(self.request(["--diagnostic", "/etc/hosts"]), results.invalid_parameter("diagnostic"))
        self.assertEqual(self.request(["--diagnostic"]), REJ_U)

    def test_options_count_only_as_the_first_argument(self):
        self.assertEqual(self.request(["bin/fixture-tool", "--describe"]), REJ_U)
        self.assertEqual(self.request(["bin/fixture-tool", "record", "--job"]), results.invalid_parameter("--job"))


class AdministrativeModeTest(CliTestCase):
    def test_describe_and_list_print_json(self):
        code, out, _ = self.run_cli(["--describe"])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["name"], "run_cli")
        code, out, _ = self.run_cli(["--list"])
        self.assertEqual(code, 0)
        listing = json.loads(out)
        self.assertIn("FT-1", [entry["id"] for entry in listing["commands"]])
        self.assertNotIn("status", listing)

    def test_extra_arguments_are_a_usage_error(self):
        code, out, err = self.run_cli(["--list", "x"])
        self.assertEqual((code, out), (2, ""))
        self.assertIn("usage", err)


class CheckPassThroughTest(CliTestCase):
    def setUp(self):
        super().setUp()
        self._saved = sys.modules.get(cli.CHECK_MODULE)

    def tearDown(self):
        if self._saved is None:
            sys.modules.pop(cli.CHECK_MODULE, None)
        else:
            sys.modules[cli.CHECK_MODULE] = self._saved
        super().tearDown()

    def install_stand_in(self, code):
        calls = []

        def main(argv):
            calls.append(list(argv))
            print(f"stand-in report line, exit {code}")
            return code

        sys.modules[cli.CHECK_MODULE] = types.SimpleNamespace(main=main)
        return calls

    def test_exit_status_and_output_pass_through(self):
        for code in (0, 1, 2):
            with self.subTest(code=code):
                calls = self.install_stand_in(code)
                out = io.StringIO()
                real_stdout, sys.stdout = sys.stdout, out
                try:
                    self.assertEqual(cli.main(["--check", "--verbose"], stdout=out, backend=self.backend), code)
                finally:
                    sys.stdout = real_stdout
                self.assertEqual(calls, [["--verbose"]])
                self.assertEqual(out.getvalue(), f"stand-in report line, exit {code}\n")

    def test_missing_check_module_reports_unavailable_and_exits_2(self):
        sys.modules[cli.CHECK_MODULE] = None  # makes the import fail as if the module were absent
        out = io.StringIO()
        self.assertEqual(cli.run_check([], out), 2)
        self.assertEqual(out.getvalue(), cli.CHECK_UNAVAILABLE + "\n")
        self.assertEqual(out.getvalue().count("\n"), 1)


class LauncherTest(ExecTestCase):
    """``bin/run_cli`` itself, offline: administrative output and a rejection."""

    def run_launcher(self, *args):
        return subprocess.run([str(REPO_ROOT / "bin" / "run_cli"), *args], capture_output=True, text=True,
                              stdin=subprocess.DEVNULL, timeout=120, env=os.environ)

    def test_launcher_is_executable_and_answers(self):
        self.assertTrue(os.access(REPO_ROOT / "bin" / "run_cli", os.X_OK))
        described = self.run_launcher("--describe")
        self.assertEqual(described.returncode, 0, described.stderr)
        self.assertEqual(json.loads(described.stdout)["name"], "run_cli")
        rejected = self.run_launcher("bin/weather", "forecast", "Cambridge")
        self.assertEqual((rejected.returncode, rejected.stdout), (0, results.dumps(REJ_U) + "\n"))
        self.assertEqual(store.list_jobs(), [])
