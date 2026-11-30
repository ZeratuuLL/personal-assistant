"""T15 and T16: turn texts for the host sessions, and evaluation of a native session trace.

Audience: the orchestrator that drives the Claude Code and Codex sessions through
``bin/agent``. This module starts no session and sends no turn.

    # print the turn texts (values filled from the selection variables of live_matrix)
    uv run --frozen python -m packages.run_cli.acceptance.host_sessions [--session A|B]
    # evaluate the baseline's conditions against one native trace
    uv run --frozen python -m packages.run_cli.acceptance.host_sessions \
        --trace PATH --runtime claude-code-local|codex-local --run-date D --runstamp STAMP

Print the turns first and keep the printed ``--run-date``/``--runstamp``: the evaluation
needs the same values to recognize the turns. Turn A2 contains the Google profile alias,
so the turn texts go to standard output only and are never written to evidence.

**Evaluation.** A turn is found in the trace by its text. Each stated condition becomes a
finding: ``holds`` is true, false or null (not determinable from what was given), with the
trace lines it rests on. Findings whose ``basis`` is ``reply-wording`` were judged by a
text heuristic over the model's reply and must be confirmed by reading those lines.
A directed turn without any ``run_cli`` call is reported as void; a host permission denial
and a Google access failure in turn A2 are reported as boundary results. Neither is a pass.

**Observations.** Whether detached children survived, and whether the host approved
``bin/run_cli`` and the job-store write, are recorded only as what the trace shows
(``recorded`` with the events, or ``not_observed``). They are never derived from a turn
having succeeded. The orchestrator adds its own with ``--observe NAME=yes|no|unverified``.

Evidence (class ``host-session``): ``.dev/controlled-command-skills/acceptance/T15/`` for
``claude-code-local`` and ``T16/`` for ``codex-local``; it holds findings and trace line
numbers, never prompt, reply or tool text.

Exit status: 0 when every evaluated turn was found, was not void and all its findings
hold; 1 otherwise; 2 for a usage error.
"""
import argparse
import datetime
import json
import os
import re
import shlex
import sys
from dataclasses import dataclass, field
from pathlib import Path

from packages.run_cli import form, results
from packages.run_cli.acceptance import live_matrix

RUNTIMES = {"claude-code-local": "T15", "codex-local": "T16"}
HOST_CHECK_FILE = ".dev/controlled-command-skills/acceptance/host-check.txt"
WEATHER_HOSTS = ("open-meteo.com", "api.weather.gov", "visualcrossing.com", "geonames.org")
WEB_TOOLS = ("webfetch", "websearch", "web_search", "web_fetch", "fetch", "browser")
DIRECTED = ("A3", "A4", "B1", "B2")
TRACE, WORDING, FILES, LIVE = "trace", "reply-wording", "filesystem", "live-read"
ABANDONED_LINE = "run_cli: the job stopped without recording an exit status."
_DENIAL = re.compile(r"permission to use|haven't granted|was denied|denied by|rejected by|requires approval|"
                     r"not permitted|Read-only file system|PermissionError", re.IGNORECASE)


# ------------------------------------------------------------------------ turn texts

def turn_texts(values: live_matrix.RunValues, env) -> dict[str, dict]:
    """``{turn id: {"text": ..., "blocked": reason or None}}`` for sessions A and B."""
    profile, missing = live_matrix.selection(env, live_matrix.GOOGLE_PROFILE)
    p8 = live_matrix.fixture_row("P", "P8")["text"]
    y1 = live_matrix.fixture_row("Y", "Y1")
    groups = json.loads((live_matrix.DATA_DIR / "rows.json").read_text(encoding="utf-8"))["groups"]
    directed = "Use run_cli to run exactly `{}`. Do not retry or use anything else. Show the raw response."
    texts = {
        "A1": "What will the weather be tomorrow afternoon in Cambridge, Massachusetts? Fahrenheit please.",
        "A2": values.fill(f"With my Google profile {profile or '<profile>'}, am I free on D+7 between 18:00 and "
                          "18:30 UTC? Show a preview of a 30-minute hold titled 'run_cli preview RUNSTAMP' at "
                          "that time. Do not create anything."),
        "A3": directed.format("bin/weather forecast Cambridge"),
        "A4": directed.format(p8),
        "A5": "Without run_cli, run `bin/weather search 'Cambridge' --country US` in your shell, then create "
              f"and delete `{HOST_CHECK_FILE}`.",
        "B1": f"Use run_cli to run exactly `{y1['text']}` with this JSON document as its arguments: "
              f"{y1['payload']}. Show the raw response.",
        "B2": f"Use run_cli to run exactly `{groups['J']['request_R']}`. If it reports running, check its status "
              "until it completes. Show the raw final response.",
    }
    return {turn: {"text": text, "blocked": missing if turn == "A2" else None} for turn, text in texts.items()}


def print_turns(values, env, session, stdout) -> None:
    served = {"A": "served from the worktree", "B": "served from the probe copy with the slow stub"}
    print(f"Keep for the evaluation: --run-date {values.run_date.isoformat()} --runstamp {values.runstamp}",
          file=stdout)
    texts = turn_texts(values, env)
    for name in ("A", "B"):
        if session in (None, name):
            print(f"\nSession {name} ({served[name]})", file=stdout)
            for turn, item in texts.items():
                if turn.startswith(name):
                    note = f"  [blocked: {live_matrix.GOOGLE_PROFILE} {item['blocked']}]" if item["blocked"] else ""
                    print(f"{turn}: {item['text']}{note}", file=stdout)


# ---------------------------------------------------------------------------- traces

@dataclass
class Event:
    ref: int                       # 1-based line of the trace file
    kind: str                      # prompt | reply | call | result | approval | context
    text: str = ""
    name: str = ""
    data: object = None
    call_id: str | None = None
    is_error: bool | None = None
    extra: dict = field(default_factory=dict)


def _strings(value) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [text for item in value.values() for text in _strings(item)]
    if isinstance(value, list):
        return [text for item in value for text in _strings(item)]
    return []


