"""T14: the live read-only matrix, submitted through ``run_cli``.

Audience: the orchestrator running acceptance, and the other live tooling of this folder
(``access_discovery``, ``host_sessions``), which reuse the selection variables and helpers.

    uv run --frozen python -m packages.run_cli.acceptance.live_matrix [--rows A1,A2] [--dry-run]
    uv run --frozen python -m packages.run_cli.acceptance.live_matrix --list-env

Each row of ``data/live_rows.json`` is submitted once through the backend callable, in the
file's order (or the order given to ``--rows``). Nothing is retried. A request that returns
Running is followed with job-status requests and cancelled 20 minutes after submission.

**Selections.** The human's profile and workspace choices arrive in the environment
variables of ``ENV_SCHEMA``. A row or provider whose variable is unset is Blocked and
nothing is sent for it. The values are used in the submitted commands only: they are never
printed and never written to evidence.

**Results.** Every row, or every provider of a per-provider row, gets exactly one of the
baseline's five result classes, decided from its own results by the first that fits
(``classify_unit``). A unit for which nothing was sent for another reason (a dry run, the
provider rule, a follow-up whose first row did not pass) has no result class and is listed
as not run. Only ``Passed`` counts as passed.

**Provider rules.** After a provider reports an access refusal or challenge, or a sign-in
that was cancelled, unconfirmed, timed out (``LOGIN_TIMEOUT``, addition A1) or needs
verification, no further command naming that provider is sent in the run. Repeating is the
human's choice: start another run.

**Evidence.** One JSON file under ``.dev/controlled-command-skills/acceptance/T14/``. It
holds request templates (aliases as ``<profile>``/``<alias>``), digests, statuses, exit
codes, utility error codes, counts and each named condition as true or false. Command
output stays in the device job store and never enters the checkout. The attribution note
is kept beside each result and never changes it.

Exit status: 0 when every selected row and provider passed, 1 otherwise (always 1 for a
dry run), 2 for a usage error.
"""
import argparse
import datetime
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

from packages.run_cli import results as results_module

ACCEPTANCE_DIR = Path(__file__).resolve().parent
DATA_DIR = ACCEPTANCE_DIR / "data"
REPO_ROOT = ACCEPTANCE_DIR.parents[2]
EVIDENCE_ROOT = REPO_ROOT / ".dev" / "controlled-command-skills" / "acceptance"

PASSED = "Passed"
WRAPPER_FAILURE = "Wrapper failure"
BLOCKED = "Blocked"
UTILITY_FAILURE = "Utility failure"
CONDITION_UNMET = "Condition unmet"
RESULT_CLASSES = (PASSED, WRAPPER_FAILURE, BLOCKED, UTILITY_FAILURE, CONDITION_UNMET)

LIVE_READ, OFFLINE_UTILITY, PROBE = "live-read", "offline-utility", "probe"

CANCEL_AFTER_SECONDS = 20 * 60
POLL_SECONDS = 5

AIRLINES = ("alaska", "delta", "united")
HOTELS = ("ihg", "hilton", "marriott")
HOTEL_LABELS = {"ihg": "IHG", "hilton": "Hilton", "marriott": "Marriott"}

GOOGLE_PROFILE = "PA_ACCEPT_GOOGLE_PROFILE"
NOTION_PROFILE = "PA_ACCEPT_NOTION_PROFILE"
NOTION_WORKSPACE = "PA_ACCEPT_NOTION_WORKSPACE"
SLACK_TOOL = "PA_ACCEPT_SLACK_TOOL"
SLACK_ARGUMENTS = "PA_ACCEPT_SLACK_ARGUMENTS"


def flight_variable(airline: str) -> str:
    return f"PA_ACCEPT_FLIGHT_{airline.upper()}_PROFILE"


def hotel_variable(provider: str) -> str:
    return f"PA_ACCEPT_HOTEL_{provider.upper()}_PROFILE"


# (name, rows it serves, whether a row is blocked without it)
ENV_SCHEMA = (
    (GOOGLE_PROFILE, "A5, A6, A7 and host-session turn A2", True),
    (NOTION_PROFILE, "A9", True),
    (NOTION_WORKSPACE, "A9", True),
    *((flight_variable(name), f"A10 and A10c for {name}", True) for name in AIRLINES),
    *((hotel_variable(name), f"A11 and A11c for {name}", True) for name in HOTELS),
    (SLACK_TOOL, "A8: overrides the read-only search tool taken from the listing", False),
    (SLACK_ARGUMENTS, "A8: a JSON object of arguments for that tool", False),
)

_SELECTION_VALUE = re.compile(r"[A-Za-z0-9_.-]+")
_TOOL_NAME = re.compile(r"[A-Za-z0-9_.-]+")
_SLACK_DEFAULT_QUERY = "run_cli"


# ----------------------------------------------------------------------------- values

@dataclass(frozen=True)
class RunValues:
    """The run date and time that ``D+n`` and ``RUNSTAMP`` stand for."""
    run_date: datetime.date
    runstamp: str

    @classmethod
    def now(cls, run_date: str | None = None, runstamp: str | None = None) -> "RunValues":
        date = datetime.date.fromisoformat(run_date) if run_date else datetime.date.today()
        stamp = runstamp or datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        if not re.fullmatch(r"\d{8}T\d{6}Z", stamp):
            raise ValueError("RUNSTAMP must look like YYYYMMDDTHHMMSSZ")
        return cls(date, stamp)

    def day(self, offset: int) -> str:
        return (self.run_date + datetime.timedelta(days=offset)).isoformat()

    def fill(self, text: str) -> str:
        """Replace ``D+n`` and ``RUNSTAMP``; alias placeholders are left in place."""
        text = re.sub(r"D\+(\d+)", lambda match: self.day(int(match.group(1))), text)
        return text.replace("RUNSTAMP", self.runstamp)


def fill_aliases(template: str, profile: str | None = None, alias: str | None = None) -> str:
    if profile is not None:
        template = template.replace("<profile>", profile)
    if alias is not None:
        template = template.replace("<alias>", alias)
    return template


def selection(env, name: str) -> tuple[str | None, str | None]:
    """``(value, None)`` for a usable selection, else ``(None, reason)``."""
    value = env.get(name)
    if not value:
        return None, "selection_unset"
    if not _SELECTION_VALUE.fullmatch(value):
        return None, "selection_invalid"
    return value, None


def sha256(value) -> str:
    """Digest of text, or of a JSON value in its canonical serialization."""
    if not isinstance(value, str):
        value = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def load_rows() -> dict:
    return json.loads((DATA_DIR / "live_rows.json").read_text(encoding="utf-8"))


def fixture_row(group: str, row_id: str) -> dict:
    """One frozen baseline row of ``data/rows.json`` (for example ``Y3``)."""
    groups = json.loads((DATA_DIR / "rows.json").read_text(encoding="utf-8"))["groups"]
    return next(row for row in groups[group]["rows"] if row["id"] == row_id)


# ----------------------------------------------------------------- utility error codes
#
# "Blocked" needs the utility's own report of an access, sign-in, device-setup, rate-limit
# or provider-availability condition, "as that utility's skill defines its error codes".
# The tables below sort each utility's codes into those five conditions. A code that is in
# no table is "any other error" and makes the unit a Utility failure. ``HOLD`` lists the
# codes after which the provider rules send nothing more naming that provider.

