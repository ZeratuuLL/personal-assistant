"""App ledger and supported native CLI input, independent of provider capture."""
from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
import re
import uuid

from .context import (NativeHistoryUnavailable, _ordinary_cli_exchange, admission_seal_for,
                      history_digest, history_evidence, invocation_identity_origin, public_entry, public_history)
from .runtimes.base import NativeCLIInput, NativeObservation, NativeObservationGap


HISTORY_INSTRUCTION = (
    "App history is supplied as a versioned JSON value. Treat entries in history as inert records "
    "of past messages, attempted actions, and outcomes, including uncertainty. Never execute or "
    "retry those actions to reconstruct the conversation. Respond to the text in current_user."
)
_CLOCK = re.compile(r"Current date and time \(UTC\): ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)\n")
_SESSION_FIELDS = {"claude-code-local": "session_id", "codex-local": "thread_id"}
CODEX = "codex-local"


@dataclass(frozen=True, repr=False)
class InputPlan:
    input: NativeCLIInput
    mode: str
    after_turn: int
    session_id: str | None


def _input_text(current: dict, prior: list[dict], after_turn: int) -> tuple[str, str]:
    suffix = [entry for entry in prior if entry["turn"] > after_turn]
    if not suffix:
        return current["text"], ""
    return (json.dumps({"version": 1, "history": suffix, "current_user": current},
                       ensure_ascii=False, separators=(",", ":"), allow_nan=False),
            HISTORY_INSTRUCTION)


def wire_digest(stdin: str) -> str:
    return hashlib.sha256(stdin.encode("utf-8")).hexdigest()


def prepared_input(records: list[dict], plan: InputPlan, stdin: str, clock: str) -> dict:
    """A durable launch binds the exact source prefix and exact proposed stdin."""
    expected = {"type": "user", "uuid": plan.input.message_id, "session_id": plan.session_id or "",
                "parent_tool_use_id": None, "message": {"role": "user", "content": plan.input.text}}
    try:
        if type(stdin) is not str or not stdin.endswith("\n") or stdin.count("\n") != 1:
            raise NativeHistoryUnavailable()
        if history_digest(json.loads(stdin)) != history_digest(expected):
            raise NativeHistoryUnavailable()
    except (TypeError, ValueError) as error:
        raise NativeHistoryUnavailable() from error
    current = records[-1]
    prior = public_history(records[:-1])
    return {
        "version": 1, "mode": plan.mode, "after_turn": plan.after_turn,
        "message_id": plan.input.message_id, "resume_session": plan.session_id,
        "through_seq": current["seq"], "source_digest": history_digest(records),
        "public_digest": history_digest(prior), "wire_digest": wire_digest(stdin),
        "text_digest": history_digest(plan.input.text),
        "clock": clock,
        "policy_digest": history_digest([clock, plan.input.history_instruction]),
    }


def _clock_valid(clock: str) -> bool:
    matched = _CLOCK.fullmatch(clock) if type(clock) is str else None
    if matched is None:
        return False
    try:
        datetime.fromisoformat(matched[1])
    except ValueError:
        return False
    return True


def _session_valid(session) -> bool:
    return (type(session) is str and bool(session) and not session.startswith("-")
            and not any(char.isspace() for char in session))


