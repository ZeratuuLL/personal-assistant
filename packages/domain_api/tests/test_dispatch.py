"""The dispatcher and its error summaries, against a fixture launcher and a fixture definition.

``DispatchCase`` is the shared set-up: the fixture repository root with ``bin/fixture-tool``, a
stand-in ``npm`` first on ``PATH``, a scratch folder under ``.dev/``, and the private trace
store pointed at a test home under the application folder.
"""
import copy
import itertools
import json
import os
import shutil
import signal
import time
import unittest
from pathlib import Path

from packages.domain_api import definition, dispatch as dispatch_module, errors, results, trace
from packages.domain_api.dispatch import begin, dispatch

FIXTURE_ROOT = Path(__file__).resolve().parent / "fixtures" / "exec"
SCRATCH_ROOT = Path(__file__).resolve().parents[3] / ".dev" / "domain-api-tests"
TEST_HOMES = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "test-homes"
MARK = "PA_SECRET_MARK"
SENTENCE = ("Human login is still needed. This attempt timed out after 10 minutes. "
            "Make sure the person is available to sign in before calling this tool again.")
UNKNOWN = {"status": "error", "error": "unknown_error", "message": "The tool encountered an unknown type of error."}
NOTE = "A change may already have been made. Check before trying again; nothing was retried."
READY_MESSAGE = "Sign in in the Chrome window that just opened."
FLIGHT_PROMPT = "Complete login or verification for profile '<alias>' with delta in the browser page."
ADMISSION_LINE = "The extension is connected but did not start this request in time."
BACKEND, PUBLIC = "KEYCHAIN_FIXTURE_FAILURE", "credential_access_error"
OPERATOR = "macOS Keychain fixture diagnostic at /Users/synthetic/private-trace"
_counter = itertools.count()
_EMIT = ["stdout_text", "stderr_text", "exit_code"]


def public_failure(test, loaded, output, code, **options):
    original = copy.deepcopy(output)
    test.assertEqual(errors.detect_code(loaded, output, ""), code)
    result = errors.error_summary(code, loaded, partial=errors.partial_of(output, code, loaded), **options)
    for word in ("keychain", "macos", "chrome", "browser", "extension", "device", "checkout", "environment",
                 "client libraries", "file permissions", "/users/", "terminal", "npm", "docs/", "bin/",
                 "--maps", "auth authorize"):
        test.assertNotIn(word, json.dumps(result).lower(), (loaded.tool, code, options))
    test.assertEqual(output, original)
    return result


def _text(option, description):
    return {"type": "string", "description": description, "option": option}


PROBE = {
    "tool": "probe", "description": "A fixture tool for the dispatcher tests.", "selector": "operation",
    "launcher": ["bin/fixture-tool"], "command": ["emit", "$fields"], "max_invocation_seconds": 60,
    "fields": {
        "stdout_text": _text("--stdout", "What the fixture writes to standard output."),
        "stderr_text": _text("--stderr", "What the fixture writes to standard error."),
        "exit_code": {"type": "integer", "description": "The fixture's exit status.", "option": "--exit"},
        "seconds": {"type": "number", "description": "How long the fixture waits."},
        "text": {"type": "string", "description": "Content for the fixture's payload."},
    },
    "operations": {
        "read": {"description": "Emit.", "effect": "read", "fields": _EMIT},
        "write": {"description": "Emit, as a write.", "effect": "write", "fields": _EMIT},
        "slow_read": {"description": "Wait.", "effect": "read", "fields": ["seconds"], "command": {
            "launcher": ["npm", "run", "fixture-npm", "--"], "args": ["slow", {"option": "--seconds", "field": "seconds"}]}},
        "slow_write": {"description": "Wait, as a write.", "effect": "write", "fields": ["seconds"],
                       "command": ["slow", "$fields"]},
        "send": {"description": "Send a document.", "effect": "write", "fields": ["text"],
                 "command": ["call", "tool", "--arguments-file", "-"], "payload": {"text": {"$field": "text"}}},
    },
    "errors": {
        BACKEND: {"line": "Saved credential access failed.", "public_code": PUBLIC, "uncertain": True,
                  "details": {"LOCKED": "Saved credentials are locked."}},
        "INVALID_INPUT": "The request could not be used as given.",
        "invalid_input": "The request was not accepted.",
        "LOGIN_TIMEOUT": SENTENCE,
        "PROFILE_BUSY": "Another request is using this profile; try again shortly.",
        "WRITE_OUTCOME_UNKNOWN": {"line": "The change was sent but its result could not be confirmed.", "uncertain": True},
        "TOOL_CRASHED": "The tool encountered an unknown type of error.",
        "NOT_CONFIRMED": {"line": "Access could not be confirmed.", "details": {"SIGNED_OUT": "The account is signed out."}},
        "HOTEL_BROWSER_ADMISSION_TIMEOUT": ADMISSION_LINE,
    },
    "readiness": [
        {"marker": "PA_READY sign in in the opened tab", "streams": ["stdout"], "message": READY_MESSAGE},
        {"marker": "Complete login or verification for profile", "streams": ["stdout"], "message": "Sign in to the airline."},
    ],
    "failure_paths": ["sections.failure.code"],
}


