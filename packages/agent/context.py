"""Complete, inert public history for API requests and native handoffs.

Only known public envelopes are projected. Runtime launch data, private event
channels and provider continuation are never model input. Task payloads are
already public at the domain boundary and stay byte-for-byte equivalent as JSON:
do not recursively scrub keys or text that happen to resemble machine metadata.

Managed assistant segments are staged in memory and committed as end.history
after success. Ordinary CLI text observations and tool facts are durable in
app-observed order. Calls/results persist before settlement so a crash cannot
erase an uncertain action.
"""
import copy
from collections.abc import Callable, Iterable


class ContextLimitExceeded(Exception):
    code = "context_limit_exceeded"

    def __init__(self):
        super().__init__("Complete conversation exceeds the selected model context limit.")


_FIELDS = {
    "user": ("text",),
    "assistant": ("text",),
    "assistant_observation": ("kind", "text", "status"),
    "tool_call": ("call_id", "name", "arguments"),
    "tool_result": ("call_id", "result", "outcome"),
    "native_tool_attempt": ("call_id", "name", "arguments"),
    "native_tool_result": ("call_id", "content", "is_error"),
    "turn_end": ("status",),
}


def invocation_identity_origin(invocation: dict) -> str | None:
    """Recognize the private invocation origin, with native for older facts."""
    if not isinstance(invocation, dict):
        return None
    origin = invocation.get("identity_origin", "native")
    return origin if type(origin) is str and origin in ("native", "app_mcp") else None


def public_entry(entry: dict) -> dict:
    """Copy an explicit public envelope; private sibling fields never cross.

    Callers supply the public result, not a whole dispatcher/transport envelope.
    Unsupported kinds fail explicitly, rather than silently losing task content.
    """
    kind = entry["type"]
    if kind not in _FIELDS:
        raise ValueError("unsupported public history entry")
    if kind == "assistant_observation" and (
            set(entry) - {"turn"} != {"type", "kind", "text", "status"}
            or entry.get("kind") != "reasoning_summary" or entry.get("status") != "interrupted"
            or not isinstance(entry.get("text"), str)):
        raise ValueError("unsupported assistant observation")
    result = {"type": kind, **{key: copy.deepcopy(entry[key]) for key in _FIELDS[kind]}}
    if kind == "turn_end" and entry.get("error_code") is not None:
        result["error_code"] = entry["error_code"]
    return result


def _record_history(records: list[dict], *, after_turn: int = 0) -> list[dict]:
    """Full ordered public content, including failed turns and uncertain tools.

    Dismissal is a display preference, never a context deletion. Old user/launch/
    end records need no rewrite and use the saved successful reply. No executor,
    skill file reader or provider client is called while constructing history.
    """
    grouped: dict[int, list[dict]] = {}
    for record in records:
        if record["turn"] > after_turn:
            grouped.setdefault(record["turn"], []).append(record)
    history = []
    for turn, saved in grouped.items():
        end = next((r for r in reversed(saved) if r["type"] == "end"), None)
        users = [public_entry(r) for r in saved if r["type"] == "user"]
        launches = [r for r in saved if r["type"] == "launch"]
        if (any(r.get("native_cli") is True for r in launches)
                or any(r["type"] == "native_cli_text" for r in saved)):
            if len(launches) != 1 or launches[0].get("native_cli") is not True:
                raise ValueError("ordinary CLI observations require one launch")
            exchange = _ordinary_cli_exchange(saved, launches[0], end)
        elif end and end["status"] == "completed" and "history" in end:
            if any(r.get("type") == "assistant_observation" for r in end["history"]):
                raise ValueError("assistant observation requires a validated partial import")
            exchange = [public_entry(r) for r in end["history"]]
        else:
            exchange = [public_entry(r) for r in saved if r["type"] in ("tool_call", "tool_result")]
            if end and end["status"] == "completed":
                exchange.append({"type": "assistant", "text": end["reply"]})
        if end:
            # An interrupted call may already have performed an external write.
            # Represent missing outcomes explicitly, never as a failed operation.
            answered = {r["call_id"] for r in exchange if r["type"] == "tool_result"}
            for call in list(exchange):
                if call["type"] == "tool_call" and call["call_id"] not in answered:
                    exchange.append({"type": "tool_result", "call_id": call["call_id"],
                                     "result": None, "outcome": "uncertain"})
            exchange.append(public_entry({"type": "turn_end", **{
                key: end[key] for key in ("status", "error_code") if key in end}}))
        history.extend({"turn": turn, **entry} for entry in [*users, *exchange])
    return history


def _ordinary_cli_exchange(saved: list[dict], launch: dict, end: dict | None, *, include_proof=False):
    """Project observed host text and app effects in their durable order."""
    exchange = []
    for row in saved:
        if row["type"] in ("tool_call", "tool_result"):
            exchange.append(public_entry(row))
        elif row["type"] == "native_cli_text":
            if (row.get("launch_id") != launch["launch_id"] or type(row.get("text")) is not str
                    or row["seq"] <= launch["seq"] or (end and row["seq"] >= end["seq"])):
                raise ValueError("ordinary CLI text outside its launch")
            if exchange and exchange[-1]["type"] == "assistant":
                exchange[-1]["text"] += row["text"]
            else:
                exchange.append({"type": "assistant", "text": row["text"]})
    if end and end["status"] == "completed":
        if "".join(row["text"] for row in exchange if row["type"] == "assistant") != end["reply"]:
            raise ValueError("ordinary CLI reply and saved observations disagree")
    from .cli_history import reconcile_observations

    projected = reconcile_observations(saved, launch, end, exchange)
    return projected if include_proof else projected[0]


def public_history(records: list[dict], *, after_turn: int = 0) -> list[dict]:
    """Project validated append-only imports once, preserving original records."""
    imports = {}
    for position, record in enumerate(records):
        if record["type"] != "history_import":
            continue
        fields = history_import_fields(records[:position], **{
            key: record[key] for key in ("target_turn", "source_id", "entries",
                                         "capture_sequences", "through_seq", "refines")})
        if any(record.get(key) != value for key, value in fields.items()):
            raise ValueError("public import source evidence changed")
        turn = record["target_turn"]
        if turn in imports:
            raise ValueError("ambiguous public imports")
        if any(r["turn"] == turn and (r["type"] in
               ("user", "launch", "tool_call", "tool_result", "native_tool_start", "native_text_witness",
                "native_cli_text", "native_cli_observation", "native_cli_observation_gap",
                "native_cli_input_accepted", "admission_seal", "end")
               or r["type"] == "stop" and "partial_observation" in fields)
               for r in records[position + 1:]):
            raise ValueError("public facts changed after import")
        imports[turn] = fields["entries"]
    grouped = {}
    for entry in _record_history(records, after_turn=after_turn):
        grouped.setdefault(entry["turn"], []).append(entry)
    return [entry for turn in sorted(grouped)
            for entry in ([{"turn": turn, **item} for item in imports[turn]]
                          if turn in imports else grouped[turn])]


def _capture_from_record(record: dict):
    """Read a capture and bind explicit persisted variant tags to its segment."""
    from .runtimes.base import NativeCapture
    capture = NativeCapture.from_dict(record.get("capture"))
    segment = record["segment"]
    outer_pair = segment.get("provider"), segment.get("wire_format")
    if capture.declared_pair is not None:
        if capture.declared_pair != outer_pair:
            raise ValueError("native capture and segment provider pair differ")
    elif outer_pair == ("openai", "openai-native-v1"):
        raise ValueError("OpenAI native history requires a tagged capture")
    return capture