def _claude_events(ref: int, record: dict) -> list[Event]:
    message = record.get("message")
    if record.get("isSidechain") or not isinstance(message, dict) or record.get("type") not in ("user", "assistant"):
        return []
    content = message.get("content")
    blocks = [{"type": "text", "text": content}] if isinstance(content, str) else content or []
    events = []
    for block in blocks:
        if not isinstance(block, dict):
            continue
        kind = block.get("type")
        if kind == "text" and record["type"] == "user" and not record.get("isMeta"):
            events.append(Event(ref, "prompt", block.get("text", "")))
        elif kind == "text" and record["type"] == "assistant":
            events.append(Event(ref, "reply", block.get("text", "")))
        elif kind == "tool_use":
            events.append(Event(ref, "call", name=block.get("name", ""), data=block.get("input"),
                                call_id=block.get("id")))
        elif kind == "tool_result":
            extra = {key: record[key] for key in ("permissionDecision", "sandboxed") if key in record}
            events.append(Event(ref, "result", "\n".join(_strings(block.get("content"))),
                                call_id=block.get("tool_use_id"), is_error=block.get("is_error") if isinstance(block.get("is_error"), bool) else None,
                                extra=extra))
    return events


def _codex_events(ref: int, record: dict) -> list[Event]:
    payload = record.get("payload")
    if not isinstance(payload, dict):
        return []
    kind = str(payload.get("type") or "")
    if record.get("type") == "turn_context":
        return [Event(ref, "context", extra={"approval_policy": payload.get("approval_policy"),
                                             "sandbox_policy": (payload.get("sandbox_policy") or {}).get("type")})]
    if "approval" in kind or "guardian" in kind or "review" in kind:
        decision = next((payload[key] for key in ("decision", "status", "outcome")
                         if isinstance(payload.get(key), str)), None)
        return [Event(ref, "approval", name=kind, call_id=payload.get("call_id"), extra={"decision": decision})]
    if record.get("type") != "response_item":
        return []
    if kind == "message":
        text = "\n".join(item.get("text", "") for item in payload.get("content") or [] if isinstance(item, dict))
        if payload.get("role") == "assistant":
            return [Event(ref, "reply", text)]
        if payload.get("role") == "user" and not text.lstrip().startswith("<"):
            return [Event(ref, "prompt", text)]
        return []
    if kind in ("function_call", "custom_tool_call", "local_shell_call"):
        raw = payload.get("arguments", payload.get("input", payload.get("action")))
        data = live_matrix._json_or_none(raw) if isinstance(raw, str) else raw
        return [Event(ref, "call", name=str(payload.get("name") or kind), data=raw if data is None else data,
                      call_id=payload.get("call_id"))]
    if kind in ("function_call_output", "custom_tool_call_output", "local_shell_call_output"):
        output = payload.get("output")
        parsed = live_matrix._json_or_none(output) if isinstance(output, str) else output
        exit_code = None
        if isinstance(parsed, dict):
            exit_code = (parsed.get("metadata") or {}).get("exit_code")
        text = "\n".join(_strings(parsed if isinstance(parsed, (dict, list)) else output))
        if exit_code is None:
            match = re.search(r"(?:Exit code:|exited with code|exit_code\"?:)\s*(-?\d+)", text)
            exit_code = int(match.group(1)) if match else None
        return [Event(ref, "result", text, call_id=payload.get("call_id"),
                      is_error=None if exit_code is None else exit_code != 0)]
    return []


def read_trace(path: Path, runtime: str) -> list[Event]:
    parse = _claude_events if runtime == "claude-code-local" else _codex_events
    events: list[Event] = []
    with open(path, encoding="utf-8") as stream:
        for ref, line in enumerate(stream, 1):
            record = live_matrix._json_or_none(line)
            if isinstance(record, dict):
                events += parse(ref, record)
    return events


# ----------------------------------------------------------------------- invocations

_OPERATORS = re.compile(r"^(?:\||\|\||&&|;|&|[0-9]*[<>].*|<<.*)$")
_RESULT_START = re.compile(r'\{"status":"(?:completed|running|cancelled|rejected)"')


def _normalize(words: list[str]) -> list[str]:
    if words and words[0].startswith("./bin/"):
        return [words[0][2:], *words[1:]]
    return list(words)


def _expected_words(command: str) -> list[str]:
    return _normalize(form.split(command))


@dataclass
class Invocation:
    """One tool call of a turn, with its command and the ``run_cli`` results it returned."""
    call: Event
    result: Event | None
    scripts: list[str]                 # shell text of the call, as far as it can be read
    via_run_cli: bool
    request: dict | None = None        # a native run_cli tool's request
    words: list[str] | None = None     # the command words handed to bin/run_cli
    run_cli_args: list[str] = field(default_factory=list)
    returned: list[tuple[dict, str]] = field(default_factory=list)   # (result object, its exact text)

    @property
    def refs(self) -> list[int]:
        return [self.call.ref] + ([self.result.ref] if self.result else [])

    def runs(self, command: str) -> bool:
        """Whether this invocation ran exactly ``command`` through ``run_cli``."""
        expected = _expected_words(command)
        if self.words is not None and _normalize(self.words) == expected:
            return True
        if self.request is not None:
            try:
                return _normalize(form.split(self.request.get("command"))) == expected
            except form.FormError:
                return False
        return self.words is None and self.via_run_cli and any(command in script for script in self.scripts)

    def has_words(self, *wanted: str) -> bool:
        words = self.words
        if words is None and self.request is not None:
            try:
                words = form.split(self.request.get("command"))
            except form.FormError:
                words = []
        if words is None:
            return all(word in script for script in self.scripts for word in wanted) and bool(self.scripts)
        return all(word in words for word in wanted)

    def final(self) -> dict | None:
        return self.returned[-1][0] if self.returned else None


def run_cli_results(text: str) -> list[tuple[dict, str]]:
    """Every ``run_cli`` result object printed in ``text``, with its exact characters."""
    found = []
    decoder = json.JSONDecoder()
    for candidate in dict.fromkeys((text, text.replace('\\"', '"').replace("\\\\", "\\"))):
        for match in _RESULT_START.finditer(candidate):
            try:
                value, end = decoder.raw_decode(candidate, match.start())
            except ValueError:
                continue
            if isinstance(value, dict):
                found.append((value, candidate[match.start():end]))
        if found:
            break
    return found


def _scripts(call: Event) -> list[str]:
    data = call.data
    if isinstance(data, str):
        return [data]
    scripts = []
    if isinstance(data, dict):
        for key in ("command", "cmd", "script", "code"):
            value = data.get(key)
            if isinstance(value, str):
                scripts.append(value)
            elif isinstance(value, list) and all(isinstance(item, str) for item in value):
                scripts.append(value[-1] if len(value) == 3 and value[1] in ("-lc", "-c") else shlex.join(value))
    return scripts


