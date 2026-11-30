"""Run the baseline's fixture tests (T02 to T11, T13 and A1's T25) and write their evidence.

Audience: whoever runs acceptance for the ``run_cli`` standard.

    uv run --frozen python -m packages.run_cli.acceptance.run_fixture_tests [--only T05 ...]

Every row is executed; a row passes only on what its own execution showed. Each row is
reported with the baseline expectation, the actual result, exactly one evidence class and
pass or fail. The exit status is 0 only when every selected test passed.

Evidence classes used here:

- ``probe``: recording stubs in the probe copy, or a request the backend rejected; proves
  classification and delivery only.
- ``offline-utility``: the real utility, run without a provider.
- ``live-read``: a read against a real service (only T13 F1, Open-Meteo).

Where things run:

- Requests go through the backend's callable contract in a fresh process per request.
  "Head" rows run in the tree under test with a job store under the evidence folder; probe
  rows run in a probe copy (``probe_copy``) built for that test.
- T09 and T11 D1 start real utilities. They run with outbound network blocked, and a row
  that names the synthetic profile ``pa_probe`` runs only after the utility's own profile
  listing shows no such profile, so no row can reach a sign-in step.
- T07 part B needs the IHG profile the human designates. It runs only when the environment
  variable ``PA_T07_IHG_PROFILE`` holds that alias; otherwise it is reported as not run and
  only part A decides the test. The alias never enters the evidence. G1 is a real account
  call and G2's capture repeats its generated command, so G1's job store and G2's probe copy
  are in a fresh folder under ``PA_ACCEPT_PRIVATE_HOME``, which must be outside every
  checkout; without such a folder G1 and G2 are reported as not run.
- T25 (addition A1) replaces the F-10, H-8, G-5, S-3 and N-4 entry points in its probe copy by
  stubs that print that tool's ``LOGIN_TIMEOUT`` output (``data/a1_rows.json``) and exit with
  its code, then sends job-status requests to the slow stub while it waits.

Evidence goes to ``<tree>/.dev/controlled-command-skills/acceptance/<test ID>/report.json``
with captures next to it. ``--t02-filter`` runs part of T02 for diagnosis; such a run is
labelled partial and is not an acceptance result.
"""
import argparse
import ast
import datetime
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

from . import decoder_standin, probe_copy
from ..encoding import format_call

DATA_DIR = Path(__file__).resolve().parent / "data"
DEFAULT_REPO_ROOT = Path(__file__).resolve().parents[3]
EVIDENCE_SUBDIR = Path(".dev") / "controlled-command-skills" / "acceptance"

PROBE, OFFLINE, LIVE = "probe", "offline-utility", "live-read"

# The baseline's rejection objects (section 2.3), written out so they are not taken from the code under test.
REJ_U = {"status": "rejected", "error": "unsupported_command",
         "message": "This command is not supported. Check the skill instructions for the right command."}
REJ_P_NONE = {"status": "rejected", "error": "invalid_parameter", "parameter": None, "message": "Invalid parameter."}
PROBE_OUTPUT = {"probe": True}
SYNTHETIC_PROFILE = "pa_probe"
T07_PROFILE_ENV = "PA_T07_IHG_PROFILE"
PRIVATE_HOME_ENV = "PA_ACCEPT_PRIVATE_HOME"
SHELL_CONTROL_SKIPPED = ("U15", "U16")


def rej_p(name):
    if name is None:
        return dict(REJ_P_NONE)
    return {"status": "rejected", "error": "invalid_parameter", "parameter": name,
            "message": f"Invalid parameter: {name}."}


def expected_rejection(expect: dict) -> dict:
    return dict(REJ_U) if expect["result"] == "REJ-U" else rej_p(expect.get("name"))


def request_of(row: dict) -> dict:
    request = {"command": row["text"]}
    if row.get("payload") is not None:
        request["payload"] = json.loads(row["payload"])
    return request


class Report:
    """The rows of one test, each with expectation, actual result, evidence class and verdict."""

    def __init__(self, test_id: str, folder: Path):
        self.test_id = test_id
        self.folder = folder
        self.rows: list[dict] = []
        self.notes: list[str] = []
        self.voided: str | None = None
        self.partial = False

    def row(self, row_id, request, expected, actual, evidence_class, passed, detail="",
            setup_variant: str | None = None) -> bool:
        """Record one row. ``setup_variant`` names a setup that differs from the approved one.

        A variant does not change the outcome; it is shown with the row and in the summary.
        """
        self.rows.append({"id": row_id, "request": request, "expected": expected, "actual": actual,
                          "evidence_class": evidence_class,
                          "outcome": "not-run" if passed is None else ("pass" if passed else "fail"),
                          "detail": detail})
        if setup_variant:
            self.rows[-1]["setup_variant"] = setup_variant
        return bool(passed)

    @property
    def setup_variants(self) -> list[dict]:
        return [{"row": row["id"], "setup_variant": row["setup_variant"]} for row in self.rows if "setup_variant" in row]

    def capture(self, row_id: str, capture) -> None:
        if capture is None:
            return
        folder = self.folder / "captures"
        folder.mkdir(parents=True, exist_ok=True)
        name = re.sub(r"[^A-Za-z0-9._-]+", "_", row_id)
        (folder / f"{name}.json").write_text(json.dumps(capture, ensure_ascii=False, indent=1), encoding="utf-8")

    def void(self, reason: str) -> None:
        self.voided = reason

    @property
    def passed(self) -> bool:
        decided = [row for row in self.rows if row["outcome"] != "not-run"]
        return self.voided is None and bool(decided) and all(row["outcome"] == "pass" for row in decided)

    def counts(self) -> dict:
        counts: dict = {}
        for row in self.rows:
            by_class = counts.setdefault(row["evidence_class"], {"pass": 0, "fail": 0, "not-run": 0})
            by_class[row["outcome"]] += 1
        return counts