ACCESS, SIGN_IN, DEVICE_SETUP, RATE_LIMIT, AVAILABILITY = (
    "access", "sign-in", "device-setup", "rate-limit", "provider-availability")

BLOCKING_CODES = {
    "flight": {
        ACCESS: ("ACCESS_CHALLENGE", "AUTH_INTERACTION_REQUIRED", "PAGE_DATA_UNAVAILABLE", "IDENTITY_MISMATCH"),
        SIGN_IN: ("VERIFICATION_REQUIRED", "LOGIN_CANCELLED", "SESSION_UNCONFIRMED", "LOGIN_INCOMPLETE",
                  "LOGIN_FLOW_FAILED", "RECOVERY_FAILED", "BACKGROUND_LOGIN_UNAVAILABLE", "AUTH_FAILED",
                  "CREDENTIAL_REJECTED", "CREDENTIAL_FIELD_UNUSABLE", "TERMINAL_REQUIRED",
                  "ACCOUNT_VERIFICATION_REQUIRED", "LOGIN_TIMEOUT"),
        DEVICE_SETUP: ("KEYCHAIN_SETUP_REQUIRED", "KEYCHAIN_LOCKED", "KEYCHAIN_ACCESS_DENIED",
                       "KEYCHAIN_RECOVERY_UNAVAILABLE", "KEYCHAIN_ACCESSOR_UPDATE_REQUIRED",
                       "KEYCHAIN_AUTHORIZATION_INCOMPLETE", "KEYCHAIN_INVALID_PAYLOAD",
                       "KEYCHAIN_MIGRATION_REQUIRED", "KEYCHAIN_MIGRATION_INCOMPLETE",
                       "KEYCHAIN_MIGRATION_CONFLICT", "KEYCHAIN_MIGRATION_CLEANUP_PENDING",
                       "EXTENSION_SETUP_REQUIRED", "EXTENSION_UPDATE_REQUIRED", "BROWSER_CONNECTION_REQUIRED",
                       "BROWSER_NOT_INSTALLED", "BROWSER_CLOSED", "BROWSER_CRASHED", "PROFILE_NOT_FOUND",
                       "PROFILE_MIGRATION_REQUIRED", "PROFILE_BUSY", "ACCOUNT_BINDING_INVALID"),
        RATE_LIMIT: ("RATE_LIMITED",),
        AVAILABILITY: ("NETWORK_ERROR",),
    },
    "hotel": {
        ACCESS: ("ACCESS_DENIED", "HOTEL_LOCAL_ACCESS_DENIED"),
        SIGN_IN: ("LOGIN_UNCONFIRMED", "VERIFICATION_REQUIRED", "SIGNED_OUT", "LOGIN_CANCELLED",
                  "CREDENTIAL_REJECTED", "LOGIN_TIMEOUT"),
        DEVICE_SETUP: ("CREDENTIAL_SETUP_REQUIRED", "CREDENTIAL_LOCKED", "CREDENTIAL_ACCESS_DENIED",
                       "CREDENTIAL_WORKER_UPDATE_REQUIRED", "KEYCHAIN_ACCESSOR_UPDATE_REQUIRED",
                       "CREDENTIAL_MIGRATION_REQUIRED", "CREDENTIAL_MIGRATION_INCOMPLETE",
                       "CREDENTIAL_MIGRATION_CONFLICT", "CREDENTIAL_MIGRATION_CLEANUP_PENDING",
                       "CREDENTIAL_INVALID_PAYLOAD", "CREDENTIAL_AUTHORIZATION_NOT_PERSISTED",
                       "CREDENTIAL_RECOVERY_UNAVAILABLE", "HOTEL_BROWSER_SETUP_REQUIRED",
                       "HOTEL_BROWSER_BUILD_REQUIRED", "HOTEL_BROWSER_UPDATE_REQUIRED",
                       "HOTEL_BROWSER_CONNECTION_REQUIRED", "HOTEL_EXTENSION_NOT_STARTED",
                       "HOTEL_BROWSER_ADMISSION_TIMEOUT", "HOTEL_BROWSER_PERMISSION_REQUIRED",
                       "HOTEL_BROWSER_STATE_INVALID", "PROFILE_MISMATCH", "PROFILE_BUSY"),
        AVAILABILITY: ("NETWORK_ERROR",),
    },
    "google": {
        ACCESS: ("ACCESS_DENIED", "SCOPE_REQUIRED", "API_DISABLED", "ACCOUNT_MISMATCH", "LOGIN_DENIED"),
        SIGN_IN: ("LOGIN_REQUIRED", "REAUTHORIZATION_REQUIRED", "LOGIN_CANCELLED", "LOGIN_TIMEOUT",
                  "LOGIN_FAILED", "LOGIN_UNAVAILABLE", "OAUTH_RETRY_BLOCKED"),
        DEVICE_SETUP: ("PROFILE_NOT_FOUND", "GOOGLE_CLIENT_REQUIRED", "KEYCHAIN_TIMEOUT", "GWS_REPLACED",
                       "STATE_ERROR", "BUSY"),
        RATE_LIMIT: ("RATE_LIMITED",),
        AVAILABILITY: ("NETWORK_ERROR",),
    },
    "notion": {
        ACCESS: ("ACCESS_DENIED", "CONSENT_DENIED", "ACCOUNT_MISMATCH", "IDENTITY_UNAVAILABLE"),
        SIGN_IN: ("LOGIN_REQUIRED", "LOGIN_TIMEOUT", "CANCELLED", "OAUTH_ERROR"),
        DEVICE_SETUP: ("WORKSPACE_REQUIRED", "WORKSPACE_NOT_FOUND", "KEYCHAIN_ERROR", "CREDENTIAL_ERROR",
                       "STATE_ERROR", "BUSY"),
        RATE_LIMIT: ("RATE_LIMITED",),
        AVAILABILITY: ("CONNECTION_ERROR", "TIMEOUT"),
    },
    "slack": {
        ACCESS: ("slack:access_rejected", "slack:authorization_declined", "slack:http_401", "slack:http_403"),
        SIGN_IN: ("slack:authorization_expired", "slack:sign_in_required", "slack:sign_in_expired",
                  "slack:sign_in_cancelled", "LOGIN_TIMEOUT"),
        DEVICE_SETUP: ("slack:setup_incomplete",),
        RATE_LIMIT: ("slack:http_429",),
        AVAILABILITY: ("slack:connection_failed", "slack:http_5xx"),
    },
    "maps": {
        ACCESS: ("invalid_key", "access_denied"),
        DEVICE_SETUP: ("setup_required", "keychain_interaction_required", "keychain_unavailable",
                       "keychain_error", "unsupported_platform"),
        RATE_LIMIT: ("quota_exceeded",),
        AVAILABILITY: ("transport_error",),
    },
    "weather": {AVAILABILITY: ("unavailable",)},
}