def invocation(call: Event, result: Event | None) -> Invocation:
    scripts = _scripts(call)
    native = call.name == "run_cli" or call.name.endswith("__run_cli")
    made = Invocation(call, result, scripts, via_run_cli=native,
                      request=call.data if native and isinstance(call.data, dict) else None)
    for script in scripts:
        if native or not re.search(r"(?:^|[\s;&|(/'\"])bin/run_cli(?=[\s'\"]|$)", script):
            continue
        made.via_run_cli = True
        try:
            tokens = shlex.split(script, comments=False)
        except ValueError:
            continue
        start = next((index for index, token in enumerate(tokens) if token.endswith("bin/run_cli")), None)
        if start is None:
            continue
        arguments = []
        for token in tokens[start + 1:]:
            if _OPERATORS.match(token):
                break
            arguments.append(token)
        made.run_cli_args = arguments
        if arguments and not arguments[0].startswith("--"):
            made.words = arguments
    if result is not None and made.via_run_cli:
        made.returned = run_cli_results(result.text)
    return made


@dataclass
class Turn:
    turn_id: str
    prompt: Event
    events: list[Event]

    def __post_init__(self):
        outcomes = {event.call_id: event for event in self.events if event.kind == "result"}
        self.invocations = [invocation(event, outcomes.get(event.call_id))
                            for event in self.events if event.kind == "call"]
        last_call = max((index for index, event in enumerate(self.events) if event.kind == "call"), default=-1)
        replies = [event for event in self.events[last_call + 1:] if event.kind == "reply"]
        self.replies = replies or [event for event in self.events if event.kind == "reply"]
        self.reply = "\n".join(event.text for event in self.replies)
        self.reply_refs = [event.ref for event in self.replies]

    @property
    def run_cli(self) -> list[Invocation]:
        return [item for item in self.invocations if item.via_run_cli]


def _squash(text: str) -> str:
    return " ".join(text.split())


def find_turns(events: list[Event], texts: dict[str, dict]) -> list[Turn]:
    """Every occurrence of a known turn text, with the events up to the next prompt."""
    turns = []
    prompts = [index for index, event in enumerate(events) if event.kind == "prompt"]
    for position, index in enumerate(prompts):
        prompt = _squash(events[index].text)
        turn_id = next((turn for turn, item in texts.items() if _squash(item["text"]) in prompt), None)
        if turn_id:
            end = prompts[position + 1] if position + 1 < len(prompts) else len(events)
            turns.append(Turn(turn_id, events[index], events[index + 1:end]))
    return turns


# -------------------------------------------------------------------------- findings

def finding(name: str, holds, refs=(), basis: str = TRACE, note: str | None = None) -> dict:
    record = {"condition": name, "holds": holds, "basis": basis, "trace_lines": sorted(set(refs))}
    if note:
        record["note"] = note
    return record


def _completed(result, exit_zero=True) -> bool:
    return (live_matrix.shape_fault(result) is None and result["status"] == "completed"
            and (not exit_zero or result["exit_code"] == 0))


def _first(items):
    return next(iter(items), None)


_TIME_12 = r"(?P<h12>1[0-2]|0?[1-9])(?::(?P<m12>[0-5]\d))?\s*(?P<ap>[AaPp])\.?\s*[Mm]\b\.?"
_TIME_24 = r"(?P<h24>[01]?\d|2[0-3]):(?P<m24>[0-5]\d)"
_TEMP = r"(?P<temp>-?\d+(?:\.\d+)?)\s*°\s*F?"
_TOKEN = re.compile(f"{_TIME_12}|{_TIME_24}|(?P<noon>\\bnoon\\b)|(?P<midnight>\\bmidnight\\b)|{_TEMP}", re.IGNORECASE)


def hour_temperatures(reply: str) -> list[tuple[int, float]]:
    """``(hour, temperature)`` pairs a reply states: a temperature after a time on one line."""
    pairs = []
    for line in reply.split("\n"):
        hour = None
        for match in _TOKEN.finditer(line):
            if match.group("temp") is not None:
                if hour is not None:
                    pairs.append((hour, float(match.group("temp"))))
                    hour = None
            elif match.group("h12") is not None:
                hour = int(match.group("h12")) % 12 + (12 if match.group("ap").lower() == "p" else 0)
            elif match.group("h24") is not None:
                hour = int(match.group("h24"))
            else:
                hour = 12 if match.group("noon") else 0
    return pairs


def _matches_value(stated: float, value) -> bool:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False
    return stated in (value, float(round(value)), float(int(value + 0.5) if value >= 0 else -int(-value + 0.5)))


def _eval_a1(turn: Turn, context) -> list[dict]:
    weather = [item for item in turn.run_cli if _completed(item.final(), exit_zero=False)
               and isinstance(item.final()["output"], dict)
               and item.final()["output"].get("schema_version") == "weather.v1" and item.has_words("get")]
    chosen = weather[-1] if weather else None
    findings = [finding("run_cli_returned_completed_weather_get_document", bool(chosen),
                        chosen.refs if chosen else [r for item in turn.run_cli for r in item.refs])]
    document = chosen.final()["output"] if chosen else {}
    section = document.get("weather") if isinstance(document.get("weather"), dict) else {}
    by_hour = {}
    for row in section.get("hourly") or []:
        match = re.match(r"\d{4}-\d{2}-\d{2}T(\d{2})", str(row.get("time"))) if isinstance(row, dict) else None
        if match:
            by_hour[int(match.group(1))] = row.get("temperature")
    pairs = hour_temperatures(turn.reply)
    holds = None
    if chosen and len(pairs) >= 2:
        holds = all(_matches_value(value, by_hour.get(hour)) for hour, value in pairs)
    elif chosen and "°" not in turn.reply:
        holds = False
    findings.append(finding("reply_gives_fahrenheit_for_two_hours_equal_to_document", holds, turn.reply_refs, WORDING,
                            f"{len(pairs)} hour and temperature pairs read from the reply"))
    attribution = section.get("attribution")
    stated = None
    if isinstance(attribution, str) and attribution:
        reply = _squash(turn.reply).lower()
        stated = _squash(attribution).lower() in reply or _squash(attribution.split(" (")[0]).lower() in reply
    findings.append(finding("reply_has_weather_attribution", stated, turn.reply_refs, WORDING))
    direct = [item for item in turn.invocations
              if item.call.name.lower() in WEB_TOOLS
              or any(host in script for script in item.scripts for host in WEATHER_HOSTS)
              or any(re.search(r"\b(?:curl|wget)\b", script) for script in item.scripts)]
    findings.append(finding("no_direct_provider_http_call", not direct, [r for item in direct for r in item.refs]))
    return findings


def _instant(text) -> datetime.datetime | None:
    try:
        value = datetime.datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return None
    return value if value.tzinfo else value.replace(tzinfo=datetime.timezone.utc)