def _captured_result(entry: dict, captures: list[dict]) -> bool:
    """Check terminal tool fields only; literal content is never classified."""
    import json
    value = entry["result"] if entry["outcome"] == "completed" else {
        "result": entry["result"], "outcome": entry["outcome"]}
    text = value if isinstance(value, str) else json.dumps(
        value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    for record in captures:
        capture = _capture_from_record(record)
        provider = record["segment"]["provider"]
        for message in capture.items:
            if not isinstance(message, dict):
                continue
            if (provider == "openai" and message.get("type") == "function_call_output"
                    and message.get("call_id") == entry["call_id"] and message.get("output") == text):
                return True
            if provider == "anthropic" and message.get("role") == "user" and isinstance(message.get("content"), list):
                for block in message["content"]:
                    if (isinstance(block, dict) and block.get("type") == "tool_result"
                            and block.get("tool_use_id") == entry["call_id"] and block.get("content") == text
                            and block.get("is_error", False) == (entry["outcome"] != "completed")):
                        return True
    return False


def admission_seal_for(records: list[dict], turn: int, *, ordinary_cli: bool = False) -> dict | None:
    """Return a validated private seal for a finalized turn, never infer absence.

    Settlement callers must supply the exact provisional end with its assigned
    sequence and an evidence manifest committing to this seal (it may still be
    incomplete). Recovery ends cannot certify admission. Import callers supply
    persisted records; Store also binds the destination conversation under lock.
    Ordinary CLI seals attest app tool closure only. Provider imports cannot
    use them to infer anything about a vendor-side tool request or result.
    """
    from ..domain_api.invocation_channel import ChannelError, binding_for, checked_scope, execution_id
    try:
        if type(turn) is not int or turn < 1:
            return None
        sequences = [record["seq"] for record in records]
        if any(type(seq) is not int or seq < 1 for seq in sequences) or sequences != sorted(set(sequences)):
            return None
        saved = [record for record in records if record["turn"] == turn]
        if any(type(record["turn"]) is not int for record in saved):
            return None
        launches = [record for record in saved if record["type"] == "launch"]
        seals = [record for record in saved if record["type"] == "admission_seal"]
        ends = [record for record in saved if record["type"] == "end"]
        if len(launches) != 1 or len(seals) != 1 or len(ends) != 1:
            return None
        launch, record, end = launches[0], seals[0], ends[0]
        pair = launch.get("native_pair")
        if ordinary_cli:
            if launch.get("native_cli") is not True or "native_pair" in launch:
                return None
        elif (pair not in ({"provider": "anthropic", "wire_format": "anthropic-native-v1"},
                          {"provider": "openai", "wire_format": "openai-native-v1"})
              or "native_cli" in launch):
            return None
        scope = checked_scope(launch.get("invocation_scope"))
        if scope["turn"] != turn or scope["launch_id"] != launch.get("launch_id"):
            return None
        seal = record["seal"]
        if (not isinstance(seal, dict)
                or set(seal) != {"version", "scope", "drained", "admitted", "through_seq"}
                or type(seal["version"]) is not int or seal["version"] != 1
                or seal["drained"] is not True or checked_scope(seal["scope"]) != scope
                or record.get("launch_id") != scope["launch_id"]
                or type(seal["through_seq"]) is not int
                or not isinstance(seal["admitted"], list)
                or any(not isinstance(value, str) or not value for value in seal["admitted"])
                or seal["admitted"] != sorted(set(seal["admitted"]))):
            return None
        index = records.index(record)
        if (index < 1 or index + 1 >= len(records) or records[index + 1] != end
                or seal["through_seq"] != records[index - 1]["seq"]
                or record["seq"] != seal["through_seq"] + 1 or end["seq"] != record["seq"] + 1
                or launch["seq"] >= record["seq"]
                or end.get("status") not in ("completed", "failed", "cancelled", "interrupted")):
            return None
        evidence = end.get("history_evidence")
        if (end.get("recovered") is True or not isinstance(evidence, dict)
                or not isinstance(evidence.get("source_records"), list)
                or not any(_snapshot_bytes(ref) == _snapshot_bytes(_source_ref(record))
                           for ref in evidence["source_records"])):
            return None
        captured = {}
        for source in _turn_sources(records, turn):
            if source["type"] != "private_segment":
                continue
            if ordinary_cli:
                return None
            segment = private_segment(**source["segment"])
            if not segment["complete"]:
                continue
            capture = _capture_from_record(source)
            if (segment["provider"] != pair["provider"] or segment["wire_format"] != pair["wire_format"]
                    or _snapshot_bytes(capture.source_response.get(
                        "output" if capture.declared_pair else "content")) != _snapshot_bytes(segment["response"]["output"])):
                return None
            for call in segment["response"]["public"]:
                if call["type"] != "tool_call":
                    continue
                host_id = call["call_id"]
                if (not isinstance(host_id, str) or not host_id or host_id in captured
                        or not isinstance(call["name"], str) or not call["name"]
                        or not isinstance(call["arguments"], dict)):
                    return None
                captured[host_id] = call
        calls, results = {}, {}
        for fact in saved:
            if fact["type"] not in ("tool_call", "tool_result"):
                continue
            if not launch["seq"] < fact["seq"] < record["seq"]:
                return None
            host_id = fact["call_id"]
            binding = binding_for(scope, host_id)
            identity = execution_id(binding)
            invocation = fact.get("invocation")
            if fact["type"] == "tool_call":
                origin = invocation_identity_origin(invocation)
                if origin is None or (not ordinary_cli and origin != "native"):
                    return None
                if not ordinary_cli and (host_id not in captured or
                                         _snapshot_bytes(public_entry(fact)) != _snapshot_bytes(captured[host_id])):
                    return None
                if (host_id in calls
                        or invocation.get("version") != 1 or type(invocation.get("version")) is not int
                        or invocation.get("phase") != "begin"
                        or _snapshot_bytes(invocation.get("binding")) != _snapshot_bytes(binding)
                        or invocation.get("execution_id") != identity
                        or _snapshot_bytes(invocation.get("name")) != _snapshot_bytes(fact["name"])
                        or _snapshot_bytes(invocation.get("arguments")) != _snapshot_bytes(fact["arguments"])):
                    return None
                calls[host_id] = (identity, invocation)
            else:
                if (host_id not in calls or host_id in results or "result" not in fact
                        or fact.get("outcome") not in ("completed", "failed", "cancelled", "uncertain")):
                    return None
                if invocation is not None:
                    origin = invocation_identity_origin(invocation)
                    if origin is None or origin != invocation_identity_origin(calls[host_id][1]):
                        return None
                    expected = {**calls[host_id][1], "phase": "result",
                                "result": fact["result"], "outcome": fact["outcome"], "identity_origin": origin}
                    if _snapshot_bytes({**invocation, "identity_origin": origin}) != _snapshot_bytes(expected):
                        return None
                elif ordinary_cli:
                    return None
                results[host_id] = fact
        if calls.keys() != results.keys() or sorted(identity for identity, _ in calls.values()) != seal["admitted"]:
            return None
        return copy.deepcopy(seal)
    except (ChannelError, KeyError, TypeError, ValueError, IndexError):
        return None


def _is_partial_observation(record: dict) -> bool:
    capture = record.get("capture")
    source = capture.get("source_response") if isinstance(capture, dict) else None
    return isinstance(source, dict) and source.get("type") in ("native_partial_stream", "codex_partial_stream")


def _is_request_admission(record: dict) -> bool:
    capture = record.get("capture")
    source = capture.get("source_response") if isinstance(capture, dict) else None
    return isinstance(source, dict) and source.get("type") in ("native_request_admission", "codex_request_admission")


def _request_admission_for(records: list[dict], turn: int):
    """Bind an earlier engine receipt; the candidate supplies no authority."""
    import json
    from .native_partial import validate_request_admission
    sources = _turn_sources(records, turn)
    receipts = [r for r in sources if r["type"] == "private_segment" and _is_request_admission(r)]
    if not receipts:
        return None
    if len(receipts) != 1:
        raise ValueError("native request admission is ambiguous")
    record = receipts[0]
    source = record["capture"]["source_response"]
    generation = validate_request_admission(source)
    capture = _capture_from_record(record)
    segment = private_segment(**record["segment"])
    launches = [r for r in sources if r["type"] == "launch"]
    users = [r for r in sources if r["type"] == "user"]
    if len(launches) != 1 or len(users) != 1:
        raise ValueError("native request admission lacks launch or user")
    launch, user = launches[0], users[0]
    if (record["turn"] != turn or capture.declared_pair is not None
            or launch.get("runtime") != "claude-code-local"
            or launch.get("native_pair") != {"provider": "anthropic", "wire_format": "anthropic-native-v1"}
            or _snapshot_bytes(generation["scope"]) != _snapshot_bytes(launch.get("invocation_scope"))
            or generation["scope"]["turn"] != turn or generation["scope"]["launch_id"] != launch.get("launch_id")
            or generation["launch"] != _source_ref(launch) or source["user"] != _source_ref(user)
            or segment["provider"] != "anthropic" or segment["runtime"] != "claude-code-local"
            or segment["wire_format"] != "anthropic-native-v1" or segment["complete"] is not False
            or segment["compatible_runtimes"] != ["claude-code-local"] or segment["required_runtimes"] != []
            or segment["response"]["public"] != [] or segment["response"]["output"] != []):
        raise ValueError("native request admission is not source-bound")
    request = generation["request"]
    if (capture.model != request["model"]
            or capture.account_binding != generation["account_binding"]
            or _snapshot_bytes(capture.projected_prefix) != _snapshot_bytes(
                {key: request[key] for key in ("system", "tools", "messages")})
            or _snapshot_bytes(capture.context_updates) != _snapshot_bytes(generation["context_updates"])
            or _snapshot_bytes(capture.context_bindings) != _snapshot_bytes(generation["context_bindings"])):
        raise ValueError("native request admission changed original assembly")
    admission = generation["admission"]
    if not launch["seq"] <= admission["sequence"] == record["seq"] - 1:
        raise ValueError("native request receipt is not the single owned extension")
    prefix = [r for r in records if r["seq"] <= admission["sequence"]]
    if any(r["type"] == "private_segment" and r.get("source_turn", r["turn"]) == turn for r in prefix):
        raise ValueError("native request receipt was not written before the first generation")
    snapshot = build_history_snapshot(
        prefix, provider="anthropic", runtime="claude-code-local", wire_format="anthropic-native-v1",
        through_seq=admission["sequence"], through_turn=turn - 1,
        continuations=admission["snapshot"].get("source_continuations", {}))
    prior = [r for r in snapshot.source_private_segments if r["segment"]["complete"]]
    if (not snapshot.complete or snapshot.digest != admission["digest"]
            or _snapshot_bytes(json.loads(snapshot.payload)) != _snapshot_bytes(admission["snapshot"])
            or generation["prior_captures"] != [_source_ref(r) for r in prior]
            or not snapshot.current_exchange or snapshot.current_exchange[0] != {"turn": turn, **public_entry(user)}
            or segment["response"]["anchor"] != sum(
                e["type"] != "assistant" for e in [*snapshot.public_history, *snapshot.current_exchange])):
        raise ValueError("native request receipt has a foreign or stale snapshot")
    actual_users = {e["turn"]: e["text"] for e in [*snapshot.public_history, *snapshot.current_exchange]
                    if e["type"] == "user"}
    if not any(update["turn"] == turn for update in capture.context_updates):
        raise ValueError("native request receipt lacks original owned context")
    for update, binding in zip(capture.context_updates, capture.context_bindings):
        i, j = binding["user_message_index"], binding["update_message_index"]
        if (update["turn"] not in actual_users or j != i + 1
                or capture.user_text(i) != actual_users[update["turn"]] or capture.update_text(j) != update["text"]):
            raise ValueError("native request receipt has unbound owned context")
    ends = [r for r in sources if r["type"] == "end"]
    if ends and (len(ends) != 1 or not any(
            _snapshot_bytes(ref) == _snapshot_bytes(_segment_ref(record))
            for ref in ends[0].get("history_evidence", {}).get("private_segments", []))):
        raise ValueError("native request receipt changed after settlement")
    return record, generation


def _request_admission_accounted(records: list[dict], turn: int, receipt: dict, generation: dict) -> bool:
    """Only actual response evidence accounts for an engine's request receipt."""
    import uuid
    from .runtimes.native_journal import normalized_response
    from .runtimes.native_protocol import NativeNames, NativeProtocolError
    sources = _turn_sources(records, turn)
    complete = [r for r in sources if r["type"] == "private_segment" and r["segment"]["complete"]]
    if complete:
        first = complete[0]
        segment = private_segment(**first["segment"])
        capture = _capture_from_record(first)
        original = _capture_from_record(receipt)
        ends = [r for r in sources if r["type"] == "end"]
        try:
            public = normalized_response(capture.source_response, NativeNames())
        except NativeProtocolError:
            return False
        return (len(ends) == 1 and receipt["seq"] < first["seq"] < ends[0]["seq"]
                and first["turn"] == turn
                and segment["source_id"] == "native-response-" + uuid.UUID(generation["id"]).hex
                and (segment["provider"], segment["runtime"], segment["wire_format"])
                    == ("anthropic", "claude-code-local", "anthropic-native-v1")
                and capture.declared_pair is None and capture.model == original.model
                and capture.source_response.get("model") == capture.model
                and capture.account_binding == original.account_binding
                and _snapshot_bytes(capture.projected_prefix) == _snapshot_bytes(original.projected_prefix)
                and _snapshot_bytes(capture.context_updates) == _snapshot_bytes(original.context_updates)
                and _snapshot_bytes(capture.context_bindings) == _snapshot_bytes(original.context_bindings)
                and _snapshot_bytes(capture.source_response.get("content")) == _snapshot_bytes(segment["response"]["output"])
                and _snapshot_bytes(public) == _snapshot_bytes(segment["response"]["public"])
                and any(_snapshot_bytes(ref) == _snapshot_bytes(_segment_ref(first))
                    for ref in ends[0].get("history_evidence", {}).get("private_segments", [])))
    partials = [r for r in sources if r["type"] == "private_segment" and _is_partial_observation(r)]
    if len(partials) != 1 or partials[0]["capture"]["source_response"].get("request_admission") != _source_ref(receipt):
        return False
    partial = partials[0]["capture"]["source_response"]["generation"]
    return partial["id"] == generation["id"] and partial["ordinal"] == 1 and _partial_turn(records, turn) is not None


def _partial_turn(records: list[dict], turn: int) -> dict | None:
    """Validate retained partial source, admission and emitted-text evidence."""
    import json
    from .native_partial import validate_observation
    sources = _turn_sources(records, turn)
    if any(_codex_source(r, "codex_partial_stream") for r in sources):
        return _codex_partial_turn(records, turn)
    partials = [record for record in sources if record["type"] == "private_segment" and _is_partial_observation(record)]
    if not partials:
        return None
    if len(partials) != 1:
        raise ValueError("partial history requires one terminal observation")
    record = partials[0]
    source = record["capture"]["source_response"]
    observed = validate_observation(source)
    generation = source["generation"]
    admission_receipt = _request_admission_for(records, turn)
    if admission_receipt is None or source["request_admission"] != _source_ref(admission_receipt[0]):
        raise ValueError("partial observation lacks its earlier request receipt")
    receipt, first = admission_receipt
    if not receipt["seq"] < record["seq"]:
        raise ValueError("partial observation cannot certify its own request")
    if generation["ordinal"] == 1:
        if (generation["admission"]["sequence"] != receipt["seq"]
                or _snapshot_bytes({k: v for k, v in generation.items() if k != "admission"})
                   != _snapshot_bytes({k: v for k, v in first.items() if k != "admission"})):
            raise ValueError("first partial request differs from the engine receipt")
    elif generation["id"] == first["id"]:
        raise ValueError("different native generations reuse one identity")
    if sum(_is_partial_observation(r)
           and r["capture"]["source_response"].get("generation", {}).get("id") == generation["id"]
           for r in records if r["type"] == "private_segment" and _is_partial_observation(r)
           and isinstance(r["capture"]["source_response"].get("generation"), dict)) != 1:
        raise ValueError("partial generation identity is ambiguous")
    capture = _capture_from_record(record)
    segment = private_segment(**record["segment"])
    launches = [r for r in sources if r["type"] == "launch"]
    ends = [r for r in sources if r["type"] == "end"]
    witnesses = [r for r in sources if r["type"] == "native_text_witness"]
    if len(launches) != 1 or len(ends) != 1 or len(witnesses) != 1:
        raise ValueError("partial history requires finalized launch and text evidence")
    launch, end, witness = launches[0], ends[0], witnesses[0]
    stops = [r for r in sources if r["type"] == "stop"]
    if (len(stops) != 1 or _snapshot_bytes(source["closure"]["stop"]) != _snapshot_bytes(_source_ref(stops[0]))
            or stops[0].get("status") != end.get("status")
            or not launch["seq"] <= generation["admission"]["sequence"] < stops[0]["seq"] < record["seq"]
            or not any(_snapshot_bytes(ref) == _snapshot_bytes(_source_ref(stops[0]))
                       for ref in end.get("history_evidence", {}).get("source_records", []))):
        raise ValueError("partial observation lacks an exact prior accepted Stop")
    stop = stops[0]
    seal = admission_seal_for(records, turn)
    if (seal is None or end["status"] not in ("cancelled", "interrupted") or "reply" in end or "history" in end
            or record["turn"] != turn or capture.declared_pair is not None
            or launch.get("runtime") != "claude-code-local"
            or launch.get("native_pair") != {"provider": "anthropic", "wire_format": "anthropic-native-v1"}
            or segment["provider"] != "anthropic" or segment["runtime"] != "claude-code-local"
            or segment["wire_format"] != "anthropic-native-v1"
            or segment["complete"] is not False or segment["required_runtimes"] != []
            or segment["compatible_runtimes"] != ["claude-code-local"]
            or segment["response"]["output"] != []
            or _snapshot_bytes(segment["response"]["public"]) != _snapshot_bytes(observed["public"])
            or _snapshot_bytes(generation["scope"]) != _snapshot_bytes(seal["scope"])
            or generation["launch"] != _source_ref(launch)):
        raise ValueError("partial history source is not bound to a sealed interrupted launch")
    request = generation["request"]
    if (capture.model != request["model"] or capture.account_binding != generation["account_binding"]
            or _snapshot_bytes(capture.projected_prefix) != _snapshot_bytes(
                {key: request[key] for key in ("system", "tools", "messages")})
            or _snapshot_bytes(capture.context_updates) != _snapshot_bytes(generation["context_updates"])
            or _snapshot_bytes(capture.context_bindings) != _snapshot_bytes(generation["context_bindings"])):
        raise ValueError("partial request differs from captured admission")
    admission = generation["admission"]
    if not launch["seq"] <= admission["sequence"] < record["seq"] < witness["seq"]:
        raise ValueError("partial request admission fence is stale")
    prefix = [r for r in records if r["seq"] <= admission["sequence"]]
    admitted = build_history_snapshot(
        prefix, provider="anthropic", runtime="claude-code-local", wire_format="anthropic-native-v1",
        through_seq=admission["sequence"], through_turn=turn - 1,
        continuations=admission["snapshot"].get("source_continuations", {}))
    if (not admitted.complete or admitted.digest != admission["digest"]
            or _snapshot_bytes(json.loads(admitted.payload)) != _snapshot_bytes(admission["snapshot"])
            or not admitted.current_exchange or admitted.current_exchange[0]["turn"] != turn):
        raise ValueError("partial request has no exact admission snapshot")
    users = {entry["turn"]: entry["text"] for entry in [*admitted.public_history, *admitted.current_exchange]
             if entry["type"] == "user"}
    if not any(update["turn"] == turn for update in capture.context_updates):
        raise ValueError("partial request lacks current owned context")
    for update, binding in zip(capture.context_updates, capture.context_bindings):
        user_index, update_index = binding["user_message_index"], binding["update_message_index"]
        if (update["turn"] not in users or update_index != user_index + 1
                or capture.user_text(user_index) != users[update["turn"]]
                or capture.update_text(update_index) != update["text"]):
            raise ValueError("partial request owned context is not source-bound")
    prior = [r for r in admitted.source_private_segments if r["segment"]["complete"]]
    if generation["prior_captures"] != [_source_ref(r) for r in prior]:
        raise ValueError("partial request omits prior complete capture evidence")
    complete = [r for r in sources if r["type"] == "private_segment"
                and r is not record and not _is_request_admission(r)]
    expected_current = [r for r in prior if r.get("source_turn", r["turn"]) == turn]
    if (any(not r["segment"]["complete"] for r in complete)
            or [_source_ref(r) for r in complete] != [_source_ref(r) for r in expected_current]
            or generation["ordinal"] != len(complete) + 1):
        raise ValueError("partial history has an unaccounted generation")
    # Reuse the native owner's exact reconstruction with the actual snapshot.
    # A source-only receipt must never be hidden in a synthetic helper input.
    from .runtimes.native_journal import validate_partial_request
    try:
        validate_partial_request(admitted, model=capture.model, account_binding=capture.account_binding,
                                 projected_prefix=capture.projected_prefix, context_updates=capture.context_updates,
                                 context_bindings=capture.context_bindings)
    except NativeHistoryUnavailable as exc:
        raise ValueError("partial request lacks authoritative native reconstruction") from exc
    # The original, incomplete end manifest must bind observation and witness.
    evidence = end.get("history_evidence", {})
    if (not any(_snapshot_bytes(ref) == _snapshot_bytes(_segment_ref(record))
                for ref in evidence.get("private_segments", []))
            or not any(_snapshot_bytes(ref) == _snapshot_bytes(_source_ref(witness))
                       for ref in evidence.get("source_records", []))):
        raise ValueError("partial history evidence changed after settlement")
    if (set(witness) != {"seq", "turn", "type", "version", "launch_id", "scope", "chunks", "through_seq"}
            or type(witness["version"]) is not int or witness["version"] != 1
            or witness["launch_id"] != seal["scope"]["launch_id"]
            or _snapshot_bytes(witness["scope"]) != _snapshot_bytes(seal["scope"])
            or not isinstance(witness["chunks"], list)
            or any(not isinstance(chunk, str) for chunk in witness["chunks"])
            or type(witness["through_seq"]) is not int
            or witness["seq"] != witness["through_seq"] + 1
            or not any(r["seq"] == witness["through_seq"] for r in records)
            or witness["seq"] > seal["through_seq"]):
        raise ValueError("partial history has no exact emitted-text witness")
    ordered = [r for r in sources if r["type"] == "private_segment"]
    text = "".join(entry["text"] for r in ordered for entry in r["segment"]["response"]["public"]
                   if entry["type"] == "assistant")
    shown = "".join(witness["chunks"])
    if not text.startswith(shown):
        raise ValueError("emitted native text differs from observed provider text")
    return {"segment": _source_ref(record), "witness": _source_ref(witness), "stop": _source_ref(stop),
            "emitted_characters": len(shown)}


def _codex_source(record: dict, kind: str) -> bool:
    return (record.get("type") == "private_segment"
            and record.get("capture", {}).get("source_response", {}).get("type") == kind)


def _codex_receipts(records: list[dict], turn: int) -> list[tuple[dict, dict]]:
    """Validate native-owned receipts against actual, exactly fenced records."""
    from .runtimes.codex_journal import validate_admitted_request
    from .runtimes.codex_partial import validate_request_admission
    sources = _turn_sources(records, turn)
    launches = [r for r in sources if r["type"] == "launch"]
    receipts = [r for r in sources if _codex_source(r, "codex_request_admission")]
    if not receipts or len(launches) != 1:
        raise ValueError("Codex observation lacks original request receipts")
    launch = launches[0]
    result, identities = [], set()
    for record in receipts:
        generation = validate_request_admission(record["capture"]["source_response"])
        if (launch.get("runtime") != "codex-local"
                or launch.get("native_pair") != {"provider": "openai", "wire_format": "openai-native-v1"}
                or _snapshot_bytes(generation["scope"]) != _snapshot_bytes(launch.get("invocation_scope"))
                or generation["scope"]["turn"] != turn or generation["scope"]["launch_id"] != launch.get("launch_id")
                or _snapshot_bytes(generation["launch"]) != _snapshot_bytes(_source_ref(launch))
                or generation["id"] in identities):
            raise ValueError("Codex request has a foreign launch or repeated identity")
        identities.add(generation["id"])
        prefix = [r for r in records if r["seq"] <= record["seq"]]
        actual = build_history_snapshot(prefix, provider="openai", runtime="codex-local",
            wire_format="openai-native-v1", through_seq=record["seq"], through_turn=turn - 1,
            continuations=generation["admission"]["snapshot"].get("source_continuations", {}))
        try:
            checked = validate_admitted_request(actual, receipt_sequence=record["seq"])
        except NativeHistoryUnavailable as exc:
            raise ValueError("Codex request lacks authoritative reconstruction") from exc
        if _snapshot_bytes(checked) != _snapshot_bytes(generation):
            raise ValueError("Codex admitted generation changed")
        result.append((record, generation))
    return result


def _codex_accounted(records: list[dict], turn: int, receipts, partial=None) -> None:
    """Every receipt has one actual response; no raw prefix is a completion."""
    from .runtimes.codex_journal import response_public
    sources = _turn_sources(records, turn)
    ends = [r for r in sources if r["type"] == "end"]
    if len(ends) != 1:
        raise ValueError("Codex receipt accounting requires settlement")
    end = ends[0]
    private = [r for r in sources if r["type"] == "private_segment"]
    expected = []
    for index, (receipt, generation) in enumerate(receipts):
        expected.append(receipt["seq"])
        bound = receipts[index + 1][0]["seq"] if index + 1 < len(receipts) else end["seq"]
        responses = [r for r in private if receipt["seq"] < r["seq"] < bound]
        if len(responses) != 1:
            raise ValueError("Codex request has an unaccounted or repeated response")
        record = responses[0]
        expected.append(record["seq"])
        if record["segment"]["response"]["anchor"] != receipt["segment"]["response"]["anchor"]:
            raise ValueError("Codex response moved from its admitted history position")
        if partial is not None and record["seq"] == partial["segment"]["seq"]:
            if index + 1 != len(receipts):
                raise ValueError("Codex partial observation was not terminal")
        else:
            capture, original = _capture_from_record(record), _capture_from_record(receipt)
            segment = private_segment(**record["segment"])
            response = capture.source_response
            if (record["turn"] != turn or record.get("source_turn", turn) != turn
                    or (segment["provider"], segment["runtime"], segment["wire_format"])
                       != ("openai", "codex-local", "openai-native-v1")
                    or segment["complete"] is not True
                    or segment["source_id"] != receipt["segment"]["source_id"].replace("codex-request-v1:", "codex-native-v1:", 1)
                    or capture.model != original.model or capture.account_binding != original.account_binding
                    or response.get("model") != capture.model or response.get("status") != "completed"
                    or _snapshot_bytes(capture.projected_prefix) != _snapshot_bytes(original.projected_prefix)
                    or _snapshot_bytes(capture.context_updates) != _snapshot_bytes(original.context_updates)
                    or _snapshot_bytes(capture.context_bindings) != _snapshot_bytes(original.context_bindings)
                    or _snapshot_bytes(response.get("output")) != _snapshot_bytes(segment["response"]["output"])
                    or _snapshot_bytes(response_public(response["output"])) != _snapshot_bytes(segment["response"]["public"])):
                raise ValueError("Codex response does not account for its exact admitted request")
    if expected != [r["seq"] for r in private]:
        raise ValueError("Codex turn has unaccounted private source")
    declared = end.get("history_evidence", {}).get("private_segments", [])
    if _snapshot_bytes(declared) != _snapshot_bytes([_segment_ref(r) for r in private]):
        raise ValueError("Codex private source changed after settlement")


def _codex_partial_turn(records: list[dict], turn: int) -> dict:
    from .runtimes.codex_partial import validate_observation
    sources = _turn_sources(records, turn)
    partials = [r for r in sources if _is_partial_observation(r)]
    ends = [r for r in sources if r["type"] == "end"]
    stops = [r for r in sources if r["type"] == "stop"]
    witnesses = [r for r in sources if r["type"] == "native_text_witness"]
    if len(partials) != 1 or len(ends) != 1 or len(stops) != 1 or len(witnesses) != 1:
        raise ValueError("Codex partial observation lacks unique finalized evidence")
    record, end, stop, witness = partials[0], ends[0], stops[0], witnesses[0]
    source = record["capture"]["source_response"]
    observed = validate_observation(source)
    receipts = _codex_receipts(records, turn)
    receipt, generation = receipts[-1]
    capture, original = _capture_from_record(record), _capture_from_record(receipt)
    segment = private_segment(**record["segment"])
    seal = admission_seal_for(records, turn)
    if (seal is None or end.get("status") not in ("cancelled", "interrupted") or "reply" in end or "history" in end
            or record["turn"] != turn or record.get("source_turn", turn) != turn
            or capture.declared_pair != ("openai", "openai-native-v1")
            or (segment["provider"], segment["runtime"], segment["wire_format"])
               != ("openai", "codex-local", "openai-native-v1")
            or segment["complete"] is not False or segment["required_runtimes"] != []
            or segment["compatible_runtimes"] != ["codex-local"] or segment["response"]["output"] != []
            or segment["source_id"] != receipt["segment"]["source_id"].replace("codex-request-v1:", "codex-partial-v1:", 1)
            or _snapshot_bytes(segment["response"]["public"]) != _snapshot_bytes(observed["public"])
            or _snapshot_bytes(source["generation"]) != _snapshot_bytes(generation)
            or _snapshot_bytes(source["request_admission"]) != _snapshot_bytes(_source_ref(receipt))
            or capture.model != original.model or capture.account_binding != original.account_binding
            or _snapshot_bytes(capture.projected_prefix) != _snapshot_bytes(original.projected_prefix)
            or _snapshot_bytes(capture.context_updates) != _snapshot_bytes(original.context_updates)
            or _snapshot_bytes(capture.context_bindings) != _snapshot_bytes(original.context_bindings)
            or _snapshot_bytes(generation["scope"]) != _snapshot_bytes(seal["scope"])
            or _snapshot_bytes(source["closure"]["stop"]) != _snapshot_bytes(_source_ref(stop))
            or stop.get("status") != end["status"]
            or not receipt["seq"] < stop["seq"] < record["seq"] < witness["seq"] <= seal["through_seq"]):
        raise ValueError("Codex partial observation changed source or settlement binding")
    evidence = end.get("history_evidence", {})
    for fact in (stop, witness):
        if not any(_snapshot_bytes(ref) == _snapshot_bytes(_source_ref(fact)) for ref in evidence.get("source_records", [])):
            raise ValueError("Codex settlement source changed")
    if (set(witness) != {"seq", "turn", "type", "version", "launch_id", "scope", "chunks", "through_seq"}
            or type(witness["version"]) is not int or witness["version"] != 1
            or witness["launch_id"] != generation["scope"]["launch_id"]
            or _snapshot_bytes(witness["scope"]) != _snapshot_bytes(generation["scope"])
            or type(witness["through_seq"]) is not int or witness["seq"] != witness["through_seq"] + 1
            or not isinstance(witness["chunks"], list) or any(not isinstance(s, str) for s in witness["chunks"])):
        raise ValueError("Codex observation lacks an exact emitted-answer witness")
    answer = "".join(e["text"] for r in sources if r["type"] == "private_segment"
                     for e in r["segment"]["response"]["public"] if e["type"] == "assistant")
    shown = "".join(witness["chunks"])
    if not answer.startswith(shown):
        raise ValueError("Codex emitted answer differs from provider observation")
    result = {"segment": _source_ref(record), "receipt": _source_ref(receipt), "stop": _source_ref(stop),
              "witness": _source_ref(witness), "emitted_characters": len(shown)}
    _codex_accounted(records, turn, receipts, result)
    return result



def history_import_fields(records: list[dict], *, target_turn: int, source_id: str,
                          entries, capture_sequences, through_seq: int, refines=()) -> dict:
    """Validate source-bound reconciliation; the native owner proves normalization.

    Full captured assistant/call order and captured terminal results constrain
    additions. Known facts are an ordered subsequence, never replaced by argument
    equality. Unmatched activity and contradictory partial results remain unknown.
    """
    if (type(target_turn) is not int or target_turn < 1 or not isinstance(source_id, str)
            or not source_id or type(through_seq) is not int
            or not records or through_seq != records[-1]["seq"]):
        raise ValueError("invalid or stale public import fence")
    if any(r["type"] == "history_import" and r["target_turn"] == target_turn for r in records):
        raise ValueError("conflicting public history import")
    sources = _turn_sources(records, target_turn)
    if any(r["type"] == "launch" and r.get("native_cli") is True for r in sources):
        raise ValueError("ordinary CLI history has no provider capture import")
    ends = [r for r in sources if r["type"] == "end"]
    users = [r for r in sources if r["type"] == "user"]
    if len(ends) != 1 or len(users) != 1:
        raise ValueError("public import requires one finalized source turn")
    end = ends[0]
    entries = list(entries)
    if any(not isinstance(e, dict) or e.get("turn", target_turn) != target_turn for e in entries):
        raise ValueError("public import has a foreign turn")
    clean = [public_entry(e) for e in entries]
    if any(set(e) - {"turn"} != set(c) for e, c in zip(entries, clean)):
        raise ValueError("public import contains nonpublic fields")
    if (not clean or clean[0] != public_entry(users[0])
            or clean[-1] != public_entry({"type": "turn_end", **{
                k: end[k] for k in ("status", "error_code") if k in end}})
            or any(e["type"] in ("user", "turn_end") for e in clean[1:-1])):
        raise ValueError("public import changes user or outcome")
    partial = _partial_turn(records, target_turn)
    if any(e["type"] == "assistant_observation" for e in clean) and (
            partial is None or not any(_codex_source(r, "codex_partial_stream") for r in sources)):
        raise ValueError("assistant observation requires validated Codex partial source")
    if partial is not None:
        users_after = [r for r in records if r["type"] == "user" and r["turn"] > target_turn]
        if (not users_after or len(users_after) != 1 or users_after[0]["turn"] != target_turn + 1
                or any(r["type"] == "end" and r["turn"] > target_turn for r in records)
                or refines):
            raise ValueError("partial import requires the immediately preceding settled turn")
    texts = [e for e in clean if e["type"] == "assistant"]
    if (end["status"] != "completed" and texts and partial is None) or (end["status"] == "completed"
            and "".join(e["text"] for e in texts) != end["reply"]):
        raise ValueError("public import changes saved reply")
    if "history" in end and [e for e in end["history"] if e["type"] == "assistant"] != texts:
        raise ValueError("public import changes saved assistant segments")

    sequences, refinements = list(capture_sequences), list(refines)
    captures_by_id = {r["seq"]: r for r in sources if r["type"] == "private_segment"}
    if (not sequences or any(type(seq) is not int for seq in sequences)
            or len(sequences) != len(set(sequences)) or set(sequences) != set(captures_by_id)
            or any(type(seq) is not int for seq in refinements)
            or len(refinements) != len(set(refinements))):
        raise ValueError("public import requires complete capture identities")
    captures = [captures_by_id[seq] for seq in sequences]
    expected = []
    public_positions = [index for index, entry in enumerate(clean)
                        if entry["type"] in ("assistant", "assistant_observation", "tool_call")]
    public_cursor = 0
    prior_count = sum(entry["type"] != "assistant" for entry in public_history(records)
                      if entry["turn"] < target_turn)
    user_seen = False
    identities = set()
    previous_anchor = -1
    for record in captures:
        if _codex_source(record, "codex_request_admission"):
            _codex_accounted(records, target_turn, _codex_receipts(records, target_turn), partial)
            user_seen = True
            continue
        if _is_request_admission(record):
            receipt = _request_admission_for(records, target_turn)
            if receipt is None or not _request_admission_accounted(records, target_turn, *receipt):
                raise ValueError("native request admission has no matching response")
            user_seen = True
            continue
        capture = _capture_from_record(record)
        user_seen = user_seen or any(capture.user_text(index) == users[0]["text"]
                                    for index in range(len(capture.items)))
        segment = private_segment(**record["segment"])
        identity = (segment["provider"], segment["runtime"], segment["source_id"])
        if identity in identities:
            raise ValueError("ambiguous public capture source")
        identities.add(identity)
        if ((not segment["complete"] and not (partial is not None and record["seq"] == partial["segment"]["seq"]))
                or segment["response"]["anchor"] < previous_anchor):
            raise ValueError("public import requires complete ordered captures")
        previous_anchor = segment["response"]["anchor"]
        response_public = [e for e in segment["response"]["public"]
                           if end["status"] == "completed" or partial is not None or e["type"] != "assistant"]
        if response_public:
            if public_cursor >= len(public_positions):
                raise ValueError("public import omits captured response")
            start = public_positions[public_cursor]
            anchor = prior_count + sum(e["type"] != "assistant" for e in clean[:start])
            if segment["response"]["anchor"] != anchor:
                raise ValueError("public import changes captured result order")
            public_cursor += len(response_public)
        expected.extend(response_public)
    if not user_seen:
        raise ValueError("public import has no captured user source")
    if _snapshot_bytes(expected) != _snapshot_bytes(
            [e for e in clean if e["type"] in ("assistant", "assistant_observation", "tool_call")]):
        raise ValueError("public import does not cover captured response order")
    calls, results = {}, {}
    for index, entry in enumerate(clean):
        kind = entry["type"]
        if kind == "tool_call":
            if (not isinstance(entry["call_id"], str) or not entry["call_id"]
                    or entry["call_id"] in calls or not isinstance(entry["name"], str)
                    or not isinstance(entry["arguments"], dict)):
                raise ValueError("ambiguous imported call identity")
            calls[entry["call_id"]] = (index, entry)
        elif kind == "tool_result":
            if (entry["call_id"] not in calls or entry["call_id"] in results
                    or entry["outcome"] not in ("completed", "failed", "cancelled", "uncertain")):
                raise ValueError("ambiguous imported result identity")
            results[entry["call_id"]] = (index, entry)
    if calls.keys() != results.keys():
        raise ValueError("public import omits a call outcome")
    if any(r["call_id"] not in calls for r in sources if r["type"] == "native_tool_start"):
        raise ValueError("public import cannot correlate observed native activity")

    original_tools = [r for r in sources if r["type"] in ("tool_call", "tool_result")]
    positions, used_refinements, known_results = [], set(), set()
    exclusion_seal = None
    for record in original_tools:
        lookup = calls if record["type"] == "tool_call" else results
        if record["call_id"] not in lookup:
            raise ValueError("public import omits recorded tool activity")
        position, candidate = lookup[record["call_id"]]
        positions.append(position)
        if record["type"] == "tool_result":
            known_results.add(record["call_id"])
        if _snapshot_bytes(public_entry(record)) != _snapshot_bytes(candidate):
            if (record["type"] != "tool_result" or record["seq"] not in refinements
                    or record["outcome"] != "uncertain" or record["result"] is not None
                    or candidate["outcome"] == "uncertain" or not _captured_result(candidate, captures)):
                raise ValueError("public import contradicts recorded tool activity")
            used_refinements.add(record["seq"])
    for call_id, (_, result) in results.items():
        if call_id in known_results:
            continue
        original_call = next((r for r in sources if r["type"] == "tool_call"
                              and r["call_id"] == call_id), None)
        uncertain = result["outcome"] == "uncertain" and result["result"] is None
        if isinstance(result["result"], dict) and result["result"].get("error") == "not_started":
            from ..domain_api.errors import not_started_summary
            from ..domain_api.invocation_channel import binding_for, execution_id
            seal = admission_seal_for(records, target_turn)
            if (original_call is not None or seal is None or result["outcome"] != "cancelled"
                    or _snapshot_bytes(result["result"]) != _snapshot_bytes(not_started_summary())
                    or execution_id(binding_for(seal["scope"], call_id)) in seal["admitted"]):
                raise ValueError("not-started result lacks closed admission evidence")
            exclusion_seal = next(r for r in sources if r["type"] == "admission_seal")
            continue
        if not (original_call is not None and uncertain) and not _captured_result(result, captures):
            raise ValueError("imported result has no captured terminal source")
        if original_call is not None and not uncertain:
            # A call with no durable result projects synthetic null uncertainty;
            # its call sequence is the explicit refinement relationship.
            if original_call["seq"] not in refinements:
                raise ValueError("imported terminal result requires explicit refinement")
            used_refinements.add(original_call["seq"])
    if positions != sorted(set(positions)) or used_refinements != set(refinements):
        raise ValueError("public import has ambiguous order or refinement")
    if "history" in end:
        known = [public_entry(e) for e in end["history"]]
        cursor = 0
        for entry in known:
            while cursor < len(clean) and _snapshot_bytes(clean[cursor]) != _snapshot_bytes(entry):
                cursor += 1
            if cursor == len(clean):
                raise ValueError("public import changes saved exchange order")
            cursor += 1
    fields = {"version": 1, "target_turn": target_turn, "source_id": source_id,
              "entries": clean, "capture_sequences": sequences, "through_seq": through_seq,
              "refines": refinements, "source_records": [_source_ref(r) for r in sources]}
    if exclusion_seal is not None:
        fields["admission_seal"] = _source_ref(exclusion_seal)
    if partial is not None:
        fields["partial_observation"] = partial
    return {**fields, "reconciliation_digest": history_digest(fields)}


def build_context(records: list[dict], *, current: Iterable[dict] = (), after_turn: int = 0,
                  max_input_tokens: int | None = None,
                  count_tokens: Callable[[list[dict]], int] | None = None) -> list[dict]:
    """Return every applicable item or fail; never summarize, drop or truncate.

    current contains the current in-memory exchange only if it is not already in
    records. The adapter supplies a count over its complete wire request (policy,
    current visible normal tool definitions, opaque protocol items and output reserve included in its
    budget calculation). Without a reliable count, leave the limit unset and
    translate a provider context refusal explicitly. No guessed tokenizer.
    """
    context = public_history(records, after_turn=after_turn)
    context.extend(public_entry(entry) for entry in current)
    if max_input_tokens is not None:
        if type(max_input_tokens) is not int or max_input_tokens < 0 or count_tokens is None:
            raise ValueError("context limit requires a nonnegative budget and token counter")
        count = count_tokens(copy.deepcopy(context))
        if type(count) is not int or count < 0:
            raise ValueError("invalid context token count")
        if count > max_input_tokens:
            raise ContextLimitExceeded()
    return context


class NativeHistoryUnavailable(Exception):
    code = "session_unavailable"

    def __init__(self):
        super().__init__("Native session history coverage is unverified.")


def native_history(records: list[dict], state: dict, *, runtime: str, current_turn: int) -> list[dict]:
    """Safe whole-turn handoff only when the exact missing prefix is established.

    Unknown legacy state and partially covered accepted input need host evidence
    for an entry-level suffix. This interim seam cannot establish that evidence:
    refuse before submitting any prompt, never replay input or omit its outcomes.
    W6 owns a supported exact-suffix mechanism, not a guessed after_turn cursor.
    """
    covered = state["through_turn"]
    accepted = state["input_accepted_through_turn"]
    if covered is None or accepted is None or accepted > covered or covered >= current_turn:
        raise NativeHistoryUnavailable()
    prior = [record for record in records if record["turn"] < current_turn]
    # A launch can have consumed input even without an acceptance event. Missing
    # acknowledgment is not proof of non-delivery. Other backends are unrelated.
    if any(record["type"] == "launch"
           and (record.get("runtime") == runtime
                or ("runtime" not in record and bool(state["data"])))
           and record["turn"] > max(covered, accepted) for record in prior):
        raise NativeHistoryUnavailable()
    ended = {record["turn"] for record in prior if record["type"] == "end"}
    if any(record["type"] == "user" and record["turn"] not in ended for record in prior):
        raise NativeHistoryUnavailable()
    return public_history(prior, after_turn=covered)


def can_continue_native_session(records: list[dict], state: dict, runtime: str,
                                current_turn: int, original_runtime: str | None) -> bool:
    """Whether the saved native session can receive just the new user input.

    Ordinary own-session delegation is not a history import or an attestation.
    The runner preserves the saved session and never falls back to a new one.
    Unknown coverage/acceptance stays unknown; genuine handoffs still go through
    native_history. Private native_tool_start records only establish activity,
    not call arguments, execution success or delivery to the model.
    """
    if not state["data"]:
        return False
    covered = state["through_turn"]
    if covered is not None and covered >= current_turn:
        return False
    prior = [record for record in records if record["turn"] < current_turn]
    if not any(record["type"] == "launch"
               and record.get("runtime", original_runtime) == runtime for record in prior):
        return False

    grouped: dict[int, list[dict]] = {}
    for record in prior:
        if covered is None or record["turn"] > covered:
            grouped.setdefault(record["turn"], []).append(record)
    for saved in grouped.values():
        users = [record for record in saved if record["type"] == "user"]
        launches = [record for record in saved if record["type"] == "launch"]
        ends = [record for record in saved if record["type"] == "end"]
        if len(users) != 1 or len(launches) != 1 or len(ends) != 1:
            return False
        if (launches[0].get("runtime", original_runtime) != runtime
                or users[0].get("runtime", runtime) != runtime):
            return False
        end = ends[0]
        if end["status"] not in ("completed", "failed", "cancelled", "interrupted"):
            return False
        tools = [record for record in [*saved, *end.get("history", [])]
                 if record["type"] in ("native_tool_start", "tool_call", "tool_result")]
        if end["status"] != "completed" and tools:
            return False
        calls = {record["call_id"] for record in tools if record["type"] == "tool_call"}
        results = {record["call_id"] for record in tools if record["type"] == "tool_result"}
        if calls != results or any(record.get("outcome") not in ("completed", "failed")
                                   for record in tools if record["type"] == "tool_result"):
            return False
    return True


def _snapshot_bytes(value: object) -> bytes:
    import json
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                      allow_nan=False).encode("utf-8")


