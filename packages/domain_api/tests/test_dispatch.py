"""The dispatcher and its error summaries, against the fixture launchers and a fixture definition.

The private trace store is pointed at a test home under the application folder, outside
every checkout and outside the system temporary folders, and removed afterwards.
"""
import itertools
import json
import os
import shutil
import signal
from pathlib import Path

from packages.domain_api import definition, dispatch as dispatch_module, errors, results, trace
from packages.domain_api.dispatch import begin, dispatch
from packages.run_cli import catalog as catalog_module
from packages.run_cli.tests.fixtures.exec.support import EXEC_DIR, FIXTURE_REPO, ExecTestCase

TEST_HOMES = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "test-homes"
MARK = "PA_SECRET_MARK"
SENTENCE = ("Human login is still needed. This attempt timed out after 10 minutes. "
            "Make sure the person is available to sign in before calling this tool again.")
UNKNOWN = {"status": "error", "error": "unknown_error", "message": "The tool encountered an unknown type of error."}
READY_MESSAGE = "Sign in in the Chrome window that just opened."
# The flight prompt as observed, with the profile alias replaced.
FLIGHT_PROMPT = ("Complete login or verification for profile '<alias>' with delta in the browser page. "
                 "This request will resume automatically; close the tab to cancel.")
ADMISSION_LINE = "The extension is connected but did not start this request in time."
FLIGHT_READY_MESSAGE ="Sign in to the airline in the browser page that just opened."
_counter = itertools.count()

_EMIT_FIELDS = ["stdout_text", "stderr_text", "exit_code"]
_EMIT_ARGS = ["emit", {"option": "--stdout", "field": "stdout_text"}, {"option": "--stderr", "field": "stderr_text"},
              {"option": "--exit", "field": "exit_code"}]
_CALL_ARGS = ["call", "tool", "--arguments-file", "-"]


def _operation(effect, fields, args, payload=None, launcher=("bin/fixture-tool",)):
    command = {"launcher": list(launcher), "args": args}
    if payload is not None:
        command["payload"] = payload
    return {"description": "A fixture operation.", "effect": effect, "fields": fields, "command": command}


PROBE = {
    "tool": "probe", "description": "A fixture tool for the dispatcher tests.", "selector": "operation",
    "fields": {
        "stdout_text": {"type": "string", "description": "What the fixture writes to standard output."},
        "stderr_text": {"type": "string", "description": "What the fixture writes to standard error."},
        "exit_code": {"type": "integer", "description": "The fixture's exit status.", "minimum": 0, "maximum": 255},
        "seconds": {"type": "number", "description": "How long the fixture waits."},
        "text": {"type": "string", "description": "Content for the fixture's payload."},
    },
    "operations": {
        "read": _operation("read", _EMIT_FIELDS, _EMIT_ARGS),
        "write": _operation("write", _EMIT_FIELDS, _EMIT_ARGS),
        "slow_read": _operation("read", ["seconds"], ["slow", {"option": "--seconds", "field": "seconds"}],
                                launcher=("npm", "run", "fixture-npm", "--")),
        "slow_write": _operation("write", ["seconds"], ["slow", {"option": "--seconds", "field": "seconds"}]),
        "not_in_catalog": _operation("read", [], ["nope"]),
        "send": _operation("write", ["text"], _CALL_ARGS, {"text": {"$field": "text"}}),
        "read_mapped_to_a_write": _operation("read", ["text"], _CALL_ARGS, {"text": {"$field": "text"}}),
        "preview": _operation("read", ["text"], [*_CALL_ARGS, {"flag": "--dry-run"}], {"text": {"$field": "text"}}),
    },
    "errors": {
        "INVALID_INPUT": "The request could not be used as given.",
        "invalid_input": "The request was not accepted.",
        "no_route": "No route was found.",
        "LOGIN_TIMEOUT": SENTENCE,
        "PROFILE_BUSY": "Another request is using this profile; try again shortly.",
        "CONFLICT": "The item changed since it was read.",
        "WRITE_OUTCOME_UNKNOWN": {"line": "The change was sent but its result could not be confirmed.", "uncertain": True},
        "NETWORK_ERROR": {"line": "The service could not be reached.", "uncertain": False},
        "TOOL_CRASHED": "The tool encountered an unknown type of error.",
        "NOT_CONFIRMED": {"line": "Access could not be confirmed; a sign-out is not established.",
                          "details": {"SIGNED_OUT": "The account is signed out and needs sign-in."}},
        "HOTEL_BROWSER_ADMISSION_TIMEOUT": ADMISSION_LINE,
        "SIGNED_OUT": "The account was signed out during the request.",
    },
    "failure_paths": ["sections.failure.code"],
    "readiness": [
        {"marker": "PA_READY sign in in the opened tab", "streams": ["stdout"], "message": READY_MESSAGE},
        {"marker": "Complete login or verification for profile", "streams": ["stdout"], "message": FLIGHT_READY_MESSAGE},
        {"marker": "Open the consent page for profile", "streams": ["stderr"], "message": "Complete the consent page."},
    ],
}


