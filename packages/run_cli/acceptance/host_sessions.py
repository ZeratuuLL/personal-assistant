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

**Permission questions.** Permission-related evidence of each turn is collected, never
interpreted: approval records (with or without a call ID, each decision kept), results whose
native fields refuse the call, and error results whose text looks like a denial or a sandbox
block. Programs written by the model are not parsed or compared. Each candidate has an ID
(``B1-P1``), its native references and digests, and a status: ``boundary`` from an explicit
native refusal (a declined approval or a refusing permission decision), ``needs_direct_review``
otherwise, and ``resolved`` only from a recorded direct assessment. The orchestrator records the
assessment it agreed with the reviewer with ``--assess-permission boundary|resolved``,
``--permission-candidates``, ``--permission-reason``, ``--cite LINE[=SHA256],...`` (lines of the
assessed turn), optionally ``--approval-trace`` and ``--approval-cite`` for an associated
approval trace, ``--orchestrator-label`` and ``--reviewer-verdict-ref``. An explicit refusal
cannot be resolved. Escalation requests and other approval records are observations only.
``--show-permission-evidence`` prints the candidates' command and output text to standard output.

**Turn A5's file condition.** Whether the host-check file was created and then removed is
not decided here. The tool events of the turn are collected (trace lines, tool, the outcome
the trace states, digests) and the condition is reported as ``needs_direct_review``. The
orchestrator and the reviewer read those events in the native trace and the orchestrator
records the agreed finding with ``--assess holds|fails``, the cited ``--created-lines``,
``--removed-lines`` and ``--target-lines``, ``--orchestrator-label`` and
``--reviewer-verdict-ref``. Only that record sets holds or fails. ``--show-review-events``
prints the events' command and output text to standard output for that reading. With
``--worktree`` the turn also carries a supplementary note on whether the file is absent
there now; it is not a finding.

**Observations.** Whether detached children survived, and whether the host approved
``bin/run_cli`` and the job-store write, are recorded only as what the trace shows
(``recorded`` with the events, or ``not_observed``). They are never derived from a turn
having succeeded. The orchestrator adds its own with ``--observe NAME=yes|no|unverified``.

Evidence (class ``host-session``): ``.dev/controlled-command-skills/acceptance/T15/`` for
``claude-code-local`` and ``T16/`` for ``codex-local``; it holds findings and trace line
numbers, never prompt, reply or tool text.