class DispatchCase(unittest.TestCase):
    def setUp(self):
        self.scratch = SCRATCH_ROOT / f"{os.getpid()}-{next(_counter)}"
        self.out = self.scratch / "out"
        self.out.mkdir(parents=True)
        self.trace_home = TEST_HOMES / f"domain-api-{os.getpid()}-{next(_counter)}" / "traces"
        self._environment = dict(os.environ)
        os.environ.update({"PA_FIXTURE_OUT": str(self.out), trace.HOME_ENV: str(self.trace_home),
                           "PATH": f"{FIXTURE_ROOT / 'path'}{os.pathsep}{os.environ['PATH']}"})
        (self.scratch / "definitions").mkdir()
        (self.scratch / "definitions" / "probe.json").write_text(json.dumps(PROBE), encoding="utf-8")
        self.definitions = definition.load_all(self.scratch / "definitions")
        self.root = FIXTURE_ROOT
        self.seen = []

    def tearDown(self):
        for launch in self.launches():
            try:  # only this test's own slow fixture, by its exact process group, while it still leads its session
                if launch["argv"][:1] == ["slow"] and os.getsid(launch["pid"]) == launch["sid"] == launch["pid"]:
                    os.killpg(launch["pid"], signal.SIGKILL)
            except OSError:
                pass
        os.environ.clear()
        os.environ.update(self._environment)
        shutil.rmtree(self.scratch, ignore_errors=True)
        shutil.rmtree(self.trace_home.parent, ignore_errors=True)
        try:
            TEST_HOMES.rmdir()  # only when no other test home is left
        except OSError:
            pass

    def launches(self) -> list:
        return self._lines("launches.jsonl")

    def npm_calls(self) -> list:
        return self._lines("npm.jsonl")

    def _lines(self, name: str) -> list:
        path = self.out / name
        return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()] if path.exists() else []

    def wait_until(self, condition, seconds: float = 5.0) -> bool:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline and not condition():
            time.sleep(0.02)
        return bool(condition())

    def call(self, arguments, call_id="host-call-1", tool="probe"):
        return dispatch(tool, arguments, self.seen.append, call_id, definitions=self.definitions, root=self.root)

    def failed(self, stdout="", stderr="", code=1, operation="read", call_id="host-call-1"):
        return self.call({"operation": operation, "stdout_text": stdout, "stderr_text": stderr, "exit_code": code},
                         call_id)

    def assert_private(self, result, call_id="host-call-1"):
        text = results.dumps(result)
        for forbidden in (call_id, MARK, "/Users/", "Logs saved", "Traceback", "nextStep", "npm run", "stderr"):
            self.assertNotIn(forbidden, text)