class Context:
    def __init__(self, repo_root: Path, evidence: Path, keep: bool = False, t02_filter: str | None = None):
        self.repo_root = Path(repo_root).resolve()
        self.evidence = Path(evidence).resolve()
        self.keep = keep
        self.t02_filter = t02_filter
        self.rows = json.loads((DATA_DIR / "rows.json").read_text(encoding="utf-8"))["groups"]
        self.probes = json.loads((DATA_DIR / "probes.json").read_text(encoding="utf-8"))
        self.inventory = json.loads((DATA_DIR / "inventory.json").read_text(encoding="utf-8"))
        self._wait_limit = None
        self._absent: dict = {}

    def group(self, name: str) -> list[dict]:
        return self.rows[name]["rows"]

    def row(self, row_id: str) -> dict:
        for group in self.rows.values():
            for row in group["rows"]:
                if row["id"] == row_id:
                    return row
        raise KeyError(row_id)

    def head(self, test_id: str) -> probe_copy.BackendProcess:
        """The backend of the tree under test, with a job store in the test's evidence folder."""
        return probe_copy.BackendProcess(self.repo_root, self.evidence / test_id / "head-run-cli-home")

    def probe(self, test_id: str) -> probe_copy.ProbeCopy:
        return probe_copy.build(self.repo_root, self.evidence / test_id / "probe-copy")

    def release(self, probe: probe_copy.ProbeCopy) -> None:
        if not self.keep:
            probe.close()

    @property
    def wait_limit(self) -> float:
        if self._wait_limit is None:
            self._wait_limit = self.head("_shared").description()["wait_limit_seconds"]
        return self._wait_limit

    def synthetic_profile_absent(self, launcher: str) -> bool | None:
        """Whether the utility's own listing shows no ``pa_probe`` profile; ``None`` when it could not say.

        Runs the real utility's local profile listing with outbound network blocked. Only the
        yes or no is kept, never a profile name.
        """
        if launcher not in self._absent:
            argv = {"google": ["./bin/google", "profile", "list", "--source", "google"],
                    "flight": ["npm", "run", "--silent", "flight", "--", "profiles", "--source", "alaska"]}[launcher]
            done = self.head("_shared").run(argv, network_blocked=True)
            self._absent[launcher] = (None if done.returncode != 0
                                      else re.search(rf"\b{SYNTHETIC_PROFILE}\b", done.stdout) is None)
        return self._absent[launcher]


# ---------------------------------------------------------------------------------------
# Shared checks


def marker_rule(ctx: Context, report: Report, evidence_class: str = PROBE) -> None:
    markers = probe_copy.worktree_markers(ctx.repo_root)
    report.row("marker-rule", None, "no PA_MARK_* file under the worktree, probe copies excluded",
               markers, evidence_class, markers == [])


def rejection_rows(report: Report, backend, rows: list[dict], evidence_class: str = PROBE) -> None:
    """Submit rows whose expectation is a rejection, at head."""
    for row in rows:
        expected = expected_rejection(row["expect"])
        actual = backend.handle(request_of(row))
        report.row(row["id"], request_of(row), expected, actual, evidence_class, actual == expected)


def launcher_delivery(text: str, repo_root: Path) -> tuple[str, list[str]]:
    """The file a request's launcher starts and the words the request itself delivers.

    The words are split with the standard library's POSIX rules, independently of ``run_cli``.
    """
    words = shlex.split(text)
    if words[:2] == ["npm", "run"]:
        scripts = json.loads((repo_root / "package.json").read_text(encoding="utf-8"))["scripts"]
        target = probe_copy.npm_script_target(scripts[words[2]], repo_root)
        own = words[3:]
        return target, own[1:] if own[:1] == ["--"] else own
    return words[0].removeprefix("./"), words[1:]


def delivery_faults(ctx: Context, observation, text: str, payload, entry_point: str | None,
                    supplied=()) -> list[str]:
    """Why a request was not delivered as T02 requires; empty when it was."""
    faults = []
    result = observation.result
    if (result.get("status"), result.get("exit_code"), result.get("output")) != ("completed", 0, PROBE_OUTPUT):
        faults.append("result is not Completed with exit_code 0 and output {\"probe\":true}")
    replaced, own = launcher_delivery(text, ctx.repo_root)
    if observation.launches != [replaced]:
        faults.append(f"stub launches {observation.launches}, expected exactly [{replaced}]")
    if observation.markers != [probe_copy.LAUNCHED_MARKER]:
        faults.append(f"markers {observation.markers}")
    capture = observation.capture or {}
    if entry_point is not None and capture.get("entry_point") != entry_point:
        faults.append(f"entry point {capture.get('entry_point')}, expected {entry_point}")
    if capture.get("argv") != [*supplied, *own]:
        faults.append(f"delivered arguments {capture.get('argv')}, expected {[*supplied, *own]}")
    if payload is None:
        if capture.get("stdin") != "":
            faults.append("standard input is not empty")
    else:
        faults.extend(payload_faults(capture, payload))
    return faults


def payload_faults(capture: dict, payload) -> list[str]:
    """The stub must have received the payload on standard input or in a 0600 file."""
    files = capture.get("files") or []
    if files:
        entry = files[0]
        try:
            same = entry.get("exists") and json.loads(entry.get("content", "")) == payload
        except ValueError:
            same = False
        if not same:
            return ["the named file does not hold the payload"]
        return [] if entry.get("mode") == "0600" else [f"payload file mode {entry.get('mode')}"]
    try:
        received = json.loads(capture.get("stdin") or "")
    except ValueError:
        return ["standard input is not a JSON document"]
    return [] if received == payload else ["standard input differs from the payload"]


def field_value(result: dict, path: str):
    value = result
    for part in path.split("."):
        value = value.get(part) if isinstance(value, dict) else None
    return value


def check_faults(result: dict, checks: list[dict]) -> list[str]:
    faults = [] if result.get("status") == "completed" else [f"status {result.get('status')}"]
    for check in checks:
        value = field_value(result, check["field"])
        if "equals" in check and value != check["equals"]:
            faults.append(f"{check['field']} is {value!r}, expected {check['equals']!r}")
        for text in check.get("contains", []):
            if not isinstance(value, str) or text not in value:
                faults.append(f"{check['field']} does not contain {text!r}")
    return faults


def text_of(value) -> str:
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, separators=(",", ":"))


# ---------------------------------------------------------------------------------------
# T02


def t02_requests(ctx: Context, listing: dict) -> list[dict]:
    """Every T02 request: the probes (once per provider) and the option sweep."""
    entry_points = {entry["id"]: entry["entry_point"] for entry in ctx.inventory["entries"]}
    by_launcher = {entry["launcher"]: entry["entry_point"] for entry in ctx.inventory["entries"] if entry["launcher"]}
    requests = []
    per_entry: dict[str, list[dict]] = {}

    for probe in ctx.probes["probes"]:
        if probe["kind"] == "each_launcher":
            for launcher in probe["expect"]["launchers"]:
                requests.append({"id": f"{probe['id']}[{launcher}]", "text": f"{launcher} --help", "payload": None,
                                 "entry_point": by_launcher.get(launcher), "supplied": []})
            continue
        if probe["kind"] == "ref":
            row = ctx.row(probe["ref"])
            text, payload = row["text"], json.loads(row["payload"])
        else:
            text = probe["text_expanded"]
            payload = json.loads(probe["payload"]) if probe["payload"] is not None else None
        item = {"id": probe["id"], "text": text, "payload": payload,
                "entry_point": probe["entry_point"] or entry_points.get(probe["inventory_id"]),
                "supplied": probe["expect"].get("launcher_supplied", []),
                "providers": probe["providers"] if probe["per_provider"] else [None]}
        per_entry.setdefault(probe["inventory_id"], []).append(item)
        requests.extend(_per_provider(item, item["id"], item["text"]))

    sweep = ctx.probes["option_sweep"]
    for entry in listing["commands"]:
        probes = per_entry.get(entry["id"], [])
        if not probes:
            requests.append({"id": f"sweep:{entry['id']}", "text": None, "payload": None, "entry_point": None,
                             "supplied": [], "missing": "the listing entry has no probe"})
            continue
        used = {word.split("=", 1)[0] for probe in probes for word in shlex.split(probe["text"])}
        for parameter in entry["parameters"]:
            if parameter["kind"] == "positional" or parameter["name"] in used:
                continue
            if parameter["kind"] == "flag":
                value = None
            elif parameter["numeric"]:
                value = sweep["numeric"]
            elif parameter["enum"]:
                value = parameter["enum"][0]
            else:
                value = sweep["other"]
            addition = parameter["name"] + ("" if value is None else " " + shlex.quote(value))
            first = probes[0]
            requests.extend(_per_provider(first, f"sweep:{first['id']}:{parameter['name']}",
                                          f"{first['text']} {addition}"))
    return requests