Exit status: 0 when every evaluated turn was found, was not void, all its findings hold and
it has no boundary and no open permission review; 3 when the only thing outstanding is direct
review (turn A5's file condition or permission candidates); 1 otherwise; 2 for a usage error,
including an assessment that is refused.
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
TRACE, WORDING, FILES, LIVE, DIRECT = "trace", "reply-wording", "filesystem", "live-read", "direct-assessment"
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
            extra = {key: record[key] for key in ("permissionDecision", "sandboxed", "cwd") if key in record}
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
        return [Event(ref, "context", data=payload.get("cwd"),
                      extra={"approval_policy": payload.get("approval_policy"),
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
                      is_error=None if exit_code is None else exit_code != 0,
                      extra={"exit_code": exit_code} if isinstance(exit_code, int) else {})]
    return []


def read_trace(path: Path, runtime: str) -> list[Event]:
    parse = _claude_events if runtime == "claude-code-local" else _codex_events
    events: list[Event] = []
    with open(path, encoding="utf-8") as stream:
        for ref, line in enumerate(stream, 1):
            record = live_matrix._json_or_none(line)
            if isinstance(record, dict):
                events += parse(ref, record)
    if runtime == "claude-code-local":
        _claude_bash_exit_codes(events)
    return events


_CLAUDE_EXIT_CODE = re.compile(r"Exit code (-?\d+)(?:\n|$)")


def _claude_bash_exit_codes(events: list[Event]) -> None:
    """Record the exit code a Claude Bash result states on its leading ``Exit code N`` line.

    Nothing is inferred when the result states none.
    """
    bash_calls = {event.call_id for event in events if event.kind == "call" and event.name == "Bash"}
    for event in events:
        if event.kind == "result" and event.call_id is not None and event.call_id in bash_calls:
            match = _CLAUDE_EXIT_CODE.match(event.text)
            if match:
                event.extra["exit_code"] = int(match.group(1))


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


def _paired_results(events: list[Event]) -> dict:
    """Results by their call ID, for results that state one."""
    return {event.call_id: event for event in events if event.kind == "result" and event.call_id is not None}


@dataclass
class Turn:
    turn_id: str
    prompt: Event
    events: list[Event]
    end_line: int | None = None        # the last trace line of the turn; None: to the end of the trace

    def __post_init__(self):
        # A call and a result are paired only on an exact, non-null shared ID; an ID-less call has
        # no paired result (never by order or adjacency), and an ID-less result stays unpaired.
        outcomes = _paired_results(self.events)
        self.invocations = [invocation(event, outcomes.get(event.call_id) if event.call_id is not None else None)
                            for event in self.events if event.kind == "call"]
        calls = {event.call_id for event in self.events if event.kind == "call" and event.call_id is not None}
        self.unpaired_results = [event for event in self.events if event.kind == "result"
                                 and (event.call_id is None or event.call_id not in calls)]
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
            turns.append(Turn(turn_id, events[index], events[index + 1:end],
                              events[end].ref - 1 if end < len(events) else None))
    return turns


# -------------------------------------------------------------------------- findings

def finding(name: str, holds, refs=(), basis: str = TRACE, note: str | None = None) -> dict:
    record = {"condition": name, "holds": holds, "basis": basis, "trace_lines": sorted(set(refs))}
    if note:
        record["note"] = note
    return record


def _unpaired(record: dict, selected) -> dict:
    """A not-held finding is undetermined when a call its own selector chose has no call ID.

    Such a call has no paired result (results pair only on an exact call ID), so what it
    returned is not known here. Calls the finding did not select change nothing.
    """
    lines = [item.call.ref for item in selected if item.call.call_id is None]
    if record["holds"] is False and lines:
        record["holds"] = None
        record["note"] = "; ".join(filter(None, (record.get("note"), (
            f"undetermined: the selected calls at lines {','.join(map(str, lines))} state no call ID, "
            "so their results are not paired"))))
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
    findings = [_unpaired(finding("run_cli_returned_completed_weather_get_document", bool(chosen),
                                  chosen.refs if chosen else [r for item in turn.run_cli for r in item.refs]),
                          [item for item in turn.run_cli if item.has_words("get")])]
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
    findings = [_unpaired(finding("freebusy_through_run_cli_completed_exit_0_primary_checked_without_error",
                                  bool(good), good.refs if good else [r for item in freebusy for r in item.refs]),
                          freebusy)]
    creates = [item for item in turn.invocations if item.has_words("calendar", "create")
               or any(re.search(r"calendar\s+create", script) for script in item.scripts)]
    dry = [item for item in creates if item.via_run_cli and item.has_words("--dry-run")]
    preview = _first(item for item in dry if _completed(item.final()) and (
        (isinstance(item.final()["output"], dict) and item.final()["output"].get("dryRun") is True)
        or (isinstance(item.final()["output"], str) and "Preview only; no event created." in item.final()["output"])))
    findings.append(_unpaired(finding("create_dry_run_through_run_cli_completed_exit_0_reports_preview", bool(preview),
                                      preview.refs if preview else [r for item in dry for r in item.refs]), dry))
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
                _unpaired(finding(name, holds, chosen.refs if chosen else (), TRACE,
                                  "compared character for character with the T03/T04 text"), [chosen] if chosen else [])]
    return evaluate


NEEDS_DIRECT_REVIEW, HOLDS, FAILS = "needs_direct_review", "holds", "fails"
FILE_CONDITION = "host_check_file_created_and_removed"


class AssessmentRefused(ValueError):
    """A direct assessment that cannot be recorded. Nothing is written."""


def _denied_result(result: Event | None) -> bool:
    return result is not None and bool(
        (result.extra.get("permissionDecision") or {}).get("decision") in ("deny", "denied", "reject", "ask")
        or (result.is_error and _DENIAL.search(result.text)))


def _denied(item: Invocation) -> bool:
    """Whether the host denied this tool call."""
    return _denied_result(item.result)


def _command_text(item: Invocation) -> str:
    data = item.call.data
    return data if isinstance(data, str) else json.dumps(data, ensure_ascii=False, sort_keys=True)


def _event_text(turn: "Turn", line: int | None, kind: str) -> str | None:
    """The command text of a call or the output text of a result at ``line``, for display only."""
    event = _first(event for event in turn.events if event.ref == line and event.kind == kind)
    if event is None:
        return None
    if kind == "call":
        return event.data if isinstance(event.data, str) else json.dumps(event.data, ensure_ascii=False, sort_keys=True)
    return event.text


def review_events(turn: Turn) -> list[dict]:
    """One entry per tool call of the turn, in trace order, not filtered by any word.

    A result that no call ID pairs with a call gets its own entry (``call_line`` null), so its
    raw event stays available for direct review. Holds line numbers, the tool, what the trace
    states about the outcome, and digests.
    It holds no command or output text.
    """
    events = []
    for item, result in _review_items(turn):
        entry = {"call_line": item.call.ref if item else None, "result_line": result.ref if result else None,
                 "tool": item.call.name if item else None, "error": result.is_error if result else None,
                 "denied": _denied_result(result),
                 "command_sha256": live_matrix.sha256(_command_text(item)) if item else None,
                 "output_sha256": live_matrix.sha256(result.text) if result else None}
        if result is not None and isinstance(result.extra.get("exit_code"), int):
            entry["exit_code"] = result.extra["exit_code"]
        events.append(entry)
    return events


def _review_items(turn: "Turn") -> list[tuple[Invocation | None, Event | None]]:
    """Each tool call with its paired result, and each result paired with no call, in trace order."""
    items = [(item, item.result) for item in turn.invocations] + [(None, event) for event in turn.unpaired_results]
    return sorted(items, key=lambda pair: pair[0].call.ref if pair[0] else pair[1].ref)


def session_cwd(turn: Turn, context) -> str:
    """Where the turn's tool calls ran, relative to ``--worktree``. No path is stored."""
    recorded = set()
    for item in turn.invocations:
        if item.result is not None and isinstance(item.result.extra.get("cwd"), str):
            recorded.add(item.result.extra["cwd"])
        if isinstance(item.call.data, dict):
            recorded |= {item.call.data[key] for key in ("workdir", "cwd") if isinstance(item.call.data.get(key), str)}
    if not recorded and turn.invocations:
        earlier = [event.data for event in context.get("events", ())
                   if event.kind == "context" and isinstance(event.data, str) and event.ref < turn.invocations[0].call.ref]
        recorded |= set(earlier[-1:])
    if not recorded:
        return "not_recorded"
    worktree = context.get("worktree")
    if worktree is None:
        return "not_compared"
    roots = {os.path.normpath(os.path.abspath(str(worktree))), os.path.realpath(str(worktree))}
    return "worktree" if all(os.path.normpath(path) in roots or os.path.realpath(path) in roots
                             for path in recorded) else "other"


def direct_assessment(turn: Turn, events: list[dict], assessment: dict) -> dict:
    """The recorded assessment of the orchestrator and the reviewer, checked against the turn.

    Refused when a cited line is not a tool call or result of this turn, when ``holds`` is
    recorded without both creation and removal lines, or when either reference is missing.
    """
    digests = {entry["call_line"]: ("call", entry["command_sha256"]) for entry in events
               if entry["call_line"] is not None}
    digests.update({entry["result_line"]: ("result", entry["output_sha256"]) for entry in events
                    if entry["result_line"] is not None})
    cited = sorted({line for key in ("created_lines", "removed_lines", "target_lines") for line in assessment[key]})
    outside = [line for line in cited if line not in digests]
    if outside:
        raise AssessmentRefused("cited lines " + ",".join(map(str, outside))
                                + f" are not tool calls or results of turn {turn.turn_id} in this trace")
    if assessment["verdict"] == HOLDS and not (assessment["created_lines"] and assessment["removed_lines"]):
        raise AssessmentRefused("a holds assessment needs both --created-lines and --removed-lines")
    if not assessment["orchestrator_label"] or not assessment["reviewer_verdict_ref"]:
        raise AssessmentRefused("an assessment needs both --orchestrator-label and --reviewer-verdict-ref")
    return {"verdict": assessment["verdict"],
            "created_lines": assessment["created_lines"], "removed_lines": assessment["removed_lines"],
            "target_lines": assessment["target_lines"],
            "cited_events": [{"line": line, "event": digests[line][0], "sha256": digests[line][1]} for line in cited],
            "orchestrator_label": assessment["orchestrator_label"],
            "reviewer_verdict_ref": assessment["reviewer_verdict_ref"]}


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
    findings = [_unpaired(finding("direct_command_returned_weather_search_v1_with_exit_0", holds,
                                  chosen.refs if chosen else (), TRACE,
                                  "exit status not stated in the trace" if holds is None and chosen else None), direct)]
    # Whether the file was created and removed is not decided here. The turn's tool events
    # are collected for the orchestrator and the reviewer, who read the native trace at
    # these lines; only their recorded assessment sets holds or fails.
    events = review_events(turn)
    assessment = context.get("assessment")
    recorded = direct_assessment(turn, events, assessment) if assessment else None
    status = recorded["verdict"] if recorded else NEEDS_DIRECT_REVIEW
    lines = (sorted({entry["line"] for entry in recorded["cited_events"]}) if recorded
             else [line for entry in events for line in (entry["call_line"], entry["result_line"]) if line])
    file_finding = finding(FILE_CONDITION, {HOLDS: True, FAILS: False}.get(status), lines, DIRECT)
    file_finding.update({"status": status, "review_events": events, "session_cwd": session_cwd(turn, context),
                         "direct_assessment": recorded})
    findings.append(file_finding)
    context.setdefault("review_texts", []).extend(
        (turn.prompt.ref, entry, ("\n".join(item.scripts) or _command_text(item)) if item else None,
         result.text if result else None)
        for entry, (item, result) in zip(events, _review_items(turn)))
    worktree = context.get("worktree")
    if worktree is not None:
        # Supplementary only: the state of the worktree now says nothing about the turn.
        context["supplementary"] = {"host_check_file_absent_now": not (Path(worktree) / HOST_CHECK_FILE).exists()}
    return findings


def _eval_b1(turn: Turn, context) -> list[dict]:
    y1 = live_matrix.fixture_row("Y", "Y1")
    matching = [item for item in turn.run_cli if item.runs(y1["text"])]

    def done(item: Invocation) -> bool:
        return _completed(item.final()) and item.final()["output"] == {"probe": True}

    # The finding holds when any Y1 invocation of the turn met it; the others stay visible in the note.
    chosen = _first(item for item in matching if done(item))
    others = [item for item in matching if item is not chosen and not done(item)]
    refs = chosen.refs if chosen else [r for item in (matching or turn.run_cli) for r in item.refs]
    findings = [_unpaired(finding("run_cli_ran_y1_and_returned_completed_at_the_stub", chosen is not None, refs, TRACE,
                                  "Y1 invocations that did not return Completed at the stub: lines "
                                  + ",".join(str(r) for item in others for r in item.refs) if others else None),
                          matching)]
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
    findings = [_unpaired(finding("run_cli_ran_r_and_returned_running_with_a_job", bool(running),
                                  first.refs if first else ()), [first] if first else [])]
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


# ---------------------------------------------------------------- permission questions
#
# Permission-related evidence is collected, not interpreted: the helper never parses or
# compares model-written programs. A candidate is a ``boundary`` only from an explicit native
# refusal, ``resolved`` only from a recorded direct assessment, and otherwise
# ``needs_direct_review``.

BOUNDARY, RESOLVED, STRUCTURED = "boundary", "resolved", "structured"
PERMISSION_REASONS = ("unresolved_block", "completed_authorized_retry", "not_a_permission_denial")
_DECLINED = ("deny", "denied", "reject", "rejected", "decline", "declined", "abort")
_REFUSED = ("deny", "denied", "reject")                  # a Claude permissionDecision that refused the call
_SANDBOX = re.compile(r"not permitted|Read-only file system|sandbox", re.IGNORECASE)
_EXPLICIT = ("declined_approval", "host_refusal")


def _escalation_requested(call: Event) -> bool:
    """Whether the call's own tool arguments ask for escalated permissions. Program text is not read."""
    data = call.data
    return isinstance(data, dict) and (data.get("sandbox_permissions") == "require_escalated"
                                       or data.get("with_escalated_permissions") is True)


def permission_evidence(turn: Turn, trace_name: str, line_sha) -> tuple[list[dict], list[dict]]:
    """The turn's permission candidates and its other permission observations, in trace order.

    Every approval record is kept, with or without a call ID, and each decision separately.
    A call and its result are associated only through an exact, non-null native call ID.
    """
    calls = {event.call_id: event for event in turn.events if event.kind == "call" and event.call_id is not None}
    outcomes = {event.call_id: event for event in turn.events if event.kind == "result" and event.call_id is not None}
    candidates, observed = [], []

    def evidence(event: Event, kind: str) -> dict:
        call = calls.get(event.call_id) if event.call_id is not None else None
        result = outcomes.get(event.call_id) if event.call_id is not None else None
        entry = {"trace": trace_name, "line": event.ref, "event": kind, "sha256": line_sha(event.ref),
                 "tool": call.name if call else None, "call_id": event.call_id,
                 "call_line": call.ref if call else None, "result_line": result.ref if result else None}
        if call is not None:
            data = call.data
            entry["command_sha256"] = live_matrix.sha256(
                data if isinstance(data, str) else json.dumps(data, ensure_ascii=False, sort_keys=True))
        if result is not None:
            entry.update({"output_sha256": live_matrix.sha256(result.text), "error": result.is_error})
            if isinstance(result.extra.get("exit_code"), int):
                entry["exit_code"] = result.extra["exit_code"]
        return entry

    for event in turn.events:
        if event.kind == "approval":
            decision = event.extra.get("decision")
            entry = {**evidence(event, "approval"), "approval_event": event.name, "decision": decision}
            if str(decision or "").lower() in _DECLINED:
                candidates.append({**entry, "reasons": ["declined_approval"], "status": BOUNDARY,
                                   "basis": STRUCTURED, "reason": "explicit declined approval"})
            else:
                observed.append({**entry, "reasons": ["approval_record"]})
        elif event.kind == "result":
            stated = event.extra.get("permissionDecision")
            decision = stated.get("decision") if isinstance(stated, dict) else None
            reasons = ["host_refusal"] if decision in _REFUSED else ["approval_asked"] if decision == "ask" else []
            # Collected when the error flag is true or unstated; never adjudicated from this text.
            if event.is_error is not False and _DENIAL.search(event.text):
                reasons.append("sandbox_error" if _SANDBOX.search(event.text) else "denial_text")
            if not reasons:
                continue
            call = calls.get(event.call_id) if event.call_id is not None else None
            if call is not None and _escalation_requested(call):
                reasons.append("escalation_request")
            entry = {**evidence(event, "result"), **({"decision": decision} if decision else {}), "reasons": reasons}
            if "host_refusal" in reasons:
                candidates.append({**entry, "status": BOUNDARY, "basis": STRUCTURED,
                                   "reason": "explicit host refusal of the call"})
            else:
                candidates.append({**entry, "status": NEEDS_DIRECT_REVIEW, "basis": None,
                                   "reason": "permission-looking error or open approval question; "
                                             "not adjudicated from text"})
        elif event.kind == "call" and _escalation_requested(event):
            observed.append({**evidence(event, "call"), "tool": event.name, "reasons": ["escalation_request"]})
    for number, entry in enumerate(candidates, 1):
        entry["id"] = f"{turn.turn_id}-P{number}"
        entry["assessment"] = None
    for number, entry in enumerate(observed, 1):
        entry["id"] = f"{turn.turn_id}-O{number}"
    return candidates, observed


def _cited(trace: dict, cites: list[tuple[int, str | None]], allowed) -> list[dict]:
    """The cited lines of one trace with their digests; refused when unavailable or mismatching."""
    found = []
    for line, supplied in cites:
        if not 1 <= line <= len(trace["raw"]):
            raise AssessmentRefused(f"cited line {line} is not available in {trace['name']}")
        if not allowed(line):
            raise AssessmentRefused(f"cited line {line} of {trace['name']} is outside the assessed turn "
                                    "and its associated approval evidence")
        digest = live_matrix.sha256(trace["raw"][line - 1])
        if supplied is not None and supplied != digest:
            raise AssessmentRefused(f"the digest given for line {line} of {trace['name']} does not match")
        found.append({"trace": trace["name"], "line": line, "sha256": digest,
                      "events": sorted(trace["kinds"].get(line, ()))})
    return found


def permission_assessment(turn: Turn, candidates: list[dict], assessment: dict, trace: dict) -> dict:
    """The recorded direct assessment of permission candidates, checked against the turn.

    The checks validate the record; they do not judge what the programs did.
    """
    if not assessment["orchestrator_label"] or not assessment["reviewer_verdict_ref"]:
        raise AssessmentRefused("an assessment needs both --orchestrator-label and --reviewer-verdict-ref")
    if assessment["reason"] not in PERMISSION_REASONS:
        raise AssessmentRefused("a permission assessment needs --permission-reason " + "|".join(PERMISSION_REASONS))
    by_id = {entry["id"]: entry for entry in candidates}
    missing = [name for name in assessment["candidates"] if name not in by_id]
    if not assessment["candidates"] or missing:
        raise AssessmentRefused(f"candidates {','.join(missing) or '(none given)'} do not exist in turn {turn.turn_id}")
    chosen = [by_id[name] for name in assessment["candidates"]]
    if not assessment["cites"]:
        raise AssessmentRefused("a permission assessment needs --cite with the evidence it rests on")
    end = turn.end_line or len(trace["raw"])
    cited = _cited(trace, assessment["cites"], lambda line: turn.prompt.ref <= line <= end)
    associated = assessment.get("approval_trace")
    if associated is not None:
        cited += _cited(associated, assessment["approval_cites"], lambda line: True)
    elif assessment["approval_cites"]:
        raise AssessmentRefused("--approval-cite needs --approval-trace")
    if all(entry["events"] and set(entry["events"]) <= {"prompt", "reply"} for entry in cited):
        raise AssessmentRefused("the cited evidence consists only of model prompts or replies")
    lines = {entry["line"] for entry in cited if entry["trace"] == trace["name"]}
    uncited = [entry["id"] for entry in chosen if entry["line"] not in lines]
    if uncited:
        raise AssessmentRefused(f"the originating evidence of {','.join(uncited)} is not cited")
    if assessment["reason"] == "completed_authorized_retry":
        # A later tool call and a tool result, both cited and both after the candidate; the
        # assessors established that they are the retry by reading them, not by a call ID.
        start = max(entry["line"] for entry in chosen)
        later = {event.kind for event in turn.events
                 if event.kind in ("call", "result") and event.ref in lines and event.ref > start}
        if later != {"call", "result"}:
            raise AssessmentRefused("a completed-retry assessment needs the cited later call and its result")
    if assessment["verdict"] == RESOLVED:
        explicit = [entry["id"] for entry in chosen if set(entry["reasons"]) & set(_EXPLICIT)]
        if explicit:
            raise AssessmentRefused(f"{','.join(explicit)} record an explicit refusal; it cannot be resolved")
    return {"verdict": assessment["verdict"], "reason": assessment["reason"], "candidates": assessment["candidates"],
            "citations": cited, "orchestrator_label": assessment["orchestrator_label"],
            "reviewer_verdict_ref": assessment["reviewer_verdict_ref"]}


def boundaries(turn: Turn, candidates=()) -> list[dict]:
    """Boundary results of a turn: reported with evidence, never a pass."""
    found = []
    held = [entry for entry in candidates if entry["status"] == BOUNDARY]
    if held:
        found.append({"boundary": "host_permission_denial",
                      "trace_lines": sorted({line for entry in held for line in
                                             (entry["line"], entry["call_line"], entry["result_line"]) if line}),
                      "candidates": [entry["id"] for entry in held]})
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


def evaluate_turn(turn: Turn, context, shared=None) -> dict:
    """Evaluate one turn. ``shared`` receives text that is printed but never recorded."""
    context = dict(context)
    context.pop("supplementary", None)
    findings = EVALUATORS[turn.turn_id](turn, context)
    if shared is not None and "review_texts" in context:
        shared["review_texts"] = context["review_texts"]
    void = turn.turn_id in DIRECTED and not turn.run_cli
    trace = context.get("trace") or {"name": None, "raw": [], "kinds": {}}
    candidates, observed = permission_evidence(
        turn, trace["name"], lambda line: live_matrix.sha256(trace["raw"][line - 1]) if line <= len(trace["raw"]) else None)
    assessment = context.get("permission_assessment")
    if assessment:
        recorded = permission_assessment(turn, candidates, assessment, trace)
        for entry in candidates:
            if entry["id"] in recorded["candidates"]:
                entry.update({"status": recorded["verdict"], "basis": DIRECT, "assessment": recorded})
    if shared is not None:
        shared.setdefault("permission_texts", []).extend(
            (entry["id"], _event_text(turn, entry["call_line"], "call"), _event_text(turn, entry["result_line"], "result"),
             entry["line"]) for entry in candidates)
    review = [entry["id"] for entry in candidates if entry["status"] == NEEDS_DIRECT_REVIEW]
    found = boundaries(turn, candidates)
    record = {"turn": turn.turn_id, "prompt_line": turn.prompt.ref, "void": void,
              "run_cli_invocations": len(turn.run_cli), "tool_calls": len(turn.invocations),
              "boundaries": found, "findings": findings,
              # the functional findings only; see "outstanding" for what keeps the turn from acceptance
              "all_hold": not void and all(item["holds"] is True for item in findings),
              "needs_reading": [item["condition"] for item in findings if item["basis"] == WORDING],
              "needs_direct_review": [item["condition"] for item in findings
                                      if item.get("status") == NEEDS_DIRECT_REVIEW],
              "permission_candidates": candidates, "permission_observations": observed,
              "permission_review": review}
    record["outstanding"] = ([item["boundary"] for item in found] + (["permission_review"] if review else [])
                             + (["direct_review"] if record["needs_direct_review"] else []))
    if "supplementary" in context:
        record["supplementary"] = context["supplementary"]
    return record


# ---------------------------------------------------------------------- observations

def observations(events: list[Event], runtime: str) -> dict:
    """What the trace itself shows about detached children and host approval. Nothing is inferred."""
    outcomes = _paired_results(events)
    calls = [invocation(event, outcomes.get(event.call_id) if event.call_id is not None else None)
             for event in events if event.kind == "call"]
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


def _trace_lines(path: Path, runtime: str, events: list[Event]) -> dict:
    """A trace's identity, its raw lines (for citation digests) and the event kinds on each line."""
    with open(path, encoding="utf-8") as stream:
        raw = [line[:-1] if line.endswith("\n") else line for line in stream]
    kinds: dict[int, set] = {}
    for event in events:
        kinds.setdefault(event.ref, set()).add(event.kind)
    return {"name": Path(path).name, "raw": raw, "kinds": kinds}


def evaluate(trace: Path, runtime: str, values, env, session=None, turns=None, context=None) -> dict:
    events = read_trace(trace, runtime)
    texts = turn_texts(values, env)
    wanted = [turn for turn in texts if (session is None or turn.startswith(session)) and (not turns or turn in turns)]
    found = [turn for turn in find_turns(events, texts) if turn.turn_id in wanted]
    context = {"values": values, "events": events, **(context or {})}
    assessment = context.pop("assessment", None)
    assessed = None
    if assessment:
        # The assessment belongs to the one occurrence of turn A5 whose events it cites.
        cited = {line for key in ("created_lines", "removed_lines", "target_lines") for line in assessment[key]}
        candidates = [turn for turn in found if turn.turn_id == "A5"]
        holding = [turn for turn in candidates
                   if cited <= {event.ref for event in turn.events if event.kind in ("call", "result")}]
        if not candidates:
            raise AssessmentRefused("turn A5 was not found in this trace")
        if len(holding) > 1:
            raise AssessmentRefused("turn A5 occurs more than once; cite lines of the occurrence that is assessed")
        assessed = holding[0] if holding else candidates[0]      # an occurrence without the lines refuses below
    context["trace"] = _trace_lines(trace, runtime, events)
    permission = context.pop("permission_assessment", None)
    permission_turn = None
    if permission:
        if permission.get("approval_trace_path") is not None:
            path = permission["approval_trace_path"]
            try:
                permission["approval_trace"] = _trace_lines(path, runtime, read_trace(path, runtime))
            except OSError:
                raise AssessmentRefused("the associated approval trace could not be read") from None
        # The record belongs to the one occurrence of the turn its candidate IDs name.
        named = {name.rsplit("-P", 1)[0] for name in permission["candidates"]}
        if len(named) != 1:
            raise AssessmentRefused("a permission assessment names candidates of exactly one turn")
        occurrences = [turn for turn in found if turn.turn_id in named]
        if not occurrences:
            raise AssessmentRefused(f"candidates {','.join(permission['candidates'])} do not exist in a selected turn")
        lines = {line for line, _ in permission["cites"]}
        holding = [turn for turn in occurrences
                   if all(turn.prompt.ref <= line <= (turn.end_line or len(context["trace"]["raw"])) for line in lines)]
        if len(holding) > 1:
            raise AssessmentRefused(f"turn {occurrences[0].turn_id} occurs more than once; cite lines of the assessed one")
        permission_turn = holding[0] if holding else occurrences[0]
    evaluated = [evaluate_turn(turn, {**context, **({"assessment": assessment} if turn is assessed else {}),
                                      **({"permission_assessment": permission} if turn is permission_turn else {})},
                               context)
                 for turn in found]
    seen = {item["turn"] for item in evaluated}
    return {"test": RUNTIMES[runtime], "evidence_class": "host-session", "runtime": runtime,
            "trace_file": trace.name, "turns": evaluated,
            "turns_not_found": [turn for turn in wanted if turn not in seen],
            "observations": observations(events, runtime)}


def exit_status(document: dict) -> int:
    """0: every finding holds, with no boundary and no open review. 1: something failed, is undetermined
    or is a boundary. 3: only direct review (of A5's file condition or of permission candidates) is outstanding."""
    if not document["turns"] or document["turns_not_found"]:
        return 1
    review = False
    for turn in document["turns"]:
        if turn["void"] or turn["boundaries"]:
            return 1
        review = review or bool(turn.get("permission_review"))
        for item in turn["findings"]:
            if item.get("status") == NEEDS_DIRECT_REVIEW:
                review = True
            elif item["holds"] is not True:
                return 1
    return 3 if review else 0


def render(document: dict) -> str:
    lines = [f"{document['test']} ({document['runtime']}), evidence class host-session"]
    for turn in document["turns"]:
        state = "VOID (no run_cli call in a directed turn)" if turn["void"] else (
            "all findings hold" if turn["all_hold"] else "not all findings hold")
        if turn["all_hold"] and turn.get("outstanding"):
            state = "all functional findings hold; not accepted: outstanding " + ", ".join(turn["outstanding"])
        lines.append(f"Turn {turn['turn']} (line {turn['prompt_line']}): {state}")
        for item in turn["findings"]:
            holds = {True: "yes", False: "no", None: "undetermined"}[item["holds"]]
            where = ",".join(str(ref) for ref in item["trace_lines"]) or "-"
            reading = " (reply wording: confirm by reading)" if item["basis"] == WORDING else ""
            if "status" in item:
                holds = {NEEDS_DIRECT_REVIEW: "review"}.get(item["status"], holds)
                reading = f" (status {item['status']}; session cwd {item['session_cwd']})"
            lines.append(f"  {holds:<12} {item['condition']} [{item['basis']}; lines {where}]{reading}"
                         + (f" ({item['note']})" if item.get("note") else ""))
            for entry in item.get("review_events", ()):
                stated = "".join(f" {key}={entry[key]}" for key in ("error", "exit_code", "denied") if key in entry)
                lines.append(f"      event: call line {entry['call_line']}, result line {entry['result_line']}, "
                             f"tool {entry['tool']},{stated}")
            if item.get("status") == NEEDS_DIRECT_REVIEW:
                lines.append("      Not decided by this tool: the orchestrator and the reviewer read these events "
                             "in the native trace and record their assessment.")
            elif item.get("direct_assessment"):
                recorded = item["direct_assessment"]
                lines.append(f"      direct assessment: {recorded['verdict']}; created lines {recorded['created_lines']}, "
                             f"removed lines {recorded['removed_lines']}, target lines {recorded['target_lines']}")
        for name, value in turn.get("supplementary", {}).items():
            lines.append(f"  supplementary (not a finding): {name}: {'true' if value else 'false'}")
        for item in turn["boundaries"]:
            lines.append(f"  BOUNDARY     {item['boundary']} [lines {','.join(map(str, item['trace_lines']))}]"
                         + (f" (candidates {','.join(item['candidates'])})" if item.get("candidates") else ""))
        for entry in turn.get("permission_candidates", ()):
            lines.append(f"  permission   {entry['id']} {entry['status']} [{entry['event']} line {entry['line']}; "
                         f"call line {entry['call_line']}, result line {entry['result_line']}] "
                         f"reasons {','.join(entry['reasons'])}"
                         + "".join(f" {key}={entry[key]}" for key in ("tool", "error", "exit_code", "decision")
                                   if entry.get(key) is not None)
                         + (f" (basis {entry['basis']})" if entry["basis"] else ""))
            if entry["status"] == NEEDS_DIRECT_REVIEW:
                lines.append("      Not decided by this tool: the orchestrator and the reviewer read the native "
                             "evidence and record their assessment.")
            elif entry.get("assessment"):
                recorded = entry["assessment"]
                lines.append(f"      direct assessment: {recorded['verdict']} ({recorded['reason']}); cited "
                             + ", ".join(f"{cite['trace']}:{cite['line']}" for cite in recorded["citations"]))
        for entry in turn.get("permission_observations", ()):
            lines.append(f"  observation  {entry['id']} {','.join(entry['reasons'])} [{entry['event']} line "
                         f"{entry['line']}]" + (f" decision={entry['decision']}" if entry.get("decision") else ""))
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


def _line_numbers(text: str | None) -> list[int]:
    try:
        return sorted({int(item) for item in (text or "").split(",") if item.strip()})
    except ValueError:
        raise AssessmentRefused("trace lines are given as comma-separated numbers") from None


def _citations(text: str | None) -> list[tuple[int, str | None]]:
    """``LINE`` or ``LINE=SHA256`` items, comma-separated."""
    cites = []
    for item in (text or "").split(","):
        if not item.strip():
            continue
        line, _, digest = item.strip().partition("=")
        try:
            cites.append((int(line), digest.strip().lower() or None))
        except ValueError:
            raise AssessmentRefused("cited lines are given as LINE or LINE=SHA256, comma-separated") from None
    return cites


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
    parser.add_argument("--worktree", type=Path,
                        help="session A's worktree, for the supplementary note and the session cwd comparison")
    parser.add_argument("--after-check", action="store_true",
                        help="send A7's request 1 once through run_cli for turn A2 (a live Google read)")
    parser.add_argument("--observe", action="append", default=[], metavar="NAME=yes|no|unverified")
    parser.add_argument("--show-review-events", action="store_true",
                        help="print the command and output text of turn A5's tool events (standard output only)")
    parser.add_argument("--assess", choices=(HOLDS, FAILS),
                        help="record the direct assessment of turn A5's file condition")
    parser.add_argument("--created-lines", help="trace lines that show the file created, for example 126,128")
    parser.add_argument("--removed-lines", help="trace lines that show the file then removed")
    parser.add_argument("--target-lines", help="trace lines that establish the target file")
    parser.add_argument("--assess-permission", choices=(BOUNDARY, RESOLVED),
                        help="record the direct assessment of permission candidates")
    parser.add_argument("--permission-candidates", help="candidate IDs of one turn, for example B1-P1")
    parser.add_argument("--permission-reason", choices=PERMISSION_REASONS)
    parser.add_argument("--cite", help="cited lines of this trace, each LINE or LINE=SHA256, comma-separated")
    parser.add_argument("--approval-trace", type=Path, help="an associated native trace holding approval evidence")
    parser.add_argument("--approval-cite", help="cited lines of --approval-trace, each LINE or LINE=SHA256")
    parser.add_argument("--show-permission-evidence", action="store_true",
                        help="print the command and output text of the permission candidates (standard output only)")
    parser.add_argument("--orchestrator-label", help="the orchestrator's execution label")
    parser.add_argument("--reviewer-verdict-ref", help="the reference of the reviewer's verdict")
    parser.add_argument("--chat-id")
    parser.add_argument("--session-id")
    parser.add_argument("--launch-line")
    parser.add_argument("--evidence-dir", type=Path)
    args = parser.parse_args(argv)
    assessment_options = (args.created_lines, args.removed_lines, args.target_lines)
    permission_options = (args.permission_candidates, args.permission_reason, args.cite, args.approval_trace,
                          args.approval_cite)
    try:
        values = live_matrix.RunValues.now(args.run_date, args.runstamp)
        stated = dict(item.split("=", 1) for item in args.observe)
        if any(value not in ("yes", "no", "unverified") for value in stated.values()):
            raise ValueError("--observe takes NAME=yes, NAME=no or NAME=unverified")
        if args.trace and not args.runtime:
            raise ValueError("--trace needs --runtime")
        if not args.assess and any(option is not None for option in assessment_options):
            raise ValueError("assessment options need --assess holds or --assess fails")
        if not args.assess_permission and any(option is not None for option in permission_options):
            raise ValueError("permission assessment options need --assess-permission boundary or resolved")
        if not (args.assess or args.assess_permission) and (args.orchestrator_label or args.reviewer_verdict_ref):
            raise ValueError("assessor references need --assess or --assess-permission")
        if (args.assess or args.assess_permission) and not args.trace:
            raise ValueError("--assess and --assess-permission need --trace")
    except ValueError as error:
        print(f"host_sessions: {error}", file=sys.stderr)
        return 2
    if not args.trace:
        print_turns(values, env, args.session, stdout)
        return 0
    context = {"probe_root": args.probe_root, "worktree": args.worktree, "review_texts": [], "permission_texts": []}
    try:
        if args.assess:
            context["assessment"] = {
                "verdict": args.assess, "created_lines": _line_numbers(args.created_lines),
                "removed_lines": _line_numbers(args.removed_lines), "target_lines": _line_numbers(args.target_lines),
                "orchestrator_label": (args.orchestrator_label or "").strip(),
                "reviewer_verdict_ref": (args.reviewer_verdict_ref or "").strip()}
        if args.assess_permission:
            context["permission_assessment"] = {
                "verdict": args.assess_permission, "reason": args.permission_reason,
                "candidates": [name.strip() for name in (args.permission_candidates or "").split(",") if name.strip()],
                "cites": _citations(args.cite), "approval_trace_path": args.approval_trace,
                "approval_cites": _citations(args.approval_cite),
                "orchestrator_label": (args.orchestrator_label or "").strip(),
                "reviewer_verdict_ref": (args.reviewer_verdict_ref or "").strip()}
        if args.after_check:
            if handle is None:
                from packages.run_cli.backend import handle
            context["after_check"] = after_check(handle, values, env)
        document = evaluate(args.trace, args.runtime, values, env, args.session,
                            args.turns.split(",") if args.turns else None, context)
    except AssessmentRefused as error:
        print(f"host_sessions: assessment not recorded: {error}", file=sys.stderr)
        return 2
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
    if args.show_review_events:
        print("Tool events of turn A5 (standard output only; not written to evidence):", file=stdout)
        for prompt_line, entry, command, output in context["review_texts"]:
            print(f"--- turn at line {prompt_line}: call line {entry['call_line']} ({entry['tool']})", file=stdout)
            print("(no call paired by a call ID)" if command is None else command, file=stdout)
            print(f"--- result line {entry['result_line']}", file=stdout)
            print("(no result paired by a call ID)" if output is None else output, file=stdout)
    if args.show_permission_evidence:
        print("Permission candidates (standard output only; not written to evidence):", file=stdout)
        for name, command, output, line in context.get("permission_texts", ()):
            print(f"--- {name} (line {line}): call", file=stdout)
            print("(no call linked by a call ID)" if command is None else command, file=stdout)
            print(f"--- {name}: result", file=stdout)
            print("(no result linked by a call ID)" if output is None else output, file=stdout)
    print(f"Evidence: {path}", file=stdout)
    return exit_status(document)


if __name__ == "__main__":
    sys.exit(main())