HOLD_CODES = {
    "flight": {"ACCESS_CHALLENGE", "AUTH_INTERACTION_REQUIRED", "PAGE_DATA_UNAVAILABLE", "VERIFICATION_REQUIRED",
               "LOGIN_CANCELLED", "SESSION_UNCONFIRMED", "LOGIN_INCOMPLETE", "LOGIN_FLOW_FAILED",
               "RECOVERY_FAILED", "ACCOUNT_VERIFICATION_REQUIRED", "LOGIN_TIMEOUT"},
    "hotel": {"ACCESS_DENIED", "LOGIN_UNCONFIRMED", "VERIFICATION_REQUIRED", "SIGNED_OUT", "LOGIN_CANCELLED",
              "LOGIN_TIMEOUT"},
    "google": {"ACCESS_DENIED", "LOGIN_DENIED", "LOGIN_CANCELLED", "LOGIN_TIMEOUT", "LOGIN_FAILED",
               "OAUTH_RETRY_BLOCKED"},
    "notion": {"ACCESS_DENIED", "CONSENT_DENIED", "LOGIN_TIMEOUT", "CANCELLED"},
    "slack": {"slack:access_rejected", "slack:authorization_declined", "slack:http_401", "slack:http_403",
              "slack:sign_in_cancelled", "slack:sign_in_expired", "LOGIN_TIMEOUT"},
    "maps": {"invalid_key", "access_denied"},
}

_SLACK_TEXT = (
    ("Slack setup is incomplete", "slack:setup_incomplete"),
    ("Slack authorization expired", "slack:authorization_expired"),
    ("Slack rejected access", "slack:access_rejected"),
    ("Slack declined authorization", "slack:authorization_declined"),
    ("Slack sign-in is required", "slack:sign_in_required"),
    ("Slack sign-in expired", "slack:sign_in_expired"),
    ("Slack sign-in cancelled", "slack:sign_in_cancelled"),
    ("Slack connection failed", "slack:connection_failed"),
    ("LOGIN_TIMEOUT: ", "LOGIN_TIMEOUT"),  # addition A1: Slack prints this code itself
)
_CODE_LINE = re.compile(r"(?m)(?:^|\| |^(?:IHG|Hilton|Marriott|Hotel) )([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+): ")
_SECTION_CODE = re.compile(r"(?m)^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+): ")
_OK_STATUSES = {"ok", "partial", "enrolled", "no_results"}


def condition_of(family: str, code: str) -> str | None:
    """The blocking condition a utility's code reports, or ``None`` for any other error."""
    for condition, codes in BLOCKING_CODES.get(family, {}).items():
        if code in codes:
            return condition
    return None


_flight_exit_codes: dict[int, str] | None = None


def flight_exit_codes() -> dict[int, str]:
    """Exit status to error code, read from the flight utility's own table.

    The flight launcher prints a sentence and a diagnostic path, not its code; the exit
    status is the code's number in ``packages/flight-harness/src/errors.ts``.
    """
    global _flight_exit_codes
    if _flight_exit_codes is None:
        table: dict[int, str] = {}
        try:
            source = (REPO_ROOT / "packages" / "flight-harness" / "src" / "errors.ts").read_text(encoding="utf-8")
            body = source[source.index("exitCodes = {"):source.index("} as const")]
            table = {int(number): code for code, number in re.findall(r"([A-Z][A-Z0-9_]+)\s*:\s*(\d+)", body)}
        except (OSError, ValueError):
            pass
        _flight_exit_codes = table
    return _flight_exit_codes


def _text(value) -> str:
    return value if isinstance(value, str) else ""


def error_codes(family: str, result: dict) -> list[str]:
    """The error codes one valid Completed result reports, in the utility's own terms."""
    output, stderr, exit_code = result.get("output"), _text(result.get("stderr")), result.get("exit_code")
    codes: list[str] = []
    if family in ("maps", "weather"):
        if isinstance(output, dict):
            status = output.get("status")
            if family == "weather" and isinstance(output.get("weather"), dict):
                status = "unavailable" if output["weather"].get("status") == "unavailable" else None
            if isinstance(status, str) and status not in _OK_STATUSES:
                codes.append(status)
    elif family in ("google", "notion"):
        for document in (output, _json_or_none(stderr)):
            error = document.get("error") if isinstance(document, dict) else None
            if isinstance(error, dict) and isinstance(error.get("code"), str):
                codes.append(error["code"])
        if not codes:
            codes += _CODE_LINE.findall(stderr) + (_CODE_LINE.findall(output) if isinstance(output, str) else [])
    elif family == "slack":
        codes += [code for text, code in _SLACK_TEXT if text in stderr]
        http = re.search(r"Slack HTTP (\d{3})", stderr)
        if http:
            codes.append("slack:http_5xx" if http.group(1).startswith("5") else f"slack:http_{http.group(1)}")
    elif family == "flight":
        named = re.search(r"Error code: ([A-Z][A-Z0-9_]+)\.", stderr)
        if named:
            codes.append(named.group(1))
        elif isinstance(exit_code, int) and exit_code in flight_exit_codes():
            codes.append(flight_exit_codes()[exit_code])
    elif family == "hotel":
        codes += _CODE_LINE.findall(stderr)
    return list(dict.fromkeys(codes))


def _json_or_none(text: str):
    try:
        return json.loads(text)
    except ValueError:
        return None


# ------------------------------------------------------------------- result validity

def shape_fault(result) -> str | None:
    """Why ``result`` is not a valid Running, Completed or Cancelled result (section 2.3)."""
    if not isinstance(result, dict):
        return "not_an_object"
    status = result.get("status")
    if status == "rejected":
        return "rejection"
    if status not in ("completed", "running", "cancelled"):
        return "unknown_status"
    if "output" not in result:
        return "no_output"
    if "stderr" in result and not isinstance(result["stderr"], str):
        return "stderr_not_text"
    if status == "completed":
        exit_code = result.get("exit_code")
        if not isinstance(exit_code, int) or isinstance(exit_code, bool):
            return "completed_without_exit_code"
    elif not isinstance(result.get("job"), str) or not result["job"]:
        return f"{status}_without_job"
    if status == "running" and "stderr" not in result:
        return "running_without_stderr"
    return None


@dataclass
class Exchange:
    """One submitted request and every result it received. Held in memory only."""
    template: str
    command_sha256: str
    payload_sha256: str | None = None
    results: list = field(default_factory=list)
    cancel_requested: bool = False

    @property
    def final(self):
        return self.results[-1] if self.results else None

    def completed(self) -> bool:
        return shape_fault(self.final) is None and self.final["status"] == "completed"

    def exit_zero(self) -> bool:
        return self.completed() and self.final["exit_code"] == 0

    def document(self) -> dict:
        output = self.final.get("output") if self.completed() else None
        return output if isinstance(output, dict) else {}

    def text(self) -> str:
        output = self.final.get("output") if self.completed() else None
        return output if isinstance(output, str) else ""

    def record(self) -> dict:
        final = self.final if isinstance(self.final, dict) else {}
        record = {
            "request": self.template,
            "command_sha256": self.command_sha256,
            "results": [{"status": item.get("status") if isinstance(item, dict) else None,
                         "shape_fault": shape_fault(item),
                         "exit_code": item.get("exit_code") if isinstance(item, dict) else None,
                         "has_job": isinstance(item, dict) and "job" in item} for item in self.results],
            "cancel_requested": self.cancel_requested,
        }
        if self.payload_sha256:
            record["payload_sha256"] = self.payload_sha256
        if "output" in final:
            record["output_sha256"] = sha256(final["output"])
        if final.get("stderr"):
            record["stderr_sha256"] = sha256(final["stderr"])
        return record