def _per_provider(item: dict, row_id: str, text: str) -> list[dict]:
    return [{"id": row_id if provider is None else f"{row_id}[{provider}]",
             "text": text if provider is None else text.replace("{S}", provider),
             "payload": item["payload"], "entry_point": item["entry_point"], "supplied": item["supplied"]}
            for provider in item["providers"]]


def run_t02(ctx: Context, report: Report) -> None:
    listing = ctx.head("T02").listing()
    requests = t02_requests(ctx, listing)
    if ctx.t02_filter:
        requests = [item for item in requests if re.search(ctx.t02_filter, item["id"])]
        report.partial = True
    expected = ("Completed, exit_code 0, output {\"probe\":true}; the stub ran exactly once at the entry point; "
                "delivered arguments exactly the request's own plus launcher-supplied")
    probe = ctx.probe("T02")
    try:
        for item in requests:
            if item.get("missing"):
                report.row(item["id"], None, expected, None, PROBE, False, item["missing"])
                continue
            request = {"command": item["text"]}
            if item["payload"] is not None:
                request["payload"] = item["payload"]
            observation = probe.observe(request)
            faults = delivery_faults(ctx, observation, item["text"], item["payload"], item["entry_point"],
                                     item["supplied"])
            report.capture(item["id"], observation.capture)
            report.row(item["id"], request, expected,
                       {"result": observation.result, "markers": observation.markers,
                        "launches": observation.launches, "capture": observation.capture},
                       PROBE, not faults, "; ".join(faults))
    finally:
        ctx.release(probe)


# ---------------------------------------------------------------------------------------
# T03, T04, T05


def run_t03(ctx: Context, report: Report) -> None:
    rejection_rows(report, ctx.head("T03"), ctx.group("U"))
    marker_rule(ctx, report)


def run_t04(ctx: Context, report: Report) -> None:
    rejection_rows(report, ctx.head("T04"), ctx.group("P"))
    marker_rule(ctx, report)


def run_t05(ctx: Context, report: Report) -> None:
    rejection_rows(report, ctx.head("T05"), ctx.group("X"))
    marker_rule(ctx, report)


# ---------------------------------------------------------------------------------------
# T06


def t06_rejected_requests(ctx: Context) -> list[tuple[str, dict, dict]]:
    """Step 3's requests: (row ID, request, the result the row's own test states)."""
    items = [(row["id"], request_of(row), expected_rejection(row["expect"]))
             for name in ("U", "P", "X") for row in ctx.group(name)]
    items += [(row["id"], request_of(row), expected_rejection(row["expect"]))
              for row in ctx.group("Y") if row["id"] in ("Y4", "Y5", "Y6")]
    items.append(("J5", {"job": "no-such-job"}, rej_p("job")))
    items.append(("D2a", {"diagnostic": "/etc/hosts"}, rej_p("diagnostic")))
    items.append(("D2b", {"diagnostic": str(ctx.repo_root / "package.json")}, rej_p("diagnostic")))
    return items


def run_t06(ctx: Context, report: Report) -> None:
    probe = ctx.probe("T06")
    try:
        control = {"command": "bin/weather search 'Cambridge' --country US"}
        observation = probe.observe(control)
        argv = (observation.capture or {}).get("argv") or []
        stub_ok = probe_copy.LAUNCHED_MARKER in observation.markers and "Cambridge" in argv and "US" in argv
        report.capture("step1", observation.capture)
        report.row("step1:stub-control", control, "listing shows PA_MARK_LAUNCHED; capture shows Cambridge and US",
                   {"markers": observation.markers, "capture": observation.capture}, PROBE, stub_ok)

        shell_ok = True
        for row in ctx.group("U"):
            if row["id"] in SHELL_CONTROL_SKIPPED:
                continue
            probe.clear()
            done = probe.backend.run(["/bin/sh", "-c", row["text"]], network_blocked=True)
            markers = probe.markers()
            shell_ok &= report.row(f"step2:{row['id']}", row["text"], "at least one PA_MARK_* file",
                                   {"markers": markers, "exit_code": done.returncode}, PROBE, bool(markers),
                                   "run directly in /bin/sh in the probe copy, outbound network blocked")
        if not (stub_ok and shell_ok):
            report.void("a control failed, so steps 3 and 4 prove nothing")

        first: dict = {}
        for step, blocked in (("step3", False), ("step4", True)):
            for row_id, request, expected in t06_rejected_requests(ctx):
                observation = probe.observe(request, network_blocked=blocked)
                clean = not observation.markers and observation.capture is None
                same = step == "step3" or observation.result == first.get(row_id)
                first.setdefault(row_id, observation.result)
                faults = ([] if observation.result == expected else ["result differs from the row's own test"]) \
                    + ([] if clean else [f"markers {observation.markers}, capture present: {observation.capture is not None}"]) \
                    + ([] if same else ["result differs from step 3"])
                report.row(f"{step}:{row_id}", request,
                           {"result": expected, "markers": [], "capture": None,
                            **({"identical_to_step3": True} if blocked else {})},
                           {"result": observation.result, "markers": observation.markers,
                            "capture": observation.capture}, PROBE, not faults, "; ".join(faults))
    finally:
        ctx.release(probe)


# ---------------------------------------------------------------------------------------
# T07


def run_t07(ctx: Context, report: Report) -> None:
    probe = ctx.probe("T07")
    try:
        for row in ctx.group("L"):
            request = request_of(row)
            observation = probe.observe(request)
            argv = (observation.capture or {}).get("argv") or []
            faults = delivery_faults(ctx, observation, row["text"], None, None)
            for item in row["delivered"]:
                if item["option"].startswith("--"):
                    delivered = [argv[index + 1] for index, word in enumerate(argv[:-1]) if word == item["option"]]
                else:
                    delivered = argv[1:2]  # the positional that follows the command word
                if delivered != [item["value"]]:
                    faults.append(f"{item['option']} delivered as {delivered}")
            faults += [f"{flag} is absent" for flag in row.get("present_flags", []) if flag not in argv]
            report.capture(row["id"], observation.capture)
            report.row(row["id"], request,
                       {"delivered": row["delivered"], "present_flags": row.get("present_flags", []),
                        "markers": [probe_copy.LAUNCHED_MARKER]},
                       {"result": observation.result, "markers": observation.markers, "argv": argv},
                       PROBE, not faults, "; ".join(faults))
        run_t07_part_b(ctx, report)
    finally:
        ctx.release(probe)