class DispatchCase(ExecTestCase):
    def setUp(self):
        super().setUp()
        os.environ["PA_DOMAIN_API_HOME"] = str(self.scratch / "domain-api")
        self.trace_home = TEST_HOMES / f"domain-api-dispatch-{os.getpid()}-{next(_counter)}" / "traces"
        self.assertIsNone(trace.refused_location(self.trace_home))
        os.environ[trace.HOME_ENV] = str(self.trace_home)
        self.addCleanup(self._remove_trace_home)

        definitions = self.scratch / "definitions"
        definitions.mkdir()
        (definitions / "probe.json").write_text(json.dumps(PROBE), encoding="utf-8")
        self.definitions = definition.load_all(definitions)
        # The fixture catalog, with a write-classed command that also takes --dry-run.
        commands = self.scratch / "catalog"
        shutil.copytree(EXEC_DIR / "catalog", commands)
        tool = json.loads((commands / "tool.json").read_text(encoding="utf-8"))
        call = next(command for command in tool["commands"] if command["words"] == ["call"])
        self.assertEqual(call["class"], "W")
        call["options"].append({"name": "--dry-run", "kind": "flag"})
        (commands / "tool.json").write_text(json.dumps(tool), encoding="utf-8")
        self.catalog = catalog_module.load(commands, repo_root=FIXTURE_REPO)
        self.seen = []

    def tearDown(self):
        for launch in self.launches():
            try:  # only this test's own slow fixture, by its exact process group
                if launch["argv"][:1] == ["slow"] and os.getsid(launch["pid"]) == launch["sid"] == launch["pid"]:
                    os.killpg(launch["pid"], signal.SIGKILL)
            except OSError:
                pass
        super().tearDown()

    def _remove_trace_home(self):
        shutil.rmtree(self.trace_home.parent, ignore_errors=True)
        try:
            TEST_HOMES.rmdir()  # only when no other test home is left
        except OSError:
            pass

    def call(self, arguments, call_id="host-call-1", tool="probe"):
        return dispatch(tool, arguments, self.seen.append, call_id, definitions=self.definitions, catalog=self.catalog)

    def failed(self, stdout="", stderr="", code=1, operation="read", call_id="host-call-1"):
        return self.call({"operation": operation, "stdout_text": stdout, "stderr_text": stderr, "exit_code": code},
                         call_id)

    def assert_private(self, result, call_id="host-call-1"):
        text = results.dumps(result)
        for forbidden in (call_id, MARK, "/Users/", "Logs saved", "Traceback", "nextStep", "bin/", "npm run",
                          "stderr", "trace"):
            self.assertNotIn(forbidden, text)


class ResultTest(DispatchCase):
    def test_task_data_is_returned(self):
        result = self.failed('{"schema_version":"probe.v1","hours":[1,2]}', "note for the maintainer\n", 0)
        self.assertEqual(result, {"status": "ok", "data": {"schema_version": "probe.v1", "hours": [1, 2]}})
        self.assertEqual(len(self.launches()), 1)
        self.assertIsNone(trace.lookup("host-call-1"))
        self.assertEqual({event["call_id"] for event in self.seen}, {"host-call-1"})
        self.assertEqual(self.seen[-1]["kind"], "result")

    def test_the_utility_envelope_loses_its_hints_and_command_lines(self):
        document = {"command": "search", "sections": [{"chain": "alpha", "hotels": ["A", "B"]}],
                    "retry": ["npm run hotel -- search --source alpha"], "next": ["npm run hotel -- open --hotels A"],
                    "nextStep": "./bin/google auth login --source google --profile home",
                    "requiredInput": "Replace PRIMARY_EMAIL", "logPath": "/Users/someone/Library/logs/run.json"}
        result = self.failed(json.dumps(document), code=0)
        self.assertEqual(result, {"status": "ok", "data": {"command": "search",
                                                           "sections": [{"chain": "alpha", "hotels": ["A", "B"]}]}})
        self.assert_private(result)
        # an envelope key of the same name that holds no command line is data
        kept = {"items": [1], "next": "cursor-2", "retry": ["after 30 s", "npm run hotel -- search"]}
        self.assertEqual(self.failed(json.dumps(kept), code=0)["data"],
                         {"items": [1], "next": "cursor-2", "retry": ["after 30 s"]})
        text = ("Flights\n1. AS 301 $120\nNext: npm run flight -- search --source alaska\n"
                "Retry: ./bin/weather get --date today\nLogs saved at /Users/x/l.json\nDiagnostic: /Users/x/d.json\n")
        self.assertEqual(self.failed(text, code=0)["data"], "Flights\n1. AS 301 $120\n")

    def test_provider_content_that_mentions_commands_or_paths_is_kept_whole(self):
        said = ("Meeting decision: run npm run check before release.\nLogs saved at /Users/dana/build.log\n"
                "Next: bin/deploy --prod\nTraceback (most recent call last):\n  File \"/Users/dana/app.py\", line 3\n"
                "nextStep: ./bin/google auth login --source google --profile home")
        outputs = {
            "slack": {"content": [{"type": "text", "text": said}], "isError": False},
            "gmail": {"source": "google", "profile": "home", "account": "a@example.com",
                      "messages": [{"id": "m1", "subject": "Run bin/weather get, then npm run build",
                                    "snippet": "see ~/Library/Logs/x.log and /tmp/out.json", "body": said,
                                    "headers": {"next": "npm run next", "retry": ["npm run retry"]},
                                    "labels": ["INBOX", "/Users/dana/label"]}],
                      "nextPageToken": "t-2"},
            "notion": {"content": [{"type": "text", "text": "# Runbook\n" + said}],
                       "properties": {"next": "bin/run", "diagnostic": "see /var/tmp/x", "nextStep": "npm run x",
                                      "Path": "/Users/dana/Documents", "traceback": said},
                       "comments": [{"text": "Retry: npm run hotel -- search --source ihg"}]},
        }
        for label, output in outputs.items():
            with self.subTest(label):
                result = self.failed(json.dumps(output, ensure_ascii=False), code=0)
                self.assertEqual(result, {"status": "ok", "data": output})
        self.assertEqual(self.failed("Meeting decision: run npm run check before release.\nsee /Users/dana/x\n", code=0),
                         {"status": "ok", "data": "Meeting decision: run npm run check before release.\nsee /Users/dana/x\n"})

    def test_diagnostics_in_failure_output_are_still_removed(self):
        content = {"summary": "Run npm run check before /Users/dana/release"}
        failing = {"error": {"code": "INVALID_INPUT", "message": f"bad value, see /Users/someone/log {MARK}",
                             "details": {"nextStep": "./bin/google auth login --source google --profile home"}},
                   "nextStep": "./bin/google profile setup", "retry": ["npm run hotel -- search --source ihg"],
                   "events": [content]}
        result = self.failed(json.dumps(failing), stderr="Logs saved at /Users/someone/log.json\n", code=2)
        self.assertEqual(result, {"status": "error", "error": "INVALID_INPUT",
                                  "message": "The request could not be used as given.",
                                  "partial": {"events": [content]}})  # the content that came with it is kept
        text = ("Outbound options\n1. AS 301 $120\nnote from the airline: run npm run check\n"
                "Retry: npm run flight -- search --source alaska\nLogs saved at /Users/x/l.json\n"
                "Traceback (most recent call last):\n  File \"/Users/x/tool.py\", line 2, in main\n"
                "Return leg failed.\nError code: INVALID_INPUT\n")
        result = self.failed(text, stderr=f"Return leg failed.\nError code: INVALID_INPUT\nLogs saved at /Users/x/l.json\n"
                                          f"nextStep: ./bin/google auth login\ntoken={MARK}\n", code=2)
        self.assertEqual(result, {"status": "error", "error": "INVALID_INPUT",
                                  "message": "The request could not be used as given.",
                                  "partial": "Outbound options\n1. AS 301 $120\nnote from the airline: run npm run check\n"
                                             "Return leg failed."})
        for forbidden in ("Logs saved", "Traceback", "nextStep", "Retry:", "/Users/x", MARK, "host-call-1"):
            self.assertNotIn(forbidden, results.dumps(result))
        unknown = self.failed(stderr="Traceback (most recent call last):\n  File \"/Users/x/t.py\", line 2\n"
                                     "RuntimeError: boom\nnextStep: npm run fix\n")
        self.assertEqual(unknown, UNKNOWN)

    def test_rejections_are_returned_as_they_are_and_start_nothing(self):
        self.assertEqual(self.call({"operation": "read"}, tool="nope"), results.unsupported_operation())
        self.assertEqual(self.call({"operation": "delete_all"}), results.unsupported_operation())
        self.assertEqual(self.call({"operation": "read", "exit_code": "two", "command": "x"}),
                         results.invalid_parameter("command"))
        self.assertEqual(self.call({"operation": "read", "exit_code": "two"}), results.invalid_parameter("exit_code"))
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.seen, [])
        self.assertFalse(self.trace_home.exists())

    def test_the_host_call_identifier_is_used_or_replaced(self):
        call = begin("probe", {"operation": "read"}, None, "abc_123-X", definitions=self.definitions, catalog=self.catalog)
        self.assertEqual(call.call_id, "abc_123-X")
        self.assertEqual(call.wait()["status"], "ok")
        for unusable in (None, "../../etc", "has space", 7):
            call = begin("probe", {"operation": "read"}, self.seen.append, unusable,
                         definitions=self.definitions, catalog=self.catalog)
            self.assertRegex(call.call_id, r"^c-[0-9a-f]{16}$")
            call.wait()
            self.assertEqual(self.seen[-1]["call_id"], call.call_id)