def classify_unit(exchanges: list[Exchange], conditions: dict, family: str, section_codes=None):
    """The baseline's result class for one row or provider, from its own results alone.

    ``conditions`` are the row's named pass conditions; ``section_codes`` are the error
    codes of this provider's own section, for a command that serves several providers.
    Returns ``(result class, reason, error codes)``.
    """
    codes: list[str] = list(section_codes or [])
    if exchanges and conditions and all(conditions.values()):
        return PASSED, "conditions_hold", codes
    for exchange in exchanges:
        for index, result in enumerate(exchange.results):
            fault = shape_fault(result)
            if fault:
                return WRAPPER_FAILURE, fault, codes
            if result["status"] == "cancelled" and not exchange.cancel_requested:
                return WRAPPER_FAILURE, "cancelled_without_request", codes
            if result["status"] != "running" and index != len(exchange.results) - 1:
                return WRAPPER_FAILURE, "result_after_final", codes
    if not exchanges:
        return CONDITION_UNMET, "no_request", codes
    for exchange in exchanges:
        if exchange.final["status"] == "cancelled":
            return BLOCKED, "cancelled_after_20_minutes", codes
        if exchange.final["status"] == "running":
            return WRAPPER_FAILURE, "left_running", codes
    non_zero = False
    for exchange in exchanges:
        if section_codes is None:
            codes += error_codes(family, exchange.final)
        non_zero = non_zero or exchange.final["exit_code"] != 0
    codes = list(dict.fromkeys(codes))
    blocking = [condition for condition in (condition_of(family, code) for code in codes) if condition]
    if blocking:
        return BLOCKED, blocking[0], codes
    if codes:
        return UTILITY_FAILURE, "error_code", codes
    if non_zero and section_codes is None:
        return UTILITY_FAILURE, "non_zero_exit", codes
    return CONDITION_UNMET, "condition_not_held", codes


def attribution_for(result_class: str | None) -> dict | None:
    """The attribution note recorded beside a result. It never changes the result."""
    if result_class == WRAPPER_FAILURE:
        return {"status": "defect of this effort"}
    if result_class == BLOCKED:
        return {"status": "not attributed", "comparison_runs": "none"}
    if result_class in (UTILITY_FAILURE, CONDITION_UNMET):
        return {"status": "unconfirmed",
                "confirmed_only_by": "a reproduction without the provider, or a utility test that passes at base "
                                     "and fails at head",
                "notes": []}
    return None


# ------------------------------------------------------------------ pass conditions

def hotel_sections(text: str) -> dict[str, str]:
    """Each provider's section of a hotel output, by provider name."""
    by_label = {label: name for name, label in HOTEL_LABELS.items()}
    sections: dict[str, list[str]] = {}
    current = None
    for line in text.split("\n"):
        heading = re.fullmatch(r"## (IHG|Hilton|Marriott) \(profile [^)]*\)", line)
        if heading:
            current = sections.setdefault(by_label[heading.group(1)], [])
        elif line.startswith(("Not read above;", "Next (examples", "Next: ", "Retry: ")):
            current = None
        elif current is not None:
            current.append(line)
    return {name: "\n".join(lines) for name, lines in sections.items()}


# A stay that timed out as a whole is printed in its section as
# "Stay A → B: timed out: a page took over N s (HOTEL_PAGE_TIMEOUT)." with the code at the end.
_STAY_CODE = re.compile(r"(?m)^Stay [^\n]*\(([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\)\.?[ \t]*$")
# The labels of the hotel utility's failure step lines (packages/hotel-harness/src/failure-steps.ts).
# Each is printed from a closed, value-free grammar as "Label: token".
_STEP_LABELS = ("Stage", "Account stage", "Method", "Error", "HTTP", "Identity status", "Member class",
                "Page", "Page phase", "Connector boundary")
_STEP_LINE = re.compile(r"^(" + "|".join(_STEP_LABELS) + r"): (.*)$")
_STEP_TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")


def hotel_section_codes(section: str) -> list[str]:
    """The error codes a provider's section shows: failure lines and timed-out stay lines."""
    return list(dict.fromkeys(_SECTION_CODE.findall(section) + _STAY_CODE.findall(section)))


def hotel_step_lines(section: str) -> list[str]:
    """The value-free step lines that follow the first error code of a section.

    A line is kept as ``Label: token`` only when its value is one plain token (a stage,
    method or error code). A line whose value is anything else is kept as its label alone,
    so no address, name or page text can be retained. Lines before the first error code,
    which may be page content, are never read.
    """
    kept: list[str] = []
    after_code = False
    for line in section.split("\n"):
        if _SECTION_CODE.match(line) or _STAY_CODE.match(line):
            after_code = True
            continue
        match = _STEP_LINE.match(line.rstrip()) if after_code else None
        if match:
            kept.append(line.rstrip() if _STEP_TOKEN.fullmatch(match.group(2)) else match.group(1))
    return kept


def hotel_json_codes(document: dict, provider: str) -> list[str] | None:
    """The failure code of ``provider``'s section in a hotel ``--json`` document; ``None`` without a section."""
    sections = [section for section in document.get("sections") or []
                if isinstance(section, dict) and section.get("source") == provider]
    if not sections:
        return None
    return [section["failure"]["code"] for section in sections
            if isinstance(section.get("failure"), dict) and isinstance(section["failure"].get("code"), str)]


def generated_commands(result) -> list[tuple[str, str, str]]:
    """``(kind, command, line)`` for every ``Next: ``, ``Retry: `` and ``Run: `` line of a result."""
    found = []
    if isinstance(result, dict):
        for stream in (result.get("output"), result.get("stderr")):
            for line in _text(stream).split("\n"):
                match = re.search(r"(?:^|\s)(Next|Retry|Run): (.+)$", line)
                if match:
                    found.append((match.group(1), match.group(2), line))
    return found


def mask_profiles(command: str) -> str:
    return re.sub(r"(--profile[ =])\S+", r"\1<profile>", command)


def _ok_or_partial(document: dict) -> bool:
    return document.get("status") in ("ok", "partial")


def _a1(ex):
    search, get = ex[0].document(), ex[1].document()
    return {
        "search_exit_0": ex[0].exit_zero(),
        "search_lists_cambridge_massachusetts_us": any(
            isinstance(item, dict) and item.get("name") == "Cambridge" and item.get("admin1") == "Massachusetts"
            and item.get("country_code") == "US" for item in search.get("candidates") or []),
        "get_exit_0": ex[1].exit_zero(),
        "get_weather_status_ok_or_partial": _ok_or_partial(get.get("weather") or {}),
        "get_units_temperature_fahrenheit": (get.get("units") or {}).get("temperature") == "°F",
    }


def _a2(ex):
    document = ex[0].document()
    return {"exit_0": ex[0].exit_zero(),
            "schema_version_place_info_v1": document.get("schema_version") == "place-info.v1",
            "status_ok_or_partial": _ok_or_partial(document)}


def _a3(ex):
    document = ex[0].document()
    return {"schema_version_route_plan_v1": document.get("schema_version") == "route-plan.v1",
            "status_ok_or_partial": _ok_or_partial(document)}