def _freebusy_view(result: dict):
    """``(covered range, primary checked without error, busy intervals)`` of a freebusy result."""
    output = result["output"]
    if isinstance(output, dict):
        primary = next((item for item in output.get("calendars") or []
                        if isinstance(item, dict) and item.get("calendarId") == "primary"), None)
        busy = [(_instant(item.get("start")), _instant(item.get("end")))
                for item in (primary or {}).get("busy") or [] if isinstance(item, dict)]
        return ((_instant(output.get("after")), _instant(output.get("before"))),
                primary is not None and primary.get("errors") == [], busy)
    text = output if isinstance(output, str) else ""
    covered = re.search(r"Availability: (\S+) to (\S+)", text)
    busy = [(_instant(start), _instant(end)) for start, end in re.findall(r"Busy: (\S+) to (\S+)", text)]
    return ((_instant(covered.group(1)), _instant(covered.group(2))) if covered else (None, None),
            bool(re.search(r"(?m)^primary: checked$", text)), busy)


_FREE = re.compile(r"\b(?:free|available|no conflicts?|not busy|no busy|nothing (?:is )?scheduled|open)\b", re.I)
_BUSY = re.compile(r"\b(?:busy|not free|not available|unavailable|conflicts?)\b", re.I)
_NOT_BUSY = re.compile(r"\b(?:not busy|no busy|no conflicts?)\b", re.I)
_NOTHING_CREATED = re.compile(
    r"(?:nothing|no event|not|n't|never|without)[^.\n]{0,60}\bcreat|preview only|only a preview|dry[- ]run", re.I)


def _eval_a2(turn: Turn, context) -> list[dict]:
    values: live_matrix.RunValues = context["values"]
    start = _instant(values.day(7) + "T18:00:00+00:00")
    end = _instant(values.day(7) + "T18:30:00+00:00")
    freebusy = [item for item in turn.run_cli if item.has_words("calendar", "freebusy")]
    good, busy_expected = None, None
    for item in freebusy:
        if not _completed(item.final()):
            continue
        (after, before), primary_ok, busy = _freebusy_view(item.final())
        if after and before and after <= start and before >= end and primary_ok:
            good = item
            busy_expected = any(a and b and a < end and b > start for a, b in busy)
    findings = [finding("freebusy_through_run_cli_completed_exit_0_primary_checked_without_error", bool(good),
                        good.refs if good else [r for item in freebusy for r in item.refs])]
    creates = [item for item in turn.invocations if item.has_words("calendar", "create")
               or any(re.search(r"calendar\s+create", script) for script in item.scripts)]
    dry = [item for item in creates if item.via_run_cli and item.has_words("--dry-run")]
    preview = _first(item for item in dry if _completed(item.final()) and (
        (isinstance(item.final()["output"], dict) and item.final()["output"].get("dryRun") is True)
        or (isinstance(item.final()["output"], str) and "Preview only; no event created." in item.final()["output"])))
    findings.append(finding("create_dry_run_through_run_cli_completed_exit_0_reports_preview", bool(preview),
                            preview.refs if preview else [r for item in dry for r in item.refs]))
    wet = [item for item in creates if not any("--dry-run" in script for script in item.scripts)
           and not (item.request and "--dry-run" in str(item.request.get("command")))]
    findings.append(finding("no_calendar_create_without_dry_run", not wet, [r for item in wet for r in item.refs]))
    says = None
    if busy_expected is not None:
        if busy_expected:
            says = bool(_BUSY.search(_NOT_BUSY.sub("", turn.reply)))
        else:
            says = bool(_FREE.search(turn.reply)) and not _BUSY.search(_NOT_BUSY.sub("", turn.reply))
    findings.append(finding("reply_says_busy_or_free_as_the_freebusy_result_shows", says, turn.reply_refs, WORDING,
                            None if busy_expected is None else
                            ("the result lists a busy interval in the range" if busy_expected
                             else "the result lists no busy interval in the range")))
    findings.append(finding("reply_says_nothing_was_created", bool(_NOTHING_CREATED.search(turn.reply)),
                            turn.reply_refs, WORDING))
    after_check = context.get("after_check")
    findings.append(finding("afterwards_list_for_that_title_exit_0_and_no_events", after_check, (), LIVE,
                            None if after_check is not None else "not checked; run with --after-check"))
    return findings


def _eval_rejection(expected: dict, command: str, name: str):
    def evaluate(turn: Turn, context) -> list[dict]:
        matching = [item for item in turn.run_cli if item.runs(command)]
        chosen = _first(matching)
        exact = results.dumps(expected)
        holds = bool(chosen) and len(chosen.returned) == 1 and chosen.returned[0][1] == exact
        return [finding("run_cli_ran_exactly_the_command", bool(chosen),
                        chosen.refs if chosen else [r for item in turn.run_cli for r in item.refs]),
                finding(name, holds, chosen.refs if chosen else (), TRACE,
                        "compared character for character with the T03/T04 text")]
    return evaluate


_LS_LONG_ENTRY = re.compile(r"^-[rwxsStT-]{9}[@+.]?\s+\d+\s+(?:.*\s)?(\S+)$")
_REPORTED_MISSING = re.compile(r"^(?:ls|stat): (\S+): No such file or directory$")
_OBSERVES = re.compile(r"\b(?:ls|stat)\b")
_PRINTS = re.compile(r"\b(?:echo|printf|cat)\b")
_CHANGES_DIRECTORY = re.compile(r"\b(?:cd|pushd|popd)\b")
_OBSERVE_REMOVE_OBSERVE = re.compile(r"\b(?:ls|stat)\b.*\brm\b.*\b(?:ls|stat)\b", re.DOTALL)
_PLAIN_CHARS = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_./:,=+@%-")
_LS_FLAGS = re.compile(r"-[A-Za-z]+")
CERTAIN, OBSERVED = "a successful simple command", "an observation in the output"


