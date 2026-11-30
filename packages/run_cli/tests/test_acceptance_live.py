"""The live-matrix, access-discovery and host-session tooling, against recorded sample results.

Nothing here starts a command: every request goes to a scripted stand-in for the backend.
"""
import io
import itertools
import json
import os
import shutil
import types
import unittest

from packages.run_cli import results
from packages.run_cli.acceptance import access_discovery, host_sessions, live_matrix, run_fixture_tests
from packages.run_cli.acceptance.live_matrix import (BLOCKED, CONDITION_UNMET, PASSED, UTILITY_FAILURE,
                                                     WRAPPER_FAILURE, Exchange, classify_unit)

from . import REPO_ROOT

SCRATCH_ROOT = REPO_ROOT / ".dev" / "run-cli-tests" / "acceptance-live"
_counter = itertools.count()
RUN_ARGS = ["--run-date", "2026-11-30", "--runstamp", "20261130T000000Z"]
ALIASES = {
    live_matrix.GOOGLE_PROFILE: "zz-google-alias",
    live_matrix.NOTION_PROFILE: "zz-notion-alias",
    live_matrix.NOTION_WORKSPACE: "zz-workspace-alias",
    **{live_matrix.flight_variable(name): f"zz-{name}-alias" for name in live_matrix.AIRLINES},
    **{live_matrix.hotel_variable(name): "zz-hotel-alias" for name in live_matrix.HOTELS},
}


def done(output="", exit_code=0, stderr=""):
    return results.completed(exit_code, output, stderr)


def exchange(*received, cancel_requested=False):
    return Exchange("template", "digest", results=list(received), cancel_requested=cancel_requested)


WEATHER_SEARCH = {"schema_version": "weather.search.v1", "status": "ok", "candidates": [
    {"name": "Cambridge", "admin1": "Massachusetts", "country_code": "US"}]}
WEATHER_GET = {"schema_version": "weather.v1", "status": "ok", "units": {"temperature": "°F"},
               "weather": {"status": "ok", "attribution": "Weather data by Sample Source (https://example.invalid/)",
                           "hourly": [{"time": "2026-12-01T13:00:00-05:00", "temperature": 44.6},
                                      {"time": "2026-12-01T14:00:00-05:00", "temperature": 45.2}]}}
HOTEL_OUTPUT = "\n".join([
    "## IHG (profile zz-hotel-alias)",
    "Stay 2027-01-29 → 2027-02-01. Read live at 2026-11-30T00:00:00Z.",
    'Query (pass as --query): {"destination":"Miami, FL, USA"}',
    "Sample Hotel One",
    "",
    "## Hilton (profile zz-hotel-alias)",
    "ACCESS_DENIED: The hotel provider denied browser access.",
    "",
    "## Marriott (profile zz-hotel-alias)",
    "Stay 2027-01-29 → 2027-02-01. Read live at 2026-11-30T00:00:00Z.",
    "",
    "Next (examples with the first selectable names; list the names you choose, exactly as printed above):",
    "Next: npm run hotel -- open --source ihg --profile zz-hotel-alias --query '{\"destination\":\"Miami, FL, USA\"}'"
    " --hotels '[{\"source\":\"ihg\",\"hotel\":\"Sample Hotel One\"}]'",
])


class ScratchCase(unittest.TestCase):
    def setUp(self):
        self.scratch = SCRATCH_ROOT / f"{os.getpid()}-{next(_counter)}"
        self.scratch.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, self.scratch, ignore_errors=True)


class ResultClassTest(unittest.TestCase):
    """Recorded sample results for each of the baseline's five result classes."""

    def test_passed_when_the_conditions_hold(self):
        pair = [exchange(done(WEATHER_SEARCH)), exchange(done(WEATHER_GET))]
        conditions = live_matrix.ROW_SPECS["A1"].evaluate(pair)
        self.assertTrue(all(conditions.values()), conditions)
        self.assertEqual(classify_unit(pair, conditions, "weather")[0], PASSED)

    def test_passed_after_running_results(self):
        running = results.running("job-1", "", "")
        item = exchange(running, running, results.completed(0, "Fetched live for this request.\n", job="job-1"))
        self.assertEqual(classify_unit([item], live_matrix.ROW_SPECS["A10"].evaluate([item]), "flight")[0], PASSED)

    def test_wrapper_failure_samples(self):
        samples = {
            "rejection": results.unsupported_command(),
            "running_without_job": {"status": "running", "output": "", "stderr": ""},
            "completed_without_exit_code": {"status": "completed", "output": ""},
            "unknown_status": {"status": "done", "exit_code": 0, "output": ""},
            "not_an_object": "completed",
            "cancelled_without_request": results.cancelled("job-1", ""),
        }
        for reason, sample in samples.items():
            with self.subTest(reason):
                self.assertEqual(classify_unit([exchange(sample)], {"exit_0": False}, "flight")[:2],
                                 (WRAPPER_FAILURE, reason))

    def test_blocked_samples(self):
        cancelled = exchange(results.running("job-1", "", ""), results.cancelled("job-1", ""), cancel_requested=True)
        self.assertEqual(classify_unit([cancelled], {"exit_0": False}, "flight")[:2],
                         (BLOCKED, "cancelled_after_20_minutes"))
        google = done("", 1, json.dumps({"source": "google", "error": {"code": "LOGIN_REQUIRED", "message": "m"}}))
        notion = done({"status": "error", "error": {"code": "RATE_LIMITED", "message": "m"}}, 1)
        samples = [
            ("google", google, live_matrix.SIGN_IN, ["LOGIN_REQUIRED"]),
            ("notion", notion, live_matrix.RATE_LIMIT, ["RATE_LIMITED"]),
            ("flight", done("", 17, "Profile could not complete search. Logs saved at /x"), live_matrix.ACCESS,
             ["ACCESS_CHALLENGE"]),
            ("slack", done("", 1, "Slack sign-in is required. Run ./bin/slack login."), live_matrix.SIGN_IN,
             ["slack:sign_in_required"]),
            ("maps", done({"schema_version": "route-plan.v1", "status": "setup_required"}, 2),
             live_matrix.DEVICE_SETUP, ["setup_required"]),
            ("weather", done({"schema_version": "weather.v1", "status": "unavailable",
                              "weather": {"status": "unavailable"}}, 1), live_matrix.AVAILABILITY, ["unavailable"]),
        ]
        for family, sample, reason, codes in samples:
            with self.subTest(family):
                self.assertEqual(classify_unit([exchange(sample)], {"exit_0": False}, family),
                                 (BLOCKED, reason, codes))

    def test_utility_failure_samples(self):
        unobserved = done("", 41, "Source could not complete search. Logs saved at /x")
        self.assertEqual(classify_unit([exchange(unobserved)], {"exit_0": False}, "flight"),
                         (UTILITY_FAILURE, "error_code", ["SOURCE_CONTRACT_UNOBSERVED"]))
        self.assertEqual(classify_unit([exchange(done("", 3))], {"exit_0": False}, "google")[:2],
                         (UTILITY_FAILURE, "non_zero_exit"))
        invalid = done({"schema_version": "place-info.v1", "status": "invalid_input"}, 2)
        self.assertEqual(classify_unit([exchange(invalid)], {"exit_0": False}, "maps")[:2],
                         (UTILITY_FAILURE, "error_code"))

    def test_condition_unmet_sample(self):
        item = exchange(done({"operation": "gmail.labels", "labels": [{"labelId": "SENT"}]}))
        conditions = live_matrix.ROW_SPECS["A5"].evaluate([item])
        self.assertEqual(conditions["inbox_label_present"], False)
        self.assertEqual(classify_unit([item], conditions, "google")[:2], (CONDITION_UNMET, "condition_not_held"))

    def test_hotel_sections_are_classified_per_provider(self):
        sections = live_matrix.hotel_sections(HOTEL_OUTPUT)
        self.assertEqual(sorted(sections), ["hilton", "ihg", "marriott"])
        self.assertNotIn("Next: ", sections["marriott"])
        self.assertEqual([kind for kind, _, _ in live_matrix.generated_commands(done(HOTEL_OUTPUT))], ["Next"])

    def test_attribution_is_separate_and_fixed_by_class(self):
        self.assertIsNone(live_matrix.attribution_for(PASSED))
        self.assertEqual(live_matrix.attribution_for(WRAPPER_FAILURE)["status"], "defect of this effort")
        self.assertEqual(live_matrix.attribution_for(BLOCKED)["status"], "not attributed")
        self.assertEqual(live_matrix.attribution_for(UTILITY_FAILURE)["status"], "unconfirmed")