class DispatchTest(DispatchCase):
    def test_the_fixed_command_runs_once_with_no_shell(self):
        value = "a b; $(touch PA_MARK) `x` | 'q' \"d\" 東京"
        self.assertEqual(self.failed(value, code=0), {"status": "ok", "data": value})
        self.assertEqual(self.call({"operation": "send", "text": value})["status"], "ok")
        emitted, sent = self.launches()
        self.assertEqual(emitted["argv"], ["emit", "--stdout", value, "--stderr", "", "--exit", "0"])
        self.assertEqual((sent["argv"], json.loads(sent["stdin"])), (["call", "tool", "--arguments-file", "-"], {"text": value}))
        self.assertFalse((FIXTURE_ROOT / "PA_MARK").exists())
        self.assertIsNone(trace.lookup("host-call-1"))

    def test_rejections_are_returned_as_they_are_and_start_nothing(self):
        self.assertEqual(self.call({"operation": "read"}, tool="nope"), results.unsupported_operation())
        self.assertEqual(self.call({"operation": "delete_all"}), results.unsupported_operation())
        self.assertEqual(self.call({"operation": "read", "exit_code": "two"}), results.invalid_parameter("exit_code"))
        self.assertEqual((self.launches(), self.seen), ([], []))

    def test_a_listed_code_returns_its_line(self):
        outputs = {
            "INVALID_INPUT": dict(stderr=f"Probe | INVALID_INPUT: bad, password={MARK}\nLogs saved at /Users/x/l.json\n"),
            "PROFILE_BUSY": dict(stderr="search failed, INVALID_INPUT: maybe\nError code: PROFILE_BUSY\nLogs saved at /Users/x/l\n"),
            "LOGIN_TIMEOUT": dict(stderr="Open consent\n" + json.dumps({"error": {
                "code": "LOGIN_TIMEOUT", "message": SENTENCE, "details": {"nextStep": "./bin/google auth login"}}}, indent=2)),
            "invalid_input": dict(stdout='{"status":"invalid_input","message":"Latitude must be -90..90."}'),
            BACKEND: dict(stderr=f"{BACKEND}: {OPERATOR}\n"),
        }
        for code, output in outputs.items():
            with self.subTest(code):
                result = self.failed(**output)
                self.assertEqual(result, {"status": "error", "error": PUBLIC if code == BACKEND else code,
                                          "message": self.definitions["probe"].errors[code]})
                self.assertEqual(trace.lookup("host-call-1")["trace"]["code"], code)
                self.assertEqual(trace.lookup("host-call-1")["call_id"], "host-call-1")
                self.assert_private(result)
        self.assertEqual(results.dumps(self.failed(stdout=f"LOGIN_TIMEOUT: {SENTENCE}\nIHG: 2 hotels\n",
                                                   stderr=f"LOGIN_TIMEOUT: {SENTENCE}\n")).count(SENTENCE), 1)
        for code, detail, message in (("NOT_CONFIRMED", "SIGNED_OUT", "The account is signed out."),
                                      (BACKEND, "LOCKED", "Saved credentials are locked.")):
            stderr = f"{code}: {OPERATOR}\nError code: {code}\nError detail: {detail}\n"
            detailed = self.failed(json.dumps({"code": code, "message": OPERATOR, "facts": [1, 2]}),
                                   stderr=stderr, operation="write")
            extra = {"uncertain": True, "note": NOTE} if code == BACKEND else {}
            self.assertEqual(detailed, {"status": "error", "error": PUBLIC if code == BACKEND else code,
                "detail": detail, "message": message, "partial": {"facts": [1, 2]}, **extra})
            self.assertEqual(errors.detect_detail(self.definitions["probe"], code, stderr), detail)
            self.assertIn(OPERATOR, trace.lookup("host-call-1")["trace"]["stderr"])
        self.assertEqual(len(self.launches()), 8)  # each call started its command once and never again

    def test_an_unlisted_code_is_unknown_error_with_a_private_record(self):
        for label, stderr in {"unlisted": "Probe RATE_LIMITED: slow down\n", "catch-all": "GOOGLE_INTERNAL_ERROR: x\n",
                              "own-catch-all": "TOOL_CRASHED: internal\n", "none": "Traceback (most recent call last):\nboom\n"}.items():
            with self.subTest(label):
                result = self.failed(stderr=stderr + f"Authorization: Bearer {MARK}\n", call_id=label)
                self.assertEqual(result, UNKNOWN)
                self.assert_private(result, label)
                record = trace.lookup(label)
                self.assertIn(stderr.strip().split("\n")[-1], record["trace"]["stderr"])
                self.assertNotIn(MARK, json.dumps(record))
        self.assertEqual(trace.lookup("unlisted")["trace"]["code"], "RATE_LIMITED")

    def test_uncertain_writes(self):
        self.assertEqual(self.failed(stderr="RuntimeError: reset\n", operation="write"), {**UNKNOWN, "uncertain": True, "note": NOTE})
        for code, public in (("WRITE_OUTCOME_UNKNOWN", "WRITE_OUTCOME_UNKNOWN"), (BACKEND, PUBLIC)):
            marked = self.failed(stderr=f"{code}: lost\n", operation="write")
            self.assertEqual((marked["error"], marked["uncertain"], marked["note"]), (public, True, NOTE))
        self.assertNotIn("uncertain", self.failed(stderr="INVALID_INPUT: bad\n", operation="write"))
        self.assertNotIn("uncertain", self.failed(stderr="WRITE_OUTCOME_UNKNOWN: lost\n", operation="read"))
        self.assertEqual(self.definitions["probe"].uncertain_errors, {"WRITE_OUTCOME_UNKNOWN", BACKEND})
        self.assertEqual(len(self.launches()), 5)

    def test_events_arrive_in_order_and_the_expired_prompt_is_not_in_the_result(self):
        self.assertEqual(self.call({"operation": "slow_read", "seconds": 0.3}), {"status": "ok", "data": {"probe": True}})
        kinds = [(event["kind"], event.get("stage") or event.get("status")) for event in self.seen]
        self.assertEqual((kinds[0], kinds[-1]), (("progress", "started"), ("result", "completed")))
        self.assertLess(kinds.index(("readiness", None)), len(kinds) - 1)
        self.assertEqual([event["sequence"] for event in self.seen], list(range(1, len(self.seen) + 1)))
        self.assertEqual({event["call_id"] for event in self.seen}, {"host-call-1"})
        self.assertEqual(self.npm_calls(), [["run", "--silent", "fixture-npm", "--", "slow", "--seconds", "0.3"]])
        timed_out = self.failed(stdout=FLIGHT_PROMPT + "\n", stderr="Error code: LOGIN_TIMEOUT\n", code=57)
        self.assertEqual(timed_out, {"status": "error", "error": "LOGIN_TIMEOUT", "message": SENTENCE})
        kept = self.failed(stdout=f"{FLIGHT_PROMPT}\n1. DL 123 $200\n", stderr="Error code: INVALID_INPUT\n")
        self.assertEqual(kept["partial"], "1. DL 123 $200")

    def test_provider_content_is_kept_and_utility_hints_are_removed(self):
        said = "Decision: run npm run check.\nLogs saved at /Users/dana/b.log\nNext: bin/deploy\nnextStep: ./bin/google auth login"
        content = {"content": [{"type": "text", "text": said}], "properties": {"next": "bin/run", "nextStep": "npm run x"}}
        self.assertEqual(self.failed(json.dumps(content), code=0), {"status": "ok", "data": content})
        envelope = {"sections": [1], "retry": ["npm run hotel -- search"], "next": "cursor-2", "nextStep": "./bin/google x"}
        self.assertEqual(self.failed(json.dumps(envelope), code=0)["data"], {"sections": [1], "next": "cursor-2"})
        text = "Flights\n1. AS 301\nNext: npm run flight -- search\nLogs saved at /Users/x/l.json\n"
        self.assertEqual(self.failed(text, code=0)["data"], "Flights\n1. AS 301\n")

    def section(self, source, code=None, parts=(), **fields):
        failure = {"failure": {"code": code, "step": "admission", "message": f"Run: npm run hotel -- search --source {source}", **fields}}
        return {"source": source, "profile": "<alias>", "parts": list(parts), **(failure if code else {})}

    def test_a_result_in_parts_keeps_its_category_and_curates_each_failure(self):
        choices = [{"name": "Miami Beach, FL"}]
        document = {"sections": [self.section("ihg", "SOMETHING_NEW", choices=choices),
                                 self.section("marriott", "HOTEL_BROWSER_ADMISSION_TIMEOUT")]}
        result = self.failed(json.dumps(document))
        self.assertEqual((result["error"], result["message"]), ("HOTEL_BROWSER_ADMISSION_TIMEOUT", ADMISSION_LINE))
        self.assertEqual([part["failure"] for part in result["partial"]["sections"]],
                         [{"code": "unknown_error", "message": UNKNOWN["message"], "choices": choices},
                          {"code": "HOTEL_BROWSER_ADMISSION_TIMEOUT", "message": ADMISSION_LINE}])
        for private in ("SOMETHING_NEW", "npm run", "admission\""):
            self.assertNotIn(private, results.dumps(result))
        (kept,) = trace.lookup("host-call-1")["trace"]["unclassified_failures"]
        self.assertEqual((kept["code"], kept["step"]), ("SOMETHING_NEW", "admission"))
        self.assertEqual(self.failed(json.dumps({"sections": [self.section("ihg", "SOMETHING_NEW")]}), call_id="only"),
                         {**UNKNOWN, "partial": {"sections": [{"source": "ihg", "profile": "<alias>", "parts": [], "failure": {
                             "code": "unknown_error", "message": UNKNOWN["message"]}}]}})

    def test_a_result_where_some_parts_worked_is_data(self):
        worked = self.section("ihg", parts=[{"hotels": ["A"]}])
        document = {"sections": [worked, self.section("hilton", "SOMETHING_NEW"), self.section("marriott", "LOGIN_TIMEOUT")]}
        result = self.failed(json.dumps(document), code=0, call_id="mixed")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["data"]["sections"][0], worked)
        self.assertEqual([part["failure"] for part in result["data"]["sections"][1:]],
                         [{"code": "unknown_error", "message": UNKNOWN["message"]}, {"code": "LOGIN_TIMEOUT", "message": SENTENCE}])
        self.assertEqual(trace.lookup("mixed")["trace"]["unclassified_failures"][0]["code"], "SOMETHING_NEW")

    def test_a_stopped_call_ends_its_process_and_a_stopped_write_is_uncertain(self):
        for operation, uncertain in (("slow_read", False), ("slow_write", True)):
            call = begin("probe", {"operation": operation, "seconds": 30},
                         lambda event: event["kind"] == "readiness" and call.cancel(), operation,
                         definitions=self.definitions, root=self.root)
            result = call.wait()
            self.assertEqual((result["error"], result.get("uncertain", False)), ("cancelled", uncertain))
            self.assertNotIn("partial", result)  # the prompt it printed is over
            self.assertEqual(trace.lookup(operation)["trace"]["outcome"], "cancelled")
        for launch in self.launches():
            with self.assertRaises(ProcessLookupError):
                os.kill(launch["pid"], 0)

    def test_a_fault_inside_the_dispatcher_is_unknown_error(self):
        original = dispatch_module.execute.start
        dispatch_module.execute.start = lambda *args, **kwargs: (_ for _ in ()).throw(OSError(f"token={MARK}"))
        try:
            self.assertEqual(self.call({"operation": "read"}), UNKNOWN)
        finally:
            dispatch_module.execute.start = original
        self.assertEqual(trace.lookup("host-call-1")["error"]["type"], "OSError")
        self.assertNotIn(MARK, json.dumps(trace.lookup("host-call-1")))