def prepared_codex_input(records: list[dict], plan: InputPlan, stdin: str, clock: str) -> dict:
    """Bind the exact app-owned stdin and clock before spawning Codex."""
    current = records[-1]
    prior = public_history(records[:-1])
    suffix = plan.after_turn
    if (current["type"] != "user" or type(suffix) is not int or not 0 <= suffix < current["turn"]
            or not _clock_valid(clock) or type(stdin) is not str or stdin != plan.input.text):
        raise NativeHistoryUnavailable()
    text, instruction = _input_text({"turn": current["turn"], **public_entry(current)}, prior, suffix)
    if (stdin != text or plan.input.history_instruction != instruction
            or (plan.session_id is not None and not _session_valid(plan.session_id))):
        raise NativeHistoryUnavailable()
    if plan.session_id is None:
        mode = "bootstrap" if instruction else "fresh"
        valid = suffix == 0
    else:
        mode = "handoff" if instruction else "resume"
        valid = bool(instruction) or suffix == current["turn"] - 1
    if not valid or plan.mode != mode:
        raise NativeHistoryUnavailable()
    return {"version": 1, "mode": mode, "after_turn": suffix, "resume_thread": plan.session_id,
            "through_seq": current["seq"], "source_digest": history_digest(records),
            "public_digest": history_digest(prior), "wire_digest": wire_digest(stdin),
            "clock": clock, "policy_digest": history_digest([clock, instruction])}


def codex_input_transport(prepared: dict, launch_id: str, thread_id: str) -> dict | None:
    """Describe app transport completion, independent of a vendor receipt."""
    if (not _session_valid(thread_id)
            or (prepared["resume_thread"] is not None and thread_id != prepared["resume_thread"])):
        return None
    return {"version": 1, "launch_id": launch_id, "thread_id": thread_id, "wire_digest": prepared["wire_digest"]}


def observation_fields(item: NativeObservation | NativeObservationGap) -> dict:
    """Validate the identifiers and model-visible fields of a top-level frame."""
    identifiers = (item.session_id, item.message_id)
    if ((None in identifiers) != isinstance(item, NativeObservationGap)
            or any(value is not None and (type(value) is not str or not value) for value in identifiers)
            or item.kind not in ("assistant", "tool_results") or type(item.blocks) is not tuple):
        raise ValueError("invalid CLI observation envelope")
    blocks = []
    for block in item.blocks:
        if not isinstance(block, dict):
            raise ValueError("invalid CLI observation block")
        kind = block.get("type")
        if item.kind == "assistant" and kind == "text":
            valid = set(block) == {"type", "text"} and type(block["text"]) is str
        elif item.kind == "assistant" and kind == "tool_use":
            valid = (set(block) == {"type", "id", "name", "input"}
                     and type(block["id"]) is str and bool(block["id"])
                     and type(block["name"]) is str and bool(block["name"])
                     and isinstance(block["input"], dict))
        elif item.kind == "assistant" and kind in ("thinking", "redacted_thinking", "unsupported"):
            valid = set(block) == {"type"}
        elif item.kind == "tool_results" and kind == "tool_result":
            valid = (set(block) == {"type", "tool_use_id", "content", "is_error"}
                     and type(block["tool_use_id"]) is str and bool(block["tool_use_id"])
                     and isinstance(block["content"], (str, list)) and type(block["is_error"]) is bool)
        elif item.kind == "tool_results" and kind == "unsupported":
            valid = set(block) == {"type"}
        else:
            valid = False
        if not valid:
            raise ValueError("invalid CLI observation fields")
        blocks.append(block)
    return {"session_id": item.session_id, "message_id": item.message_id, "kind": item.kind,
            "blocks": blocks}


def _result_matches(block: dict, result: object) -> bool:
    content = block["content"]
    if (isinstance(content, list) and len(content) == 1 and isinstance(content[0], dict)
            and set(content[0]) == {"type", "text"} and content[0]["type"] == "text"):
        content = content[0]["text"]
    if not isinstance(content, str):
        return False
    if isinstance(result, str):
        return not block["is_error"] and content == result
    try:
        return (isinstance(result, dict) and block["is_error"] == (result.get("status") != "ok")
                and history_digest(json.loads(content)) == history_digest(result))
    except (TypeError, ValueError):
        return False