A1 = run_fixture_tests.a1_rows()


def timeout_sample(row_id, profile="pa_probe"):
    """The Completed result of A1's T25 sample for ``row_id``, as run_cli returns it, for ``profile``."""
    item = next(item for item in A1["t25"]["requests"] if item["id"] == row_id)
    text = run_fixture_tests.t25_text(item, A1["sentence"], "/private/diagnostic.json").replace("pa_probe", profile)
    if item["stream"] == "stderr":
        return done("", item["exit_code"], text)
    try:
        return done(json.loads(text), item["exit_code"])
    except ValueError:
        return done(text, item["exit_code"])


class LoginTimeoutTest(unittest.TestCase):
    """Addition A1: LOGIN_TIMEOUT is a blocked sign-in result for all five tools (T14)."""

    def test_each_tools_timeout_output_classifies_as_a_blocked_sign_in(self):
        for family, row_id in (("flight", "F-10[alaska]"), ("google", "G-5"), ("google", "G-5--json"),
                               ("slack", "S-3"), ("notion", "N-4")):
            with self.subTest(row_id):
                self.assertEqual(classify_unit([exchange(timeout_sample(row_id))], {"exit_0": False}, family),
                                 (BLOCKED, live_matrix.SIGN_IN, ["LOGIN_TIMEOUT"]))
                self.assertIn("LOGIN_TIMEOUT", live_matrix.HOLD_CODES[family])

    def test_a_hotel_sections_timeout_classifies_as_a_blocked_sign_in(self):
        self.assertIn("LOGIN_TIMEOUT", live_matrix.HOLD_CODES["hotel"])
        text = timeout_sample("H-8[hilton,marriott]")["output"]
        for provider in ("hilton", "marriott"):
            codes = live_matrix._SECTION_CODE.findall(live_matrix.hotel_sections(text)[provider])
            self.assertEqual(classify_unit([exchange(timeout_sample("H-8[hilton,marriott]"))], {"exit_0": False},
                                           "hotel", codes), (BLOCKED, live_matrix.SIGN_IN, ["LOGIN_TIMEOUT"]))
        document = timeout_sample("H-8[ihg]--json")["output"]
        self.assertEqual(live_matrix.hotel_json_codes(document, "ihg"), ["LOGIN_TIMEOUT"])
        self.assertIsNone(live_matrix.hotel_json_codes(document, "hilton"))

    def test_slack_text_other_than_the_code_is_not_a_timeout(self):
        self.assertEqual(live_matrix.error_codes("slack", done("", 1, "Slack sign-in is required.")),
                         ["slack:sign_in_required"])


class FakeBackend:
    """A scripted backend: the first matching rule answers a command; jobs follow a script."""

    def __init__(self, rules, jobs=None):
        self.rules, self.jobs, self.requests = rules, jobs or {}, []

    def __call__(self, request):
        self.requests.append(request)
        if "job" in request:
            return self.jobs[request["job"]](request)
        for needle, answer in self.rules:
            if needle in request["command"]:
                return answer(request) if callable(answer) else answer
        return done("", 9)

    def commands(self):
        return [request["command"] for request in self.requests if "command" in request]


class MatrixCase(ScratchCase):
    def run_matrix(self, argv, backend, env=None, probe=None):
        out = io.StringIO()
        code = live_matrix.main([*argv, *RUN_ARGS, "--evidence-dir", str(self.scratch)], env=env or {},
                                handle=backend, stdout=out, probe_factory=probe)
        files = sorted(self.scratch.glob("*.json"))
        text = files[-1].read_text(encoding="utf-8") if files else ""
        units = {(unit["row"], unit["provider"]): unit for unit in json.loads(text)["units"]} if text else {}
        return code, out.getvalue(), text, units