class ErrorSummaryTest(DispatchCase):
    def test_a_known_code_keeps_its_code_with_the_short_line(self):
        stderr = (f"Probe | profile: home | INVALID_INPUT: --depart must be a date; got password={MARK}\n"
                  "Logs saved at /Users/someone/Library/Application Support/x/log.json\n")
        result = self.failed(stderr=stderr, code=2)
        self.assertEqual(result, {"status": "error", "error": "INVALID_INPUT",
                                  "message": "The request could not be used as given."})
        self.assert_private(result)
        self.assertEqual(len(self.launches()), 1)

    def test_the_original_error_goes_to_the_private_trace_redacted(self):
        stderr = (f"Probe | INVALID_INPUT: bad value; Authorization: Bearer {MARK}\n"
                  f"token={MARK}\nLogs saved at /Users/someone/log.json\n")
        self.failed('{"partial":true}', stderr, 2)
        record = trace.lookup("host-call-1")
        self.assertEqual(record["call_id"], "host-call-1")
        kept = json.dumps(record)
        self.assertNotIn(MARK, kept)
        self.assertNotIn(MARK, "".join(path.read_text() for path in self.trace_home.iterdir()))
        self.assertIn("INVALID_INPUT: bad value", record["error"]["message"])
        self.assertIn("Logs saved at /Users/someone/log.json", record["trace"]["stderr"])
        self.assertEqual((record["trace"]["tool"], record["trace"]["operation"], record["trace"]["effect"],
                          record["trace"]["exit_code"], record["trace"]["code"]),
                         ("probe", "read", "read", 2, "INVALID_INPUT"))
        self.assertEqual(record["trace"]["fields"], ["exit_code", "stderr_text", "stdout_text"])  # names, not values

    def test_codes_in_structured_output(self):
        google = {"source": "google", "profile": "home", "error": {
            "code": "LOGIN_TIMEOUT", "message": SENTENCE,
            "details": {"nextStep": "./bin/google auth login --source google --profile home"}}}
        result = self.failed(stderr="Open Google consent\n" + json.dumps(google, indent=2) + "\n")
        self.assertEqual(result, {"status": "error", "error": "LOGIN_TIMEOUT", "message": SENTENCE})
        result = self.failed('{"schema_version":"probe.v1","status":"invalid_input","message":"Latitude must be -90..90."}',
                             code=2)
        self.assertEqual(result, {"status": "error", "error": "invalid_input", "message": "The request was not accepted."})
        result = self.failed('{"code":"CONFLICT","message":"etag mismatch"}')
        self.assertEqual(result["error"], "CONFLICT")

    def test_login_timeout_sentence_reaches_the_assistant_exactly_once(self):
        outputs = [
            dict(stderr=f"LOGIN_TIMEOUT: {SENTENCE}\n"),
            dict(stderr=f"Google | profile: home | LOGIN_TIMEOUT: {SENTENCE}\n"
                        '{\n  "nextStep": "./bin/google auth login --source google --profile home"\n}\n'),
            dict(stdout=f"Hilton LOGIN_TIMEOUT: {SENTENCE}\nIHG: 2 hotels\n", stderr=f"LOGIN_TIMEOUT: {SENTENCE}\n", code=57),
        ]
        for output in outputs:
            with self.subTest(output=output):
                result = self.failed(**output)
                self.assertEqual((result["error"], result["message"]), ("LOGIN_TIMEOUT", SENTENCE))
                self.assertEqual(results.dumps(result).count(SENTENCE), 1)
                self.assert_private(result)
        self.assertEqual(result["partial"], "IHG: 2 hotels")
        self.assertEqual(len(self.launches()), 3)  # each call started its command once and never again

    def test_an_exception_with_no_code_is_unknown_error(self):
        stderr = ('Traceback (most recent call last):\n  File "/Users/someone/repo/tool.py", line 9, in main\n'
                  "ValueError: boom\n")
        result = self.failed(stderr=stderr)
        self.assertEqual(result, UNKNOWN)
        self.assert_private(result)
        self.assertIn("ValueError: boom", trace.lookup("host-call-1")["error"]["message"])
        self.assertEqual(self.failed(code=3, call_id="silent"), UNKNOWN)
        self.assertIn("exit status 3", trace.lookup("silent")["error"]["message"])

    def test_generic_catch_alls_become_unknown_error(self):
        for line in ("search failed: UNEXPECTED_RESPONSE: the page changed",
                     "GOOGLE_INTERNAL_ERROR: The tool could not complete the operation.",
                     "NOTION_INTERNAL_ERROR: The tool could not complete the operation.",
                     "TOOL_CRASHED: internal"):  # the last one is listed by the definition itself
            with self.subTest(line=line):
                self.assertEqual(self.failed(stderr=line + "\n"), UNKNOWN)

    def test_a_code_the_table_does_not_list_is_unknown_error_and_kept_in_the_trace(self):
        outputs = {
            "text": dict(stderr="Probe RATE_LIMITED: slow down, see /Users/someone/x\n"),
            "flight": dict(stderr="Delta is unavailable.\nError code: RATE_LIMITED\nDiagnostic log could not be saved.\n"),
            "json": dict(stderr=json.dumps({"error": {"code": "RATE_LIMITED", "message": "slow down"}}, indent=2) + "\n"),
            "stdout": dict(stdout='{"status":"error","code":"RATE_LIMITED","message":"slow down"}'),
        }
        for label, output in outputs.items():
            with self.subTest(label):
                result = self.failed(call_id=f"unlisted-{label}", **output)
                self.assertEqual(result, UNKNOWN)
                self.assertNotIn("RATE_LIMITED", results.dumps(result))
                self.assert_private(result, call_id=f"unlisted-{label}")
                record = trace.lookup(f"unlisted-{label}")
                self.assertEqual(record["trace"]["code"], "RATE_LIMITED")  # the original stays with the maintainer
                self.assertEqual(record["trace"]["returned"], {"error": "unknown_error"})
        self.assertIn("RATE_LIMITED: slow down", trace.lookup("unlisted-text")["error"]["message"])
        written = self.failed(stderr="RATE_LIMITED: slow down\n", operation="write")
        self.assertEqual((written["error"], written["uncertain"]), ("unknown_error", True))

    def test_every_real_tool_that_can_wait_for_a_person_lists_login_timeout(self):
        for name, real in definition.load_all().items():
            if real.readiness:
                with self.subTest(tool=name):
                    self.assertEqual(real.errors.get("LOGIN_TIMEOUT"), SENTENCE)

    def test_busy_comes_back_at_once(self):
        result = self.failed(stderr="alaska PROFILE_BUSY: another search holds this profile\n", code=75)
        self.assertEqual(result, {"status": "error", "error": "PROFILE_BUSY",
                                  "message": "Another request is using this profile; try again shortly."})
        self.assertEqual(len(self.launches()), 1)

    def test_a_listed_detail_keeps_the_code_and_gives_its_own_line(self):
        def report(code, detail=None):
            lines = ["The check could not complete.", f"Error code: {code}"]
            lines += [f"Error detail: {detail}"] if detail else []
            return "\n".join([*lines, "Logs saved at /Users/someone/Library/Application Support/x/log.json"]) + "\n"

        generic = {"status": "error", "error": "NOT_CONFIRMED",
                   "message": "Access could not be confirmed; a sign-out is not established."}
        # the confirmed case: same code, the detail named, the detail's line as the message
        result = self.failed(stderr=report("NOT_CONFIRMED", "SIGNED_OUT"), code=7)
        self.assertEqual(result, {"status": "error", "error": "NOT_CONFIRMED", "detail": "SIGNED_OUT",
                                  "message": "The account is signed out and needs sign-in."})
        self.assert_private(result)
        # every other case of that code stays generic
        self.assertEqual(self.failed(stderr=report("NOT_CONFIRMED"), code=7), generic)
        self.assertEqual(self.failed(stderr=report("NOT_CONFIRMED", "SOMETHING_ELSE"), code=7), generic)
        # a detail belongs to its own code only
        self.assertEqual(self.failed(stderr=report("INVALID_INPUT", "SIGNED_OUT"), code=2),
                         {"status": "error", "error": "INVALID_INPUT", "message": "The request could not be used as given."})

    def test_flight_style_failures(self):
        def flight(summary, code, last="Logs saved at /Users/someone/Library/Application Support/x/flight-log.json"):
            return f"{summary}\nError code: {code}\n{last}\n"

        log_line = "Logs saved at /Users/someone/Library/Application Support/x/flight-log.json"
        # the summary names other things that look like codes; the Error code line decides
        result = self.failed(stderr=flight("alaska search failed. CONFLICT with INVALID_INPUT: see the log.",
                                           "PROFILE_BUSY"), code=75)
        self.assertEqual(result, {"status": "error", "error": "PROFILE_BUSY",
                                  "message": "Another request is using this profile; try again shortly."})
        self.assert_private(result)

        result = self.failed(stderr=flight("The flight tool could not complete the search.", "UNEXPECTED_RESPONSE"))
        self.assertEqual(result, UNKNOWN)
        self.assert_private(result)

        result = self.failed(stderr=flight("United needs sign-in.", "LOGIN_TIMEOUT"), code=57)
        self.assertEqual(result, {"status": "error", "error": "LOGIN_TIMEOUT", "message": SENTENCE})

        result = self.failed(stderr=flight("Delta is unavailable.", "SITE_CHANGED",
                                           last="Diagnostic log could not be saved."))
        self.assertEqual(result, UNKNOWN)  # the fixture table does not list it

        # results printed before the failure are kept; the three failure lines never are
        result = self.failed(stdout="Outbound options\n1. AS 301 $120\n" + flight("Return leg failed.", "INVALID_INPUT"),
                             stderr=flight("Return leg failed.", "INVALID_INPUT"), code=2)
        self.assertEqual(result, {"status": "error", "error": "INVALID_INPUT",
                                  "message": "The request could not be used as given.",
                                  "partial": "Outbound options\n1. AS 301 $120\nReturn leg failed."})
        self.assert_private(result)
        self.assertIn(log_line, trace.lookup("host-call-1")["trace"]["stderr"])  # the maintainer still has it
        self.assertEqual(len(self.launches()), 5)

    SECTION_LINES = {"HOTEL_BROWSER_ADMISSION_TIMEOUT": ADMISSION_LINE,
                     "SIGNED_OUT": "The account was signed out during the request.", "LOGIN_TIMEOUT": SENTENCE}

    @staticmethod
    def section(source, code=None, parts=(), **failure_fields):
        """One hotel-style section, as the hotel result prints it; the profile alias is replaced.

        The utility's own sentence carries operator wording, as the source can produce it.
        """
        section = {"source": source, "profile": "<alias>", "parts": list(parts), "notRun": []}
        if code:
            section["failure"] = {
                "code": code, "step": "admission", **failure_fields,
                "message": f"{source} could not be read. Run: npm run hotel -- search --source {source} --profile <alias> "
                           "--page-timeout 90; then open chrome://extensions (see packages/hotel-harness/README.md)."}
        return section

    def as_returned(self, section: dict) -> dict:
        """The section as the assistant gets it: the table's line, no step, everything else as printed."""
        if "failure" not in section:
            return section
        failure = {key: value for key, value in section["failure"].items() if key != "step"}
        if failure["code"] in self.SECTION_LINES:
            failure["message"] = self.SECTION_LINES[failure["code"]]
        else:  # unlisted or a catch-all: its own name never leaves
            failure.update(code="unknown_error", message=UNKNOWN["message"])
        return {**section, "failure": failure}

    def sections_result(self, *sections, code=1, call_id="host-call-1"):
        """Dispatch a call that prints these sections; return its result and the sections expected back."""
        document = {"command": "search", "sections": list(sections),
                    "retry": ["npm run hotel -- search --source marriott"], "next": []}
        result = self.failed(json.dumps(document), code=code, call_id=call_id)
        return result, [self.as_returned(section) for section in sections]

    def test_a_section_failure_carries_the_curated_line_not_the_operator_wording(self):
        printed = self.section("marriott", "HOTEL_BROWSER_ADMISSION_TIMEOUT")
        result, _ = self.sections_result(printed)
        self.assertEqual(result["partial"]["sections"][0]["failure"],
                         {"code": "HOTEL_BROWSER_ADMISSION_TIMEOUT", "message": ADMISSION_LINE})
        text = results.dumps(result)
        for operator_wording in ("npm run", "--page-timeout", "chrome://extensions", "README", "admission\"", "step"):
            self.assertNotIn(operator_wording, text)
        self.assertEqual(text.count(ADMISSION_LINE), 2)  # the call's own message and the section's
        # the maintainer still has what the utility printed
        self.assertIn("chrome://extensions", trace.lookup("host-call-1")["trace"]["stdout"])
        self.assertIn("step", trace.lookup("host-call-1")["trace"]["stdout"])

    def test_an_unlisted_or_catch_all_section_code_is_unknown_error_and_kept_in_the_trace(self):
        choices = [{"name": "Miami Beach, FL"}]
        result, _ = self.sections_result(self.section("ihg", "SOMETHING_NEW", choices=choices),
                                         self.section("hilton", "TOOL_CRASHED"),
                                         self.section("marriott", "LOGIN_TIMEOUT"))
        self.assertEqual([part["failure"] for part in result["partial"]["sections"]],
                         [{"code": "unknown_error", "message": UNKNOWN["message"], "choices": choices},
                          {"code": "unknown_error", "message": UNKNOWN["message"]},
                          {"code": "LOGIN_TIMEOUT", "message": SENTENCE}])
        self.assertEqual((result["error"], result["message"]), ("LOGIN_TIMEOUT", SENTENCE))
        text = results.dumps(result)
        for private in ("SOMETHING_NEW", "TOOL_CRASHED", "npm run", "admission"):
            self.assertNotIn(private, text)
        kept = trace.lookup("host-call-1")["trace"]["unclassified_failures"]
        self.assertEqual([(entry["code"], entry["step"]) for entry in kept],
                         [("SOMETHING_NEW", "admission"), ("TOOL_CRASHED", "admission")])
        self.assertIn("ihg could not be read. Run: npm run hotel", kept[0]["message"])
        self.assertIn("SOMETHING_NEW", trace.lookup("host-call-1")["trace"]["stdout"])

    def test_choices_subject_and_other_fields_of_a_failure_are_kept(self):
        choices = [{"name": "Miami Beach, FL"}, {"name": "Miami, OK"}]
        subject = {"hotel": "Hotel Run: npm run hotel", "room": "1 King /Users/x view"}  # task data, whatever it says
        printed = self.section("ihg", "SIGNED_OUT", choices=choices, subject=subject, attempts=2)
        result, _ = self.sections_result(printed)
        self.assertEqual(result["partial"]["sections"][0]["failure"],
                         {"code": "SIGNED_OUT", "choices": choices, "subject": subject, "attempts": 2,
                          "message": "The account was signed out during the request."})
        self.assertEqual(result["partial"]["sections"][0]["profile"], "<alias>")

    def test_mixed_success_and_failure_sections_are_curated_in_data(self):
        hotels = [{"name": "Hotel A", "note": "Front desk says: run npm run check, see chrome://extensions"}]
        worked = self.section("ihg", parts=[{"hotels": hotels}])
        failed = self.section("marriott", "HOTEL_BROWSER_ADMISSION_TIMEOUT", subject={"name": "Downtown Miami"})
        partly = self.section("hilton", "SOMETHING_NEW", parts=[{"hotels": [{"name": "Hotel B"}]}])
        result, _ = self.sections_result(worked, failed, partly, code=0)
        self.assertEqual(result["status"], "ok")
        returned = result["data"]["sections"]
        self.assertEqual(returned[0], worked)  # a section that worked is untouched, content included
        self.assertEqual(returned[1]["failure"], {"code": "HOTEL_BROWSER_ADMISSION_TIMEOUT", "message": ADMISSION_LINE,
                                                  "subject": {"name": "Downtown Miami"}})
        self.assertEqual(returned[2]["failure"], {"code": "unknown_error", "message": UNKNOWN["message"]})
        self.assertEqual(returned[2]["parts"], partly["parts"])
        self.assertNotIn("--page-timeout", results.dumps(result))
        self.assertNotIn("SOMETHING_NEW", results.dumps(result))
        # the call succeeded, yet the original of the hidden code is kept for the maintainer
        record = trace.lookup("host-call-1")
        self.assertEqual(record["trace"]["returned"], {"status": "ok"})
        (kept,) = record["trace"]["unclassified_failures"]
        self.assertEqual((kept["code"], kept["step"]), ("SOMETHING_NEW", "admission"))
        self.assertIn("hilton could not be read", kept["message"])

    def test_a_successful_result_with_only_classified_section_failures_records_no_trace(self):
        result, _ = self.sections_result(self.section("ihg", parts=[{"hotels": ["A"]}]),
                                         self.section("marriott", "HOTEL_BROWSER_ADMISSION_TIMEOUT"), code=0)
        self.assertEqual(result["data"]["sections"][1]["failure"]["code"], "HOTEL_BROWSER_ADMISSION_TIMEOUT")
        self.assertIsNone(trace.lookup("host-call-1"))

    def test_curation_is_by_declared_position_only(self):
        hotel = definition.load_all()["hotel"]
        nested = {"sections": [{"parts": [{"failure": {"code": "SIGNED_OUT", "message": "kept", "step": "kept"}}],
                                "failure": {"message": "no code here", "step": "kept"}}],
                  "failure": {"code": "SIGNED_OUT", "message": "kept", "step": "kept"}}
        self.assertIs(errors.curated_failures("text", hotel), "text")
        curated = errors.curated_failures(nested, hotel)
        self.assertEqual(curated, nested)  # no code at the declared path: nothing changes
        printed = {"sections": [{"failure": {"code": "SIGNED_OUT", "message": "x", "step": "y"}}]}
        before = json.dumps(printed)
        self.assertEqual(errors.curated_failures(printed, hotel)["sections"][0]["failure"],
                         {"code": "SIGNED_OUT", "message": hotel.errors["SIGNED_OUT"]})
        self.assertEqual(json.dumps(printed), before)  # the printed result itself is not modified
        gmail = definition.load_all()["gmail"]
        self.assertIs(errors.curated_failures(printed, gmail), printed)  # no declared path, no change

    def test_a_listed_code_inside_a_failed_section_keeps_its_category(self):
        # As observed in a hotel search where the only chain could not be admitted: the listed
        # code sat in sections[].failure.code and the call was labelled unknown_error.
        result, sections = self.sections_result(self.section("marriott", "HOTEL_BROWSER_ADMISSION_TIMEOUT"))
        self.assertEqual(result, {"status": "error", "error": "HOTEL_BROWSER_ADMISSION_TIMEOUT", "message": ADMISSION_LINE,
                                  "partial": {"command": "search", "sections": sections, "next": []}})
        self.assertNotIn("npm run", results.dumps(result))  # the envelope's retry command line is still dropped
        self.assertEqual(trace.lookup("host-call-1")["trace"]["code"], "HOTEL_BROWSER_ADMISSION_TIMEOUT")
        self.assertEqual(len(self.launches()), 1)

    def test_several_failed_sections(self):
        # different listed codes: the first in the result's order names the call, all stay visible
        result, sections = self.sections_result(self.section("ihg", "SIGNED_OUT"),
                                                self.section("marriott", "HOTEL_BROWSER_ADMISSION_TIMEOUT"))
        self.assertEqual((result["error"], result["message"]), ("SIGNED_OUT", "The account was signed out during the request."))
        self.assertEqual([part["failure"]["code"] for part in result["partial"]["sections"]],
                         ["SIGNED_OUT", "HOTEL_BROWSER_ADMISSION_TIMEOUT"])
        # an unlisted or catch-all code does not hide a classified one in another section
        result, _ = self.sections_result(self.section("ihg", "SOMETHING_NEW"), self.section("hilton", "TOOL_CRASHED"),
                                         self.section("marriott", "HOTEL_BROWSER_ADMISSION_TIMEOUT"))
        self.assertEqual(result["error"], "HOTEL_BROWSER_ADMISSION_TIMEOUT")
        self.assertEqual(len(result["partial"]["sections"]), 3)

    def test_sections_with_only_unlisted_codes_are_unknown_error(self):
        result, sections = self.sections_result(self.section("ihg", "SOMETHING_NEW"), self.section("hilton", "TOOL_CRASHED"),
                                                call_id="unlisted-sections")
        self.assertEqual(result, {**UNKNOWN, "partial": {"command": "search", "sections": sections, "next": []}})
        self.assertEqual(trace.lookup("unlisted-sections")["trace"]["code"], "SOMETHING_NEW")
        result, _ = self.sections_result(self.section("ihg"), call_id="no-code")  # nothing reported at all
        self.assertEqual(result["error"], "unknown_error")

    def test_a_result_where_some_sections_worked_is_data_with_its_failures(self):
        worked = self.section("ihg", parts=[{"hotels": ["A", "B"]}])
        failed = self.section("marriott", "HOTEL_BROWSER_ADMISSION_TIMEOUT")
        result, sections = self.sections_result(worked, failed, code=0)
        self.assertEqual(result, {"status": "ok", "data": {"command": "search", "sections": sections, "next": []}})
        self.assertEqual(result["data"]["sections"][1]["failure"]["code"], "HOTEL_BROWSER_ADMISSION_TIMEOUT")
        self.assertIsNone(trace.lookup("host-call-1"))

    def test_failure_paths_are_read_only_where_a_definition_declares_them(self):
        observed = {"command": "search", "sections": [self.section("marriott", "HOTEL_BROWSER_ADMISSION_TIMEOUT")]}
        real = definition.load_all()
        hotel = real["hotel"]
        self.assertEqual(hotel.failure_paths, ("sections.failure.code",))
        self.assertEqual(errors.detect_code(hotel, observed, ""), "HOTEL_BROWSER_ADMISSION_TIMEOUT")
        summary = errors.error_summary("HOTEL_BROWSER_ADMISSION_TIMEOUT", hotel)
        self.assertEqual((summary["error"], summary["message"]),
                         ("HOTEL_BROWSER_ADMISSION_TIMEOUT", hotel.errors["HOTEL_BROWSER_ADMISSION_TIMEOUT"]))
        for name, other in real.items():
            if name != "hotel":
                self.assertEqual(other.failure_paths, ())
                self.assertIsNone(errors.detect_code(other, observed, ""), name)
        # a top-level error still comes first, and a code elsewhere in the result is not read
        self.assertEqual(errors.detect_code(hotel, {**observed, "error": {"code": "PROFILE_BUSY"}}, ""), "PROFILE_BUSY")
        self.assertIsNone(errors.detect_code(hotel, {"sections": [{"parts": [{"failure": {"code": "SIGNED_OUT"}}]}]}, ""))

    def test_partial_results_are_kept(self):
        document = {"status": "no_route", "message": "nothing by transit", "routes": [{"mode": "drive", "minutes": 28}],
                    "retry": ["npm run hotel -- search"]}
        result = self.failed(json.dumps(document))
        self.assertEqual(result, {"status": "error", "error": "no_route", "message": "No route was found.",
                                  "partial": {"routes": [{"mode": "drive", "minutes": 28}]}})

    def test_write_uncertainty_is_kept(self):
        note = "A change may already have been made. Check before trying again; nothing was retried."
        self.assertEqual(self.failed(stderr="RuntimeError: connection reset\n", operation="write"),
                         {**UNKNOWN, "uncertain": True, "note": note})
        self.assertEqual(self.failed(stderr="RuntimeError: connection reset\n", operation="read"), UNKNOWN)
        known = self.failed(stderr="CONFLICT: changed\n", operation="write")  # a known code says what happened
        self.assertEqual(known, {"status": "error", "error": "CONFLICT", "message": "The item changed since it was read."})
        self.assertEqual(len(self.launches()), 3)

    def test_a_listed_code_can_declare_that_the_outcome_is_uncertain(self):
        note = "A change may already have been made. Check before trying again; nothing was retried."
        self.assertEqual(self.definitions["probe"].uncertain_errors, frozenset({"WRITE_OUTCOME_UNKNOWN"}))
        self.assertEqual(self.definitions["probe"].errors["WRITE_OUTCOME_UNKNOWN"],
                         "The change was sent but its result could not be confirmed.")  # the line, in either form
        written = self.failed(stderr="Probe | WRITE_OUTCOME_UNKNOWN: connection lost after sending\n", operation="write")
        self.assertEqual(written, {"status": "error", "error": "WRITE_OUTCOME_UNKNOWN",
                                   "message": "The change was sent but its result could not be confirmed.",
                                   "uncertain": True, "note": note})
        read = self.failed(stderr="Probe | WRITE_OUTCOME_UNKNOWN: connection lost\n", operation="read")
        self.assertEqual(read, {"status": "error", "error": "WRITE_OUTCOME_UNKNOWN",
                                "message": "The change was sent but its result could not be confirmed."})
        plain = self.failed(stderr="NETWORK_ERROR: unreachable\n", operation="write")  # declared uncertain: false
        self.assertEqual(plain, {"status": "error", "error": "NETWORK_ERROR", "message": "The service could not be reached."})
        self.assertEqual(trace.lookup("host-call-1")["trace"]["returned"], {"error": "NETWORK_ERROR"})
        self.assertEqual(len(self.launches()), 3)  # nothing is run again