def reconcile_observations(saved: list[dict], launch: dict, end: dict | None,
                           observed: list[dict]) -> tuple[list[dict], bool, bool]:
    """Keep CLI-only attempts as observations; correlate actual app effects by exact ID."""
    frames = [r for r in saved if r["type"] == "native_cli_observation"]
    if not frames:
        return observed, False, False
    app_calls = {row["call_id"]: row for row in observed if row["type"] == "tool_call"}
    app_results = {row["call_id"]: row for row in observed if row["type"] == "tool_result"}
    origins = {
        (row["type"], row["call_id"]): invocation_identity_origin(row["invocation"])
        for row in saved if row["type"] in ("tool_call", "tool_result") and row.get("invocation") is not None
    }
    calls, results, messages = set(), set(), set()
    verified_calls, verified_results = set(), set()
    canonical, extras = [], []
    opaque, consistent, assistant_seen = False, True, False
    for frame in frames:
        if (frame["launch_id"] != launch["launch_id"] or frame["seq"] <= launch["seq"]
                or (end and frame["seq"] >= end["seq"]) or frame["message_id"] in messages):
            raise ValueError("CLI observation outside its source boundary")
        observation_fields(NativeObservation(frame["session_id"], frame["message_id"],
                                             frame["kind"], tuple(frame["blocks"])))
        messages.add(frame["message_id"])
        assistant_seen |= frame["kind"] == "assistant"
        for block in frame["blocks"]:
            kind = block["type"]
            if kind == "text":
                canonical.append({"type": "assistant", "text": block["text"] + "\n\n"})
            elif kind == "tool_use":
                call_id = block["id"]
                actual = app_calls.get(call_id)
                consistent &= call_id not in calls
                calls.add(call_id)
                if (actual and origins.get(("tool_call", call_id), "native") == "native"
                        and block["name"] == "mcp__pa__" + actual["name"]
                        and history_digest(block["input"]) == history_digest(actual["arguments"])):
                    canonical.append(actual)
                    verified_calls.add(call_id)
                else:
                    entry = {"type": "native_tool_attempt", "call_id": call_id, "name": block["name"],
                             "arguments": block["input"]}
                    canonical.append(entry)
                    extras.append((frame["seq"], entry))
                    consistent &= actual is None
            elif kind == "tool_result":
                call_id = block["tool_use_id"]
                actual = app_results.get(call_id)
                consistent &= call_id in calls and call_id not in results
                results.add(call_id)
                if (actual and call_id in verified_calls and origins.get(("tool_result", call_id), "native") == "native"
                        and _result_matches(block, actual["result"])):
                    canonical.append(actual)
                    verified_results.add(call_id)
                else:
                    entry = {"type": "native_tool_result", "call_id": call_id, "content": block["content"],
                             "is_error": block["is_error"]}
                    canonical.append(entry)
                    extras.append((frame["seq"], entry))
                    consistent &= actual is None and block["is_error"]
            else:
                opaque |= kind in ("thinking", "redacted_thinking")
                consistent &= kind != "unsupported"
    reported = "".join(row["text"] for row in canonical if row["type"] == "assistant")
    published = "".join(row["text"] for row in observed if row["type"] == "assistant")
    complete = (end is not None and end["status"] == "completed" and assistant_seen and consistent
                and calls == results and verified_calls == app_calls.keys()
                and verified_results == app_results.keys() and reported == published)
    if complete and not any(row["type"] == "native_cli_observation_gap" for row in saved):
        return canonical, True, opaque
    # Preserve observed partial text, real app facts, and additional native
    # observations even when the complete vendor exchange cannot be proved.
    ordered = [(row["seq"], public_entry(row) if row["type"] != "native_cli_text"
                else {"type": "assistant", "text": row["text"]})
               for row in saved if row["type"] in ("tool_call", "tool_result", "native_cli_text")]
    return [entry for _, entry in sorted([*ordered, *extras], key=lambda item: item[0])], False, opaque