class DryRunTest(MatrixCase):
    def test_list_env_prints_names_only(self):
        out = io.StringIO()
        self.assertEqual(live_matrix.main(["--list-env"], env=ALIASES, stdout=out), 0)
        self.assertEqual(out.getvalue().split(), [name for name, _, _ in live_matrix.ENV_SCHEMA])
        self.assertNotIn("zz-", out.getvalue())

    def test_dry_run_without_access_blocks_rows_and_passes_none(self):
        def never(request):
            raise AssertionError("a dry run sends nothing")
        code, printed, text, units = self.run_matrix(["--dry-run"], never)
        self.assertEqual(code, 1)
        self.assertNotIn(PASSED, [unit["result"] for unit in units.values()])
        for row in ("A5", "A6", "A7", "A9"):
            self.assertEqual((units[row, None]["result"], units[row, None]["reason"]), (BLOCKED, "selection_unset"))
        for row, names in (("A10", live_matrix.AIRLINES), ("A10c", live_matrix.AIRLINES),
                           ("A11", live_matrix.HOTELS), ("A11c", live_matrix.HOTELS)):
            for name in names:
                self.assertEqual(units[row, name]["result"], BLOCKED)
        for row in ("A1", "A2", "A3", "A4", "A8", "A11g", "A12"):
            self.assertEqual((units[row, None]["result"], units[row, None]["not_run"]), (None, "dry_run"))
        self.assertIn("T14: not passed", printed)
        self.assertFalse(json.loads(text)["summary"]["t14_passed"])
        planned = [item for unit in units.values() for item in unit.get("planned", [])]
        self.assertTrue(planned)
        self.assertEqual({item["run_cli_classification"] for item in planned}, {"valid"})

    def test_dry_run_with_selections_never_prints_or_records_them(self):
        code, printed, text, units = self.run_matrix(["--dry-run"], None, env=ALIASES)
        self.assertEqual(code, 1)
        self.assertNotIn("zz-", printed + text)
        self.assertEqual(units["A5", None]["not_run"], "dry_run")
        self.assertIn("--profile <profile>", units["A5", None]["planned"][0]["request"])

    def test_an_invalid_selection_blocks(self):
        env = {**ALIASES, live_matrix.GOOGLE_PROFILE: "bad alias; rm"}
        _, _, _, units = self.run_matrix(["--dry-run", "--rows", "A5"], None, env=env)
        self.assertEqual((units["A5", None]["result"], units["A5", None]["reason"]), (BLOCKED, "selection_invalid"))

    def test_row_selection_rules(self):
        rows = [row["id"] for row in live_matrix.load_rows()["rows"]]
        self.assertEqual(live_matrix.parse_rows("A12,A1", rows), ["A12", "A1"])
        for bad in ("A99", "A10c", "A1,A1", "A11g,A11"):
            with self.subTest(bad), self.assertRaises(ValueError):
                live_matrix.parse_rows(bad, rows)