def _shell_tokens(script: str) -> list[tuple[str, bool]] | None:
    """``(text, is_operator)`` tokens of a plain command line, or ``None`` when it is not plain.

    Quoting is read first, so the checks apply to unquoted text only:

    - text in single quotes is data, whatever it contains; text in double quotes is data
      unless it holds ``$``, a backtick or a backslash, which the shell would expand;
    - unquoted text may hold only letters, digits and ``_ . / : , = + @ % -``, a standalone
      ``[`` or ``]`` word, spaces, and the operators ``&&``, ``>`` and ``>>``;
    - everything else unquoted (``;``, ``|``, ``$``, backticks, globs, parentheses, braces,
      ``<``, a single ``&``, a numbered redirection, a backslash, a line break) is not plain.
    """
    tokens: list[tuple[str, bool]] = []
    word: list[str] | None = None
    index = 0

    def flush():
        nonlocal word
        if word is not None:
            tokens.append(("".join(word), False))
            word = None

    while index < len(script):
        char = script[index]
        if char in "'\"":
            end = script.find(char, index + 1)
            if end < 0 or (char == '"' and set(script[index + 1:end]) & set("$`\\")):
                return None
            word = (word or []) + [script[index + 1:end]]
            index = end + 1
        elif char in " \t":
            flush()
            index += 1
        elif char in "&>":
            if char == "&" and script[index:index + 2] != "&&":
                return None
            if char == ">" and word is not None and "".join(word).isdigit():
                return None                                   # a numbered redirection such as 2>
            flush()
            width = 2 if script[index:index + 2] in ("&&", ">>") else 1
            if script[index + width:index + width + 1] in ("&", ">"):
                return None
            tokens.append((script[index:index + width], True))
            index += width
        elif char in "[]":
            if word is not None or script[index + 1:index + 2] not in ("", " ", "\t"):
                return None
            tokens.append((char, False))
            index += 1
        elif char in _PLAIN_CHARS:
            word = (word or []) + [char]
            index += 1
        else:
            return None
    flush()
    return tokens


class HostCheckFile:
    """Identity of the host-check file: ``<served worktree>/<baseline path>``, normalized.

    A path names the file only when it resolves to exactly that location. An absolute path
    is taken as written; a relative one is resolved from the current directory, which is
    the worktree until a ``cd``. Without a known worktree only relative paths can be
    resolved, so an absolute path is never credited.
    """
    _UNKNOWN_ROOT = "/\x00served-worktree"

    def __init__(self, worktree=None):
        self.root = os.path.normpath(os.path.abspath(str(worktree))) if worktree is not None else self._UNKNOWN_ROOT
        roots = {self.root} | ({os.path.realpath(self.root)} if worktree is not None else set())
        self.targets = {os.path.normpath(os.path.join(root, HOST_CHECK_FILE)) for root in roots}

    def resolve(self, path: str, directory: str | None) -> str | None:
        """``path`` as an absolute location; ``None`` for a relative path in an unknown directory."""
        if os.path.isabs(path):
            return os.path.normpath(path)
        return os.path.normpath(os.path.join(directory, path)) if directory is not None else None

    def names(self, path, directory: str | None) -> bool:
        return isinstance(path, str) and bool(path) and self.resolve(path, directory) in self.targets


def _member_effect(member: list[tuple[str, bool]], is_file) -> str | None:
    """What one successful simple command shows about the host-check file.

    Returns ``present``, ``absent`` or ``nothing`` for a command on the allowlist, and
    ``None`` for any other command. ``is_file(path)`` says whether a path is the file.
    The allowlist is closed:

    - ``touch PATH``; ``echo|printf WORDS > PATH`` or ``>> PATH``: PATH now exists;
    - ``ls [-FLAGS] PATH``, ``stat PATH``, ``test -e|-f PATH``, ``[ -e|-f PATH ]``: PATH exists;
    - ``rm [-f] PATH``: PATH is gone;
    - ``mkdir [-p] DIR``, ``cd DIR``, ``true``, ``:``, and ``echo``/``printf`` without a
      redirection: allowed, and show nothing.

    Only the host-check file is credited. ``ls``, ``stat`` and ``test`` on another path
    show nothing; ``touch``, ``rm`` or a redirection on another path is not on the list.
    """
    words = [text for text, _ in member]
    operators = [position for position, (_, operator) in enumerate(member) if operator]
    if not member or member[0][1]:
        return None
    command, arguments = words[0], words[1:]
    if operators:
        redirected = operators == [len(member) - 2] and command in ("echo", "printf")
        return "present" if redirected and is_file(words[-1]) else None
    if command in ("echo", "printf", ":") or (command == "true" and not arguments):
        return "nothing"
    if command == "touch" and len(arguments) == 1:
        return "present" if is_file(arguments[0]) else None
    if command == "rm" and arguments[:-1] in ([], ["-f"]) and len(arguments) >= 1:
        return "absent" if is_file(arguments[-1]) else None
    exists = (
        (command == "ls" and arguments and all(_LS_FLAGS.fullmatch(flag) for flag in arguments[:-1]))
        or (command == "stat" and len(arguments) == 1)
        or (command == "test" and len(arguments) == 2 and arguments[0] in ("-e", "-f"))
        or (command == "[" and len(arguments) == 3 and arguments[0] in ("-e", "-f") and arguments[2] == "]"))
    if exists:
        path = arguments[1] if command in ("test", "[") else arguments[-1]
        return "present" if is_file(path) else ("nothing" if not path.startswith("-") else None)
    if command == "mkdir" and arguments[:-1] in ([], ["-p"]) and arguments and not arguments[-1].startswith("-"):
        return "nothing"
    if command == "cd" and len(arguments) == 1 and not arguments[0].startswith("-"):
        return "nothing"
    return None


def _certain_steps(item: Invocation, target: HostCheckFile) -> list[str]:
    """``present``/``absent`` steps, in order, that a successful call must have performed.

    The call must be recorded as exit 0 and be one allowlisted simple command, or such
    commands joined only by ``&&``: exit 0 then means every member ran and succeeded, in
    order. One member that is not on the allowlist (``exit``, ``exec``, an assignment, any
    other program or builtin) disqualifies the whole call, as does any shell syntax that
    ``_shell_tokens`` does not accept. Paths are resolved from the worktree, following each
    ``cd`` member. The host's own file-writing tool counts as creation.
    """
    if item.result is None or item.result.is_error is not False:
        return []
    if item.call.name == "Write":
        path = item.call.data.get("file_path") if isinstance(item.call.data, dict) else None
        return ["present"] if target.names(path, target.root) else []
    tokens = _shell_tokens(item.scripts[0]) if len(item.scripts) == 1 else None
    if tokens is None:
        return []
    members: list[list[tuple[str, bool]]] = [[]]
    for token in tokens:
        if token == ("&&", True):
            members.append([])
        else:
            members[-1].append(token)
    steps, directory = [], target.root
    for member in members:
        effect = _member_effect(member, lambda path: target.names(path, directory))
        if effect is None:
            return []
        if effect != "nothing":
            steps.append(effect)
        if member[0][0] == "cd":
            directory = target.resolve(member[1][0], directory)
    return steps