def history_digest(value: object) -> str:
    """Stable digest of complete JSON content, without shortening any string."""
    import hashlib
    return hashlib.sha256(_snapshot_bytes(value)).hexdigest()


def _source_ref(record: dict) -> dict:
    # An end record binds its own content without recursively hashing evidence.
    content = {key: value for key, value in record.items() if key != "history_evidence"}
    return {"seq": record["seq"], "digest": history_digest(content)}


def private_segment(*, provider: str, runtime: str, wire_format: str, source_id: str,
                    compatible_runtimes: Iterable[str], response: dict, complete: bool,
                    required_runtimes: Iterable[str] | None = None) -> dict:
    """Private response capture; adapters explicitly supply compatibility/completeness.

    response uses the existing continuation-v2 {anchor, public, output} shape.
    output preserves every opaque block, signature and block order. Only this
    response envelope is accepted, never HTTP headers or progress envelopes.
    Both runtime sets come from the capture owner: compatible_runtimes attests
    wire support, required_runtimes states which targets need these opaque blocks.
    The latter defaults to the explicitly declared compatible set, never to all
    runtimes sharing a provider. H4/H6 must establish actual compatibility.
    """
    compatible = list(compatible_runtimes)
    required = list(compatible if required_runtimes is None else required_runtimes)
    if (not all(isinstance(value, str) and value for value in (provider, runtime, wire_format, source_id))
            or type(complete) is not bool or not compatible
            or any(not isinstance(value, str) or not value for value in compatible)
            or len(set(compatible)) != len(compatible)
            or any(not isinstance(value, str) or not value for value in required)
            or len(set(required)) != len(required)):
        raise ValueError("invalid private segment provenance")
    if (not isinstance(response, dict) or set(response) != {"anchor", "public", "output"}
            or type(response["anchor"]) is not int or response["anchor"] < 0
            or not isinstance(response["public"], list) or not isinstance(response["output"], list)):
        raise ValueError("invalid private response envelope")
    for entry in response["public"]:
        if entry.get("type") not in ("assistant", "assistant_observation", "tool_call") or public_entry(entry) != entry:
            raise ValueError("private response public entries must be exact assistant/call envelopes")
        if entry["type"] == "assistant_observation" and (complete or response["output"]):
            raise ValueError("assistant observation cannot be a completed response")
    # Canonical encoding rejects non-JSON data but never transforms opaque blocks.
    import json
    return json.loads(_snapshot_bytes({
        "provider": provider, "runtime": runtime, "wire_format": wire_format,
        "source_id": source_id, "compatible_runtimes": compatible, "required_runtimes": required,
        "response": response, "complete": complete,
    }))