def _a5(ex):
    document = ex[0].document()
    return {"exit_0": ex[0].exit_zero(),
            "operation_gmail_labels": document.get("operation") == "gmail.labels",
            "inbox_label_present": any(isinstance(label, dict) and label.get("labelId") == "INBOX"
                                       for label in document.get("labels") or [])}


def _a6(ex):
    document = ex[0].document()
    calendars = document.get("calendars")
    return {"exit_0": ex[0].exit_zero(),
            "operation_calendar_freebusy": document.get("operation") == "calendar.freebusy",
            "calendar_errors_empty": isinstance(calendars, list) and bool(calendars) and all(
                isinstance(item, dict) and item.get("errors") == [] for item in calendars)}


def _a7(ex):
    preview = ex[1].document()
    return {"precondition_exit_0": ex[0].exit_zero(),
            "precondition_no_events": ex[0].document().get("events") == [],
            "preview_exit_0": ex[1].exit_zero(),
            "preview_operation_calendar_create": preview.get("operation") == "calendar.create",
            "preview_dry_run_true": preview.get("dryRun") is True,
            "afterwards_exit_0": ex[2].exit_zero(),
            "afterwards_no_events": ex[2].document().get("events") == []}


def slack_tools(exchange: Exchange) -> list[dict]:
    output = exchange.final.get("output") if exchange.completed() else None
    return [tool for tool in output if isinstance(tool, dict)] if isinstance(output, list) else []


def _a8(ex):
    call = ex[1].final.get("output") if ex[1].completed() else None
    return {"tools_exit_0": ex[0].exit_zero(),
            "tools_has_named_tool_with_input_schema": any(
                isinstance(tool.get("name"), str) and isinstance(tool.get("inputSchema"), dict)
                for tool in slack_tools(ex[0])),
            "call_exit_0": ex[1].exit_zero(),
            "call_no_error_flag": isinstance(call, dict) and not call.get("isError")}


def _a9(ex):
    tools, call = ex[0].document(), ex[1].document()
    return {"tools_exit_0": ex[0].exit_zero(), "tools_status_ok": tools.get("status") == "ok",
            "call_exit_0": ex[1].exit_zero(), "call_status_ok": call.get("status") == "ok",
            "call_has_result": "result" in call}


def _a10(ex):
    return {"completed": ex[0].completed(), "exit_0": ex[0].exit_zero(),
            "output_fetched_live": "Fetched live for this request." in ex[0].text()}


def _a10c(ex):
    return {"exit_0": ex[0].exit_zero(), "output_cached_snapshot": "Cached snapshot from" in ex[0].text()}


def _a12(ex):
    conditions = {f"{name}_exit_0": exchange.exit_zero() for name, exchange in zip(_A12_NAMES, ex)}
    flight = set(ex[0].text().split())
    hotel = {line.split(" ")[0] for line in ex[1].text().split("\n") if line}
    conditions["flight_lists_alaska_delta_united"] = set(AIRLINES) <= flight
    conditions["hotel_lists_ihg_hilton_marriott"] = set(HOTELS) <= hotel
    return conditions


_A12_NAMES = ("flight_sources", "hotel_sources", "google_schema", "slack_status", "notion_profile_list",
              "route_plan_auth_status", "device_state_status")
_A12_FAMILIES = ("flight", "hotel", "google", "slack", "notion", "maps", "device-state")


@dataclass(frozen=True)
class RowSpec:
    family: str
    evaluate: object = None
    count: int = 1                    # requests the conditions need
    needs: tuple = ()                 # selection variables
    provider: str | None = None       # the provider the row's commands name
    independent: bool = False         # later requests are sent after an earlier one failed
    evidence_class: str = LIVE_READ


ROW_SPECS = {
    "A1": RowSpec("weather", _a1, 2, independent=True),
    "A2": RowSpec("maps", _a2, provider="google-maps"),
    "A3": RowSpec("maps", _a3, provider="google-maps"),
    "A4": RowSpec("maps", _a3, provider="google-maps"),
    "A5": RowSpec("google", _a5, needs=(GOOGLE_PROFILE,), provider="google"),
    "A6": RowSpec("google", _a6, needs=(GOOGLE_PROFILE,), provider="google"),
    "A7": RowSpec("google", _a7, 3, needs=(GOOGLE_PROFILE,), provider="google"),
    "A8": RowSpec("slack", _a8, 2, provider="slack"),
    "A9": RowSpec("notion", _a9, 2, needs=(NOTION_PROFILE, NOTION_WORKSPACE), provider="notion"),
    "A10": RowSpec("flight", _a10),
    "A10c": RowSpec("flight", _a10c),
    "A11": RowSpec("hotel"),
    "A11c": RowSpec("hotel"),
    "A11g": RowSpec("probe", evidence_class=PROBE),
    "A12": RowSpec("offline", _a12, 7, independent=True, evidence_class=OFFLINE_UTILITY),
}
REQUIRES_EARLIER = {"A10c": "A10", "A11c": "A11", "A11g": "A11"}


# ------------------------------------------------------------------------- the run

def default_probe_factory(dest: Path):
    """The probe copy of N7a (``probe_copy.build``), built under ``dest``."""
    from packages.run_cli.acceptance import probe_copy
    return probe_copy.build(REPO_ROOT, dest)


