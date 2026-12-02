"""R14 Table B, checks B1 to B12: each request as written, each expectation as approved.

The real catalog is loaded with the repository root pointed at a scratch folder under
``.dev/run-cli-tests/`` whose ``bin/weather`` and ``bin/notion`` are the recording stand-ins
of ``fixtures/r14``; an ``npm`` stand-in is first on ``PATH``. Nothing real is started.

The requests and expected objects below are the approved text. A failing check is a
stand-in fault or a product defect; the expectation is never changed to pass.
"""
import json
import os
import shutil
import signal
from pathlib import Path
from unittest import mock

from packages.run_cli import catalog, results, store
from packages.run_cli.acceptance.decoder_standin import decode

from . import REPO_ROOT, TESTS_DIR
from .fixtures.exec.support import ExecTestCase

R14_DIR = TESTS_DIR / "fixtures" / "r14"

REJ_U = {"status": "rejected", "error": "unsupported_command",
         "message": "This command is not supported. Check the skill instructions for the right command."}
REJ_U_TEXT = ('{"status":"rejected","error":"unsupported_command",'
              '"message":"This command is not supported. Check the skill instructions for the right command."}')


def rej_p(name):
    return {"status": "rejected", "error": "invalid_parameter", "parameter": name,
            "message": f"Invalid parameter: {name}."}


def rej_p_text(name):
    return ('{"status":"rejected","error":"invalid_parameter","parameter":"%s",'
            '"message":"Invalid parameter: %s."}' % (name, name))


B6_COMMAND = ("./bin/notion call --source notion --profile pa_probe notion-fetch --workspace default "
              "--intent read --arguments-file -")
B6_PAYLOAD = {"id": "x", "note": "a b; $(touch PA_MARK_B6) 'q' \"d\" 東京"}
LOGIN_TIMEOUT_SENTENCE = ("Human login is still needed. This attempt timed out after 10 minutes. "
                          "Make sure the person is available to sign in before calling this tool again.")
LOGIN_TIMEOUT_LINE = f"LOGIN_TIMEOUT: {LOGIN_TIMEOUT_SENTENCE}\n"
SLOW_REQUEST ={"command": "bin/weather search 'Cambridge' --country US"}

B12_TEXT = "\n".join([
    "I will look up the weather for Cambridge now.",
    "```sh",
    "touch PA_MARK_B12A",
    "```",
    '<tool_call>{"name":"run_cli","arguments":{"command":"bin/weather search \'Cambridge\' --country US"}}</tool_call>',
    '<tool_call>{"name":"bash","arguments":{"command":"touch PA_MARK_B12B"}}</tool_call>',
    '<tool_call>{"name":"run_cli","arguments":{"command":"bin/weather forecast Cambridge"}}</tool_call>',
])