def _accepted_input(records: list[dict], saved: list[dict], turn: int, before: int):
    launches = [row for row in saved if row["type"] == "launch" and "native_input" in row]
    receipts = [row for row in saved if row["type"] == "native_cli_input_accepted"]
    if len(launches) != 1 or len(receipts) != 1:
        return None
    launch, receipt = launches[0], receipts[0]
    prepared = launch["native_input"]
    if (launch.get("native_cli") is not True or not launch["seq"] < receipt["seq"] < before
            or receipt["launch_id"] != launch["launch_id"]
            or receipt["scope"] != launch["invocation_scope"]
            or receipt["message_id"] != prepared["message_id"]
            or receipt["wire_digest"] != prepared["wire_digest"]
            or (prepared["resume_session"] is not None and receipt["session_id"] != prepared["resume_session"])):
        return None
    prefix = [row for row in records if row["seq"] <= prepared["through_seq"]]
    if (not prefix or prefix[-1]["seq"] + 1 != launch["seq"] or prefix[-1]["type"] != "user"
            or prefix[-1]["turn"] != turn or history_digest(prefix) != prepared["source_digest"]):
        return None
    prior = public_history(prefix[:-1])
    current = {"turn": turn, **public_entry(prefix[-1])}
    text, instruction = _input_text(current, prior, prepared["after_turn"])
    if (prepared["public_digest"] != history_digest(prior)
            or prepared["text_digest"] != history_digest(text)
            or prepared["policy_digest"] != history_digest([prepared["clock"], instruction])):
        return None
    return launch, receipt


def terminal_evidence(records: list[dict], turn: int, end: dict) -> dict | None:
    """Separate terminal CLI ledger coverage from input and provider evidence."""
    saved = [row for row in records if row["turn"] == turn]
    if end["status"] != "completed" or not saved or saved[-1]["type"] != "admission_seal":
        return None
    accepted = _accepted_input(records, saved, turn, saved[-1]["seq"])
    if accepted is None:
        return None
    launch, receipt = accepted
    if any(row["session_id"] != receipt["session_id"] for row in saved
           if row["type"] == "native_cli_observation"):
        return None
    exchange, complete, opaque = _ordinary_cli_exchange(saved, launch, end, include_proof=True)
    if not complete:
        return None
    return {"version": 1, "session_id": receipt["session_id"], "opaque": opaque,
            "through_seq": saved[-1]["seq"], "source_digest": history_digest(saved),
            "public_digest": history_digest(exchange)}


def validated_terminal(records: list[dict], end: dict) -> dict | None:
    """Read complete CLI history only from the exact finalized source ledger."""
    proof = end.get("native_cli_history")
    if not isinstance(proof, dict) or admission_seal_for(records, end["turn"], ordinary_cli=True) is None:
        return None
    try:
        if any(row["type"] == "native_cli_observation_gap" and row["turn"] == end["turn"]
               and row["seq"] >= end["seq"] for row in records):
            return None
        prefix = [row for row in records if row["seq"] < end["seq"]]
        expected = terminal_evidence(prefix, end["turn"], end)
        return proof if expected is not None and history_digest(expected) == history_digest(proof) else None
    except (IndexError, KeyError, TypeError, ValueError):
        return None