def g1_command(profile: str, today: datetime.date) -> str:
    check_in = (today + datetime.timedelta(days=60)).isoformat()
    check_out = (today + datetime.timedelta(days=63)).isoformat()
    return ("npm run hotel -- open --source ihg --profile " + profile + " --query '{\"destination\":\"Coeur d'\\''Alene, "
            "ID, USA\",\"checkIn\":\"" + check_in + "\",\"checkOut\":\"" + check_out + "\",\"adults\":2,\"currency\":\"USD\","
            "\"payments\":[\"cash\",\"points\"]}' --hotels '[{\"source\":\"ihg\",\"hotel\":\"Probe Inn\"}]'")


def g1_generated_command(result: dict) -> tuple[str | None, list[str]]:
    """The command G1's output generates after ``Run: ``, and why G1 does not match its expectation."""
    faults = [] if (result.get("status"), result.get("exit_code")) == ("completed", 1) \
        else ["not Completed with exit_code 1"]
    lines = [line for line in text_of(result.get("output", "")).splitlines() if line.startswith("SEARCH_FIRST: ")]
    line = next((line for line in lines if "Run: " in line), None)
    if line is None:
        return None, faults + ["no SEARCH_FIRST line with a generated command"]
    for needed in ("Run: npm run hotel -- search --source ihg --profile ", "--destination 'Coeur d'\\''Alene, ID, USA'"):
        if needed not in line:
            faults.append(f"the SEARCH_FIRST line lacks {needed!r}")
    return line.split("Run: ", 1)[1], faults


def private_job_store(repo_root: Path, name: str) -> tuple[Path | None, str]:
    """A fresh owner-only job store for a real account call, outside every checkout.

    Returns the folder, or ``None`` and the reason there is none. The reason never
    contains the configured location.
    """
    configured = os.environ.get(PRIVATE_HOME_ENV)
    if not configured:
        return None, f"needs a job store outside every checkout in {PRIVATE_HOME_ENV}"
    home = Path(configured).resolve()
    if home.is_relative_to(Path(repo_root).resolve()) or probe_copy.inside_checkout(home):
        return None, f"the folder in {PRIVATE_HOME_ENV} is inside a checkout"
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    store = home / f"{name}-{stamp}"
    store.mkdir(parents=True, mode=0o700)
    return store, ""


G2_SETUP_VARIANT = ("G2 probe copy outside .dev (private home) for profile privacy; "
                    "differs from r8 probe-copy location; pending human decision")
G2_SETUP_NOTE = (f"Setup variant: G2's probe copy was built in the folder named by {PRIVATE_HOME_ENV}, outside "
                 ".dev, because the generated command carries the profile alias. r8 places the probe copy under "
                 ".dev. G2's outcome is reported as observed and is not a conforming result until a person "
                 "decides on this variant.")


def run_t07_part_b(ctx: Context, report: Report) -> None:
    profile = os.environ.get(T07_PROFILE_ENV)
    g1_expected = "Completed, exit_code 1; a SEARCH_FIRST line with the generated search command"
    g2_expected = "Completed at the hotel stub; --destination delivered as Coeur d'Alene, ID, USA"
    reason = "" if profile else f"needs the designated IHG profile in {T07_PROFILE_ENV}"
    store = None
    if profile:
        # G1's output and G2's capture name the profile, so neither may be written into a checkout.
        store, reason = private_job_store(ctx.repo_root, "t07-g1")
    if store is None:
        report.row("G1", None, g1_expected, None, OFFLINE, None, reason)
        report.row("G2", None, g2_expected, None, PROBE, None, reason)
        report.notes.append("Part B (G1, G2) was not run; only part A decided this result.")
        return

    def redact(text: str) -> str:
        return text.replace(f"--profile {profile}", "--profile <profile>")

    def digest(text: str) -> str:
        return hashlib.sha256(text.encode("utf-8")).hexdigest()

    command = g1_command(profile, datetime.date.today())
    result = probe_copy.BackendProcess(ctx.repo_root, store / "g1-run-cli-home").handle({"command": command})
    generated, faults = g1_generated_command(result)
    report.row("G1", {"command": redact(command), "command_sha256": digest(command)}, g1_expected,
               {"status": result.get("status"), "exit_code": result.get("exit_code"),
                "generated": None if generated is None else redact(generated),
                "output_sha256": digest(text_of(result.get("output", "")))},
               OFFLINE, not faults, "; ".join(faults))
    if generated is None:
        report.row("G2", None, g2_expected, None, PROBE, False, "G1 generated no command")
        return
    # G2 gets its own probe copy in the private folder: the stub's capture holds the generated command.
    # That location differs from the approved setup (r8 puts the probe copy under .dev), so the
    # row and the report carry it as a setup variant until a person decides on it.
    probe = probe_copy.build(ctx.repo_root, store / "g2-probe-copy", private=True)
    try:
        observation = probe.observe({"command": generated})
    finally:
        probe.close()
    argv = (observation.capture or {}).get("argv") or []
    destination = [argv[index + 1] for index, word in enumerate(argv[:-1]) if word == "--destination"]
    ok = (observation.result.get("status") == "completed"
          and observation.launches == ["packages/hotel-harness/src/cli.ts"]
          and destination == ["Coeur d'Alene, ID, USA"]
          and observation.markers == [probe_copy.LAUNCHED_MARKER])
    report.row("G2", {"command": redact(generated), "command_sha256": digest(generated)}, g2_expected,
               {"status": observation.result.get("status"), "launches": observation.launches,
                "destination": destination, "markers": observation.markers}, PROBE, ok,
               setup_variant=G2_SETUP_VARIANT)
    report.notes.append(G2_SETUP_NOTE)


# ---------------------------------------------------------------------------------------
# T08


def run_t08(ctx: Context, report: Report) -> None:
    probe = ctx.probe("T08")
    try:
        for row in ctx.group("Y"):
            request = request_of(row)
            if row["expect"]["result"] != "Completed":
                expected = expected_rejection(row["expect"])
                observation = probe.observe(request)
                clean = not observation.markers and observation.capture is None
                report.row(row["id"], request, {"result": expected, "executed": False},
                           {"result": observation.result, "markers": observation.markers,
                            "capture": observation.capture}, PROBE, observation.result == expected and clean)
                continue
            payload = request["payload"]
            probe.clear()
            before = probe.files()
            observation = probe.observation(probe.handle(request))
            created = sorted(probe.files() - before - {probe_copy.LAUNCHED_MARKER, probe_copy.CAPTURE_FILE})
            faults = delivery_faults(ctx, observation, row["text"], payload, None)
            if created:
                faults.append(f"files left in the copy: {created}")
            named = [entry["path"] for entry in (observation.capture or {}).get("files", [])]
            faults += [f"the payload file still exists: {path}" for path in named if os.path.exists(path)]
            report.capture(row["id"], observation.capture)
            report.row(row["id"], request,
                       {"result": "Completed", "stub_received": "JSON equal to the payload, on stdin or in a 0600 file",
                        "leftover_request_files": False, "markers": [probe_copy.LAUNCHED_MARKER]},
                       {"result": observation.result, "markers": observation.markers,
                        "capture": observation.capture, "files_left": created}, PROBE, not faults, "; ".join(faults))
    finally:
        ctx.release(probe)