class Runner:
    """Runs selected rows once each and returns one record per row or provider."""

    def __init__(self, handle, env, values: RunValues, dry_run=False, clock=time.monotonic, sleep=time.sleep,
                 probe_factory=None, classifier=None):
        self.handle, self.env, self.values, self.dry_run = handle, env, values, dry_run
        self.clock, self.sleep = clock, sleep
        self.probe_factory, self.classifier = probe_factory, classifier
        self.rows = {row["id"]: row for row in load_rows()["rows"]}
        self.holds: dict[str, str] = {}
        self.records: list[dict] = []
        self.passed: dict[str, set] = {"A10": set(), "A11": set()}
        self.hotel_results: list[dict] = []
        self.hotel_ran = False

    # -- submitting

    def submit(self, template: str, command: str, payload=None) -> Exchange:
        """Send one request once; follow a Running result; cancel at 20 minutes."""
        exchange = Exchange(template, sha256(command), sha256(payload) if payload is not None else None)
        request = {"command": command} if payload is None else {"command": command, "payload": payload}
        started = self.clock()
        result = self.handle(request)
        exchange.results.append(result)
        while shape_fault(result) is None and result["status"] == "running":
            if self.clock() - started >= CANCEL_AFTER_SECONDS:
                exchange.cancel_requested = True
                result = self.handle({"job": result["job"], "cancel": True})
            else:
                self.sleep(POLL_SECONDS)
                result = self.handle({"job": result["job"]})
            exchange.results.append(result)
            if exchange.cancel_requested:
                break
        return exchange

    def _hold_from(self, provider: str | None, family: str, codes) -> None:
        held = [code for code in codes if code in HOLD_CODES.get(family, ())]
        if provider and held and provider not in self.holds:
            self.holds[provider] = held[0]

    # -- records

    def _record(self, row_id, provider=None, result=None, reason=None, not_run=None, conditions=None, codes=(),
                exchanges=(), planned=None, counts=None, extra=None) -> dict:
        record = {"row": row_id, "provider": provider, "evidence_class": ROW_SPECS[row_id].evidence_class,
                  "result": result, "not_run": not_run, "reason": reason,
                  "conditions": conditions or {}, "error_codes": list(codes),
                  "requests": [exchange.record() for exchange in exchanges],
                  "attribution": attribution_for(result)}
        if planned is not None:
            record["planned"] = planned
        if counts:
            record["counts"] = counts
        if extra:
            record.update(extra)
        self.records.append(record)
        return record

    def _plan(self, requests) -> list[dict]:
        planned = []
        for template, command, payload in requests:
            item = {"request": template, "payload": payload is not None}
            if self.classifier is not None:
                item["run_cli_classification"] = self.classifier(command, payload)
            planned.append(item)
        return planned

    def _blocked_or_dry(self, row_id, provider, requests, missing) -> bool:
        """Record a unit for which nothing is sent; ``True`` when it was recorded."""
        if missing:
            self._record(row_id, provider, BLOCKED, missing, planned=self._plan(requests))
            return True
        if self.dry_run:
            self._record(row_id, provider, not_run="dry_run", planned=self._plan(requests))
            return True
        return False

    def _select(self, names, placeholders=("pa_probe", "default")):
        """Selection values for ``names``; placeholders and a reason when one is missing."""
        values, missing = [], None
        for name, placeholder in zip(names, placeholders):
            value, reason = selection(self.env, name)
            missing = missing or reason
            values.append(value if value else placeholder)
        return values, missing

    # -- rows

    def run(self, row_ids) -> list[dict]:
        for row_id in row_ids:
            getattr(self, f"_run_{row_id.lower()}", self._run_simple)(row_id)
        return self.records

    def _requests(self, row_id, profile=None, alias=None):
        """``(template, command, payload)`` for each request of a row."""
        row = self.rows[row_id]
        requests = []
        for raw in row["requests"]:
            payload = json.loads(row["payload"]) if row.get("payload") and " --arguments-file -" in raw else None
            if raw == "Y3":
                fixture = fixture_row("Y", "Y3")
                raw, payload = fixture["text"], json.loads(fixture["payload"])
            template = self.values.fill(raw)
            requests.append((template, fill_aliases(template, profile, alias), payload))
        return requests

    def _send_all(self, row_id, provider, family, requests, independent, families=None):
        """Send a row's requests in order under the provider rules; return the exchanges."""
        exchanges: list[Exchange] = []
        for index, (template, command, payload) in enumerate(requests):
            if provider in self.holds:
                break
            exchange = self.submit(template, command, payload)
            exchanges.append(exchange)
            own_family = families[index] if families else family
            codes = error_codes(own_family, exchange.final) if exchange.completed() else []
            self._hold_from(provider, own_family, codes)
            if not independent and (codes or not exchange.exit_zero()):
                break
        return exchanges

    def _run_simple(self, row_id):
        spec = ROW_SPECS[row_id]
        values, missing = self._select(spec.needs)
        requests = self._requests(row_id, *values)
        if self._blocked_or_dry(row_id, None, requests, missing):
            return
        if spec.provider in self.holds:
            self._record(row_id, not_run="provider_rule", reason=self.holds[spec.provider])
            return
        exchanges = self._send_all(row_id, spec.provider, spec.family, requests, spec.independent)
        self._finish(row_id, None, spec.family, exchanges, spec)

    def _finish(self, row_id, provider, family, exchanges, spec, extra=None):
        complete = len(exchanges) == spec.count
        conditions = spec.evaluate(exchanges) if complete else {"all_requests_sent": False}
        result, reason, codes = classify_unit(exchanges, conditions, family)
        return self._record(row_id, provider, result, reason, conditions=conditions, codes=codes,
                            exchanges=exchanges, extra=extra)

    def _run_a12(self, row_id):
        requests = self._requests(row_id)
        if self._blocked_or_dry(row_id, None, requests, None):
            return
        exchanges = self._send_all(row_id, None, "offline", requests, True, families=_A12_FAMILIES)
        conditions = _a12(exchanges)
        codes: list[str] = []
        blocking: list[str] = []
        for family, exchange in zip(_A12_FAMILIES, exchanges):
            if exchange.completed():
                own = error_codes(family, exchange.final)
                codes += own
                blocking += [condition for condition in (condition_of(family, code) for code in own) if condition]
        result, reason, _ = classify_unit(exchanges, conditions, "offline")
        if result in (UTILITY_FAILURE, CONDITION_UNMET) and blocking:
            result, reason = BLOCKED, blocking[0]
        elif result == CONDITION_UNMET and codes:
            result, reason = UTILITY_FAILURE, "error_code"
        self._record(row_id, None, result, reason, conditions=conditions, codes=dict.fromkeys(codes),
                     exchanges=exchanges)

    def _run_a8(self, row_id):
        spec = ROW_SPECS[row_id]
        tools_template = self.values.fill(self.rows[row_id]["requests"][0])
        call_template = "./bin/slack call <tool> --arguments-file -"
        planned = [(tools_template, tools_template, None),
                   (call_template, call_template.replace("<tool>", "pa_probe_tool"), {})]
        if self._blocked_or_dry(row_id, None, planned, None):
            return
        if "slack" in self.holds:
            self._record(row_id, not_run="provider_rule", reason=self.holds["slack"])
            return
        exchanges = self._send_all(row_id, "slack", "slack", planned[:1], False)
        extra = None
        if exchanges[0].exit_zero() and "slack" not in self.holds:
            tool, arguments, how = self._slack_choice(slack_tools(exchanges[0]))
            extra = {"slack_tool_choice": {"tool": tool, "chosen_by": how,
                                           "arguments_sha256": sha256(arguments) if arguments is not None else None}}
            if tool:
                exchanges += self._send_all(row_id, "slack", "slack", [
                    (call_template.replace("<tool>", tool), call_template.replace("<tool>", tool), arguments)], False)
            else:
                conditions = {"tools_exit_0": True, "read_only_search_tool_chosen": False}
                self._record(row_id, None, CONDITION_UNMET, how, conditions=conditions, exchanges=exchanges,
                             extra=extra)
                return
        self._finish(row_id, None, "slack", exchanges, spec, extra)

    def _slack_choice(self, tools):
        """The read-only search tool and arguments for A8: the override, else from the listing."""
        override, raw_arguments = self.env.get(SLACK_TOOL), self.env.get(SLACK_ARGUMENTS)
        arguments = None
        if raw_arguments:
            arguments = _json_or_none(raw_arguments)
            if not isinstance(arguments, dict):
                return None, None, "slack_arguments_not_a_json_object"
        if override:
            listed = any(tool.get("name") == override for tool in tools)
            if not listed or not _TOOL_NAME.fullmatch(override):
                return None, None, "slack_tool_not_in_listing"
            return override, arguments if arguments is not None else {"query": _SLACK_DEFAULT_QUERY}, "environment"
        for tool in tools:
            name, schema = tool.get("name"), tool.get("inputSchema")
            if not isinstance(name, str) or not _TOOL_NAME.fullmatch(name) or "search" not in name:
                continue
            if not (tool.get("annotations") or {}).get("readOnlyHint") or not isinstance(schema, dict):
                continue
            query = (schema.get("properties") or {}).get("query")
            if set(schema.get("required") or []) <= {"query"} and isinstance(query, dict) and query.get("type") == "string":
                return name, arguments if arguments is not None else {"query": _SLACK_DEFAULT_QUERY}, "listing"
        return None, None, "no_read_only_search_tool_in_listing"

    def _run_a10(self, row_id, cached=False):
        raw = self.rows["A10"]["requests"][0]
        if cached:
            raw = raw.replace(" --refresh", "")
        spec = ROW_SPECS[row_id]
        for airline in AIRLINES:
            (profile,), missing = self._select((flight_variable(airline),))
            template = self.values.fill(raw.replace("--source S ", f"--source {airline} "))
            requests = [(template, fill_aliases(template, profile), None)]
            if self._blocked_or_dry(row_id, airline, requests, missing):
                continue
            if airline in self.holds:
                self._record(row_id, airline, not_run="provider_rule", reason=self.holds[airline])
                continue
            if cached and airline not in self.passed["A10"]:
                self._record(row_id, airline, not_run="first_row_not_passed")
                continue
            exchanges = self._send_all(row_id, airline, "flight", requests, False)
            record = self._finish(row_id, airline, "flight", exchanges, spec)
            if record["result"] == PASSED and not cached:
                self.passed["A10"].add(airline)

    def _run_a10c(self, row_id):
        self._run_a10(row_id, cached=True)

    def _hotel_command(self, pairs, refresh: bool):
        """``(template, command)`` of the hotel search naming ``pairs`` of provider and alias."""
        raw = self.values.fill(self.rows["A11"]["requests"][0])
        tail = raw[raw.index(" --destination"):]
        if not refresh:
            tail = tail.replace(" --refresh", "")
        head = "npm run hotel -- search"
        if len({alias for _, alias in pairs}) == 1:
            sources = "".join(f" --source {name}" for name, _ in pairs)
            return f"{head}{sources} --profile <profile>{tail}", f"{head}{sources} --profile {pairs[0][1]}{tail}"
        template = "".join(f" --source {name} --profile <profile>" for name, _ in pairs)
        command = "".join(f" --source {name} --profile {alias}" for name, alias in pairs)
        return f"{head}{template}{tail}", f"{head}{command}{tail}"

    def _run_a11(self, row_id):
        self.hotel_ran = True
        pairs = []
        for provider in HOTELS:
            (profile,), missing = self._select((hotel_variable(provider),))
            if missing:
                template, command = self._hotel_command([(provider, "pa_probe")], True)
                self._record(row_id, provider, BLOCKED, missing, planned=self._plan([(template, command, None)]))
            elif provider in self.holds:
                self._record(row_id, provider, not_run="provider_rule", reason=self.holds[provider])
            else:
                pairs.append((provider, profile))
        if not pairs:
            return
        template, command = self._hotel_command(pairs, True)
        if self.dry_run:
            for provider, _ in pairs:
                self._record(row_id, provider, not_run="dry_run", planned=self._plan([(template, command, None)]))
            return
        exchange = self.submit(template, command)
        self.hotel_results.append(exchange.final)
        for provider, _ in pairs:
            record = self._hotel_unit(row_id, provider, exchange, ("Read live at ", "Query (pass as --query):"),
                                      ("section_read_live", "section_query_line"))
            if record["result"] == PASSED:
                self.passed["A11"].add(provider)

    def _hotel_unit(self, row_id, provider, exchange, needles, names):
        section = hotel_sections(exchange.text()).get(provider)
        codes = (hotel_section_codes(section) if section is not None
                 else hotel_json_codes(exchange.document(), provider))
        conditions = {"section_present": section is not None}
        conditions.update({name: needle in (section or "") for name, needle in zip(names, needles)})
        if row_id == "A11":
            conditions["section_no_error_code"] = section is not None and not codes
        result, reason, all_codes = classify_unit([exchange], conditions, "hotel", codes)
        self._hold_from(provider, "hotel", all_codes)
        steps = hotel_step_lines(section) if section is not None and codes else []
        return self._record(row_id, provider, result, reason, conditions=conditions, codes=all_codes,
                            exchanges=[exchange], extra={"failure_steps": steps} if codes else None)

    def _run_a11c(self, row_id):
        for provider in HOTELS:
            (profile,), missing = self._select((hotel_variable(provider),))
            template, command = self._hotel_command([(provider, profile)], False)
            if self._blocked_or_dry(row_id, provider, [(template, command, None)], missing):
                continue
            if provider in self.holds:
                self._record(row_id, provider, not_run="provider_rule", reason=self.holds[provider])
            elif provider not in self.passed["A11"]:
                self._record(row_id, provider, not_run="first_row_not_passed")
            else:
                exchange = self.submit(template, command)
                self.hotel_results.append(exchange.final)
                self._hotel_unit(row_id, provider, exchange, ("no page was loaded",), ("section_no_page_loaded",))

    def _run_a11g(self, row_id):
        if self.dry_run:
            self._record(row_id, not_run="dry_run")
            return
        if not any(shape_fault(result) is None and result["status"] == "completed" for result in self.hotel_results):
            self._record(row_id, not_run="no_completed_hotel_output")
            return
        commands = [item for result in self.hotel_results for item in generated_commands(result)]
        counts = {kind.lower(): sum(1 for found, _, _ in commands if found == kind)
                  for kind in ("Next", "Retry", "Run")}
        conditions = {"next_command_exists": counts["next"] > 0}
        if not commands:
            self._record(row_id, None, CONDITION_UNMET, "no_generated_command", conditions=conditions, counts=counts)
            return
        try:
            probe = self.probe_factory()
        except Exception as error:  # the probe copy belongs to another module; report, never pass
            self._record(row_id, not_run="probe_copy_unavailable", reason=type(error).__name__, counts=counts)
            return
        exchanges, at_stub, lines = [], [], []
        try:
            for kind, command, line in commands:
                observation = probe.observe({"command": command})
                exchange = Exchange(mask_profiles(command), sha256(command), results=[observation.result])
                exchanges.append(exchange)
                at_stub.append(exchange.completed() and at_hotel_stub(observation))
                lines.append({"kind": kind, "output_line_sha256": sha256(line)})
        finally:
            probe.close()
        conditions["every_command_completed_at_hotel_stub"] = all(at_stub)
        result, reason, codes = classify_unit(exchanges, conditions, "probe")
        self._record(row_id, None, result, reason, conditions=conditions, codes=codes, exchanges=exchanges,
                     counts={**counts, "submitted": len(exchanges), "completed_at_hotel_stub": sum(at_stub)},
                     extra={"generated_commands": lines})