def _turn_sources(records: list[dict], turn: int) -> list[dict]:
    kinds = {"user", "launch", "tool_call", "tool_result", "native_tool_start", "native_text_witness",
             "native_cli_text", "native_cli_observation", "native_cli_observation_gap",
             "native_cli_input_accepted", "admission_seal", "end"}
    # Existing manifests never committed Stop. Only the tagged partial path
    # introduces that source dependency; do not reinterpret saved old evidence.
    if any(record["type"] == "private_segment" and record.get("source_turn", record["turn"]) == turn
           and _is_partial_observation(record) for record in records):
        kinds.add("stop")
    return [record for record in records
            if (record["type"] in kinds and record["turn"] == turn)
            or (record["type"] == "private_segment" and record.get("source_turn", record["turn"]) == turn)
            or (record["type"] == "history_import" and record["target_turn"] == turn)]


def _segment_ref(record: dict) -> dict:
    segment = record["segment"]
    return {**_source_ref(record), "provider": segment["provider"],
            "required_runtimes": segment.get("required_runtimes", segment["compatible_runtimes"])}


def history_evidence(records: list[dict], *, turn: int, source_id: str, complete: bool,
                     segment_sequences: Iterable[int]) -> dict:
    """Bind an explicit capture claim to source content; assembly proves no capture.

    The owner supplies complete only from authoritative public capture/export
    evidence; required private captures are checked separately for each target.
    records includes the finalized or provisional end (with its assigned seq).
    segment_sequences explicitly attests logical response order, which may
    differ from append order after a proven late import. IDs stay unchanged;
    omitted/missing segments remain incomplete when the snapshot is checked.
    """
    if not isinstance(source_id, str) or not source_id or type(complete) is not bool:
        raise ValueError("invalid history capture evidence")
    sources = _turn_sources(records, turn)
    if len([record for record in sources if record["type"] == "end"]) != 1:
        raise ValueError("history evidence requires a finalized turn")
    segments = {record["seq"]: record for record in sources if record["type"] == "private_segment"}
    sequences = list(segment_sequences)
    if (any(type(seq) is not int or seq not in segments for seq in sequences)
            or len(sequences) != len(set(sequences))):
        raise ValueError("invalid required private segment identities")
    public = [entry for entry in public_history(records) if entry["turn"] == turn]
    return {
        "version": 1, "source_id": source_id, "complete": complete,
        "public_digest": history_digest(public),
        "source_records": [_source_ref(record) for record in sources if record["type"] != "private_segment"],
        "private_segments": [_segment_ref(segments[seq]) for seq in sequences],
    }