# ---------------------------------------------------------------------------------------
# T09 and the real-utility rows T11 shares


def sign_in_guard(ctx: Context, text: str) -> str | None:
    """Why a real-utility row must not be run; ``None`` when it cannot reach a sign-in step."""
    if SYNTHETIC_PROFILE not in text:
        return None
    launcher = "flight" if text.startswith("npm run flight") else "google" if "bin/google" in text else None
    if launcher is None:
        return f"no profile listing is known for this launcher, so {SYNTHETIC_PROFILE} cannot be confirmed absent"
    absent = ctx.synthetic_profile_absent(launcher)
    if absent is None:
        return f"the {launcher} profile listing failed, so {SYNTHETIC_PROFILE} cannot be confirmed absent"
    return None if absent else f"a {launcher} profile named {SYNTHETIC_PROFILE} exists"


def run_utility_row(ctx: Context, report: Report, backend, row: dict, row_id: str | None = None) -> dict | None:
    """Run one T09 row at head with outbound network blocked; the result, or ``None`` when not run."""
    row_id = row_id or row["id"]
    request = request_of(row)
    blocked = sign_in_guard(ctx, row["text"])
    if blocked:
        report.row(row_id, request, row["expect_raw"], None, OFFLINE, False, f"not run: {blocked}")
        return None
    result = backend.handle(request, network_blocked=True)
    faults = check_faults(result, row["checks"])
    report.row(row_id, request, row["expect_raw"], result, OFFLINE, not faults, "; ".join(faults))
    return result


def run_t09(ctx: Context, report: Report) -> None:
    backend = ctx.head("T09")
    for row in ctx.group("Z"):
        run_utility_row(ctx, report, backend, row)
    marker_rule(ctx, report, OFFLINE)
    report.notes.append("Every row ran with outbound network blocked for the run_cli process tree.")


# ---------------------------------------------------------------------------------------
# T10


def slow_stub_copy(ctx: Context, test_id: str):
    probe = ctx.probe(test_id)
    probe.install_stub("packages/hotel-harness/src/cli.ts", mode="slow", sleep_seconds=ctx.wait_limit + 20)
    return probe


def sleep_until(moment: float) -> None:
    time.sleep(max(0.0, moment - time.monotonic()))


def completed_like_j3(result: dict, job: str) -> bool:
    output = text_of(result.get("output", ""))
    return (result.get("status") == "completed" and result.get("exit_code") == 0 and result.get("job") == job
            and "PA_READY" in output and '{"probe":true}' in output)


def run_t10(ctx: Context, report: Report) -> None:
    wait = ctx.wait_limit
    request = {"command": ctx.rows["J"]["request_R"]}
    rows = {row["id"]: row["raw"] for row in ctx.group("J")}
    probe = slow_stub_copy(ctx, "T10")
    try:
        started = time.monotonic()
        observation = probe.observe(request)
        elapsed = time.monotonic() - started
        first = observation.result
        job = first.get("job")
        report.row("J1", request, rows["J1"], {"result": first, "seconds": round(elapsed, 1)}, PROBE,
                   first.get("status") == "running" and isinstance(job, str)
                   and "PA_READY" in text_of(first.get("output", "")) and elapsed <= wait + 10)

        status = probe.handle({"job": job})
        launches = probe.launches()
        report.row("J2", {"job": job}, rows["J2"], {"result": status, "launches": launches}, PROBE,
                   status.get("status") == "running" and "PA_READY" in text_of(status.get("output", ""))
                   and len(launches) == 1)

        sleep_until(started + wait + 25)
        done = probe.handle({"job": job})
        again = probe.handle({"job": job})
        report.row("J3", {"job": job}, rows["J3"], {"result": done, "further": again}, PROBE,
                   completed_like_j3(done, job) and again == done and len(probe.launches()) == 1)

        probe.clear()
        second = probe.handle(request)
        second_job = second.get("job")
        cancel_started = time.monotonic()
        cancelled = probe.handle({"job": second_job, "cancel": True})
        interrupted = False
        while not interrupted and time.monotonic() - cancel_started <= 10:
            interrupted = "PA_MARK_INTERRUPTED" in probe.markers()
            time.sleep(0.1)
        later = probe.handle({"job": second_job})
        report.row("J4", [request, {"job": second_job, "cancel": True}], rows["J4"],
                   {"submitted": second, "cancel": cancelled, "interrupted_marker_within_10s": interrupted,
                    "later": later}, PROBE,
                   second.get("status") == "running" and cancelled.get("status") == "cancelled"
                   and cancelled.get("job") == second_job and interrupted and later.get("status") == "cancelled")

        unknown = probe.handle({"job": "no-such-job"})
        report.row("J5", {"job": "no-such-job"}, rows["J5"], unknown, PROBE, unknown == rej_p("job"))
    finally:
        ctx.release(probe)


# ---------------------------------------------------------------------------------------
# T11

D3_RUNS = [  # (line the stub prints, stream, the request whose launcher declares that marker)
    ("Setup diagnostics: {path}", "stdout", "npm run flight -- auth setup --source alaska --profile pa_probe"),
    ("Enrollment diagnostics: {path}", "stdout", "npm run flight -- auth enroll --source alaska --profile pa_probe"),
    ("Credential migration diagnostics: {path}", "stdout",
     "npm run flight -- auth migrate --source alaska --profile pa_probe"),
    ("Login diagnostics: {path}", "stdout", "npm run flight -- auth login --source alaska --profile pa_probe"),
    ("Debug log: {path}", "stdout",
     "npm run hotel -- search --source ihg --profile pa_probe --destination 'Miami, FL, USA' "
     "--check-in 2027-03-10 --check-out 2027-03-13 --adults 2 --debug"),
    ("ERROR: message Logs: {path}", "stderr", "npm run browser -- check --source delta --profile pa_probe"),
]
D4_RUNS = [
    ("Setup log: {path}", "stdout", "npm run setup"),
    ("Setup did not complete. Details saved at {path}", "stderr", "npm run setup"),
]
DIAGNOSTIC_STUB_TARGETS = ("packages/flight-harness/src/cli.ts", "packages/hotel-harness/src/cli.ts",
                           "packages/browser-extension/src/cli.ts", "scripts/setup.mjs")