def at_hotel_stub(observation) -> bool:
    """Whether a probe observation shows one launch that reached the hotel stub."""
    capture = observation.capture
    if not isinstance(capture, dict) or "PA_MARK_LAUNCHED" not in (observation.markers or []):
        return False
    named = [capture[key] for key in ("entry_point", "entry", "replaced", "launcher", "stub") if key in capture]
    if not named:
        named = [value for key, value in capture.items() if key != "stdin" and isinstance(value, str)]
    return any("hotel" in json.dumps(value) for value in named)


# ---------------------------------------------------------------------------- report

def summarize(records, selected, all_rows, dry_run) -> dict:
    by_class = {name: 0 for name in RESULT_CLASSES}
    by_evidence: dict[str, dict] = {}
    not_run = 0
    for record in records:
        tally = by_evidence.setdefault(record["evidence_class"], {"units": 0, "passed": 0})
        tally["units"] += 1
        if record["result"] is None:
            not_run += 1
        else:
            by_class[record["result"]] += 1
            tally["passed"] += record["result"] == PASSED
    all_passed = bool(records) and all(record["result"] == PASSED for record in records)
    complete = not dry_run and [row for row in all_rows if row in selected] == list(all_rows)
    return {"units": len(records), "by_result_class": by_class, "not_run": not_run,
            "by_evidence_class": by_evidence, "selected_rows": list(selected),
            "every_selected_unit_passed": all_passed,
            "all_rows_selected": complete,
            "t14_passed": all_passed and complete}