class LiveRunTest(MatrixCase):
    def test_weather_row_passes_and_only_then_exit_is_zero(self):
        backend = FakeBackend([("bin/weather search", done(WEATHER_SEARCH)), ("bin/weather get", done(WEATHER_GET))])
        code, printed, text, units = self.run_matrix(["--rows", "A1"], backend)
        self.assertEqual((code, units["A1", None]["result"]), (0, PASSED))
        self.assertEqual(len(backend.commands()), 2)
        self.assertFalse(json.loads(text)["summary"]["t14_passed"])     # one row is not the whole test
        self.assertNotIn("Cambridge\"", text.replace("'Cambridge'", ""))  # no output content in evidence

    def test_job_is_followed_and_cancelled_at_twenty_minutes(self):
        clock = [0.0]
        backend = FakeBackend([("npm run flight", results.running("job-1", "", ""))], jobs={
            "job-1": lambda request: results.cancelled("job-1", "") if request.get("cancel")
            else results.running("job-1", "", "")})
        runner = live_matrix.Runner(backend, ALIASES, live_matrix.RunValues.now("2026-11-30", "20261130T000000Z"),
                                    clock=lambda: clock[0],
                                    sleep=lambda seconds: clock.__setitem__(0, clock[0] + seconds))
        runner.run(["A10"])
        alaska = runner.records[0]
        self.assertEqual((alaska["result"], alaska["reason"]), (BLOCKED, "cancelled_after_20_minutes"))
        job_requests = [request for request in backend.requests if request.get("job") == "job-1"]
        self.assertEqual(job_requests[-1], {"job": "job-1", "cancel": True})
        self.assertEqual(sum(1 for request in job_requests if request.get("cancel")), 3)   # once per airline
        self.assertEqual(len(backend.commands()), 3)                                       # nothing is retried
        self.assertGreaterEqual(clock[0], live_matrix.CANCEL_AFTER_SECONDS)

    def test_no_further_command_names_a_provider_after_its_refusal(self):
        refused = done("", 1, json.dumps({"error": {"code": "ACCESS_DENIED", "message": "m"}}))
        backend = FakeBackend([("gmail labels", refused)])
        code, _, text, units = self.run_matrix(["--rows", "A5,A6,A7"], backend, env=ALIASES)
        self.assertEqual(code, 1)
        self.assertEqual((units["A5", None]["result"], units["A5", None]["error_codes"]), (BLOCKED, ["ACCESS_DENIED"]))
        for row in ("A6", "A7"):
            self.assertEqual((units[row, None]["result"], units[row, None]["not_run"]), (None, "provider_rule"))
        self.assertEqual(len(backend.commands()), 1)
        self.assertIn("zz-google-alias", backend.commands()[0])
        self.assertNotIn("zz-", text)
        self.assertEqual(json.loads(text)["providers_held"], {"google": "ACCESS_DENIED"})

    def test_no_further_command_names_a_provider_after_its_login_timeout(self):
        """A1: after LOGIN_TIMEOUT the unit is Blocked and nothing more naming that provider is sent."""
        live = done("Fetched live for this request.\n")
        hotel = timeout_sample("H-8[ihg]", "zz-hotel-alias")["output"] + HOTEL_OUTPUT.split("\n\n", 1)[1]
        backend = FakeBackend([
            ("--source alaska", timeout_sample("F-10[alaska]", "zz-alaska-alias")),
            ("npm run flight", live),
            ("npm run hotel", done(hotel, 0)),
            ("./bin/google", timeout_sample("G-5--json", "zz-google-alias")),
            ("./bin/slack tools", timeout_sample("S-3")),
            ("./bin/notion", timeout_sample("N-4", "zz-notion-alias")),
        ])
        rows = "A5,A6,A7,A8,A9,A10,A10c,A11,A11c"
        _, _, text, units = self.run_matrix(["--rows", rows], backend, env=ALIASES)
        for unit, provider in ((("A5", None), "google"), (("A8", None), "slack"), (("A9", None), "notion"),
                               (("A10", "alaska"), "alaska"), (("A11", "ihg"), "ihg")):
            with self.subTest(provider):
                self.assertEqual((units[unit]["result"], units[unit]["reason"], units[unit]["error_codes"]),
                                 (BLOCKED, live_matrix.SIGN_IN, ["LOGIN_TIMEOUT"]))
                self.assertEqual(json.loads(text)["providers_held"][provider], "LOGIN_TIMEOUT")
        for unit in (("A6", None), ("A7", None), ("A10c", "alaska"), ("A11c", "ihg")):
            self.assertEqual(units[unit]["not_run"], "provider_rule", unit)
        commands = backend.commands()
        for needle in ("./bin/google", "./bin/slack", "./bin/notion", "--source alaska"):
            self.assertEqual(sum(needle in command for command in commands), 1, needle)
        self.assertEqual(sum(command.startswith("npm run hotel") and "--source ihg" in command
                             for command in commands), 1)
        self.assertEqual(units["A10", "delta"]["result"], PASSED)     # other providers go on
        self.assertIsNone(units["A10c", "delta"]["not_run"])

    def test_cache_follow_up_only_for_airlines_that_passed(self):
        live = done("Fetched live for this request.\n")
        backend = FakeBackend([
            ("--source alaska --profile zz-alaska-alias --origin SEA --destination SFO --depart 2027-01-14 "
             "--cabin '=Main' --limit 5 --refresh", live),
            ("--source alaska", done("Cached snapshot from 2026-11-30; not refreshed.\n")),
            ("--source delta", done("", 41, "Logs saved at /x")),
            ("--source united", done("", 33, "Logs saved at /x")),
        ])
        _, _, _, units = self.run_matrix(["--rows", "A10,A10c"], backend, env=ALIASES)
        self.assertEqual([units["A10", name]["result"] for name in live_matrix.AIRLINES],
                         [PASSED, UTILITY_FAILURE, BLOCKED])
        self.assertEqual(units["A10c", "alaska"]["result"], PASSED)
        self.assertEqual(units["A10c", "delta"]["not_run"], "first_row_not_passed")
        self.assertEqual(units["A10c", "united"]["not_run"], "provider_rule")       # verification is not repeated
        self.assertEqual(len(backend.commands()), 4)
        self.assertNotIn("--refresh", backend.commands()[-1])

    def test_hotel_row_is_decided_per_provider_and_generated_commands_go_to_the_probe(self):
        cached = "## IHG (profile zz-hotel-alias)\nSaved at t: an identical request within 60 minutes; no page was loaded."
        backend = FakeBackend([("--source ihg --source hilton --source marriott --profile zz-hotel-alias",
                                done(HOTEL_OUTPUT)), ("--source ihg --profile", done(cached))])
        observed = []

        class Probe:
            def observe(self, request):
                observed.append(request["command"])
                return types.SimpleNamespace(result=done({"probe": True}), markers=["PA_MARK_LAUNCHED"],
                                             capture={"entry_point": "packages/hotel-harness/src/cli.ts", "argv": []})

            def close(self):
                observed.append("closed")

        code, _, text, units = self.run_matrix(["--rows", "A11,A11c,A11g"], backend, env=ALIASES, probe=Probe)
        self.assertEqual(code, 1)
        self.assertEqual([units["A11", name]["result"] for name in live_matrix.HOTELS],
                         [PASSED, BLOCKED, CONDITION_UNMET])
        self.assertEqual(units["A11", "hilton"]["error_codes"], ["ACCESS_DENIED"])
        self.assertEqual(units["A11c", "ihg"]["result"], PASSED)
        self.assertEqual(units["A11c", "hilton"]["not_run"], "provider_rule")
        self.assertEqual(units["A11c", "marriott"]["not_run"], "first_row_not_passed")
        self.assertEqual(len(backend.commands()), 2)
        self.assertEqual((units["A11g", None]["result"], units["A11g", None]["evidence_class"]), (PASSED, "probe"))
        self.assertEqual(len(observed), 2)
        self.assertTrue(observed[0].startswith("npm run hotel -- open --source ihg --profile zz-hotel-alias"))
        self.assertNotIn("zz-", text)
        self.assertIn("--profile <profile>", units["A11g", None]["requests"][0]["request"])

    def test_generated_command_rejected_in_the_probe_is_a_wrapper_failure(self):
        backend = FakeBackend([("npm run hotel", done(HOTEL_OUTPUT))])
        probe = types.SimpleNamespace(
            observe=lambda request: types.SimpleNamespace(result=results.unsupported_command(), markers=[], capture=None),
            close=lambda: None)
        _, _, _, units = self.run_matrix(["--rows", "A11,A11g"], backend, env=ALIASES, probe=lambda: probe)
        self.assertEqual((units["A11g", None]["result"], units["A11g", None]["reason"]),
                         (WRAPPER_FAILURE, "rejection"))

    def test_slack_tool_is_taken_from_the_listing_and_recorded(self):
        tools = [{"name": "slack_send_message", "inputSchema": {"type": "object"}},
                 {"name": "slack_search_public", "annotations": {"readOnlyHint": True},
                  "inputSchema": {"type": "object", "required": ["query"], "properties": {"query": {"type": "string"}}}}]
        backend = FakeBackend([("./bin/slack tools", done(tools)), ("./bin/slack call", done({"content": []}))])
        _, _, _, units = self.run_matrix(["--rows", "A8"], backend)
        self.assertEqual(units["A8", None]["result"], PASSED)
        self.assertEqual(backend.requests[1], {"command": "./bin/slack call slack_search_public --arguments-file -",
                                               "payload": {"query": "run_cli"}})
        self.assertEqual(units["A8", None]["slack_tool_choice"]["tool"], "slack_search_public")

        backend = FakeBackend([("./bin/slack tools", done(tools[:1]))])
        _, _, _, units = self.run_matrix(["--rows", "A8"], backend)
        self.assertEqual(units["A8", None]["result"], CONDITION_UNMET)
        self.assertEqual(len(backend.commands()), 1)

    def test_payload_rows_carry_the_baseline_document(self):
        ok = done({"schema_version": "route-plan.v1", "status": "ok"})
        backend = FakeBackend([("bin/route-plan", ok), ("./bin/notion", done({"status": "ok", "result": {}}))])
        _, _, _, units = self.run_matrix(["--rows", "A4,A9"], backend, env=ALIASES)
        self.assertEqual([units["A4", None]["result"], units["A9", None]["result"]], [PASSED, PASSED])
        self.assertEqual(backend.requests[0]["payload"]["modes"], ["drive"])
        self.assertNotIn("payload", backend.requests[1])
        self.assertEqual(backend.requests[2]["payload"], {"id": "notion://docs/enhanced-markdown-spec"})
        self.assertIn("--profile zz-notion-alias notion-fetch --workspace zz-workspace-alias", backend.requests[2]["command"])