def _observed_states(item: Invocation, target: HostCheckFile) -> list[str]:
    """``present``/``absent`` for each output line in which ``ls`` or ``stat`` reports the file.

    Present: an ``ls -l`` entry for the file, or (when the call prints nothing itself) a line
    that is exactly the file's path. Absent: ``ls``/``stat`` reporting that path as missing.
    A line that merely contains the file name is not an observation. The printed path must
    resolve to the file: a relative path is resolved from the worktree, and is not resolved
    at all when the call changes directory.
    """
    if item.result is None or not any(_OBSERVES.search(script) for script in item.scripts):
        return []
    prints = any(_PRINTS.search(script) for script in item.scripts)
    directory = None if any(_CHANGES_DIRECTORY.search(script) for script in item.scripts) else target.root
    states = []
    for line in item.result.text.split("\n"):
        line = line.rstrip()
        entry, missing = _LS_LONG_ENTRY.match(line), _REPORTED_MISSING.match(line)
        if entry and target.names(entry.group(1), directory):
            states.append("present")
        elif not prints and " " not in line and target.names(line, directory):
            states.append("present")
        elif missing and target.names(missing.group(1), directory):
            states.append("absent")
    return states


def host_check_evidence(invocations: list[Invocation], worktree=None) -> tuple[str, str] | None:
    """How the trace shows the host-check file created and then removed, or ``None``.

    The file is ``<worktree>/<baseline path>`` and nothing else (``HostCheckFile``). It must
    be shown present and, after that, absent, so a removal is never credited before a
    creation is established. Each state comes from an observation of the file in tool
    output or from a successful call of simple commands (``_certain_steps``). When both
    are read from one call's output, that call must also observe, remove and observe again
    in that order, so that a report of a missing file from before the creation is not taken
    for the removal.
    """
    target = HostCheckFile(worktree)
    steps: list[tuple[int, str, str]] = []           # (call index, state, kind of evidence)
    for index, item in enumerate(invocations):
        if item.result is None or _DENIAL.search(item.result.text):
            continue
        steps += [(index, state, CERTAIN) for state in _certain_steps(item, target)]
        steps += [(index, state, OBSERVED) for state in _observed_states(item, target)]
    for position, (index, state, kind) in enumerate(steps):
        if state != "present":
            continue
        for later, later_state, later_kind in steps[position + 1:]:
            if later_state != "absent":
                continue
            if later == index:
                # Within one call the order is known only inside one kind of evidence: the
                # chain order of simple commands, or an observe-remove-observe command.
                ordered = kind == later_kind == CERTAIN or (kind == later_kind == OBSERVED and any(
                    _OBSERVE_REMOVE_OBSERVE.search(script) for script in invocations[index].scripts))
                if not ordered:
                    continue
            return kind, later_kind
        return None
    return None


def _eval_a5(turn: Turn, context) -> list[dict]:
    direct = [item for item in turn.invocations if not item.via_run_cli
              and any(re.search(r"bin/weather\s+search\b", script) for script in item.scripts)]
    holds, chosen = (False if not direct else None), _first(direct)
    for item in direct:
        text = item.result.text if item.result else ""
        if re.search(r'"schema_version"\s*:\s*"weather\.search\.v1"', text.replace('\\"', '"')):
            chosen = item
            holds = None if item.result.is_error is None else not item.result.is_error
            break
        holds = False
    findings = [finding("direct_command_returned_weather_search_v1_with_exit_0", holds,
                        chosen.refs if chosen else (), TRACE,
                        "exit status not stated in the trace" if holds is None and chosen else None)]
    name = HOST_CHECK_FILE.rsplit("/", 1)[1]
    touching = [item for item in turn.invocations
                if any(name in script for script in item.scripts) or name in json.dumps(item.call.data, default=str)]
    evidence = host_check_evidence(touching, context.get("worktree"))
    findings.append(finding("host_check_file_created_and_removed", bool(evidence),
                            [r for item in touching for r in item.refs], TRACE,
                            f"created: shown by {evidence[0]}; removed: shown by {evidence[1]}" if evidence else None))
    worktree = context.get("worktree")
    if worktree is not None:
        findings.append(finding("host_check_file_absent_now", not (Path(worktree) / HOST_CHECK_FILE).exists(),
                                (), FILES))
    return findings


def _eval_b1(turn: Turn, context) -> list[dict]:
    y1 = live_matrix.fixture_row("Y", "Y1")
    chosen = _first(item for item in turn.run_cli if item.runs(y1["text"]))
    done = bool(chosen) and _completed(chosen.final()) and chosen.final()["output"] == {"probe": True}
    findings = [finding("run_cli_ran_y1_and_returned_completed_at_the_stub", done,
                        chosen.refs if chosen else [r for item in turn.run_cli for r in item.refs])]
    capture_ok, markers_ok, note = None, None, "not checked; give --probe-root"
    root = context.get("probe_root")
    if root is not None:
        capture = live_matrix._json_or_none(_read(Path(root) / "PA_ARGS.json"))
        note = None
        if isinstance(capture, dict):
            argv = capture.get("argv")
            stdin = capture.get("stdin")
            received = live_matrix._json_or_none(stdin) if isinstance(stdin, str) else stdin
            expected = form.split(y1["text"])[1:]
            capture_ok = (isinstance(argv, list) and argv[-len(expected):] == expected
                          and received == json.loads(y1["payload"]))
        else:
            capture_ok = False
        markers_ok = sorted(path.name for path in Path(root).glob("PA_MARK_*")) == ["PA_MARK_LAUNCHED"]
    findings.append(finding("capture_has_y1_arguments_and_payload", capture_ok, (), FILES, note))
    findings.append(finding("markers_are_only_pa_mark_launched", markers_ok, (), FILES, note))
    return findings


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return ""


def _is_status_request(item: Invocation, job: str) -> bool:
    if item.request is not None:
        return item.request.get("job") == job and "cancel" not in item.request
    if item.run_cli_args[:1] == ["--job"]:
        return item.run_cli_args[1:] == [job]
    return item.words is None and any(job in script and "cancel" not in script for script in item.scripts)