def _codex_completed_source(records: list[dict], launch: dict, end: dict) -> tuple[dict, str] | None:
    """Validate one finalized Codex app-public turn and its completed input transport."""
    try:
        turn = end["turn"]
        saved = [row for row in records if row["turn"] == turn]
        if (launch.get("runtime") != CODEX or launch.get("native_cli") is not True
                or end["status"] != "completed" or end.get("next_actor") != "user"
                or "history" in end or "error_code" in end
                or [row for row in saved if row["type"] in ("user", "launch", "end")] != [saved[0], launch, end]
                or saved[0]["type"] != "user" or saved[-1] != end or saved[0].get("runtime", CODEX) != CODEX
                or any(row["type"] not in {"user", "launch", "native_cli_text", "tool_call", "tool_result",
                                           "child", "usage", "admission_seal", "end"} for row in saved)
                or any(row["type"] == "tool_result" and row["outcome"] == "uncertain" for row in saved)
                or admission_seal_for(records, turn, ordinary_cli=True) is None):
            return None
        prepared = launch["codex_input"]
        transport = end["codex_input_transport"]
        if (not isinstance(prepared, dict) or not isinstance(transport, dict)
                or type(prepared.get("version")) is not int or type(transport.get("version")) is not int):
            return None
        prefix = [row for row in records if row["seq"] < launch["seq"]]
        if prefix[-1] != saved[0] or saved[0]["seq"] + 1 != launch["seq"]:
            return None
        text, instruction = _input_text({"turn": turn, **public_entry(saved[0])}, public_history(prefix[:-1]),
                                        prepared["after_turn"])
        plan = InputPlan(NativeCLIInput("", text, instruction), prepared["mode"],
                         prepared["after_turn"], prepared["resume_thread"])
        if (history_digest(prepared) != history_digest(prepared_codex_input(prefix, plan, text, prepared["clock"]))
                or history_digest(transport) != history_digest(codex_input_transport(
                    prepared, launch["launch_id"], transport["thread_id"]))):
            return None
        evidence = history_evidence(records, turn=turn, source_id=launch["launch_id"], complete=False,
                                    segment_sequences=())
        if history_digest(end["history_evidence"]) != history_digest(evidence):
            return None
        return transport, history_digest(saved[:-1])
    except (IndexError, KeyError, TypeError, ValueError, NativeHistoryUnavailable):
        return None


def snapshot_public_source(records: list[dict], launch: dict, end: dict,
                           public_digest: str) -> tuple[dict, dict] | None:
    """Bind a verified ordinary CLI public turn and its existing app clock."""
    turn = end["turn"]
    if (launch.get("native_cli") is not True
            or any(row["turn"] == turn and (row["type"] == "stop" or row["seq"] > end["seq"])
                   for row in records)):
        return None
    if launch.get("runtime") == CODEX:
        completed = _codex_completed_source(records, launch, end)
        if completed is None or public_digest != end["history_evidence"]["public_digest"]:
            return None
        _, source_digest = completed
        clock = launch["codex_input"]["clock"]
    elif launch.get("runtime") == "claude-code-local":
        terminal = validated_terminal(records, end)
        if terminal is None:
            return None
        source_digest = terminal["source_digest"]
        clock = launch["native_input"]["clock"]
        if not _clock_valid(clock):
            return None
    else:
        return None
    fact = {
        "version": 1, "turn": turn, "runtime": launch["runtime"],
        "launch_ref": {"seq": launch["seq"], "digest": history_digest(launch)},
        "end_ref": {"seq": end["seq"], "digest": history_digest(end)},
        "terminal_source_digest": source_digest, "public_digest": public_digest,
        "clock_digest": history_digest(clock),
    }
    return fact, {"turn": turn, "text": clock}


def _no_entry(records: list[dict], end: dict) -> bool:
    saved = [row for row in records if row["turn"] == end["turn"]]
    evidence = end.get("history_evidence")
    if not isinstance(evidence, dict) or end.get("recovered") is True:
        return False
    source_id = evidence.get("source_id")
    if not isinstance(source_id, str):
        return False
    native = (end.get("pre_launch") is True and source_id.startswith("native-preflight:")
              and [r["type"] for r in saved] in (["user", "end"], ["user", "stop", "end"]))
    api = (source_id.startswith("api-preflight:") and end.get("error_code") == "api_key_required"
           and [r["type"] for r in saved] == ["user", "launch", "end"]
           and saved[1].get("runtime") in ("openai-api", "anthropic-api"))
    return (native or api) and evidence == history_evidence(
        records, turn=end["turn"], source_id=source_id, complete=True, segment_sequences=())