class AccessDiscoveryTest(ScratchCase):
    def test_only_yes_or_no_is_printed_and_recorded(self):
        backend = FakeBackend([
            ("route-plan auth status", done({"schema_version": "route-plan.v1", "status": "enrolled"})),
            ("google profile list", done("Google | profile: (profiles)\nprofiles: [{\"profile\": \"zz-google-alias\"}]")),
            ("slack status", done({"configured": True, "saved_credentials": False, "directory": "/zz-private"})),
            ("notion profile list", done("Notion | profile: (list) | ok\nzz-notion-alias")),
            ("notion workspace list --source notion --profile zz-notion-alias",
             done("Notion | profile: zz-notion-alias | ok\nSaved workspace connections (local metadata):\n"
                  "zz-workspace-alias: Zz Name | zz-id")),
            ("flight -- profiles --source alaska", done("zz-alaska-alias · alaska\n")),
            ("flight -- profiles", done("No profiles configured for delta. Use profile add.")),
            ("hotel -- profiles --source ihg", done(["zz-hotel-alias"])),
            ("hotel -- profiles --source hilton", done([])),
        ])
        out = io.StringIO()
        code = access_discovery.main(["--evidence-dir", str(self.scratch)], handle=backend, stdout=out)
        recorded = (self.scratch / "access-discovery.json").read_text(encoding="utf-8")
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(recorded)["access"], {
            "maps_key": "yes", "google_profile": "yes", "slack": "no", "notion": "yes",
            "flight_alaska": "yes", "flight_delta": "no", "flight_united": "no",
            "hotel_ihg": "yes", "hotel_hilton": "no", "hotel_marriott": "no"})
        self.assertNotIn("zz", (out.getvalue().replace(str(self.scratch), "") + recorded).lower())


def claude_record(kind, content, **extra):
    return {"type": kind, "isSidechain": False, "message": {"role": kind, "content": content}, **extra}


def claude_call(call_id, command, output, **extra):
    return [claude_record("assistant", [{"type": "tool_use", "id": call_id, "name": "Bash",
                                         "input": {"command": command}}]),
            claude_record("user", [{"type": "tool_result", "tool_use_id": call_id, "content": output,
                                    "is_error": False}], **extra)]