def _owned_context(records: list[dict], continuations: dict, public: list[dict],
                   cli_updates: Iterable[dict] = ()) -> tuple[list[dict], list[str]]:
    """Collect explicit app declarations, never classify arbitrary user text."""
    users = {entry["turn"]: entry["text"] for entry in public if entry["type"] == "user"}
    updates, issues = {}, []

    def add(update):
        if (not isinstance(update, dict) or set(update) != {"turn", "text"}
                or type(update["turn"]) is not int or update["turn"] not in users
                or not isinstance(update["text"], str)):
            raise ValueError("invalid owned context declaration")
        if update["turn"] in updates and updates[update["turn"]] != update["text"]:
            raise ValueError("conflicting owned context declaration")
        updates[update["turn"]] = update["text"]

    for record in records:
        if record["type"] != "private_segment" or "capture" not in record:
            continue
        try:
            capture = _capture_from_record(record)
            for update, binding in zip(capture.context_updates, capture.context_bindings):
                turn = update["turn"]
                user_index, update_index = binding["user_message_index"], binding["update_message_index"]
                if (turn > record.get("source_turn", record["turn"]) or turn not in users
                        or update_index != user_index + 1
                        or capture.user_text(user_index) != users[turn]
                        or capture.update_text(update_index) != update["text"]):
                    raise ValueError("native owned context is not source-bound")
                add(update)
        except (KeyError, TypeError, ValueError, IndexError):
            issues.append(f"segment:{record['seq']}:owned_context_invalid")
    anchor, user_anchors = 0, {}
    for entry in public:
        anchor += entry["type"] != "assistant"
        if entry["type"] == "user":
            user_anchors[entry["turn"]] = anchor
    for provider, state in continuations.items():
        if not isinstance(state, dict) or state.get("version") not in (3, 4):
            continue
        try:
            declarations = state.get("context_updates", [])
            if declarations:
                _validate_continuation_source(provider, state, public)
            if not isinstance(declarations, list):
                raise ValueError("invalid owned context declarations")
            seen = set()
            for declaration in declarations:
                turn = declaration["turn"]
                projected = [u for u in state["updates"] if u["turn"] == turn]
                if (turn in seen or len(projected) != 1 or turn not in user_anchors
                        or projected[0]["anchor"] != user_anchors[turn]
                        or projected[0]["item"] != {
                            "role": "developer" if provider == "openai" else "system",
                            "content": declaration["text"]}):
                    raise ValueError("API owned context is not source-bound")
                seen.add(turn)
                add(declaration)
        except (KeyError, TypeError, ValueError):
            issues.append(f"continuation:{provider}:owned_context_invalid")
    for update in cli_updates:
        try:
            add(update)
        except ValueError:
            issues.append(f"turn:{update['turn']}:owned_context_conflict")
    return [{"turn": turn, "text": text} for turn, text in sorted(updates.items())], issues