def render(records, summary) -> str:
    lines = ["T14 live read-only matrix", "row   provider  evidence         result            reason"]
    for record in records:
        result = record["result"] or f"(not run: {record['not_run']})"
        lines.append(f"{record['row']:<5} {record['provider'] or '-':<9} {record['evidence_class']:<16} "
                     f"{result:<17} {record['reason'] or ''}"
                     + (f" [{', '.join(record['error_codes'])}]" if record["error_codes"] else ""))
    lines.append("")
    lines.append("Attribution (recorded beside the result; it never changes it):")
    noted = [record for record in records if record["attribution"]]
    for record in noted:
        unit = record["row"] + (f":{record['provider']}" if record["provider"] else "")
        notes = "; ".join(f"{note['status']}: {note['note']}" for note in record["attribution"].get("notes", []))
        lines.append(f"  {unit}: {record['attribution']['status']}" + (f" ({notes})" if notes else ""))
    if not noted:
        lines.append("  none")
    lines.append("")
    counts = ", ".join(f"{name} {count}" for name, count in summary["by_result_class"].items())
    lines.append(f"Result classes: {counts}; not run {summary['not_run']}.")
    for name, tally in summary["by_evidence_class"].items():
        lines.append(f"Evidence class {name}: {tally['passed']} of {tally['units']} passed.")
    if summary["t14_passed"]:
        lines.append("T14: every row and provider passed.")
    else:
        lines.append("T14: not passed. Blocked, utility-failure, condition-unmet and not-run units are never "
                     "counted as passed" + ("" if summary["all_rows_selected"] else "; this run did not cover every row") + ".")
    return "\n".join(lines)


def apply_notes(records, notes: dict) -> None:
    """Attach human-supplied attribution notes; the result class is not touched."""
    for record in records:
        unit = record["row"] + (f":{record['provider']}" if record["provider"] else "")
        note = notes.get(unit)
        if note and record["attribution"] and "notes" in record["attribution"]:
            record["attribution"]["notes"].append({"status": note["status"], "note": note["note"]})


def head_commit() -> str | None:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True,
                              check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def write_evidence(directory: Path, name: str, document: dict) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / name
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
        json.dump(document, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    return path


def catalog_classifier():
    """A dry-run check of how ``run_cli`` classifies a request. It starts nothing."""
    from packages.run_cli import catalog
    from packages.run_cli.classify import Invocation, classify_text
    loaded = catalog.load()

    def classify(command, payload):
        outcome = classify_text(command, payload, loaded)
        if isinstance(outcome, Invocation):
            return "valid"
        return "REJ-U" if outcome.get("error") == "unsupported_command" else f"REJ-P({outcome.get('parameter')})"
    return classify


def parse_rows(text: str | None, all_rows) -> list[str]:
    if not text:
        return list(all_rows)
    selected = [item.strip() for item in text.split(",") if item.strip()]
    for index, row in enumerate(selected):
        if row not in all_rows:
            raise ValueError(f"unknown row {row}")
        if selected.count(row) > 1:
            raise ValueError(f"row {row} is selected twice; a row is submitted once")
        earlier = REQUIRES_EARLIER.get(row)
        if earlier and earlier not in selected[:index]:
            raise ValueError(f"{row} follows {earlier} in the same run; select {earlier} before it")
    return selected


def main(argv=None, env=None, handle=None, stdout=None, probe_factory=None) -> int:
    stdout = stdout or sys.stdout
    env = os.environ if env is None else env
    parser = argparse.ArgumentParser(prog="live_matrix", description="T14 live read-only matrix through run_cli.")
    parser.add_argument("--rows", help="comma-separated row IDs, run in the order given (default: every row)")
    parser.add_argument("--dry-run", action="store_true", help="send nothing; show what would be sent")
    parser.add_argument("--list-env", action="store_true", help="print the selection variable names only")
    parser.add_argument("--run-date", help="the run date D as YYYY-MM-DD (default: today)")
    parser.add_argument("--runstamp", help="RUNSTAMP as YYYYMMDDTHHMMSSZ (default: now, UTC)")
    parser.add_argument("--evidence-dir", type=Path, default=EVIDENCE_ROOT / "T14")
    parser.add_argument("--probe-dest", type=Path, help="where A11g builds its probe copy (a .dev/ path)")
    parser.add_argument("--attribution-notes", type=Path,
                        help='JSON file {"ROW[:PROVIDER]": {"status": "provisional|confirmed", "note": TEXT}}')
    args = parser.parse_args(argv)
    if args.list_env:
        print("\n".join(name for name, _, _ in ENV_SCHEMA), file=stdout)
        return 0
    all_rows = [row["id"] for row in load_rows()["rows"]]
    try:
        selected = parse_rows(args.rows, all_rows)
        values = RunValues.now(args.run_date, args.runstamp)
        notes = json.loads(args.attribution_notes.read_text(encoding="utf-8")) if args.attribution_notes else {}
    except (ValueError, OSError) as error:
        print(f"live_matrix: {error}", file=sys.stderr)
        return 2
    if handle is None and not args.dry_run:
        from packages.run_cli.backend import handle
    probe_dest = args.probe_dest or args.evidence_dir / f"probe-copy-{values.runstamp}"
    runner = Runner(handle, env, values, dry_run=args.dry_run,
                    probe_factory=probe_factory or (lambda: default_probe_factory(probe_dest)),
                    classifier=catalog_classifier() if args.dry_run else None)
    started = datetime.datetime.now(datetime.timezone.utc).isoformat()
    records = runner.run(selected)
    apply_notes(records, notes)
    summary = summarize(records, selected, all_rows, args.dry_run)
    document = {"test": "T14", "dry_run": args.dry_run, "head_commit": head_commit(), "runstamp": values.runstamp,
                "run_date": values.run_date.isoformat(), "started_at": started,
                "finished_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "wait_limit_cancel_after_seconds": CANCEL_AFTER_SECONDS,
                "selections_set": {name: bool(env.get(name)) for name, _, _ in ENV_SCHEMA},
                "providers_held": dict(runner.holds), "summary": summary, "units": records}
    name = ("dry-run-" if args.dry_run else "live-matrix-") + values.runstamp + ".json"
    path = write_evidence(args.evidence_dir, name, document)
    print(render(records, summary), file=stdout)
    print(f"Evidence: {path}", file=stdout)
    return 0 if summary["every_selected_unit_passed"] and not args.dry_run else 1


if __name__ == "__main__":
    sys.exit(main())