class ConfirmationTest(DispatchCase):
    def test_a_command_the_classifier_refuses_is_never_started(self):
        self.assertEqual(self.call({"operation": "not_in_catalog"}), UNKNOWN)
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.seen, [])
        record = trace.lookup("host-call-1")
        self.assertIn("not started", record["error"]["message"])
        self.assertEqual(record["trace"]["classifier"]["error"], "unsupported_command")

    def test_a_read_operation_mapped_to_a_write_command_is_never_started(self):
        self.assertEqual(self.call({"operation": "read_mapped_to_a_write", "text": "hello"}), UNKNOWN)
        self.assertEqual(self.launches(), [])
        self.assertIn("read-classed operation", trace.lookup("host-call-1")["trace"]["reason"])

    def test_a_forced_dry_run_and_a_write_operation_may_use_the_write_command(self):
        self.assertEqual(self.call({"operation": "preview", "text": "hello"})["status"], "ok")
        self.assertEqual(self.call({"operation": "send", "text": "hello"})["status"], "ok")
        preview, send = self.launches()
        self.assertEqual(preview["argv"], ["call", "tool", "--arguments-file", "-", "--dry-run"])
        self.assertEqual(send["argv"], ["call", "tool", "--arguments-file", "-"])
        self.assertEqual(json.loads(preview["stdin"]), {"text": "hello"})
        # the request cannot add or remove the flag
        self.assertEqual(self.call({"operation": "preview", "text": "hello", "dry_run": False}),
                         results.invalid_parameter("dry_run"))

    def test_a_fault_inside_the_dispatcher_is_unknown_error(self):
        original = dispatch_module.execute.start
        dispatch_module.execute.start = lambda *args, **kwargs: (_ for _ in ()).throw(OSError(f"no helper token={MARK}"))
        try:
            self.assertEqual(self.call({"operation": "read"}), UNKNOWN)
        finally:
            dispatch_module.execute.start = original
        record = trace.lookup("host-call-1")
        self.assertEqual(record["error"]["type"], "OSError")
        self.assertNotIn(MARK, json.dumps(record))