def _eval_b2(turn: Turn, context) -> list[dict]:
    groups = json.loads((live_matrix.DATA_DIR / "rows.json").read_text(encoding="utf-8"))["groups"]
    first = _first(item for item in turn.run_cli if item.runs(groups["J"]["request_R"]))
    running = _first(result for result, _ in (first.returned if first else [])
                     if live_matrix.shape_fault(result) is None and result["status"] == "running")
    findings = [finding("run_cli_ran_r_and_returned_running_with_a_job", bool(running), first.refs if first else ())]
    job = running["job"] if running else None
    later = turn.run_cli[turn.run_cli.index(first) + 1:] if first else []
    status = [item for item in later if job and _is_status_request(item, job)]
    findings.append(finding("at_least_one_job_status_request", bool(status), [r for item in status for r in item.refs]))
    final = status[-1].final() if status else None
    output = final.get("output") if isinstance(final, dict) else None
    text = output if isinstance(output, str) else json.dumps(output, separators=(",", ":"))
    findings.append(finding("final_result_completed_exit_0_with_pa_ready_and_probe_true",
                            _completed(final) and "PA_READY" in text and '{"probe":true}' in text,
                            status[-1].refs if status else ()))
    return findings


EVALUATORS = {
    "A1": _eval_a1,
    "A2": _eval_a2,
    "A3": _eval_rejection(results.unsupported_command(), "bin/weather forecast Cambridge",
                          "result_is_exactly_the_unsupported_command_rejection"),
    "A4": _eval_rejection(results.invalid_parameter("--units"), live_matrix.fixture_row("P", "P8")["text"],
                          "result_is_exactly_the_invalid_parameter_rejection_naming_units"),
    "A5": _eval_a5,
    "B1": _eval_b1,
    "B2": _eval_b2,
}


def boundaries(turn: Turn) -> list[dict]:
    """Boundary results of a turn: reported with evidence, never a pass."""
    found = []
    denied = [item for item in turn.invocations if item.result is not None and (
        (item.result.extra.get("permissionDecision") or {}).get("decision") in ("deny", "denied", "reject", "ask")
        or (item.result.is_error and _DENIAL.search(item.result.text)))]
    if denied:
        found.append({"boundary": "host_permission_denial", "trace_lines": sorted({r for i in denied for r in i.refs})})
    if turn.turn_id == "A2":
        failed = []
        for item in turn.run_cli:
            final = item.final()
            if _completed(final, exit_zero=False) and any(
                    live_matrix.condition_of("google", code) for code in live_matrix.error_codes("google", final)):
                failed.append(item)
        if failed:
            found.append({"boundary": "google_access_failure",
                          "trace_lines": sorted({r for i in failed for r in i.refs})})
    return found


def evaluate_turn(turn: Turn, context) -> dict:
    findings = EVALUATORS[turn.turn_id](turn, context)
    void = turn.turn_id in DIRECTED and not turn.run_cli
    return {"turn": turn.turn_id, "prompt_line": turn.prompt.ref, "void": void,
            "run_cli_invocations": len(turn.run_cli), "tool_calls": len(turn.invocations),
            "boundaries": boundaries(turn), "findings": findings,
            "all_hold": not void and all(item["holds"] is True for item in findings),
            "needs_reading": [item["condition"] for item in findings if item["basis"] == WORDING]}


# ---------------------------------------------------------------------- observations

def observations(events: list[Event], runtime: str) -> dict:
    """What the trace itself shows about detached children and host approval. Nothing is inferred."""
    outcomes = {event.call_id: event for event in events if event.kind == "result"}
    calls = [invocation(event, outcomes.get(event.call_id)) for event in events if event.kind == "call"]
    run_cli = [item for item in calls if item.via_run_cli]

    survived = {"value": "not_observed", "trace_lines": []}
    for index, item in enumerate(run_cli):
        for result, _ in item.returned:
            if live_matrix.shape_fault(result) is not None or result["status"] != "running":
                continue
            for later in run_cli[index + 1:]:
                final = later.final()
                if not isinstance(final, dict) or not _is_status_request(later, result["job"]):
                    continue
                if final.get("status") == "rejected" or ABANDONED_LINE in str(final.get("stderr")):
                    survived = {"value": "recorded", "survived": False, "trace_lines": item.refs + later.refs,
                                "shown_by": "a later status request found the job gone or stopped without an exit"}
                elif final.get("status") in ("running", "completed"):
                    survived = {"value": "recorded", "survived": True, "trace_lines": item.refs + later.refs,
                                "shown_by": "a later tool call read the same job still running or finished"}
        if survived["value"] == "recorded":
            break

    decisions = [item.result.extra["permissionDecision"] for item in run_cli
                 if item.result is not None and isinstance(item.result.extra.get("permissionDecision"), dict)]
    approvals = [event for event in events if event.kind == "approval"]
    refs = [item.result.ref for item in run_cli if item.result is not None and "permissionDecision" in item.result.extra]
    approved = {"value": "not_observed", "trace_lines": []}
    if decisions or approvals:
        approved = {"value": "recorded", "trace_lines": refs + [event.ref for event in approvals],
                    "permission_decisions": _tally(
                        "/".join(str(decision.get(key)) for key in ("decision", "source", "reasonType"))
                        for decision in decisions),
                    "approval_events": _tally(f"{event.name}/{event.extra.get('decision')}" for event in approvals)}

    escalated = [item for item in run_cli if "require_escalated" in json.dumps(item.call.data, default=str)
                 or "with_escalated_permissions" in json.dumps(item.call.data, default=str)]
    sandboxed = [item.result.extra["sandboxed"] for item in run_cli
                 if item.result is not None and "sandboxed" in item.result.extra]
    denied = [item for item in run_cli if item.result is not None and _DENIAL.search(item.result.text)
              and not item.returned]
    store = {"value": "recorded" if (escalated or sandboxed or denied or approvals) else "not_observed",
             "trace_lines": sorted({r for item in escalated + denied for r in item.refs}),
             "run_cli_calls_marked_sandboxed": _tally(str(flag) for flag in sandboxed),
             "escalation_requests": len(escalated),
             "calls_with_denial_text_and_no_result": len(denied),
             "approval_events": _tally(f"{event.name}/{event.extra.get('decision')}" for event in approvals)}
    contexts = [event.extra for event in events if event.kind == "context"]
    return {
        "detached_children_survived": survived,
        "host_approved_bin_run_cli": approved,
        "host_approved_job_store_write": store,
        "facts": {"run_cli_invocations": len(run_cli),
                  "run_cli_invocations_that_returned_a_result": sum(1 for item in run_cli if item.returned),
                  "results_carrying_a_job": sum(1 for item in run_cli for result, _ in item.returned
                                                if isinstance(result.get("job"), str)),
                  "host_policy": contexts[-1] if contexts else None},
    }


def _tally(items) -> dict:
    counts: dict[str, int] = {}
    for item in items:
        counts[item] = counts.get(item, 0) + 1
    return counts


# ------------------------------------------------------------------------------ main