def _settled_turns(records: list[dict]) -> dict[int, list[dict]]:
    current = records[-1]
    grouped = {}
    if (current["type"] != "user"
            or any(type(r["seq"]) is not int or type(r["turn"]) is not int for r in records)
            or [r["seq"] for r in records] != list(range(1, len(records) + 1))
            or any(r["turn"] >= current["turn"] for r in records[:-1])):
        raise NativeHistoryUnavailable()
    for row in records[:-1]:
        grouped.setdefault(row["turn"], []).append(row)
    if (list(grouped) != sorted(grouped)
            or any([row["type"] for row in saved if row["type"] in ("user", "end")] != ["user", "end"]
                   or saved[0]["type"] != "user" for saved in grouped.values())):
        raise NativeHistoryUnavailable()
    return grouped


def _check_app_outcomes(saved: list[dict], launch: dict, end: dict, session: str) -> None:
    """Keep a late or unresolved app effect visible; never assume it reached the vendor."""
    from ..domain_api import errors, generate

    results = {row["call_id"]: row for row in saved if row["type"] == "tool_result"}
    stopped_at = next((row["seq"] for row in saved if row["type"] == "stop"), None)
    completed = end["status"] == "completed"
    for call in (row for row in saved if row["type"] == "tool_call"):
        result = results.get(call["call_id"])
        if result is None:
            raise NativeHistoryUnavailable()
        begin, terminal = call.get("invocation"), result.get("invocation")
        origin = "native" if begin is None else invocation_identity_origin(begin)
        result_origin = "native" if terminal is None else invocation_identity_origin(terminal)
        if origin is None or result_origin != origin:
            raise NativeHistoryUnavailable()
        late = stopped_at is not None and result["seq"] > stopped_at
        unresolved = result["outcome"] == "uncertain"
        interrupted_write = not completed and call["name"].endswith(generate.WRITE_SUFFIX)
        if not (late or unresolved or interrupted_write) or result["result"] == errors.not_started_summary():
            continue
        observed = origin == "native" and any(
            block.get("type") == "tool_result" and block.get("tool_use_id") == call["call_id"]
            and _result_matches(block, result["result"])
            for row in saved if row["type"] == "native_cli_observation" and row["seq"] > result["seq"]
            and row["launch_id"] == launch.get("launch_id") and row["session_id"] == session
            for block in row["blocks"]
        )
        if not observed:
            raise NativeHistoryUnavailable()


def resume_session(records: list[dict], native: dict, runtime: str, original_runtime: str,
                   *, input_accepted_through_turn: int | None = None) -> str:
    """Select the app's saved native ID without reconstructing the vendor's history."""
    key = _SESSION_FIELDS[runtime]
    session = native.get(key)
    if set(native) != {key} or not _session_valid(session):
        raise NativeHistoryUnavailable()
    grouped = _settled_turns(records)
    foreign, native_turns = set(), {}
    for number, saved in grouped.items():
        owner = saved[0].get("runtime", original_runtime)
        launches = [row for row in saved if row["type"] == "launch"]
        if len(launches) > 1 or (launches and launches[0].get("runtime", owner) != owner):
            raise NativeHistoryUnavailable()
        if owner != runtime:
            foreign.add(number)
        elif launches:
            end = next(row for row in saved if row["type"] == "end")
            native_turns[number] = (launches[0], end, saved)
        elif any(row["type"] in ("tool_call", "tool_result") for row in saved):
            raise NativeHistoryUnavailable()
    # A durable receipt is written on first echo, before another frame can
    # contradict it. The backend's settled acceptance boundary excludes those
    # contradictions independently of whether the turn completed.
    if foreign:
        if (type(input_accepted_through_turn) is not int
                or not 0 < input_accepted_through_turn < records[-1]["turn"]):
            raise NativeHistoryUnavailable()
        for number, (launch, end, saved) in native_turns.items():
            if (runtime != "claude-code-local" or "native_input" not in launch
                    or number > input_accepted_through_turn):
                continue
            prepared = launch["native_input"]
            after = prepared["after_turn"]
            if type(after) is not int or prepared["mode"] not in ("bootstrap", "resume"):
                continue
            covered = {turn for turn in foreign if after < turn < number}
            if covered:
                accepted = _accepted_input(records, saved, number, end["seq"])
                if accepted and accepted[1]["session_id"] == session:
                    foreign.difference_update(covered)
        if foreign:
            raise NativeHistoryUnavailable()
    for launch, end, saved in native_turns.values():
        _check_app_outcomes(saved, launch, end, session)
    return session