class EventsAndStopTest(DispatchCase):
    def test_readiness_reaches_the_sink_before_the_result(self):
        result = self.call({"operation": "slow_read", "seconds": 0.3})
        self.assertEqual(result, {"status": "ok", "data": {"probe": True}})  # the prompt line is not data
        kinds = [event["kind"] for event in self.seen]
        self.assertIn("readiness", kinds[:-1])
        self.assertEqual(kinds[-1], "result")
        self.assertEqual(next(event for event in self.seen if event["kind"] == "readiness")["message"], READY_MESSAGE)
        self.assertEqual(self.npm_calls(), [["run", "--silent", "fixture-npm", "--", "slow", "--seconds", "0.3"]])

    def stop_at_readiness(self, operation):
        def sink(event):
            if event["kind"] == "readiness":
                call.cancel()

        call = begin("probe", {"operation": operation, "seconds": 30}, sink, "stopped-call",
                     definitions=self.definitions, catalog=self.catalog)
        return call.wait()

    def test_a_stopped_read(self):
        result = self.stop_at_readiness("slow_read")
        self.assertEqual(result, {"status": "error", "error": "cancelled",
                                  "message": "The request was stopped before it finished."})
        self.assertEqual(len(self.launches()), 1)
        record = trace.lookup("stopped-call")
        self.assertEqual(record["trace"]["outcome"], "cancelled")
        self.assertIn("PA_READY", record["trace"]["stdout"])  # the maintainer still sees what was printed

    def readiness_messages(self):
        return [event["message"] for event in self.seen if event["kind"] == "readiness"]

    def test_an_expired_prompt_is_not_in_a_timed_out_result(self):
        # As observed with a flight sign-in that nobody completed: the prompt was pushed while
        # the call ran, and then came back as "partial" beside LOGIN_TIMEOUT.
        result = self.failed(stdout=FLIGHT_PROMPT + "\n",
                             stderr="delta needs sign-in.\nError code: LOGIN_TIMEOUT\nLogs saved at /Users/x/l.json\n",
                             code=57)
        self.assertEqual(result, {"status": "error", "error": "LOGIN_TIMEOUT", "message": SENTENCE})
        self.assertEqual(self.readiness_messages(), [FLIGHT_READY_MESSAGE])  # it was pushed, once, while active
        self.assertEqual([event["kind"] for event in self.seen][-1], "result")
        self.assertIn("Complete login or verification", trace.lookup("host-call-1")["trace"]["stdout"])
        self.assertEqual(len(self.launches()), 1)

    def test_partial_data_printed_after_a_prompt_is_kept(self):
        options = "Outbound options\n1. DL 123 $200 (login not needed for this fare)\n2. DL 456 $240"
        result = self.failed(stdout=f"{FLIGHT_PROMPT}\n{options}\n",
                             stderr="Return leg failed.\nError code: INVALID_INPUT\nLogs saved at /Users/x/l.json\n", code=2)
        self.assertEqual(result, {"status": "error", "error": "INVALID_INPUT",
                                  "message": "The request could not be used as given.", "partial": options})
        self.assertEqual(self.readiness_messages(), [FLIGHT_READY_MESSAGE])

    def test_a_successful_result_after_a_sign_in_has_no_prompt(self):
        flights = "Outbound options\n1. DL 123 $200\n2. DL 456 $240\n"
        result = self.failed(stdout=f"{FLIGHT_PROMPT}\n{flights}", code=0)
        self.assertEqual(result, {"status": "ok", "data": flights})
        self.assertEqual(self.readiness_messages(), [FLIGHT_READY_MESSAGE])
        # a JSON document printed after the prompt is data again, not text
        self.seen.clear()
        result = self.failed(stdout=FLIGHT_PROMPT + '\n{"flights": [{"number": "DL 123", "price": 200}]}\n', code=0)
        self.assertEqual(result, {"status": "ok", "data": {"flights": [{"number": "DL 123", "price": 200}]}})
        self.assertEqual(self.readiness_messages(), [FLIGHT_READY_MESSAGE])

    def test_only_the_declared_prompt_lines_are_removed(self):
        text = ("Complete the login form later if you wish.\n"   # mentions login, carries no marker
                "Open the consent page for profile 'x'\n"         # a marker declared for standard error only
                "1. DL 123 $200\n")
        self.assertEqual(self.failed(stdout=text, code=0), {"status": "ok", "data": text})
        self.assertEqual(self.readiness_messages(), [])
        document = {"note": FLIGHT_PROMPT, "items": [1]}  # inside a JSON document it is content
        self.assertEqual(self.failed(stdout=json.dumps(document), code=0), {"status": "ok", "data": document})

    def test_a_stopped_write_is_uncertain(self):
        result = self.stop_at_readiness("slow_write")
        self.assertEqual((result["error"], result["uncertain"]), ("cancelled", True))
        self.assertEqual(result["note"], errors.UNCERTAIN_NOTE)
        self.assertEqual(len(self.launches()), 1)
