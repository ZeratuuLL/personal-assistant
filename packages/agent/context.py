"""Complete, inert public history for API requests and native handoffs.

Only known public envelopes are projected. Runtime launch data, private event
channels and provider continuation are never model input. Task payloads are
already public at the domain boundary and stay byte-for-byte equivalent as JSON:
do not recursively scrub keys or text that happen to resemble machine metadata.

Assistant segments are staged in memory and committed as end.history only after
success. Calls/results persist before settlement so a crash cannot erase an
uncertain action. Completed history replaces these incremental entries, avoiding
duplication while preserving their ordering around assistant segments.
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
    "tool_call": ("call_id", "name", "arguments"),
    "tool_result": ("call_id", "result", "outcome"),
    "turn_end": ("status",),
}


def public_entry(entry: dict) -> dict:
    """Copy an explicit public envelope; private sibling fields never cross.

    Callers supply the public result, not a whole dispatcher/transport envelope.
    Unsupported kinds fail explicitly, rather than silently losing task content.
    """
    kind = entry["type"]
    if kind not in _FIELDS:
        raise ValueError("unsupported public history entry")
    result = {"type": kind, **{key: copy.deepcopy(entry[key]) for key in _FIELDS[kind]}}
    if kind == "turn_end" and entry.get("error_code") is not None:
        result["error_code"] = entry["error_code"]
    return result


def public_history(records: list[dict], *, after_turn: int = 0) -> list[dict]:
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
        if end and end["status"] == "completed" and "history" in end:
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


def build_context(records: list[dict], *, current: Iterable[dict] = (), after_turn: int = 0,
                  max_input_tokens: int | None = None,
                  count_tokens: Callable[[list[dict]], int] | None = None) -> list[dict]:
    """Return every applicable item or fail; never summarize, drop or truncate.

    current contains the current in-memory exchange only if it is not already in
    records. The adapter supplies a count over its complete wire request (policy,
    loader declaration, opaque protocol items and output reserve included in its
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
        if entry.get("type") not in ("assistant", "tool_call") or public_entry(entry) != entry:
            raise ValueError("private response public entries must be exact assistant/call envelopes")
    # Canonical encoding rejects non-JSON data but never transforms opaque blocks.
    import json
    return json.loads(_snapshot_bytes({
        "provider": provider, "runtime": runtime, "wire_format": wire_format,
        "source_id": source_id, "compatible_runtimes": compatible, "required_runtimes": required,
        "response": response, "complete": complete,
    }))


def _turn_sources(records: list[dict], turn: int) -> list[dict]:
    kinds = {"user", "launch", "tool_call", "tool_result", "native_tool_start", "end"}
    return [record for record in records
            if (record["type"] in kinds and record["turn"] == turn)
            or (record["type"] == "private_segment" and record.get("source_turn", record["turn"]) == turn)]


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
    public = public_history([record for record in records if record["turn"] == turn])
    return {
        "version": 1, "source_id": source_id, "complete": complete,
        "public_digest": history_digest(public),
        "source_records": [_source_ref(record) for record in sources if record["type"] != "private_segment"],
        "private_segments": [_segment_ref(segments[seq]) for seq in sequences],
    }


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
        expected_public = public_history([record for record in saved if record["turn"] == turn])
        if evidence.get("public_digest") != history_digest(expected_public):
            issues.append(f"turn:{turn}:public_source_changed")
        if evidence.get("source_records") != [_source_ref(record) for record in sources
                                              if record["type"] != "private_segment"]:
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
        if declaration is not None and runtime not in declaration["required_runtimes"]:
            continue  # Explicitly inapplicable, even for another runtime of this provider.
        try:
            checked = private_segment(**segment)
        except (TypeError, ValueError, KeyError):
            issues.append(f"segment:{record['seq']}:invalid_capture")
            continue
        if declaration is None:
            if runtime in checked["required_runtimes"]:
                issues.append(f"segment:{record['seq']}:required_private_material_missing_or_changed")
            continue
        identity = (checked["provider"], checked["runtime"], checked["source_id"])
        if identity in seen_sources:
            issues.append(f"segment:{record['seq']}:duplicate_source_identity")
        seen_sources.add(identity)
        if not checked["complete"]:
            issues.append(f"segment:{record['seq']}:capture_incomplete")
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

    continuations = json.loads(_snapshot_bytes(continuations or {}))
    for origin, continuation in continuations.items():
        declarations = [ref for ref in declared_private.values() if ref["provider"] == origin]
        if origin != provider or (declarations and not any(runtime in ref["required_runtimes"] for ref in declarations)):
            continue  # Preserve inapplicable source blobs without treating them as target requirements.
        captured_sources = [record for record in saved
                            if record["type"] == "private_segment" and record["seq"] in private_order
                            and isinstance(record.get("segment"), dict)
                            and record["segment"].get("provider") == origin]
        captured_sources.sort(key=lambda record: private_order[record["seq"]])
        captured = [record["segment"].get("response") for record in captured_sources]
        expected = {"version": 2, "provider": origin, "responses": captured}
        comparison = continuation
        if through_turn is not None:
            if not turns:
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
            if isinstance(continuation, dict) and isinstance(continuation.get("responses"), list):
                # Only an explicit current source_turn and a current-range
                # anchor identify a source-only slot. Its body/signature is not
                # historical evidence; H4/H5 must validate it independently.
                comparison = {**continuation, "responses": [
                    response for response in continuation["responses"]
                    if not (isinstance(response, dict) and type(response.get("anchor")) is int
                            and response["anchor"] in current_anchors)]}
        if comparison != expected:
            issues.append(f"continuation:{origin}:source_not_established")

    document = {
        "version": 1, "sequence": sequence, "provider": provider, "runtime": runtime,
        "through_turn": through_turn, "history_through_turn": history_through_turn,
        "current_exchange": current_exchange,
        "wire_format": wire_format, "public_history": public, "private_segments": compatible,
        "source_continuations": continuations,
        "source_private_segments": [record for record in saved if record["type"] == "private_segment"],
        # All source fingerprints, including foreign/unknown captures, survive projection.
        "source_records": [{"seq": record["seq"], "turn": record["turn"], "type": record["type"],
                            "digest": history_digest(record)} for record in saved],
        "issues": issues,
    }
    payload = _snapshot_bytes(document)
    return HistorySnapshot(sequence, history_digest(document), not issues, tuple(issues), payload)