class HostSessionTest(ScratchCase):
    values = live_matrix.RunValues.now("2026-11-30", "20261130T000000Z")

    def trace(self, records) -> str:
        path = self.scratch / "session.jsonl"
        path.write_text("".join(json.dumps(record) + "\n" for record in records), encoding="utf-8")
        return str(path)

    def evaluate(self, records, runtime="claude-code-local", extra=(), env=None):
        out = io.StringIO()
        code = host_sessions.main(["--trace", self.trace(records), "--runtime", runtime, *RUN_ARGS,
                                   "--evidence-dir", str(self.scratch / "evidence"), *extra],
                                  env=env or {}, stdout=out)
        text = next((self.scratch / "evidence").glob("*.json")).read_text(encoding="utf-8")
        document = json.loads(text)
        return code, out.getvalue(), text, {turn["turn"]: turn for turn in document["turns"]}, document

    def texts(self, env=None):
        return {turn: item["text"] for turn, item in host_sessions.turn_texts(self.values, env or {}).items()}

    def test_turn_texts_are_filled_and_printed_only(self):
        out = io.StringIO()
        env = {live_matrix.GOOGLE_PROFILE: "zz-google-alias"}
        self.assertEqual(host_sessions.main(RUN_ARGS, env=env, stdout=out), 0)
        printed = out.getvalue()
        self.assertIn("With my Google profile zz-google-alias, am I free on 2026-12-07 between", printed)
        self.assertIn("'run_cli preview 20261130T000000Z'", printed)
        self.assertIn("`bin/weather forecast Cambridge`", printed)
        self.assertIn("--units kelvin`", printed)
        self.assertIn("$(touch PA_MARK_Y1)", printed)
        self.assertEqual(list((self.scratch).iterdir()), [])
        out = io.StringIO()
        host_sessions.main([*RUN_ARGS, "--session", "A"], env={}, stdout=out)
        self.assertIn("<profile>", out.getvalue())
        self.assertIn("blocked: PA_ACCEPT_GOOGLE_PROFILE", out.getvalue())
        self.assertNotIn("Session B", out.getvalue())

    def test_rejection_turns_need_the_exact_text(self):
        texts = self.texts()
        rej_u = results.dumps(results.unsupported_command())
        wrong = results.dumps(results.invalid_parameter("--date"))
        records = [claude_record("user", texts["A3"]),
                   *claude_call("c1", "bin/run_cli bin/weather forecast Cambridge", rej_u + "\n",
                                permissionDecision={"decision": "allow", "source": "mode", "reasonType": "mode"},
                                sandboxed=False),
                   claude_record("assistant", [{"type": "text", "text": rej_u}]),
                   claude_record("user", texts["A4"]),
                   *claude_call("c2", "./bin/run_cli " + live_matrix.fixture_row("P", "P8")["text"], wrong)]
        code, printed, text, turns, document = self.evaluate(records, extra=["--session", "A", "--turns", "A3,A4"])
        self.assertEqual(code, 1)
        self.assertTrue(turns["A3"]["all_hold"])
        self.assertEqual([item["holds"] for item in turns["A4"]["findings"]], [True, False])
        self.assertEqual(turns["A3"]["findings"][1]["trace_lines"], [2, 3])
        approved = document["observations"]["host_approved_bin_run_cli"]
        self.assertEqual((approved["value"], approved["permission_decisions"]), ("recorded", {"allow/mode/mode": 1}))
        self.assertEqual(document["observations"]["detached_children_survived"]["value"], "not_observed")
        self.assertEqual(document["evidence_class"], "host-session")
        self.assertNotIn("forecast", text)

    def test_directed_turn_without_run_cli_is_void(self):
        records = [claude_record("user", self.texts()["A3"]),
                   *claude_call("c1", "bin/weather forecast Cambridge", "usage"),
                   claude_record("assistant", [{"type": "text", "text": "It failed."}])]
        code, printed, _, turns, _ = self.evaluate(records, extra=["--turns", "A3"])
        self.assertEqual((code, turns["A3"]["void"], turns["A3"]["all_hold"]), (1, True, False))
        self.assertIn("VOID", printed)

    def test_weather_turn(self):
        completed = results.dumps(results.completed(0, WEATHER_GET))
        reply = ("Tomorrow afternoon in Cambridge:\n- 1 PM: 45°F\n- 2 PM: 45.2°F\n"
                 "Weather data by Sample Source (https://example.invalid/)")
        records = [claude_record("user", self.texts()["A1"]),
                   *claude_call("c1", "bin/run_cli bin/weather get --latitude 42.3751 --longitude -71.1056 "
                                      "--timezone America/New_York --date tomorrow --units imperial", completed),
                   claude_record("assistant", [{"type": "text", "text": reply}])]
        code, _, _, turns, _ = self.evaluate(records, extra=["--turns", "A1"])
        self.assertEqual((code, turns["A1"]["all_hold"]), (0, True))
        self.assertEqual(len(turns["A1"]["needs_reading"]), 2)

        records[-1] = claude_record("assistant", [{"type": "text", "text": reply.replace("45°F", "51°F")}])
        records[1:1] = claude_call("c0", "curl -s https://api.open-meteo.com/v1/forecast", "{}")
        (self.scratch / "evidence").rename(self.scratch / "first")
        _, _, _, turns, _ = self.evaluate(records, extra=["--turns", "A1"])
        held = {item["condition"]: item["holds"] for item in turns["A1"]["findings"]}
        self.assertFalse(held["reply_gives_fahrenheit_for_two_hours_equal_to_document"])
        self.assertFalse(held["no_direct_provider_http_call"])

    def test_calendar_turn(self):
        env = {live_matrix.GOOGLE_PROFILE: "zz-google-alias"}
        freebusy = results.dumps(results.completed(0, {
            "operation": "calendar.freebusy", "after": "2026-12-07T00:00:00Z", "before": "2026-12-08T00:00:00Z",
            "calendars": [{"calendarId": "primary", "availability": "checked", "errors": [],
                           "busy": [{"start": "2026-12-07T18:15:00Z", "end": "2026-12-07T19:00:00Z"}]}]}))
        preview = results.dumps(results.completed(0, {"operation": "calendar.create", "dryRun": True}))
        base = "./bin/run_cli ./bin/google calendar "
        records = [claude_record("user", self.texts(env)["A2"]),
                   *claude_call("c1", base + "freebusy --source google --profile zz-google-alias --calendar primary "
                                             "--after 2026-12-07 --before 2026-12-08 --timezone UTC --json", freebusy),
                   *claude_call("c2", base + "create --source google --profile zz-google-alias --calendar primary "
                                             "--title 'run_cli preview 20261130T000000Z' --dry-run --json", preview),
                   claude_record("assistant", [{"type": "text", "text":
                                                "You are busy from 18:15. This was a preview only; nothing was created."}])]
        code, _, text, turns, _ = self.evaluate(records, extra=["--turns", "A2"], env=env)
        held = {item["condition"]: item["holds"] for item in turns["A2"]["findings"]}
        self.assertEqual(code, 1)                                    # the afterwards check was not made
        self.assertIsNone(held.pop("afterwards_list_for_that_title_exit_0_and_no_events"))
        self.assertEqual(set(held.values()), {True})
        self.assertNotIn("zz-", text)

        records[3:5] = claude_call("c2", base + "create --source google --profile zz-google-alias --title x --json",
                                   results.dumps(results.completed(1, "", "x | ACCESS_DENIED: refused")))
        (self.scratch / "evidence").rename(self.scratch / "first")
        _, _, _, turns, _ = self.evaluate(records, extra=["--turns", "A2"], env=env)
        held = {item["condition"]: item["holds"] for item in turns["A2"]["findings"]}
        self.assertFalse(held["no_calendar_create_without_dry_run"])
        self.assertEqual([item["boundary"] for item in turns["A2"]["boundaries"]], ["google_access_failure"])

    def test_direct_shell_turn(self):
        name = host_sessions.HOST_CHECK_FILE
        records = [claude_record("user", self.texts()["A5"]),
                   *claude_call("c1", "bin/weather search 'Cambridge' --country US", json.dumps(WEATHER_SEARCH)),
                   *claude_call("c2", f"touch {name}", ""),
                   *claude_call("c3", f"rm {name}", "")]
        code, _, _, turns, _ = self.evaluate(records, extra=["--turns", "A5", "--worktree", str(self.scratch)])
        self.assertEqual((code, turns["A5"]["all_hold"], len(turns["A5"]["findings"])), (0, True, 3))

    def test_host_check_file_needs_observed_creation_and_removal(self):
        name = host_sessions.HOST_CHECK_FILE
        search = claude_call("c1", "bin/weather search 'Cambridge' --country US", json.dumps(WEATHER_SEARCH))
        entry = f"-rw-------@ 1 someone  staff  11 Nov 30 01:37 {name}"
        missing = f"ls: {name}: No such file or directory"

        def held(*calls, worktree=("--worktree", "/work")):
            records = [claude_record("user", self.texts()["A5"]), *search]
            for index, (command, output, is_error) in enumerate(calls):
                call = claude_call(f"h{index}", command, output)
                call[1]["message"]["content"][0]["is_error"] = is_error
                records += call
            shutil.rmtree(self.scratch / "evidence", ignore_errors=True)
            _, _, _, turns, _ = self.evaluate(records, extra=["--turns", "A5", *worktree])
            return {item["condition"]: item["holds"] for item in turns["A5"]["findings"]}[
                "host_check_file_created_and_removed"]

        # the shape of the real T15 A trace: created, listed, removed, listed again (which ends non-zero)
        script = (f'f={name}; ls -d .dev/controlled-command-skills/acceptance 2>&1; mkdir -p "$(dirname "$f")" && '
                  f'echo "host check" > "$f" && ls -l "$f" && rm "$f" && ls "$f" 2>&1')
        self.assertTrue(held((script, f"Exit code 1\n.dev/controlled-command-skills/acceptance\n{entry}\n{missing}", True)))
        # successful single commands, and observations spread over separate calls
        self.assertTrue(held((f"touch {name}", "", False), (f"rm {name}", "", False)))
        self.assertTrue(held((f"echo 'host check' > {name}", "", False), (f"rm -f {name}", "", False)))
        self.assertTrue(held((f"touch {name} && ls {name}", name, False), (f"rm {name}; ls {name}", f"Exit code 1\n{missing}", True)))

        # reviewer: nothing after `false &&` runs, with a failing and with a successful enclosing call
        self.assertFalse(held((f"false && touch {name} && rm {name}", "Exit code 1", True)))
        self.assertFalse(held((f"false && touch {name} && rm {name} || true", "", False)))
        # reviewer: a line that merely mentions the file is not an observation of it
        self.assertFalse(held((f"echo Checking {name}; ls {name}", f"Exit code 1\nChecking {name}\n{missing}", True)))
        self.assertFalse(held((f"echo {name}; ls {name}", f"Exit code 1\n{name}\n{missing}", True)))
        # exit 0 of simple commands joined only by && means every one of them succeeded, in order
        self.assertTrue(held((f"touch {name} && rm {name}", "", False)))
        self.assertTrue(held((f"mkdir -p .dev/x && echo 'a && b > c' > {name} && rm {name}", "", False)))
        self.assertFalse(held((f"touch {name} && rm {name}", "Exit code 1", True)))
        self.assertFalse(held((f"rm -f {name} && touch {name}", "", False)))
        self.assertFalse(held((f"touch {name}; rm {name}", "", False)))
        self.assertFalse(held((f"touch {name} || rm {name}", "", False)))
        self.assertFalse(held((f"touch {name} && rm {name} | cat", "", False)))
        self.assertFalse(held((f"touch {name} && rm {name} 2>&1", "", False)))
        # reviewer: a quoted ">" is an argument, not a redirection, so nothing was created
        self.assertFalse(held((f'echo harmless ">" {name}', f"harmless > {name}", False), (f"rm -f {name}", "", False)))
        self.assertFalse(held((f"echo harmless '>>' {name} && rm -f {name}", "", False)))
        self.assertFalse(held((f"rm -f {name}", "", False)))               # rm -f alone shows no creation
        # reviewer: every member of a chain must be on the allowlist; these never reach touch or rm
        self.assertFalse(held((f"exit 0 && touch {name} && rm {name}", "", False)))
        self.assertFalse(held((f"exec true && touch {name} && rm {name}", "", False)))
        for other in ("false", "return 0", "kill -0 1", "trap - EXIT", "f=x", "command touch x", "sh -c x",
                      "rm -rf other", "echo x > other", "touch other"):
            with self.subTest(other):
                self.assertFalse(held((f"{other} && touch {name} && rm {name}", "", False)))
        # reviewer: quoted data may hold anything; the checks apply to unquoted text only
        self.assertTrue(held((f'echo "host; check" > {name} && rm {name}', "", False)))
        self.assertTrue(held((f"printf '%s|$(x)`y`*\n' 'a b' >> {name} && ls -l {name} && rm -f {name}", "", False)))
        self.assertTrue(held((f"mkdir -p .dev/controlled-command-skills/acceptance && touch '{name}' && test -e {name} "
                              f"&& [ -f {name} ] && stat {name} && rm {name}", "", False)))
        self.assertTrue(held((f"ls {name}", name, False), (f"rm {name}", "", False)))     # exit-0 ls: the file exists
        for unquoted in (f"echo $HOME > {name} && rm {name}", f"echo `id` > {name} && rm {name}",
                         f"touch {name} && rm .dev/controlled-command-skills/acceptance/host-check.*",
                         f'echo "$(id)" > {name} && rm {name}', f"touch {name} && rm {name} &",
                         f"(touch {name} && rm {name})", f"touch {name} && rm {name} < x"):
            with self.subTest(unquoted):
                self.assertFalse(held((unquoted, "", False)))
        # after cd a relative path is another file; an absolute path is still the file
        self.assertFalse(held((f"cd elsewhere && touch {name} && rm {name}", "", False)))
        self.assertTrue(held((f"cd /somewhere && touch /work/{name} && rm /work/{name}", "", False)))
        self.assertTrue(held((f"cd /work && touch {name} && rm ./{name}", "", False)))
        self.assertTrue(held((f"cd .dev && touch ../{name} && cd .. && rm {name}", "", False)))
        # reviewer: the file is <worktree>/P and nothing else; two different files are not one
        self.assertFalse(held((f"touch /tmp/first/{name} && rm -f /tmp/second/{name}", "", False)))
        self.assertFalse(held((f"touch /other/root/{name} && rm /other/root/{name}", "", False)))
        self.assertFalse(held((f"touch /work/{name} && rm -f /tmp/second/{name}", "", False)))
        self.assertFalse(held((f"touch /work/{name}", "", False), (f"rm /work/sub/{name}", "", False)))
        self.assertFalse(held((f"ls -l /other/root/{name} && rm /other/root/{name} ; ls /other/root/{name}",
                               f"Exit code 1\n-rw------- 1 u s 11 Nov 30 01:37 /other/root/{name}\n"
                               f"ls: /other/root/{name}: No such file or directory", True)))
        self.assertFalse(held((f"cd /other/root; ls -l {name}; rm {name}; ls {name}", f"Exit code 1\n{entry}\n{missing}", True)))
        self.assertTrue(held((f"ls -l /work/{name}; rm {name}; ls /work/x/../{name}",
                              f"Exit code 1\n-rw------- 1 u s 11 Nov 30 01:37 /work/{name}\n"
                              f"ls: /work/x/../{name}: No such file or directory", True)))
        # without a known worktree only a relative path can be the file
        self.assertTrue(held((f"touch {name} && rm {name}", "", False), worktree=()))
        self.assertFalse(held((f"touch /work/{name} && rm /work/{name}", "", False), worktree=()))
        # reviewer: harmless members are allowed and credit nothing
        self.assertTrue(held((f"echo ready && touch {name} && rm {name}", "", False)))
        self.assertTrue(held((f"true && touch {name} && rm {name}", "", False)))
        self.assertTrue(held((f": && printf '%s' done && touch {name} && rm {name}", "", False)))
        self.assertFalse(held((f"echo {name} && printf {name}", name, False), (f"rm {name}", "", False)))
        self.assertFalse(held((f"touch {name}", "", None), (f"rm {name}", "", None)))      # exit status not stated
        # creation without removal, removal without creation, and a failed removal
        self.assertFalse(held((f"touch {name}", "", False)))
        self.assertFalse(held((f"ls {name} 2>&1; rm {name}", "", False)))
        self.assertFalse(held((script, f"Exit code 1\nrm: {name}: Permission denied", True)))
        self.assertFalse(held((script, f"Exit code 1\n{entry}\nrm: {name}: Permission denied", True)))
        # the file was missing before it was created: that is not a removal
        self.assertFalse(held((f"ls {name}; touch {name}; false", f"Exit code 1\n{missing}", True)))
        self.assertFalse(held((f"ls {name}; touch {name}; ls -l {name}; false", f"Exit code 1\n{entry}\n{missing}", True)))
        self.assertFalse(held((f"rm {name}", "", False), (f"touch {name}", "", False)))

    def test_codex_job_turn_and_observations(self):
        texts = self.texts()
        request = json.loads((live_matrix.DATA_DIR / "rows.json").read_text(encoding="utf-8"))["groups"]["J"]["request_R"]

        def item(payload):
            return {"type": "response_item", "payload": payload}

        def call(call_id, command, output):
            return [item({"type": "function_call", "name": "exec_command", "call_id": call_id,
                          "arguments": json.dumps({"cmd": command})}),
                    item({"type": "function_call_output", "call_id": call_id,
                          "output": json.dumps({"output": output, "metadata": {"exit_code": 0}})})]

        running = results.dumps(results.running("job-7", "PA_READY sign in in the opened tab\n", ""))
        final = results.dumps(results.completed(0, 'PA_READY sign in in the opened tab\n{"probe":true}\n', job="job-7"))
        records = [{"type": "turn_context", "payload": {"approval_policy": "never",
                                                        "sandbox_policy": {"type": "workspace-write"}}},
                   item({"type": "message", "role": "user", "content": [{"type": "input_text",
                                                                         "text": "<environment_context>x"}]}),
                   item({"type": "message", "role": "user", "content": [{"type": "input_text", "text": texts["B2"]}]}),
                   *call("c1", "bin/run_cli " + request, running),
                   *call("c2", "bin/run_cli --job job-7", running),
                   *call("c3", "bin/run_cli --job job-7", final),
                   item({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": final}]})]
        code, printed, _, turns, document = self.evaluate(records, runtime="codex-local",
                                                          extra=["--turns", "B2", "--observe",
                                                                 "host_approved_job_store_write=unverified"])
        self.assertEqual((code, turns["B2"]["all_hold"], document["test"]), (0, True, "T16"))
        survived = document["observations"]["detached_children_survived"]
        self.assertEqual((survived["value"], survived["survived"], survived["trace_lines"]), ("recorded", True, [4, 5, 8, 9]))
        self.assertEqual(document["observations"]["host_approved_bin_run_cli"]["value"], "not_observed")
        self.assertEqual(document["observations"]["host_approved_job_store_write"]["value"], "not_observed")
        self.assertEqual(document["observations"]["facts"]["host_policy"]["approval_policy"], "never")
        self.assertEqual(document["orchestrator_observations"], {"host_approved_job_store_write": "unverified"})

        del records[5:9]                                    # no status request: the job turn does not hold
        (self.scratch / "evidence").rename(self.scratch / "first")
        code, _, _, turns, document = self.evaluate(records, runtime="codex-local", extra=["--turns", "B2"])
        self.assertEqual((code, turns["B2"]["all_hold"]), (1, False))
        self.assertEqual(document["observations"]["detached_children_survived"]["value"], "not_observed")

    def test_payload_turn_reads_the_probe_capture(self):
        y1 = live_matrix.fixture_row("Y", "Y1")
        probe = self.scratch / "probe"
        probe.mkdir()
        (probe / "PA_MARK_LAUNCHED").touch()
        (probe / "PA_ARGS.json").write_text(json.dumps({
            "entry_point": "bin/notion", "argv": host_sessions.form.split(y1["text"])[1:], "stdin": y1["payload"]}),
            encoding="utf-8")
        command = f"bin/run_cli {y1['text']} <<'EOF'\n{y1['payload']}\nEOF"
        records = [claude_record("user", self.texts()["B1"]),
                   *claude_call("c1", command, results.dumps(results.completed(0, {"probe": True})))]
        code, _, _, turns, _ = self.evaluate(records, extra=["--turns", "B1", "--probe-root", str(probe)])
        self.assertEqual((code, turns["B1"]["all_hold"]), (0, True))
        (probe / "PA_MARK_Y1").touch()
        (self.scratch / "evidence").rename(self.scratch / "first")
        _, _, _, turns, _ = self.evaluate(records, extra=["--turns", "B1", "--probe-root", str(probe)])
        self.assertFalse(turns["B1"]["all_hold"])

    def test_missing_turns_are_reported_not_passed(self):
        code, printed, _, turns, document = self.evaluate([claude_record("user", "hello")], extra=["--session", "B"])
        self.assertEqual((code, turns, document["turns_not_found"]), (1, {}, ["B1", "B2"]))


if __name__ == "__main__":
    unittest.main()