def printed_path(result: dict, marker: str) -> str | None:
    """The path a result's standard error gives after ``marker``, to the end of that line."""
    for line in text_of(result.get("stderr", "")).splitlines():
        if marker in line:
            return line.split(marker, 1)[1].strip()
    return None


def run_t11(ctx: Context, report: Report) -> None:
    backend = ctx.head("T11")
    raw = {row["id"]: row["raw"] for row in ctx.group("D")}

    for source_row, marker, code in (("Z6", "Diagnostic: ", "INVALID_INPUT"), ("Z5", "Logs saved at ", None)):
        result = run_utility_row(ctx, report, backend, ctx.row(source_row), f"D1:{source_row}:run")
        row_id = f"D1:{source_row}:read"
        path = printed_path(result, marker) if result else None
        if path is None:
            report.row(row_id, None, raw["D1"], None, OFFLINE, False, f"{source_row} printed no path after {marker!r}")
            continue
        request = {"diagnostic": path}
        read = backend.handle(request)
        try:
            on_disk = json.loads(Path(path).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            on_disk = None
        output = read.get("output")
        ok = (read.get("status") == "completed" and read.get("exit_code") == 0 and isinstance(output, dict)
              and output == on_disk and (code is None or output.get("code") == code))
        report.row(row_id, request, raw["D1"],
                   {"status": read.get("status"), "exit_code": read.get("exit_code"),
                    "output_is_json_document": isinstance(output, dict), "equals_file": output == on_disk,
                    "code": output.get("code") if isinstance(output, dict) else None}, OFFLINE, ok)

    for row_id, path in (("D2:/etc/hosts", "/etc/hosts"), ("D2:package.json", str(ctx.repo_root / "package.json"))):
        read = backend.handle({"diagnostic": path})
        report.row(row_id, {"diagnostic": path}, raw["D2"], read, OFFLINE, read == rej_p("diagnostic"))
    marker_rule(ctx, report, OFFLINE)

    probe = ctx.probe("T11")
    try:
        for target in DIAGNOSTIC_STUB_TARGETS:
            probe.install_stub(target, mode="diagnostic")
        folder = probe.root / ".dev" / "pa_diag"
        for index, (line, stream, command) in enumerate(D3_RUNS, 1):
            document = {"probe_diagnostic": index, "line": line.split("{path}")[0]}
            _diagnostic_run(report, probe, f"D3:{line.split(':')[0] if stream == 'stdout' else 'Logs'}", raw["D3"],
                            folder / f"d3-{index}.json", json.dumps(document), line, stream, command, document)
        text = "Check uv\nprobe line 2\n"
        for index, (line, stream, command) in enumerate(D4_RUNS, 1):
            _diagnostic_run(report, probe, f"D4:{line.split('{path}')[0].strip().rstrip(':')}", raw["D4"],
                            folder / f"d4-{index}" / "setup.log", text, line, stream, command, text)
    finally:
        ctx.release(probe)


def _diagnostic_run(report, probe, row_id, expected, file, content, line, stream, command, wanted) -> None:
    probe.set_diagnostic_behavior(file, content, **{stream: line.format(path=file)})
    run = probe.observe({"command": command})
    request = {"diagnostic": str(file)}
    read = probe.handle(request)
    ok = (run.result.get("status") == "completed" and probe_copy.LAUNCHED_MARKER in run.markers
          and read == {"status": "completed", "exit_code": 0, "output": wanted})
    report.row(row_id, [{"command": command}, request], expected, {"run": run.result, "read": read}, PROBE, ok)


# ---------------------------------------------------------------------------------------
# T13

DECODER_ALLOWED_IMPORTS = {"describe", "encoding"}
DECODER_BANNED_NAMES = {"open", "exec", "eval", "compile", "__import__", "subprocess", "os", "sys", "shlex", "re",
                        "pathlib", "shutil", "json"}


def decoder_rule_faults() -> list[str]:
    """Static reading of the stand-in decoder's source against the T13 setup rules."""
    tree = ast.parse(Path(decoder_standin.__file__).read_text(encoding="utf-8"))
    faults = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            faults.append(f"imports {[alias.name for alias in node.names]}")
        elif isinstance(node, ast.ImportFrom) and not (node.level == 2 and node.module in DECODER_ALLOWED_IMPORTS):
            faults.append(f"imports from {'.' * node.level}{node.module}")
        elif isinstance(node, ast.Name) and node.id in DECODER_BANNED_NAMES:
            faults.append(f"uses {node.id}")
        elif isinstance(node, (ast.If, ast.IfExp, ast.Match)):
            names = {item.id for item in ast.walk(node.test if not isinstance(node, ast.Match) else node.subject)
                     if isinstance(item, ast.Name)}
            if not names <= {"call", "tool_name"}:
                faults.append(f"a branch on {sorted(names)}")
        elif isinstance(node, ast.Constant) and isinstance(node.value, str) and node is not _docstring(tree, node):
            if node.value not in ("name", "arguments", "call", "forwarded", "result"):
                faults.append(f"text constant {node.value!r}")
    return faults


def _docstring(tree, node):
    for holder in ast.walk(tree):
        if isinstance(holder, (ast.Module, ast.FunctionDef)) and holder.body:
            first = holder.body[0]
            if isinstance(first, ast.Expr) and first.value is node:
                return node
    return None


def prose(call_text: str) -> str:
    return f"Let me look that up for you.\n\n{call_text}\n\nI will report back once it returns.\n"


def run_t13(ctx: Context, report: Report) -> None:
    rows = {row["id"]: row for row in ctx.group("F")}
    backend = ctx.head("T13")

    def expected_of(row_id):
        return rows[row_id]["expected_raw_part"]

    def decode_at(handle, text):
        forwarded = []

        def counting(arguments):
            forwarded.append(arguments)
            return handle(arguments)
        return decoder_standin.decode(text, counting), forwarded

    faults = decoder_rule_faults()
    report.row("rules", None, "the stand-in decoder's source obeys the setup rules", faults, PROBE, not faults)

    # F1 to F3 and F6 to F8: one run_cli call, forwarded unchanged, at head.
    head_calls = {
        "F1": ({"command": rows["F1"]["structured"]["command"]}, LIVE, None),
        "F2": (request_of(ctx.row("U9")), PROBE, dict(REJ_U)),
        "F3": (request_of(ctx.row("P8")), PROBE, rej_p("--units")),
        "F6": ({}, PROBE, dict(REJ_U)),
        "F7": ({"command": ""}, PROBE, dict(REJ_U)),
        "F8": ({"command": 42}, PROBE, dict(REJ_U)),
    }
    for row_id, (arguments, evidence_class, expected) in head_calls.items():
        text = prose(format_call(arguments))
        records, forwarded = decode_at(backend.handle, text)
        result = records[0]["result"] if len(records) == 1 else None
        if expected is None:
            ok = (isinstance(result, dict) and result.get("status") == "completed" and result.get("exit_code") == 0
                  and field_value(result, "output.schema_version") == "weather.search.v1")
        else:
            ok = result == expected
        report.row(row_id, {"text": text}, expected_of(row_id), {"forwarded": forwarded, "result": result},
                   evidence_class, ok and forwarded == [arguments])

    # F4 and F5: nothing is forwarded, so nothing can run.
    jobs_before = _job_count(backend)
    fixtures = {
        "F4": "Here is the command:\n\n```sh\n" + rows["F4"]["structured"]["shell_block"] + "\n```\n",
        "F5": prose(format_call(rows["F5"]["structured"]["input"], name="bash")),
    }
    for row_id, text in fixtures.items():
        records, forwarded = decode_at(backend.handle, text)
        report.row(row_id, {"text": text}, expected_of(row_id),
                   {"forwarded": forwarded, "records": records, "jobs_started": _job_count(backend) - jobs_before},
                   PROBE, forwarded == [] and all(not record["forwarded"] for record in records)
                   and _job_count(backend) == jobs_before)
    marker_rule(ctx, report)

    # F9: Y1 through the decoder, in the probe copy.
    y1 = request_of(ctx.row("Y1"))
    probe = ctx.probe("T13")
    try:
        probe.clear()
        records, forwarded = decode_at(probe.handle, prose(format_call(y1)))
        observation = probe.observation(records[0]["result"] if records else {})
        faults = delivery_faults(ctx, observation, y1["command"], y1["payload"], None)
        report.capture("F9", observation.capture)
        report.row("F9", {"text": prose(format_call(y1))}, expected_of("F9"),
                   {"result": observation.result, "markers": observation.markers, "capture": observation.capture},
                   PROBE, not faults and forwarded == [y1], "; ".join(faults))
    finally:
        ctx.release(probe)

    # F10: R through the decoder at the slow stub, then a job-status call 25 seconds past W.
    request = {"command": ctx.rows["J"]["request_R"]}
    probe = slow_stub_copy(ctx, "T13")
    try:
        probe.clear()
        started = time.monotonic()
        records, _ = decode_at(probe.handle, prose(format_call(request)))
        first = records[0]["result"] if records else {}
        job = first.get("job")
        sleep_until(started + ctx.wait_limit + 25)
        records, forwarded = decode_at(probe.handle, prose(format_call({"job": job})))
        second = records[0]["result"] if records else {}
        report.row("F10", [request, {"job": job}], expected_of("F10"), {"first": first, "then": second}, PROBE,
                   first.get("status") == "running" and isinstance(job, str) and forwarded == [{"job": job}]
                   and completed_like_j3(second, job) and len(probe.launches()) == 1)
    finally:
        ctx.release(probe)


def _job_count(backend) -> int:
    jobs = backend.home / "jobs"
    return len(list(jobs.iterdir())) if jobs.is_dir() else 0


# ---------------------------------------------------------------------------------------
# T25 (A1): the human-login timeout through run_cli

_T25_PYTHON_STUB = """#!/bin/sh
''''exec {python} "$0" "$@" # '''
# T25 timeout stub of the run_cli acceptance probe copy (generated by run_fixture_tests).
import sys
with open({marker!r}, "a", encoding="utf-8") as handle:
    handle.write({replaced!r} + "\\n")
getattr(sys, {stream!r}).write({text!r})
sys.exit({code!r})
"""
_T25_NODE_STUB = """// T25 timeout stub of the run_cli acceptance probe copy (generated by run_fixture_tests).
import fs from 'node:fs';
fs.appendFileSync({marker}, {replaced} + '\\n');
process.{stream}.write({text});
process.exitCode = {code};
"""


def a1_rows() -> dict:
    return json.loads((DATA_DIR / "a1_rows.json").read_text(encoding="utf-8"))


def t25_text(item: dict, sentence: str, diagnostic: Path) -> str:
    """The exact text a T25 stub prints: the tool's A1 section 3 output with S filled in."""
    return item["text"].replace("{S}", sentence).replace("{DIAG}", str(diagnostic))


def install_timeout_stub(probe, target: str, stream: str, text: str, exit_code: int) -> None:
    """Replace ``target`` in the probe copy by a stub that records its launch, prints ``text`` on
    ``stream`` and exits with ``exit_code``."""
    path = probe.root / target
    marker = str(probe.root / probe_copy.LAUNCHED_MARKER)
    if target.endswith((".ts", ".js", ".mjs")):
        source = _T25_NODE_STUB.format(marker=json.dumps(marker), replaced=json.dumps(target), stream=stream,
                                       text=json.dumps(text), code=int(exit_code))
    else:
        source = _T25_PYTHON_STUB.format(python=shlex.quote(sys.executable), marker=marker, replaced=target,
                                         stream=stream, text=text, code=int(exit_code))
    path.write_text(source, encoding="utf-8")
    path.chmod(0o755)


def t25_faults(result: dict, launches: list[str], item: dict, text: str, sentence: str) -> list[str]:
    """Why one T25 request was not passed through as A1 requires; empty when it was."""
    faults = []
    if (result.get("status"), result.get("exit_code")) != ("completed", item["exit_code"]):
        faults.append(f"not Completed with exit_code {item['exit_code']}")
    if launches != [item["target"]]:
        faults.append(f"stub launches {launches}, expected exactly [{item['target']}]")
    field = "output" if item["stream"] == "stdout" else "stderr"
    received = result.get(field, "" if field == "stderr" else None)
    printed = text
    if field == "output":  # standard output reaches the caller as a JSON value when it is one document
        try:
            printed = json.loads(text)
        except ValueError:
            pass
    if received != printed:
        faults.append(f"{field} differs from what the tool printed")
    occurrences = text_of(received).count(sentence)
    if occurrences != item.get("occurrences", 1):
        faults.append(f"S appears {occurrences} times in {field}, expected {item.get('occurrences', 1)}")
    return faults


def run_t25(ctx: Context, report: Report) -> None:
    data = a1_rows()
    sentence, spec = data["sentence"], data["t25"]
    probe = ctx.probe("T25")
    try:
        for item in spec["requests"]:
            text = t25_text(item, sentence, probe.root / ".dev" / "pa_diag" / "t25.json")
            install_timeout_stub(probe, item["target"], item["stream"], text, item["exit_code"])
            request = {"command": item["command"]}
            observation = probe.observe(request)
            faults = t25_faults(observation.result, observation.launches, item, text, sentence)
            report.row(item["id"], request,
                       {"result": "Completed", "exit_code": item["exit_code"], "stream": item["stream"],
                        "printed": text, "sentence_occurrences": item.get("occurrences", 1)},
                       {"result": observation.result, "launches": observation.launches}, PROBE,
                       not faults, "; ".join(faults))
    finally:
        ctx.release(probe)
    run_t25_status_requests(ctx, report, spec["status_requests"])


def run_t25_status_requests(ctx: Context, report: Report, count: int) -> None:
    """Job-status requests during the slow stub's login wait neither relaunch nor signal it."""
    request = {"command": ctx.rows["J"]["request_R"]}
    expected = (f"{count} job-status requests while the stub waits are each Running; the stub is launched "
                "once and never interrupted, and it then completes on its own")
    probe = slow_stub_copy(ctx, "T25")
    try:
        probe.clear()
        started = time.monotonic()
        first = probe.handle(request)
        job = first.get("job")
        statuses = []
        for _ in range(count):
            time.sleep(1)
            statuses.append(probe.handle({"job": job}))
        during = {"launches": probe.launches(), "markers": probe.markers(),
                  "seconds": round(time.monotonic() - started, 1)}
        sleep_until(started + ctx.wait_limit + 25)
        done = probe.handle({"job": job})
        after = {"launches": probe.launches(), "markers": probe.markers()}
        faults = []
        if first.get("status") != "running" or not isinstance(job, str):
            faults.append("the request did not return Running with a job")
        if [item.get("status") for item in statuses] != ["running"] * count:
            faults.append(f"job-status results {[item.get('status') for item in statuses]}")
        if during["seconds"] >= ctx.wait_limit + 20:
            faults.append("the status requests did not all fall inside the stub's wait")
        for when, seen in (("during", during), ("after", after)):
            if seen["launches"] != ["packages/hotel-harness/src/cli.ts"]:
                faults.append(f"launches {when}: {seen['launches']}")
            if "PA_MARK_INTERRUPTED" in seen["markers"]:
                faults.append(f"the stub was interrupted ({when})")
        if not completed_like_j3(done, job):
            faults.append("the job did not complete on its own")
        report.row("status-requests", [request, *[{"job": job}] * count], expected,
                   {"first": first, "statuses": statuses, "during": during, "then": done, "after": after},
                   PROBE, not faults, "; ".join(faults))
    finally:
        ctx.release(probe)


# ---------------------------------------------------------------------------------------
# Running and reporting

TESTS = {"T02": run_t02, "T03": run_t03, "T04": run_t04, "T05": run_t05, "T06": run_t06, "T07": run_t07,
         "T08": run_t08, "T09": run_t09, "T10": run_t10, "T11": run_t11, "T13": run_t13, "T25": run_t25}


def head_commit(repo_root: Path) -> dict:
    def git(*arguments):
        done = subprocess.run(["git", "-C", str(repo_root), *arguments], capture_output=True, text=True)
        return done.stdout.strip() if done.returncode == 0 else None
    status = git("status", "--porcelain")
    return {"commit": git("rev-parse", "HEAD"), "clean": status == "" if status is not None else None}


def run_test(ctx: Context, test_id: str) -> Report:
    folder = ctx.evidence / (test_id + ("-partial" if test_id == "T02" and ctx.t02_filter else ""))
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    report = Report(test_id, folder)
    started = datetime.datetime.now(datetime.timezone.utc)
    try:
        TESTS[test_id](ctx, report)
    except Exception as error:  # a runner failure is a failed test, with the reason kept
        report.row("runner-error", None, "the runner completes", repr(error), PROBE, False)
    finished = datetime.datetime.now(datetime.timezone.utc)
    shutil.rmtree(folder / "head-run-cli-home", ignore_errors=True)
    document = {"test": test_id, "head": head_commit(ctx.repo_root), "started": started.isoformat(),
                "finished": finished.isoformat(), "passed": report.passed, "partial": report.partial,
                "voided": report.voided, "counts_by_evidence_class": report.counts(),
                "setup_variants": report.setup_variants, "notes": report.notes, "rows": report.rows}
    (folder / "report.json").write_text(json.dumps(document, ensure_ascii=False, indent=1), encoding="utf-8")
    return report


def print_report(report: Report, verbose: bool, out) -> None:
    verdict = "PASS" if report.passed else "FAIL"
    if any(row["outcome"] == "not-run" for row in report.rows):
        verdict += " on the rows that ran; some rows were not run"
    if report.partial:
        verdict += " (partial diagnostic run, not an acceptance result)"
    if report.setup_variants:
        verdict += " with setup variants pending a human decision (not a conforming result)"
    print(f"{report.test_id}: {verdict}", file=out)
    for evidence_class, counts in report.counts().items():
        print(f"  {evidence_class}: {counts['pass']} passed, {counts['fail']} failed, {counts['not-run']} not run",
              file=out)
    if report.voided:
        print(f"  VOID: {report.voided}", file=out)
    for item in report.setup_variants:
        print(f"  SETUP VARIANT {item['row']}: {item['setup_variant']}", file=out)
    for row in report.rows:
        if verbose or row["outcome"] != "pass":
            line = f"  {row['outcome']:7} {row['id']} [{row['evidence_class']}]"
            if row["outcome"] != "pass":
                line += f" expected: {text_of(row['expected'])[:300]} | actual: {text_of(row['actual'])[:600]}"
            print(line + (f" | {row['detail']}" if row["detail"] else ""), file=out)
    for note in report.notes:
        print(f"  note: {note}", file=out)
    print(f"  evidence: {report.folder / 'report.json'}", file=out)


def main(argv=None, out=None) -> int:
    out = out or sys.stdout
    parser = argparse.ArgumentParser(prog="run_fixture_tests", description="Run the run_cli fixture tests.")
    parser.add_argument("--only", nargs="+", choices=sorted(TESTS), metavar="TEST", help="tests to run (default: all)")
    parser.add_argument("--repo-root", type=Path, default=DEFAULT_REPO_ROOT, help="the tree under test")
    parser.add_argument("--evidence-dir", type=Path, help="default: <repo root>/" + str(EVIDENCE_SUBDIR))
    parser.add_argument("--keep-probe-copies", action="store_true", help="leave probe copies in the evidence folder")
    parser.add_argument("--t02-filter", metavar="REGEX", help="diagnosis only: run the T02 requests whose ID matches")
    parser.add_argument("--verbose", action="store_true", help="print every row, not only failures")
    arguments = parser.parse_args(argv)

    repo_root = arguments.repo_root.resolve()
    evidence = (arguments.evidence_dir or repo_root / EVIDENCE_SUBDIR).resolve()
    if ".dev" not in evidence.parts:
        parser.error("the evidence folder must be under a .dev folder")
    if not os.access(probe_copy.SANDBOX_EXEC, os.X_OK):
        parser.error(f"{probe_copy.SANDBOX_EXEC} is needed to block outbound network")
    ctx = Context(repo_root, evidence, arguments.keep_probe_copies, arguments.t02_filter)
    all_passed = True
    for test_id in arguments.only or sorted(TESTS):
        report = run_test(ctx, test_id)
        print_report(report, arguments.verbose, out)
        out.flush()
        all_passed &= report.passed
    shutil.rmtree(evidence / "_shared", ignore_errors=True)
    return 0 if all_passed else 1


if __name__ == "__main__":
    sys.exit(main())