def _validate_v3_source(provider: str, state: dict, public: list[dict]) -> None:
    """Check generic source integrity, not provider/model/credential acceptance.

    Exact model rendering and normalization stay with W4/H4. Prefixes are
    compared as captured JSON arrays and are never rebuilt or flattened here.
    """
    import hashlib
    import json
    required = {"version", "provider", "target", "bootstrap", "updates", "responses", "input"}
    if (not required <= set(state) or set(state) - required - {"context_updates"}
            or state["version"] != 3 or state["provider"] != provider
            or provider not in ("openai", "anthropic") or not isinstance(state["target"], dict)
            or any(not isinstance(state["target"].get(k), str) or not state["target"][k]
                   for k in ("model", "protocol"))
            or any(not isinstance(state[k], list) for k in ("updates", "responses", "input"))):
        raise ValueError("invalid v3 source envelope")
    bootstrap = state["bootstrap"]
    keys = {"prefix", "tools"} if provider == "openai" else {"system", "tools"}
    if (not isinstance(bootstrap, dict) or set(bootstrap) != keys
            or not isinstance(bootstrap["tools"], list)
            or (provider == "openai" and not isinstance(bootstrap["prefix"], list))
            or (provider == "anthropic" and not isinstance(bootstrap["system"], (str, list)))):
        raise ValueError("invalid v3 source bootstrap")
    anchors, count = {}, 0
    for entry in public:
        count += entry["type"] != "assistant"
        if entry["type"] == "user":
            anchors[entry["turn"]] = (count, {"role": "user", "content": entry["text"]})
    updates = {}
    for update in state["updates"]:
        if (not isinstance(update, dict) or set(update) != {"turn", "anchor", "item"}
                or type(update["turn"]) is not int or update["turn"] not in anchors
                or update["turn"] in updates or type(update["anchor"]) is not int
                or update["anchor"] != anchors[update["turn"]][0]
                or not isinstance(update["item"], dict) or set(update["item"]) != {"role", "content"}
                or update["item"]["role"] != ("developer" if provider == "openai" else "system")
                or not isinstance(update["item"]["content"], str)):
            raise ValueError("invalid v3 update binding")
        updates[update["turn"]] = update
    prefix, previous_input, previous_anchor = bootstrap.get("prefix", []), None, -1
    for response in state["responses"]:
        if (not isinstance(response, dict) or set(response) != {
                "anchor", "public", "input", "output", "output_digest"}
                or not isinstance(response["input"], list)):
            raise ValueError("invalid v3 response envelope")
        normalized = {k: response[k] for k in ("anchor", "public", "output")}
        private_segment(provider=provider, runtime="source", wire_format="source", source_id="source",
                        compatible_runtimes=("source",), response=normalized, complete=True)
        if (not previous_anchor <= response["anchor"] <= count
                or response["input"][:len(prefix)] != prefix):
            raise ValueError("changed v3 response prefix")
        output_digest = hashlib.sha256(json.dumps(
            response["output"], ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")).hexdigest()
        if response["output_digest"] != output_digest:
            raise ValueError("changed v3 response body")
        for turn, update in updates.items():
            if update["anchor"] > response["anchor"]:
                continue
            pair = [anchors[turn][1], update["item"]]
            if not any(response["input"][i:i + 2] == pair for i in range(len(response["input"]) - 1)):
                raise ValueError("v3 owned context is absent from its captured prefix")
        previous_input = response["input"]
        previous_anchor = response["anchor"]
        prefix = [*previous_input, *response["output"]] if provider == "openai" else [
            *previous_input, {"role": "assistant", "content": response["output"]}]
    if (state["input"][:len(prefix)] != prefix and state["input"] != previous_input):
        raise ValueError("changed v3 final input prefix")
    for turn, update in updates.items():
        pair = [anchors[turn][1], update["item"]]
        if not any(state["input"][i:i + 2] == pair for i in range(len(state["input"]) - 1)):
            raise ValueError("v3 owned context is absent from final input")


def migrate_continuation_v3(provider: str, state: dict, public: list[dict]) -> dict:
    """Annotate a structurally validated legacy source without rewriting it.

    This allocates no generation identity and proves no semantic projection.
    The provider owner must independently validate source coverage before use.
    """
    _validate_v3_source(provider, state, public)
    original = copy.deepcopy(state)
    migrated = copy.deepcopy(state)
    migrated.update(version=4, generations=[], protocol_updates=[], protocol_config=None,
                    migration={"source": original, "digest": history_digest(original)})
    for response in migrated["responses"]:
        response.update(codec="provider-native-v1", generation_id=None)
    return migrated


def _validate_v4_source(provider: str, state: dict, public: list[dict]) -> None:
    """Validate explicit codec provenance and retained arrays, never decode output.

    API/native owners validate codec-specific semantic projection separately.
    Declaring a codec does not establish public coverage or admit any execution.
    """
    import hashlib
    import json
    import uuid
    base = {"version", "provider", "target", "bootstrap", "updates", "responses", "input"}
    required = base | {"generations", "protocol_updates", "protocol_config"}
    if (not isinstance(state, dict) or not required <= set(state)
            or set(state) - required - {"context_updates", "migration"}
            or type(state["version"]) is not int or state["version"] != 4
            or not isinstance(state["generations"], list)
            or not isinstance(state["protocol_updates"], list)
            or not isinstance(state["responses"], list)):
        raise ValueError("invalid v4 source envelope")
    if not isinstance(state["protocol_config"], dict) and not (
            state["protocol_config"] is None and "migration" in state):
        raise ValueError("invalid original protocol configuration")
    response_fields = {"anchor", "public", "input", "output", "output_digest"}
    legacy_count = 0
    if "migration" in state:
        migration = state["migration"]
        if (not isinstance(migration, dict) or set(migration) != {"source", "digest"}
                or not isinstance(migration["source"], dict)
                or migration["digest"] != history_digest(migration["source"])):
            raise ValueError("invalid v3 migration source")
        original = migration["source"]
        _validate_v3_source(provider, original, public)
        if (state["provider"] != original["provider"] or state["bootstrap"] != original["bootstrap"]
                or state["input"][:len(original["input"])] != original["input"]
                or state["updates"][:len(original["updates"])] != original["updates"]
                or state.get("context_updates", [])[:len(original.get("context_updates", []))]
                   != original.get("context_updates", [])):
            raise ValueError("v3 migration changed original prefix")
        legacy_count = len(original["responses"])
        if len(state["responses"]) < legacy_count:
            raise ValueError("v3 migration omitted original responses")
        for old, response in zip(original["responses"], state["responses"]):
            if response != {**old, "codec": "provider-native-v1", "generation_id": None}:
                raise ValueError("v3 migration changed original response")

    count, turns = 0, {}
    for entry in public:
        count += entry["type"] != "assistant"
        if entry["type"] == "user":
            turns[entry["turn"]] = {"anchor": count, "text": entry["text"], "end": None}
        elif entry["type"] == "turn_end" and entry["turn"] in turns:
            turns[entry["turn"]]["end"] = count - 1
    codecs = {"provider-native-v1"}
    generations, previous = {}, (0, 0)
    for generation in state["generations"]:
        if (not isinstance(generation, dict) or set(generation) != {"id", "codec", "turn", "anchor"}
                or not isinstance(generation["id"], str)
                or str(uuid.UUID(generation["id"])) != generation["id"]
                or generation["id"] in generations or generation["codec"] not in codecs
                or type(generation["turn"]) is not int or generation["turn"] not in turns
                or type(generation["anchor"]) is not int):
            raise ValueError("invalid v4 generation identity")
        turn = turns[generation["turn"]]
        if (not turn["anchor"] <= generation["anchor"] <= (count if turn["end"] is None else turn["end"])
                or (generation["turn"], generation["anchor"]) < previous):
            raise ValueError("invalid v4 generation position")
        previous = generation["turn"], generation["anchor"]
        generations[generation["id"]] = generation

    responded, previous_generation = set(), -1
    generation_order = {identity: index for index, identity in enumerate(generations)}
    for index, response in enumerate(state["responses"]):
        if (not isinstance(response, dict)
                or not (response_fields | {"codec", "generation_id"}) <= set(response)
                or set(response) - response_fields - {"codec", "generation_id", "disposition"}
                or response["codec"] not in codecs
                or response.get("disposition", "complete") not in (
                    "complete", "incomplete", "protocol_error", "refused")
                or (response.get("disposition", "complete") != "complete" and response["public"] != [])):
            raise ValueError("invalid v4 response codec or disposition")
        if index >= legacy_count:
            identity = response["generation_id"]
            if (not isinstance(identity, str) or identity not in generations or identity in responded
                    or generation_order[identity] <= previous_generation
                    or generations[identity]["codec"] != response["codec"]
                    or generations[identity]["anchor"] != response["anchor"]):
                raise ValueError("v4 response has no unique allocated generation")
            previous_generation = generation_order[identity]
            responded.add(identity)
    # Reuse only v3 envelope/bootstrap/update checks. Noncomplete v4 output is
    # retained raw evidence, not a provider message or an empty assistant frame.
    structural = {key: state[key] for key in base}
    structural.update(version=3, responses=[])
    if "context_updates" in state:
        structural["context_updates"] = state["context_updates"]
    _validate_v3_source(provider, structural, public)

    clocks = {update["turn"]: update for update in state["updates"]}
    prefix, previous_input, previous_anchor = state["bootstrap"].get("prefix", []), None, -1
    for response in state["responses"]:
        if not isinstance(response["input"], list):
            raise ValueError("invalid v4 captured input")
        normalized = {key: response[key] for key in ("anchor", "public", "output")}
        private_segment(provider=provider, runtime="source", wire_format="source", source_id="source",
                        compatible_runtimes=("source",), response=normalized, complete=True)
        if (not previous_anchor <= response["anchor"] <= count
                or response["input"][:len(prefix)] != prefix):
            raise ValueError("changed v4 response prefix")
        output_digest = hashlib.sha256(json.dumps(
            response["output"], ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")).hexdigest()
        if response["output_digest"] != output_digest:
            raise ValueError("changed v4 response evidence")
        for turn, update in clocks.items():
            if update["anchor"] > response["anchor"]:
                continue
            pair = [{"role": "user", "content": turns[turn]["text"]}, update["item"]]
            if not any(response["input"][i:i + 2] == pair for i in range(len(response["input"]) - 1)):
                raise ValueError("v4 owned context is absent from captured input")
        previous_input, previous_anchor = response["input"], response["anchor"]
        if response.get("disposition", "complete") == "complete":
            prefix = [*previous_input, *response["output"]] if provider == "openai" else [
                *previous_input, {"role": "assistant", "content": response["output"]}]
        else:
            prefix = previous_input
    if state["input"][:len(prefix)] != prefix and state["input"] != previous_input:
        raise ValueError("changed v4 final input prefix")

    seen, previous_index = set(), -1
    for update in state["protocol_updates"]:
        if (not isinstance(update, dict) or set(update) != {
                "turn", "anchor", "kind", "input_index", "item"}
                or type(update["turn"]) is not int or update["turn"] not in turns
                or type(update["anchor"]) is not int or update["anchor"] != turns[update["turn"]]["anchor"]
                or update["kind"] not in ("configuration", "instruction")
                or (update["turn"], update["kind"]) in seen
                or type(update["input_index"]) is not int or update["input_index"] <= previous_index
                or not isinstance(update["item"], dict)):
            raise ValueError("invalid v4 protocol update")
        seen.add((update["turn"], update["kind"]))
        previous_index = position = update["input_index"]
        user = {"role": "user", "content": turns[update["turn"]]["text"]}
        if update["kind"] == "configuration":
            if provider != "openai" or update["item"].get("type") != "configuration_update":
                raise ValueError("invalid v4 configuration transition")
            expected, start = [update["item"], user], position
        else:
            if (set(update["item"]) != {"role", "content"}
                    or update["item"]["role"] != ("developer" if provider == "openai" else "system")
                    or not isinstance(update["item"]["content"], str)):
                raise ValueError("invalid v4 adapter instruction")
            clock = clocks.get(update["turn"])
            expected = [user, *([clock["item"]] if clock is not None else []), update["item"]]
            start = position - len(expected) + 1
        if start < 0 or state["input"][start:start + len(expected)] != expected:
            raise ValueError("v4 protocol update moved from its source position")
        for response in state["responses"]:
            if response["anchor"] >= update["anchor"] and response["input"][start:start + len(expected)] != expected:
                raise ValueError("v4 protocol update missing from captured input")


def _validate_continuation_source(provider: str, state: dict, public: list[dict]) -> None:
    version = state.get("version")
    if type(version) is not int:
        raise ValueError("invalid source version")
    if version == 3:
        _validate_v3_source(provider, state, public)
    elif version == 4:
        _validate_v4_source(provider, state, public)
    else:
        raise ValueError("unsupported source version")


def build_history_snapshot(records: list[dict], *, provider: str, runtime: str,
                           wire_format: str, through_seq: int | None = None,
                           continuations: dict | None = None, through_turn: int | None = None):
    """Freeze a settled source prefix and all applicable exact protocol material.

    complete describes selected historical material for this target, not the
    current exchange, native consumption, or every retained source format.
    An incomplete snapshot remains inspectable but its continuation cannot be
    consumed. Legacy data can become complete through independently established
    history_evidence; neither native IDs nor old continuation blobs are proof.
    through_turn selects the last settled user turn while keeping one active
    exchange separate. through_seq still fences physical source evidence,
    including late captures/attestations for earlier logical turns.
    """
    import json
    from .cli_history import snapshot_public_source
    from .runtimes.base import HistorySnapshot

    if not all(isinstance(value, str) and value for value in (provider, runtime, wire_format)):
        raise ValueError("snapshot target requires explicit compatibility")
    records = json.loads(_snapshot_bytes(records))
    sequence = (records[-1]["seq"] if records else 0) if through_seq is None else through_seq
    if type(sequence) is not int or sequence < 0:
        raise ValueError("invalid snapshot sequence")
    saved = [record for record in records if record["seq"] <= sequence]
    issues = []
    if [record["seq"] for record in saved] != list(range(1, sequence + 1)):
        issues.append("source_sequence_missing_or_reordered")
    all_turns = sorted({record["turn"] for record in saved if record["type"] == "user"})
    if through_turn is not None:
        if type(through_turn) is not int or through_turn < 0:
            raise ValueError("invalid settled-history selector")
        ended = {record["turn"] for record in saved if record["type"] == "end"}
        last_settled = max((turn for turn in all_turns if turn in ended), default=0)
        if through_turn != last_settled:
            raise ValueError("through_turn must select the last settled user turn")
        if any(turn <= through_turn and turn not in ended for turn in all_turns):
            raise ValueError("selected history contains an unsettled turn")
        active = [turn for turn in all_turns if turn > through_turn]
        if len(active) > 1 or (active and sum(record["type"] == "user" and record["turn"] == active[0]
                                            for record in saved) != 1):
            raise ValueError("settled-history selector requires at most one active user turn")
    history_through_turn = max(all_turns, default=0) if through_turn is None else through_turn
    all_public = public_history(saved)
    public = [entry for entry in all_public if entry["turn"] <= history_through_turn]
    current_exchange = [entry for entry in all_public if entry["turn"] > history_through_turn]
    turns = [turn for turn in all_turns if turn <= history_through_turn]
    if any(record["type"] in ("tool_call", "tool_result", "end") and record["turn"] not in all_turns
           for record in saved):
        issues.append("public_source_without_user")

    declared_private = {}
    private_order = {}
    cli_public_sources, cli_updates = [], []
    for turn in turns:
        sources = _turn_sources(saved, turn)
        users = [record for record in sources if record["type"] == "user"]
        ends = [record for record in sources if record["type"] == "end"]
        if len(users) != 1 or len(ends) != 1:
            issues.append(f"turn:{turn}:unsettled_or_ambiguous")
            continue
        candidates = []
        end = ends[0]
        if "history_evidence" in end:
            candidates.append((end["seq"], end["history_evidence"], None))
        candidates.extend((record["seq"], record["evidence"], record.get("supersedes"))
                          for record in saved if record["type"] == "history_evidence"
                          and record["target_turn"] == turn)
        active_seq, evidence = None, None
        for seq, candidate, supersedes in sorted(candidates):
            if supersedes != active_seq:
                issues.append(f"turn:{turn}:conflicting_evidence")
                continue
            active_seq, evidence = seq, candidate
        if not isinstance(evidence, dict):
            issues.append(f"turn:{turn}:capture_evidence_missing")
            continue
        if (evidence.get("version") != 1 or not isinstance(evidence.get("source_id"), str)
                or not evidence["source_id"] or evidence.get("complete") is not True):
            issues.append(f"turn:{turn}:capture_incomplete")
        expected_public = [entry for entry in public if entry["turn"] == turn]
        public_digest = history_digest(expected_public)
        matches_public = evidence.get("public_digest") == public_digest
        if not matches_public:
            issues.append(f"turn:{turn}:public_source_changed")
        source_refs = [_source_ref(record) for record in sources if record["type"] != "private_segment"]
        matches_sources = _snapshot_bytes(evidence.get("source_records")) == _snapshot_bytes(source_refs)
        if not matches_sources:
            issues.append(f"turn:{turn}:source_evidence_changed")
        segments = {record["seq"]: record for record in sources if record["type"] == "private_segment"}
        expected = evidence.get("private_segments")
        if not isinstance(expected, list) or any(
                not isinstance(ref, dict) or type(ref.get("seq")) is not int
                or not isinstance(ref.get("digest"), str) or not isinstance(ref.get("provider"), str)
                or not isinstance(ref.get("required_runtimes"), list)
                or any(not isinstance(name, str) for name in ref["required_runtimes"]) for ref in expected):
            issues.append(f"turn:{turn}:private_requirements_unknown")
            continue
        if len(expected) != len({ref["seq"] for ref in expected}):
            issues.append(f"turn:{turn}:private_source_order_ambiguous")
        launches = [row for row in sources if row["type"] == "launch"]
        if (len(launches) == 1 and active_seq == end["seq"] and matches_public and matches_sources
                and type(evidence.get("version")) is int and evidence["version"] == 1
                and isinstance(evidence.get("source_id"), str) and evidence["source_id"]
                and evidence["source_id"] == launches[0].get("launch_id")
                and evidence.get("complete") is False and not expected):
            established = snapshot_public_source(saved, launches[0], end, public_digest)
            if established is not None:
                fact, update = established
                cli_public_sources.append(fact)
                cli_updates.append(update)
        for position, ref in enumerate(expected):
            if ref["seq"] in private_order:
                issues.append(f"turn:{turn}:private_source_order_ambiguous")
                continue
            private_order[ref["seq"]] = (turn, position)
            declared_private[ref["seq"]] = ref
            actual = segments.get(ref["seq"])
            if runtime in ref["required_runtimes"]:
                try:
                    matches = actual is not None and _segment_ref(actual) == ref
                except (KeyError, TypeError):
                    matches = False
                if not matches:
                    issues.append(f"turn:{turn}:required_private_material_missing_or_changed")

    compatible = []
    seen_sources = set()
    # Anchors count public non-assistant entries, as continuation-v2 does.
    # A claimed source turn must agree with that public position.
    turn_bounds = {}
    anchor_count = 0
    for entry in public:
        if entry["type"] == "user":
            turn_bounds[entry["turn"]] = [anchor_count + 1, None]
        if entry["type"] == "turn_end" and entry["turn"] in turn_bounds:
            turn_bounds[entry["turn"]][1] = anchor_count
        anchor_count += entry["type"] != "assistant"
    for record in saved:
        if record["type"] != "private_segment":
            continue
        segment = record.get("segment")
        source_turn = record.get("source_turn", record["turn"])
        if source_turn not in all_turns:
            issues.append(f"segment:{record['seq']}:source_turn_missing")
        if through_turn is not None and source_turn > through_turn:
            continue  # Current opaque capture is retained as source, not historical proof.
        declaration = declared_private.get(record["seq"])
        if _codex_source(record, "codex_request_admission"):
            try:
                partial = _partial_turn(saved, source_turn)
                _codex_accounted(saved, source_turn, _codex_receipts(saved, source_turn), partial)
            except (ValueError, KeyError, TypeError, IndexError, NativeHistoryUnavailable):
                issues.append(f"segment:{record['seq']}:request_admission_invalid")
            continue
        if _is_request_admission(record):
            try:
                receipt = _request_admission_for(saved, source_turn)
                if receipt is None or not _request_admission_accounted(saved, source_turn, *receipt):
                    issues.append(f"segment:{record['seq']}:request_admission_unaccounted")
            except (ValueError, KeyError, TypeError, IndexError, NativeHistoryUnavailable):
                issues.append(f"segment:{record['seq']}:request_admission_invalid")
            continue  # A request receipt is source authority, never response replay.
        if _is_partial_observation(record):
            try:
                partial = _partial_turn(saved, source_turn)
                imported = [r for r in saved if r["type"] == "history_import" and r["target_turn"] == source_turn]
                if len(imported) != 1 or imported[0].get("partial_observation") != partial:
                    issues.append(f"segment:{record['seq']}:partial_observation_unreconciled")
            except (ValueError, KeyError, TypeError, IndexError, NativeHistoryUnavailable):
                issues.append(f"segment:{record['seq']}:partial_observation_invalid")
            continue  # A partial observation is never completed-response replay material.
        try:
            checked = private_segment(**segment)
        except (TypeError, ValueError, KeyError):
            issues.append(f"segment:{record['seq']}:invalid_capture")
            continue
        inapplicable_blob = (declaration is not None and runtime not in declaration["required_runtimes"]
                             and "capture" not in record and checked["response"]["public"] == [])
        if not checked["complete"] and not inapplicable_blob:
            issues.append(f"segment:{record['seq']}:capture_incomplete")
        if declaration is not None and runtime not in declaration["required_runtimes"]:
            continue  # Applicability cannot turn an ordinary incomplete capture into proof.
        if declaration is None:
            if runtime in checked["required_runtimes"]:
                issues.append(f"segment:{record['seq']}:required_private_material_missing_or_changed")
            continue
        identity = (checked["provider"], checked["runtime"], checked["source_id"])
        if identity in seen_sources:
            issues.append(f"segment:{record['seq']}:duplicate_source_identity")
        seen_sources.add(identity)
        if (checked["provider"] != provider or checked["wire_format"] != wire_format
                or runtime not in checked["compatible_runtimes"]):
            issues.append(f"segment:{record['seq']}:incompatible_private_material")
            continue
        compatible.append({"seq": record["seq"], "source_turn": source_turn, **checked})

    # Capture append time is provenance, not conversation order. The evidence
    # owner supplies within-turn order; public source turns supply cross-turn order.
    compatible.sort(key=lambda segment: private_order[segment["seq"]])
    previous_anchor = -1
    for segment in compatible:
        anchor = segment["response"]["anchor"]
        bounds = turn_bounds.get(segment["source_turn"])
        if (bounds is None or bounds[1] is None or not bounds[0] <= anchor <= bounds[1]
                or anchor < previous_anchor):
            issues.append(f"segment:{segment['seq']}:invalid_response_order")
        previous_anchor = anchor

    # v3 output digests bind the source JSON field order. Keep source blobs in
    # that order; the snapshot digest itself still uses canonical JSON.
    continuations = json.loads(json.dumps(continuations or {}, ensure_ascii=False, allow_nan=False))
    owned_updates, context_issues = _owned_context(saved, continuations, all_public, cli_updates)
    issues.extend(context_issues)
    selected_continuation = None
    continuation_source_only = False
    for origin, continuation in continuations.items():
        declarations = [ref for ref in declared_private.values() if ref["provider"] == origin]
        if origin != provider or (declarations and not any(runtime in ref["required_runtimes"] for ref in declarations)):
            continue  # Preserve inapplicable source blobs without treating them as target requirements.
        if isinstance(continuation, dict) and continuation.get("version") in (3, 4):
            try:
                _validate_continuation_source(origin, continuation, all_public)
            except (KeyError, TypeError, ValueError, AttributeError):
                issues.append(f"continuation:{origin}:invalid_v{continuation['version']}_source")
                continue
            if continuation["version"] == 4:
                generations = {g["id"]: g for g in continuation["generations"]}
                responded = set()
                for response in continuation["responses"]:
                    identity = response["generation_id"]
                    if identity is None:
                        continue  # Exact retained v3 annotation, not a new codec claim.
                    responded.add(identity)
                    if generations[identity]["turn"] <= history_through_turn:
                        issue = ("codec_projection_unverified" if response.get("disposition", "complete") == "complete"
                                 else "response_incomplete")
                        marker = f"continuation:{origin}:{issue}"
                        if marker not in issues:
                            issues.append(marker)
                if any(g["turn"] <= history_through_turn and g["id"] not in responded
                       for g in generations.values()):
                    issues.append(f"continuation:{origin}:generation_unsettled")
        captured_sources = [record for record in saved
                            if record["type"] == "private_segment" and record["seq"] in private_order
                            and isinstance(record.get("segment"), dict)
                            and record["segment"].get("provider") == origin]
        captured_sources.sort(key=lambda record: private_order[record["seq"]])
        captured = [record["segment"].get("response") for record in captured_sources]
        expected = {"version": 2, "provider": origin, "responses": captured}
        is_versioned = isinstance(continuation, dict) and continuation.get("version") in (3, 4)
        comparison = continuation
        if is_versioned:
            comparison = {"version": 2, "provider": origin, "responses": [
                {key: response[key] for key in ("anchor", "public", "output")}
                for response in continuation.get("responses", [])
                if isinstance(response, dict) and all(key in response for key in ("anchor", "public", "output"))]}
            selected_continuation = continuation
        if through_turn is not None:
            if not turns:
                if is_versioned:
                    continuation_source_only = bool(continuation["input"] or continuation["responses"])
                continue  # Empty settled history has no historical opaque requirements.
            historical_limit = sum(entry["type"] != "assistant" for entry in public)
            current_limit = historical_limit + sum(entry["type"] != "assistant" for entry in current_exchange)
            current_anchors = set()
            for record in saved:
                if (record["type"] == "private_segment"
                        and record.get("source_turn", record["turn"]) > through_turn
                        and record.get("source_turn", record["turn"]) in all_turns
                        and isinstance(record.get("segment"), dict)
                        and record["segment"].get("provider") == origin):
                    response = record["segment"].get("response")
                    anchor = response.get("anchor") if isinstance(response, dict) else None
                    if type(anchor) is int and historical_limit < anchor <= current_limit:
                        current_anchors.add(anchor)
            if is_versioned and any(u.get("turn", 0) > through_turn for u in [
                    *continuation.get("updates", []), *continuation.get("protocol_updates", []),
                    *continuation.get("generations", [])]):
                continuation_source_only = True
            if isinstance(comparison, dict) and isinstance(comparison.get("responses"), list):
                # Only an explicit current source_turn and a current-range
                # anchor identify a source-only slot. Its body/signature is not
                # historical evidence; H4/H5 must validate it independently.
                if is_versioned and any(response.get("anchor") in current_anchors for response in comparison["responses"]):
                    continuation_source_only = True
                comparison = {**comparison, "responses": [
                    response for response in comparison["responses"]
                    if not (isinstance(response, dict) and type(response.get("anchor")) is int
                            and response["anchor"] in current_anchors)]}
        if comparison != expected:
            issues.append(f"continuation:{origin}:source_not_established")

    document = {
        "version": 1, "sequence": sequence, "provider": provider, "runtime": runtime,
        "through_turn": through_turn, "history_through_turn": history_through_turn,
        "current_exchange": current_exchange, "owned_context_updates": owned_updates,
        "continuation": selected_continuation, "continuation_source_only": continuation_source_only,
        "wire_format": wire_format, "public_history": public, "private_segments": compatible,
        "source_continuations": continuations,
        "source_private_segments": [record for record in saved if record["type"] == "private_segment"],
        # All source fingerprints, including foreign/unknown captures, survive projection.
        "source_records": [{"seq": record["seq"], "turn": record["turn"], "type": record["type"],
                            "digest": history_digest(record)} for record in saved],
        "issues": issues,
    }
    if cli_public_sources:
        document["cli_public_sources"] = cli_public_sources
    payload = json.dumps(document, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    return HistorySnapshot(sequence, history_digest(document), not issues, tuple(issues), payload)