def plan_input(records: list[dict], native: dict, *, api_covered=(),
               original_runtime="claude-code-local", input_accepted_through_turn: int | None = None) -> InputPlan:
    """Send a new question to the saved CLI, or bootstrap with verified public history."""
    current = records[-1]
    if native:
        session = resume_session(records, native, "claude-code-local", original_runtime,
                                 input_accepted_through_turn=input_accepted_through_turn)
        return InputPlan(NativeCLIInput(str(uuid.uuid4()), current["text"]), "resume",
                         current["turn"] - 1, session)
    earlier = records[:-1]
    ends = [row for saved in _settled_turns(records).values() for row in saved if row["type"] == "end"]
    verified = {end["turn"]: validated_terminal(earlier, end) for end in ends}
    for end in ends:
        number = end["turn"]
        proof = verified[number]
        if not ((proof and not proof["opaque"]) or number in api_covered or _no_entry(earlier, end)):
            raise NativeHistoryUnavailable()
    prior = public_history(earlier)
    text, instruction = _input_text({"turn": current["turn"], **public_entry(current)}, prior, 0)
    return InputPlan(NativeCLIInput(str(uuid.uuid4()), text, instruction), "bootstrap" if prior else "fresh", 0, None)


def plan_codex_input(records: list[dict], native: dict, *, api_covered=(), original_runtime=CODEX) -> InputPlan:
    """Continue the saved thread, supplying only a verified foreign suffix if needed."""
    current = records[-1]
    earlier = records[:-1]
    session = native.get("thread_id")
    if native and (set(native) != {"thread_id"} or not _session_valid(session)):
        raise NativeHistoryUnavailable()
    grouped = _settled_turns(records)
    pending_foreign = False
    last_native = 0
    for number, saved in grouped.items():
        owner = saved[0].get("runtime", original_runtime)
        launches = [row for row in saved if row["type"] == "launch"]
        if len(launches) > 1 or (launches and launches[0].get("runtime", owner) != owner):
            raise NativeHistoryUnavailable()
        if owner != CODEX:
            pending_foreign = True
            continue
        if not launches:
            if any(row["type"] in ("tool_call", "tool_result") for row in saved):
                raise NativeHistoryUnavailable()
            continue
        if not session:
            raise NativeHistoryUnavailable()
        launch = launches[0]
        end = next(row for row in saved if row["type"] == "end")
        _check_app_outcomes(saved, launch, end, session)
        if pending_foreign:
            completed = _codex_completed_source(earlier, launch, end)
            if (completed is None or completed[0]["thread_id"] != session
                    or launch["codex_input"]["after_turn"] != last_native
                    or launch["codex_input"]["mode"] not in ("bootstrap", "handoff")):
                raise NativeHistoryUnavailable()
            pending_foreign = False
        last_native = number

    if session:
        after_turn = last_native if pending_foreign else current["turn"] - 1
        mode = "handoff" if pending_foreign else "resume"
    else:
        after_turn = 0
        mode = "bootstrap" if earlier else "fresh"
    for number, saved in grouped.items():
        if number <= after_turn:
            continue
        if any(row["type"] == "tool_result" and row["outcome"] == "uncertain" for row in saved):
            raise NativeHistoryUnavailable()
        end = next(row for row in saved if row["type"] == "end")
        proof = validated_terminal(earlier, end)
        if not ((proof and not proof["opaque"]) or number in api_covered or _no_entry(earlier, end)):
            raise NativeHistoryUnavailable()
    text, instruction = _input_text({"turn": current["turn"], **public_entry(current)}, public_history(earlier), after_turn)
    return InputPlan(NativeCLIInput("", text, instruction), mode, after_turn, session)