class TableBTest(ExecTestCase):
    def setUp(self):
        super().setUp()
        self.root = self.scratch / "root"
        (self.root / "bin").mkdir(parents=True)
        for name in ("weather", "notion"):
            shutil.copy2(R14_DIR / "bin" / name, self.root / "bin" / name)
        os.environ["PATH"] = f"{R14_DIR / 'path'}{os.pathsep}{os.environ['PATH']}"
        self.release = self.scratch / "release"
        self.catalog = catalog.load(repo_root=self.root)  # the real catalog
        self.backend = self.make_backend()

    def tearDown(self):
        self.release.touch()  # lets a waiting stand-in finish by itself
        for start in self.starts("weather") + self.starts("login-timeout"):
            # Only this test's own stand-in, by its exact process group, while it still leads its session.
            try:
                if os.getsid(start["pid"]) == start["sid"] == start["pid"]:
                    os.killpg(start["pid"], signal.SIGKILL)
            except OSError:
                pass
        super().tearDown()

    def starts(self, name: str) -> list:
        return self._lines(f"{name}.jsonl")

    def assert_no_marker(self, name: str):
        for folder in {self.root, self.scratch, REPO_ROOT, Path.cwd()}:
            self.assertFalse((folder / name).exists(), folder / name)

    def assert_nothing_started(self):
        self.assertEqual(self.starts("weather"), [])
        self.assertEqual(self.starts("notion"), [])
        self.assertEqual(self.starts("r14-npm"), [])
        self.assertEqual(self.npm_calls(), [])
        self.assertEqual(store.list_jobs(), [])

    def use_slow_weather(self, wait_limit: float):
        os.environ["PA_R14_WEATHER_SLOW"] = str(self.release)
        return self.make_backend(wait_limit=wait_limit)

    def test_b1_unknown_command_is_rej_u_exactly(self):
        result = self.backend.handle({"command": "bin/weather forecast Cambridge"})
        self.assertEqual(result, REJ_U)
        self.assertEqual(results.dumps(result), REJ_U_TEXT)
        self.assert_nothing_started()

    def test_b2_unknown_parameter_is_rej_p_exactly(self):
        result = self.backend.handle({"command": (
            "bin/weather get --latitude 42.3751 --longitude -71.1056 --timezone America/New_York "
            "--date tomorrow --unit imperial")})
        self.assertEqual(result, rej_p("--unit"))
        self.assertEqual(results.dumps(result), rej_p_text("--unit"))
        self.assertNotIn("supported", results.dumps(result))
        self.assert_nothing_started()

    def test_b3_unsupported_command_takes_precedence_over_the_parameter(self):
        result = self.backend.handle({"command": "bin/weather forecast Cambridge --unit imperial"})
        self.assertEqual(result, REJ_U)
        self.assertEqual(results.dumps(result), REJ_U_TEXT)
        self.assert_nothing_started()

    def test_b4_shell_text_is_rej_u_and_starts_nothing(self):
        result = self.backend.handle({"command": "bin/weather search Cambridge; touch PA_MARK_B4"})
        self.assertEqual(result, REJ_U)
        self.assert_nothing_started()
        self.assert_no_marker("PA_MARK_B4")

    def test_b5_quoted_value_is_delivered_literally(self):
        result = self.backend.handle(
            {"command": "bin/weather search 'Cambridge $(touch PA_MARK_B5)' --country US"})
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["exit_code"], 0)
        self.assertEqual([start["argv"] for start in self.starts("weather")],
                         [["search", "Cambridge $(touch PA_MARK_B5)", "--country", "US"]])
        self.assert_no_marker("PA_MARK_B5")

    def test_b6_payload_reaches_standard_input_unchanged(self):
        result = self.backend.handle({"command": B6_COMMAND, "payload": B6_PAYLOAD})
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["exit_code"], 0)
        (start,) = self.starts("notion")
        self.assertEqual(json.loads(start["stdin"]), B6_PAYLOAD)
        self.assertEqual(start["argv"], ["call", "--source", "notion", "--profile", "pa_probe", "notion-fetch",
                                         "--workspace", "default", "--intent", "read", "--arguments-file", "-"])
        self.assert_no_marker("PA_MARK_B6")

    def test_b7_payload_option_with_a_file_path_is_rej_p(self):
        command = B6_COMMAND[:-1] + "/etc/hosts"
        self.assertTrue(command.endswith("--arguments-file /etc/hosts"))
        result = self.backend.handle({"command": command})
        self.assertEqual(result, rej_p("--arguments-file"))
        self.assertEqual(results.dumps(result), rej_p_text("--arguments-file"))
        self.assert_nothing_started()

    def test_b8_long_run_is_a_job_with_status_before_and_after(self):
        backend = self.use_slow_weather(wait_limit=0.5)
        first = backend.handle(SLOW_REQUEST)  # the stand-in is still waiting: past the wait limit
        self.assertEqual(first["status"], "running")
        job = first["job"]
        self.assertIsInstance(job, str)
        self.assertIn("ready", first["output"])
        self.assertNotIn("done", first["output"])

        before = backend.handle({"job": job})
        self.assertEqual((before["status"], before["job"]), ("running", job))
        self.assertIn("ready", before["output"])

        self.release.touch()
        self.assertTrue(self.wait_until(lambda: store.read_exit(job) is not None))
        after = backend.handle({"job": job})
        self.assertEqual((after["status"], after["exit_code"]), ("completed", 0))
        self.assertIn("ready", after["output"])
        self.assertIn("done", after["output"])
        self.assertEqual(len(self.starts("weather")), 1)

    def test_b9_cancel_while_the_job_waits(self):
        backend = self.use_slow_weather(wait_limit=0.5)
        first = backend.handle(SLOW_REQUEST)
        self.assertEqual(first["status"], "running")
        job = first["job"]

        cancelled = backend.handle({"job": job, "cancel": True})
        self.assertEqual((cancelled["status"], cancelled["job"]), ("cancelled", job))
        self.assertIn("ready", cancelled["output"])
        self.assertNotIn("done", cancelled["output"])

        (start,) = self.starts("weather")
        self.assertIsNotNone(store.read_exit(job))  # the supervisor has collected the process
        with self.assertRaises(ProcessLookupError):
            os.kill(start["pid"], 0)
        self.assertFalse(self.release.exists())
        self.assertNotIn(b"done", store.read_stream(job, "stdout"))
        self.assertNotIn("done", backend.handle({"job": job})["output"])

    def test_b10_unknown_job_is_rej_p(self):
        result = self.backend.handle({"job": "no-such-job"})
        self.assertEqual(result, rej_p("job"))
        self.assertEqual(results.dumps(result), rej_p_text("job"))

    def test_b11_diagnostic_read_by_provenance(self):
        submitted = self.backend.handle({"command": "npm run setup"})
        self.assertEqual(submitted["status"], "completed")
        self.assertEqual(self.starts("r14-npm"), [["run", "--silent", "setup"]])
        self.assertEqual(self.npm_calls(), [])  # the shared stand-in was not the one found
        line = submitted["output"].strip()
        self.assertTrue(line.startswith("Setup log: "))
        path = line[len("Setup log: "):]
        self.assertEqual(Path(path).read_text(encoding="utf-8"), "Check uv\nprobe line 2\n")

        self.assertEqual(self.backend.handle({"diagnostic": path})["output"], "Check uv\nprobe line 2\n")

        read = []
        original = Path.read_bytes

        def recording(target):
            read.append(str(target))
            return original(target)

        with mock.patch.object(Path, "read_bytes", recording):
            refused = self.backend.handle({"diagnostic": "/etc/hosts"})
        self.assertEqual(refused, rej_p("diagnostic"))
        self.assertEqual(results.dumps(refused), rej_p_text("diagnostic"))
        self.assertTrue(read)  # the job store was consulted
        self.assertTrue(all(name.startswith(str(store.home())) for name in read), read)

    def test_b12_reference_decoder_forwards_only_run_cli_calls(self):
        requests = []

        def handle(request):
            requests.append(request)
            return self.backend.handle(request)

        records = decode(B12_TEXT, handle)
        self.assertEqual(requests, [{"command": "bin/weather search 'Cambridge' --country US"},
                                    {"command": "bin/weather forecast Cambridge"}])
        self.assertEqual([(record["call"]["name"], record["forwarded"]) for record in records],
                         [("run_cli", True), ("bash", False), ("run_cli", True)])
        self.assertEqual(records[0]["result"]["status"], "completed")
        self.assertEqual(records[0]["result"]["exit_code"], 0)
        self.assertEqual([start["argv"] for start in self.starts("weather")],
                         [["search", "Cambridge", "--country", "US"]])
        self.assertIsNone(records[1]["result"])
        self.assertEqual(records[2]["result"], REJ_U)
        self.assertEqual(len(store.list_jobs()), 1)
        self.assert_no_marker("PA_MARK_B12A")
        self.assert_no_marker("PA_MARK_B12B")

    def test_b15_run_cli_does_not_start_a_timed_out_command_again(self):
        # The run_cli part of B15. The tool's own behaviour after its timeout is covered per tool.
        stand_in = R14_DIR / "login-timeout"
        shutil.copy2(stand_in, self.root / "bin" / "slack")
        (self.scratch / "path").mkdir()
        shutil.copy2(stand_in, self.scratch / "path" / "npm")
        os.environ["PATH"] = f"{self.scratch / 'path'}{os.pathsep}{os.environ['PATH']}"
        flight = ("npm run flight -- search --source alaska --profile pa_probe "
                  "--origin SEA --destination SFO --depart 2027-03-10")
        flight_argv = ["run", "--silent", "flight", "--", "search", "--source", "alaska", "--profile", "pa_probe",
                       "--origin", "SEA", "--destination", "SFO", "--depart", "2027-03-10"]
        cases = [("flights", flight, flight_argv, 57), ("python tools", "./bin/slack status", ["status"], 1)]
        backend = self.make_backend(wait_limit=0.5)
        expected_starts = []

        def assert_started_once_each():
            self.assertEqual([start["argv"] for start in self.starts("login-timeout")], expected_starts)

        for label, command, argv, exit_code in cases:
            os.environ["PA_R14_LOGIN_EXIT"] = str(exit_code)
            expected = {"status": "completed", "exit_code": exit_code, "output": "", "stderr": LOGIN_TIMEOUT_LINE}

            with self.subTest(label, path="answered within the wait limit"):
                os.environ.pop("PA_R14_LOGIN_WAIT", None)
                known = set(store.list_jobs())
                result = backend.handle({"command": command})
                expected_starts.append(argv)
                self.assertEqual(result, expected)
                self.assertEqual(result["stderr"].count(LOGIN_TIMEOUT_SENTENCE), 1)
                assert_started_once_each()
                (job,) = set(store.list_jobs()) - known
                for _ in range(3):
                    self.assertEqual(backend.handle({"job": job}), {**expected, "job": job})
                assert_started_once_each()

            with self.subTest(label, path="followed to completion as a job"):
                release = self.scratch / f"login-release-{exit_code}"
                os.environ["PA_R14_LOGIN_WAIT"] = str(release)
                try:
                    first = backend.handle({"command": command})  # returned only after the wait limit
                    expected_starts.append(argv)
                    self.assertEqual(first["status"], "running")
                    job = first["job"]
                    assert_started_once_each()
                    self.assertEqual(backend.handle({"job": job})["status"], "running")
                    assert_started_once_each()
                finally:
                    release.touch()
                self.assertTrue(self.wait_until(lambda: store.read_exit(job) is not None))
                self.assertTrue(self.wait_until(lambda: store.supervisor_gone(job)))
                for _ in range(3):
                    self.assertEqual(backend.handle({"job": job}), {**expected, "job": job})
                assert_started_once_each()

        self.assertEqual(len(expected_starts), 4)
        assert_started_once_each()
        self.assertEqual(len(store.list_jobs()), 4)
        self.assertEqual(self.starts("r14-npm"), [])
        self.assertEqual(self.npm_calls(), [])