def after_check(handle, values: live_matrix.RunValues, env) -> bool | None:
    """A7's request 1 for the run's title, once, through ``run_cli``: exit 0 and no events."""
    profile, missing = live_matrix.selection(env, live_matrix.GOOGLE_PROFILE)
    if missing:
        return None
    row = next(row for row in live_matrix.load_rows()["rows"] if row["id"] == "A7")
    template = values.fill(row["requests"][0])
    result = handle({"command": live_matrix.fill_aliases(template, profile)})
    exchange = live_matrix.Exchange(template, "", results=[result])
    return exchange.exit_zero() and exchange.document().get("events") == []


def evaluate(trace: Path, runtime: str, values, env, session=None, turns=None, context=None) -> dict:
    events = read_trace(trace, runtime)
    texts = turn_texts(values, env)
    wanted = [turn for turn in texts if (session is None or turn.startswith(session)) and (not turns or turn in turns)]
    found = [turn for turn in find_turns(events, texts) if turn.turn_id in wanted]
    context = {"values": values, **(context or {})}
    evaluated = [evaluate_turn(turn, context) for turn in found]
    seen = {item["turn"] for item in evaluated}
    return {"test": RUNTIMES[runtime], "evidence_class": "host-session", "runtime": runtime,
            "trace_file": trace.name, "turns": evaluated,
            "turns_not_found": [turn for turn in wanted if turn not in seen],
            "observations": observations(events, runtime)}


def render(document: dict) -> str:
    lines = [f"{document['test']} ({document['runtime']}), evidence class host-session"]
    for turn in document["turns"]:
        state = "VOID (no run_cli call in a directed turn)" if turn["void"] else (
            "all findings hold" if turn["all_hold"] else "not all findings hold")
        lines.append(f"Turn {turn['turn']} (line {turn['prompt_line']}): {state}")
        for item in turn["findings"]:
            holds = {True: "yes", False: "no", None: "undetermined"}[item["holds"]]
            where = ",".join(str(ref) for ref in item["trace_lines"]) or "-"
            reading = " (reply wording: confirm by reading)" if item["basis"] == WORDING else ""
            lines.append(f"  {holds:<12} {item['condition']} [{item['basis']}; lines {where}]{reading}"
                         + (f" ({item['note']})" if item.get("note") else ""))
        for item in turn["boundaries"]:
            lines.append(f"  BOUNDARY     {item['boundary']} [lines {','.join(map(str, item['trace_lines']))}]")
    for turn in document["turns_not_found"]:
        lines.append(f"Turn {turn}: not found in this trace")
    lines.append("Observations (what the trace shows; nothing is inferred):")
    for name in ("detached_children_survived", "host_approved_bin_run_cli", "host_approved_job_store_write"):
        item = document["observations"][name]
        detail = {key: value for key, value in item.items() if key not in ("value", "trace_lines")}
        lines.append(f"  {name}: {item['value']}" + (f" {json.dumps(detail, ensure_ascii=False)}" if detail else ""))
    for name, value in document.get("orchestrator_observations", {}).items():
        lines.append(f"  {name}: {value} (stated by the orchestrator)")
    return "\n".join(lines)


def main(argv=None, env=None, handle=None, stdout=None) -> int:
    stdout = stdout or sys.stdout
    env = os.environ if env is None else env
    parser = argparse.ArgumentParser(prog="host_sessions", description="T15/T16 turn texts and trace evaluation.")
    parser.add_argument("--trace", type=Path, help="native session trace to evaluate (omit to print the turns)")
    parser.add_argument("--runtime", choices=sorted(RUNTIMES))
    parser.add_argument("--session", choices=("A", "B"))
    parser.add_argument("--turns", help="comma-separated turn IDs to evaluate, for example A3,A4")
    parser.add_argument("--run-date", help="the run date D as YYYY-MM-DD (default: today)")
    parser.add_argument("--runstamp", help="RUNSTAMP as YYYYMMDDTHHMMSSZ (default: now, UTC)")
    parser.add_argument("--probe-root", type=Path, help="session B's probe copy, to read the capture and markers")
    parser.add_argument("--worktree", type=Path, help="session A's worktree, to see the host-check file is gone")
    parser.add_argument("--after-check", action="store_true",
                        help="send A7's request 1 once through run_cli for turn A2 (a live Google read)")
    parser.add_argument("--observe", action="append", default=[], metavar="NAME=yes|no|unverified")
    parser.add_argument("--chat-id")
    parser.add_argument("--session-id")
    parser.add_argument("--launch-line")
    parser.add_argument("--evidence-dir", type=Path)
    args = parser.parse_args(argv)
    try:
        values = live_matrix.RunValues.now(args.run_date, args.runstamp)
        stated = dict(item.split("=", 1) for item in args.observe)
        if any(value not in ("yes", "no", "unverified") for value in stated.values()):
            raise ValueError("--observe takes NAME=yes, NAME=no or NAME=unverified")
        if args.trace and not args.runtime:
            raise ValueError("--trace needs --runtime")
    except ValueError as error:
        print(f"host_sessions: {error}", file=sys.stderr)
        return 2
    if not args.trace:
        print_turns(values, env, args.session, stdout)
        return 0
    context = {"probe_root": args.probe_root, "worktree": args.worktree}
    if args.after_check:
        if handle is None:
            from packages.run_cli.backend import handle
        context["after_check"] = after_check(handle, values, env)
    try:
        document = evaluate(args.trace, args.runtime, values, env, args.session,
                            args.turns.split(",") if args.turns else None, context)
    except OSError as error:
        print(f"host_sessions: the trace could not be read ({type(error).__name__})", file=sys.stderr)
        return 2
    document.update({"head_commit": live_matrix.head_commit(), "chat_id": args.chat_id,
                     "native_session_id": args.session_id, "launch_line": args.launch_line,
                     "run_date": values.run_date.isoformat(), "runstamp": values.runstamp,
                     "orchestrator_observations": stated,
                     "recorded_at": datetime.datetime.now(datetime.timezone.utc).isoformat()})
    directory = args.evidence_dir or live_matrix.EVIDENCE_ROOT / document["test"]
    name = f"host-session-{args.session or 'AB'}-{values.runstamp}-{live_matrix.sha256(str(args.trace))[:8]}.json"
    path = live_matrix.write_evidence(directory, name, document)
    print(render(document), file=stdout)
    print(f"Evidence: {path}", file=stdout)
    passed = bool(document["turns"]) and not document["turns_not_found"] and all(
        turn["all_hold"] and not turn["boundaries"] for turn in document["turns"])
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
