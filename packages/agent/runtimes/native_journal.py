"""Authoritative native request reconstruction from acknowledged source captures.

Native request history is an observation, not completeness evidence. The app
snapshot and its retained projected prefixes supply the inert conversation.
"""
import copy
import json
import uuid

from ..api import wire
from ..api.transport import ProviderError
from ..context import NativeHistoryUnavailable, history_digest, private_segment, public_entry
from .. import native_partial
from ...domain_api.errors import not_started_summary
from ...domain_api.invoke import visible_definitions
from .base import HistorySnapshot, NativeCapture
from .native_protocol import NativeNames, NativeProtocolError, public_response

PROVIDER = "anthropic"
RUNTIME = "claude-code-local"
WIRE_FORMAT = "anthropic-native-v1"
PARAGRAPH = "\n\n"


def _same(left, right):
    return left == right and history_digest(left) == history_digest(right)


def _reference(record):
    return {"seq": record["seq"], "digest": history_digest(record)}


def _snapshot_from_document(document):
    return HistorySnapshot(document["sequence"], history_digest(document), not document["issues"],
                           tuple(document["issues"]), json.dumps(document, ensure_ascii=False).encode())


def normalized_response(response, names):
    public = public_response(response, names)
    for entry in public:
        if entry["type"] == "assistant":
            entry["text"] += PARAGRAPH
    return public


def _opaque(blocks):
    return any(block.get("type") in ("thinking", "redacted_thinking") for block in blocks)


def _anchor(history, turn):
    count = 0
    for entry in history:
        count += entry["type"] != "assistant"
        if entry["type"] == "user" and entry["turn"] == turn:
            return count
    raise NativeHistoryUnavailable()


def _visible_tools(history, anchor=None):
    if anchor is not None:
        if type(anchor) is not int or anchor < 0:
            raise NativeHistoryUnavailable()
        prefix, count = [], 0
        for entry in history:
            if entry["type"] != "assistant":
                if count == anchor:
                    break
                count += 1
            prefix.append(entry)
        if count != anchor:
            raise NativeHistoryUnavailable()
        history = prefix
    return [{**definition, "strict": False}
            for definition in visible_definitions(wire.loaded_skills(history))]


def _request_receipts(snapshot):
    """Validate source-only receipts without removing them from the snapshot."""
    receipts = {}
    refs = {r["seq"]: r for r in snapshot.source_records}
    history = snapshot.public_history + snapshot.current_exchange
    for record in snapshot.source_private_segments:
        data = record.get("capture", {})
        if data.get("source_response", {}).get("type") != native_partial.ADMISSION_TYPE:
            continue
        capture = NativeCapture.from_dict(data)
        source = capture.source_response
        generation = native_partial.validate_request_admission(source)
        pre = _snapshot_from_document(generation["admission"]["snapshot"])
        turn = generation["scope"]["turn"]
        segment = private_segment(**record["segment"])
        expected_response = {"anchor": sum(e["type"] != "assistant" for e in pre.public_history + pre.current_exchange),
                             "public": [], "output": []}
        if (record["turn"] != turn or record.get("source_turn", turn) != turn or turn in receipts
                or record["seq"] != pre.sequence + 1 or not pre.complete
                or pre.history_through_turn != turn - 1 or capture.declared_pair is not None
                or generation["admission"]["digest"] != pre.digest
                or refs[record["seq"]]["digest"] != history_digest(record)
                or (segment["provider"], segment["runtime"], segment["wire_format"]) != (PROVIDER, RUNTIME, WIRE_FORMAT)
                or segment["complete"] or segment["required_runtimes"] != []
                or segment["compatible_runtimes"] != [RUNTIME]
                or not _same(segment["response"], expected_response)
                or not _same(pre.source_records, snapshot.source_records[:pre.sequence])
                or not _same(pre.source_private_segments, [r for r in snapshot.source_private_segments if r["seq"] <= pre.sequence])
                or not _same(pre.public_history, [e for e in history if e["turn"] < turn])
                or not _same(pre.current_exchange, [e for e in history if e["type"] == "user" and e["turn"] == turn])
                or len(pre.current_exchange) != 1
                or any(r.get("source_turn", r["turn"]) == turn for r in pre.source_private_segments)
                or not _same(generation["prior_captures"], [_reference(r) for r in pre.source_private_segments if r["segment"]["complete"]])
                or capture.model != generation["request"]["model"]
                or capture.account_binding != generation["account_binding"]
                or not _same(capture.projected_prefix, {k: generation["request"][k] for k in ("system", "tools", "messages")})
                or not _same(capture.context_updates, generation["context_updates"])
                or not _same(capture.context_bindings, generation["context_bindings"])):
            raise NativeHistoryUnavailable()
        for key, kind in (("user", "user"), ("launch", "launch")):
            reference = source["user"] if key == "user" else generation["launch"]
            matches = [r for r in pre.source_records if r["turn"] == turn and r["type"] == kind]
            if len(matches) != 1 or not _same(reference, {k: matches[0][k] for k in ("seq", "digest")}):
                raise NativeHistoryUnavailable()
        receipts[turn] = (record, capture, pre)
    return receipts


def validate_partial_request(snapshot, *, model, account_binding, projected_prefix,
                             context_updates, context_bindings):
    """Compare a partial generation's request with independent admitted source.

    The caller supplies the validated admission snapshot, not a snapshot rebuilt
    from the partial observation. This function neither executes nor writes.
    An earlier engine receipt supplies the first launch bootstrap/clock. Its
    entire prefix is independently reconstructed from its preappend snapshot.
    """
    try:
        receipts = _request_receipts(snapshot)
        for _, capture, pre in receipts.values():
            _validate_partial_request(pre, model=capture.model, account_binding=capture.account_binding,
                projected_prefix=capture.projected_prefix, context_updates=capture.context_updates,
                context_bindings=capture.context_bindings, first=capture)
        return _validate_partial_request(snapshot, model=model, account_binding=account_binding,
            projected_prefix=projected_prefix, context_updates=context_updates, context_bindings=context_bindings,
            receipts=receipts)
    except (ValueError, KeyError, TypeError, AttributeError, NativeProtocolError, ProviderError):
        raise NativeHistoryUnavailable() from None


def _validate_partial_request(snapshot, *, model, account_binding, projected_prefix,
                              context_updates, context_bindings, receipts=None, first=None):
    def same(left, right):
        return left == right and history_digest(left) == history_digest(right)

    try:
        # Container validation is structural only, never the expected prefix.
        NativeCapture(model=model, account_binding=account_binding,
                      projected_prefix=projected_prefix, source_response={},
                      context_updates=tuple(context_updates), context_bindings=tuple(context_bindings))
        if not snapshot.complete:
            raise NativeHistoryUnavailable()
        current = snapshot.current_exchange
        turn = snapshot.history_through_turn + 1
        if (not current or current[0]["type"] != "user" or current[0]["turn"] != turn
                or any(e["turn"] != turn or e["type"] == "turn_end" for e in current)
                or sum(e["type"] == "user" for e in current) != 1):
            raise NativeHistoryUnavailable()
        history = snapshot.public_history + current
        names = NativeNames()
        records = {r["seq"]: r for r in snapshot.source_private_segments}
        refs = {r["seq"]: r for r in snapshot.source_records}
        selected = [records[s["seq"]] for s in snapshot.private_segments]
        selected += [r for r in snapshot.source_private_segments
                     if r.get("source_turn", r["turn"]) == turn]
        captures = []
        for record in selected:
            if history_digest(record) != refs[record["seq"]]["digest"]:
                raise NativeHistoryUnavailable()
            segment = private_segment(**record["segment"])
            if record.get("capture", {}).get("source_response", {}).get("type") == native_partial.ADMISSION_TYPE:
                if receipts is None or record not in [item[0] for item in receipts.values()]:
                    raise NativeHistoryUnavailable()
                continue
            if (not segment["complete"]
                    or (segment["provider"], segment["runtime"], segment["wire_format"])
                       != (PROVIDER, RUNTIME, WIRE_FORMAT)):
                raise NativeHistoryUnavailable()
            capture = NativeCapture.from_dict(record["capture"])
            response = segment["response"]
            if (capture.declared_pair is not None
                    or capture.source_response.get("model") != capture.model
                    or not same(capture.source_response["content"], response["output"])
                    or not same(normalized_response(capture.source_response, names), response["public"])
                    or not same(capture.projected_prefix["tools"], _visible_tools(history, response["anchor"]))):
                raise NativeHistoryUnavailable()
            captures.append((record.get("source_turn", record["turn"]), response, capture))
        active = [c for t, _, c in captures if t == turn]
        receipt = (receipts or {}).get(turn)
        if first is None and not active and receipt is None:
            raise NativeHistoryUnavailable()
        if active and active[-1].source_response.get("stop_reason") != "tool_use":
            raise NativeHistoryUnavailable()
        if receipt is not None:
            original = receipt[1]
            if model != original.model or not active and account_binding != original.account_binding:
                raise NativeHistoryUnavailable()
            if active:
                first_record = next(r for r in selected if r["segment"]["complete"]
                                    and r.get("source_turn", r["turn"]) == turn)
                identity = uuid.UUID(original.source_response["generation"]["id"]).hex
                if (first_record["segment"]["source_id"] != "native-response-" + identity
                        or active[0].account_binding != original.account_binding
                        or not _same(active[0].projected_prefix, original.projected_prefix)
                        or not _same(active[0].context_updates, original.context_updates)
                        or not _same(active[0].context_bindings, original.context_bindings)):
                    raise NativeHistoryUnavailable()
        if any(c.model != model for c in active):
            raise NativeHistoryUnavailable()
        captured_calls = [e for t, r, _ in captures if t == turn
                          for e in r["public"] if e["type"] == "tool_call"]
        actual_calls = [public_entry(e) for e in current if e["type"] == "tool_call"]
        if (len({e["call_id"] for e in captured_calls}) != len(captured_calls)
                or len(actual_calls) != len(captured_calls)
                or not same({e["call_id"]: e for e in captured_calls}, {e["call_id"]: e for e in actual_calls})):
            raise NativeHistoryUnavailable()
        latest = {t: c for t, _, c in captures}
        incompatible = [(t, c) for t, _, c in captures if _opaque(c.source_response["content"])
                        and (c.model != model or account_binding is None or c.account_binding != account_binding)]
        if any(t == turn or latest[t].source_response.get("stop_reason") == "tool_use"
               for t, _ in incompatible):
            raise NativeHistoryUnavailable()
        # Match ordinary launch reconstruction: incompatible optional historical
        # captures remain saved, while their public history is projected normally.
        retained = [(t, r, c) for t, r, c in captures if not incompatible or t == turn]
        authority = first or (receipt[1] if receipt else None)
        bootstrap_source = captures[0][2] if captures else authority
        bootstrap = {k: bootstrap_source.projected_prefix[k] for k in ("system", "tools")}
        updates = first.context_updates if first else snapshot.owned_context_updates
        if first is not None:
            older = [u for u in updates if u["turn"] < turn]
            if not _same(older, snapshot.owned_context_updates) or [u["turn"] for u in updates if u["turn"] >= turn] != [turn]:
                raise NativeHistoryUnavailable()
        state = {"version": 3, "provider": PROVIDER,
                 "target": {"runtime": RUNTIME, "model": model, "protocol": WIRE_FORMAT},
                 "bootstrap": bootstrap, "updates": [
                     {"turn": u["turn"], "anchor": _anchor(history, u["turn"]),
                      "item": {"role": "system", "content": u["text"]}} for u in updates],
                 "responses": [], "input": []}
        public = [public_entry(e) for e in history]
        for _, response, capture in retained:
            if not same(capture.projected_prefix["system"], bootstrap["system"]):
                raise NativeHistoryUnavailable()
            # Generic restoration has a missing-result fallback. An admitted
            # later native request requires actual source outcomes instead.
            for call in (e for e in response["public"] if e["type"] == "tool_call"):
                calls = [e for e in public if e["type"] == "tool_call" and e["call_id"] == call["call_id"]]
                results = [e for e in public if e["type"] == "tool_result" and e["call_id"] == call["call_id"]]
                if len(calls) != 1 or len(results) != 1 or not same(calls[0], call):
                    raise NativeHistoryUnavailable()
            state["responses"].append({**copy.deepcopy(response),
                "input": capture.projected_prefix["messages"], "output_digest": wire.digest(response["output"])})
            state["input"] = capture.projected_prefix["messages"]
        if not active and authority is not None:
            # This is an earlier acknowledged source, not the candidate under
            # validation. _restore still builds every message from public facts,
            # complete outputs and explicit clocks and checks the whole prefix.
            state["input"] = authority.projected_prefix["messages"]
        public, messages = wire.restore_native_anthropic(history, state,
            project_response=lambda blocks: normalized_response({"content": blocks}, names))
        expected = {"system": bootstrap["system"], "tools": _visible_tools(public), "messages": messages}
        bindings, cursor = [], 0
        for update in updates:
            users = [e for e in history if e["type"] == "user" and e["turn"] == update["turn"]]
            if len(users) != 1:
                raise NativeHistoryUnavailable()
            pair = [{"role": "user", "content": users[0]["text"]},
                    {"role": "system", "content": update["text"]}]
            while cursor + 1 < len(messages) and not same(messages[cursor:cursor + 2], pair):
                cursor += 1
            if cursor + 1 >= len(messages):
                raise NativeHistoryUnavailable()
            bindings.append({"turn": update["turn"], "user_message_index": cursor,
                             "update_message_index": cursor + 1})
            cursor += 2
        # Bindings/updates are independent saved declarations, not values read
        # from the candidate request being tested.
        if (not same(projected_prefix, expected) or not same(list(context_updates), updates)
                or not same(list(context_bindings), bindings)):
            raise NativeHistoryUnavailable()
    except (ValueError, KeyError, TypeError, AttributeError, NativeProtocolError, ProviderError):
        raise NativeHistoryUnavailable() from None


def _prepare_partial_snapshot(services, snapshot, *, turn, validate_captures):
    """Propose source text to the authoritative import/attest callbacks only.

    The reader must already have classified the complete observation, witness
    and seal as valid-but-unreconciled. This owner never certifies them from a
    partial candidate or turns an arbitrary incomplete snapshot into authority.
    """
    previous = turn - 1
    sources = [r for r in snapshot.source_private_segments if r.get("source_turn", r["turn"]) == previous]
    partials = [r for r in sources if r.get("capture", {}).get("source_response", {}).get("type") == native_partial.TYPE]
    if not partials:
        return None
    if len(partials) != 1:
        raise NativeHistoryUnavailable()
    record = partials[0]
    expected_issues = {f"turn:{previous}:capture_incomplete", f"segment:{record['seq']}:partial_observation_unreconciled"}
    if set(snapshot.issues) != expected_issues:
        raise NativeHistoryUnavailable()
    refs = snapshot.source_records
    selected = [r for r in refs if r["turn"] == previous]
    if any(sum(r["type"] == kind for r in selected) != 1
           for kind in ("launch", "stop", "native_text_witness", "admission_seal", "end")):
        raise NativeHistoryUnavailable()
    end = next(r for r in selected if r["type"] == "end")
    if any(r["seq"] > end["seq"] and r["type"] in ("history_import", "history_evidence") for r in refs):
        raise NativeHistoryUnavailable()
    source = record["capture"]["source_response"]
    observed = native_partial.validate_observation(source)
    generation = source["generation"]
    admitted = _snapshot_from_document(generation["admission"]["snapshot"])
    if (generation["scope"]["turn"] != previous
            or not _same(admitted.source_records, refs[:admitted.sequence])
            or not _same(admitted.source_private_segments, [r for r in snapshot.source_private_segments if r["seq"] <= admitted.sequence])):
        raise NativeHistoryUnavailable()
    capture = NativeCapture.from_dict(record["capture"])
    validate_partial_request(admitted, model=capture.model, account_binding=capture.account_binding,
        projected_prefix=capture.projected_prefix, context_updates=capture.context_updates,
        context_bindings=capture.context_bindings)
    validate_captures(snapshot)
    entries = [public_entry(e) for e in snapshot.public_history if e["turn"] == previous]
    if (not entries or entries[0]["type"] != "user" or entries[-1]["type"] != "turn_end"
            or entries[-1]["status"] not in ("cancelled", "interrupted")
            or any(e["type"] == "assistant" for e in entries)):
        raise NativeHistoryUnavailable()
    original = copy.deepcopy(entries)
    cursor = 0
    anchor = sum(e["type"] != "assistant" for e in snapshot.public_history if e["turn"] < previous)
    by_seq = {r["seq"]: r for r in refs}
    for saved in sources:
        if history_digest(saved) != by_seq[saved["seq"]]["digest"]:
            raise NativeHistoryUnavailable()
        response = saved["segment"]["response"]
        kind = saved.get("capture", {}).get("source_response", {}).get("type")
        if kind == native_partial.ADMISSION_TYPE:
            continue
        if saved is record:
            if not _same(response["public"], observed["public"]):
                raise NativeHistoryUnavailable()
        elif not saved["segment"]["complete"]:
            raise NativeHistoryUnavailable()
        while anchor < response["anchor"] and cursor < len(entries) - 1:
            anchor += entries[cursor]["type"] != "assistant"
            cursor += 1
        if anchor != response["anchor"]:
            raise NativeHistoryUnavailable()
        for entry in response["public"]:
            if entry["type"] == "assistant":
                entries.insert(cursor, copy.deepcopy(entry)); cursor += 1
            elif entry["type"] == "tool_call":
                matches = [i for i, actual in enumerate(entries)
                           if actual["type"] == "tool_call" and actual["call_id"] == entry["call_id"]]
                results = [e for e in entries if e["type"] == "tool_result" and e["call_id"] == entry["call_id"]]
                if (len(matches) != 1 or matches[0] < cursor or len(results) != 1
                        or not _same(entries[matches[0]], entry)):
                    raise NativeHistoryUnavailable()
                while cursor <= matches[0]:
                    anchor += entries[cursor]["type"] != "assistant"
                    cursor += 1
            else:
                raise NativeHistoryUnavailable()
    if not _same([e for e in entries if e["type"] != "assistant"], original):
        raise NativeHistoryUnavailable()
    sequences = tuple(r["seq"] for r in sources)
    source_id = f"{RUNTIME}-partial-{previous}-{snapshot.digest}"
    services.import_public_history(target_turn=previous, source_id=source_id, entries=tuple(entries),
        capture_sequences=sequences, through_seq=snapshot.sequence, refines=())
    services.attest_history(target_turn=previous, source_id=source_id, complete=True,
        segment_sequences=sequences, supersedes=end["seq"])
    refreshed = services.refresh_snapshot(provider=PROVIDER, wire_format=WIRE_FORMAT)
    actual = [public_entry(e) for e in refreshed.public_history if e["turn"] == previous]
    if (not refreshed.complete or refreshed.history_through_turn != previous
            or not _same(actual, entries) or not _same(refreshed.source_records[:len(refs)], refs)):
        raise NativeHistoryUnavailable()
    return refreshed


def prepare_snapshot(services, *, turn, provider, runtime, wire_format, validate_captures):
    """Propose only a sealed previous turn's missing outcomes to the Store.

    Fingerprints are not admission evidence. The import callback alone validates
    the full seal and excludes admitted identities under the Store lock. Neither
    callback's return authorizes forwarding: only the refreshed snapshot does.
    """
    try:
        snapshot = services.refresh_snapshot(provider=provider, wire_format=wire_format)
    except ValueError:
        raise NativeHistoryUnavailable() from None
    if snapshot.history_through_turn != turn - 1:
        raise NativeHistoryUnavailable()
    if snapshot.complete:
        return snapshot
    previous = turn - 1
    if (provider, runtime, wire_format) == (PROVIDER, RUNTIME, WIRE_FORMAT):
        try:
            partial = _prepare_partial_snapshot(services, snapshot, turn=turn, validate_captures=validate_captures)
            if partial is not None:
                return partial
        except (ValueError, KeyError, TypeError, NativeProtocolError):
            raise NativeHistoryUnavailable() from None
    if previous < 1 or not snapshot.issues or set(snapshot.issues) != {f"turn:{previous}:capture_incomplete"}:
        raise NativeHistoryUnavailable()
    try:
        refs = snapshot.source_records
        selected = [r for r in refs if r["turn"] == previous]
        if any(sum(r["type"] == kind for r in selected) != 1
               for kind in ("launch", "admission_seal", "end")):
            raise NativeHistoryUnavailable()
        end = next(r for r in selected if r["type"] == "end")
        # Their target is deliberately private. Do not guess which older turn
        # a later import/evidence record belongs to, or retry a partial repair.
        if any(r["seq"] > end["seq"] and r["type"] in ("history_import", "history_evidence") for r in refs):
            raise NativeHistoryUnavailable()
        sources = [r for r in snapshot.source_private_segments
                   if r.get("source_turn", r["turn"]) == previous]
        segments = [s for s in snapshot.private_segments if s["source_turn"] == previous]
        by_seq = {r["seq"]: r for r in refs}
        replay_sources = []
        if not sources or not segments:
            raise NativeHistoryUnavailable()
        for record in sources:
            segment = record["segment"]
            if (history_digest(record) != by_seq[record["seq"]]["digest"]
                    or (segment["provider"], segment["runtime"], segment["wire_format"]) != (provider, runtime, wire_format)):
                raise NativeHistoryUnavailable()
            if ((provider, runtime, wire_format) == ("openai", "codex-local", "openai-native-v1")
                    and record.get("capture", {}).get("source_response", {}).get("type") == "codex_request_admission"):
                from .codex_partial import validate_request_admission
                capture = NativeCapture.from_dict(record["capture"])
                validate_request_admission(capture.source_response)
                checked = private_segment(**segment)
                if (capture.declared_pair != (provider, wire_format)
                        or checked["complete"] or checked["required_runtimes"]
                        or checked["compatible_runtimes"] != [runtime]
                        or checked["response"]["public"] or checked["response"]["output"]):
                    raise NativeHistoryUnavailable()
                # Shape and fingerprints only authorize a proposal. Store's
                # import validates the actual fenced receipt/request and its
                # complete response under lock before writing anything.
                continue
            if ((provider, runtime, wire_format) == (PROVIDER, RUNTIME, WIRE_FORMAT)
                    and record.get("capture", {}).get("source_response", {}).get("type") == "native_request_admission"):
                capture = NativeCapture.from_dict(record["capture"])
                native_partial.validate_request_admission(capture.source_response)
                checked = private_segment(**segment)
                if (capture.declared_pair is not None
                        or checked["complete"] or checked["required_runtimes"]
                        or checked["compatible_runtimes"] != [runtime]
                        or checked["response"]["public"] or checked["response"]["output"]):
                    raise NativeHistoryUnavailable()
                # Retain the source-only receipt in the proposal. Store checks
                # its actual preappend history and matching first response;
                # this shape check cannot establish admission or completeness.
                continue
            if not segment["complete"]:
                raise NativeHistoryUnavailable()
            replay_sources.append(record)
        if (len(replay_sources) != len(segments)
                or {r["seq"] for r in replay_sources} != {s["seq"] for s in segments}):
            raise NativeHistoryUnavailable()
        if [s["response"]["anchor"] for s in segments] != sorted(s["response"]["anchor"] for s in segments):
            raise NativeHistoryUnavailable()
        validate_captures(snapshot)
        entries = [public_entry(e) for e in snapshot.public_history if e["turn"] == previous]
        if not entries or entries[0]["type"] != "user" or entries[-1]["type"] != "turn_end":
            raise NativeHistoryUnavailable()
        calls = [e for s in segments for e in s["response"]["public"] if e["type"] == "tool_call"]
        ids = [c["call_id"] for c in calls]
        if len(set(ids)) != len(ids):
            raise NativeHistoryUnavailable()
        known = [e for e in entries if e["type"] == "tool_call"]
        if any(e["call_id"] not in ids for e in known):
            raise NativeHistoryUnavailable()
        missing = []
        for call in calls:
            matches = [e for e in known if e["call_id"] == call["call_id"]]
            results = [e for e in entries if e["type"] == "tool_result" and e["call_id"] == call["call_id"]]
            if not matches and not results:
                missing.append(call)
            elif (len(matches) != 1 or len(results) != 1
                  or history_digest(matches[0]) != history_digest(call)):
                raise NativeHistoryUnavailable()
        last = [e for e in segments[-1]["response"]["public"] if e["type"] == "tool_call"]
        missing_ids = {e["call_id"] for e in missing}
        if not missing or not missing_ids <= {e["call_id"] for e in last}:
            raise NativeHistoryUnavailable()
        # Preserve every recorded entry's order, including admitted uncertainty.
        # Insert missing proposals in captured order, before their next recorded
        # sibling (or the end); their canonical outcomes follow before the end.
        for index, call in enumerate(last):
            if call["call_id"] not in missing_ids:
                continue
            following = {e["call_id"] for e in last[index + 1:] if e["call_id"] not in missing_ids}
            position = next((i for i, e in enumerate(entries)
                             if e["type"] == "tool_call" and e["call_id"] in following), len(entries) - 1)
            entries.insert(position, copy.deepcopy(call))
        entries[-1:-1] = [{"type": "tool_result", "call_id": call["call_id"],
                           "result": not_started_summary(), "outcome": "cancelled"} for call in missing]
        sequences = tuple(r["seq"] for r in sources)
        source_id = f"{runtime}-sealed-{previous}-{snapshot.digest}"
        services.import_public_history(target_turn=previous, source_id=source_id,
            entries=tuple(entries), capture_sequences=sequences, through_seq=snapshot.sequence, refines=())
        services.attest_history(target_turn=previous, source_id=source_id, complete=True,
            segment_sequences=sequences, supersedes=end["seq"])
        refreshed = services.refresh_snapshot(provider=provider, wire_format=wire_format)
        actual = [public_entry(e) for e in refreshed.public_history if e["turn"] == previous]
        if (not refreshed.complete or refreshed.history_through_turn != previous
                or history_digest(actual) != history_digest(entries)
                or refreshed.source_records[:len(refs)] != refs):
            raise NativeHistoryUnavailable()
        return refreshed
    except (ValueError, KeyError, TypeError, NativeProtocolError):
        raise NativeHistoryUnavailable() from None


class NativeJournal:
    """One launch, bound to runner-owned storage and invocation services."""
    def __init__(self, services, *, turn, expected_model, policy, context_update, names=None):
        if not isinstance(expected_model, str) or not expected_model:
            raise NativeHistoryUnavailable()
        self.expected_model = expected_model
        self.services, self.turn = services, turn
        self.names = NativeNames() if names is None else names
        self.policy, self.update = policy, context_update
        self.sequences = []
        self.body = None
        self.response = None
        self.pending = []
        self.bindings = []
        self.updates = []
        self.model = None
        self.account_binding = None
        self.request_account_binding = None
        self.admission = None
        self.request_admission = None
        self.generation = None
        self.admitted_generations = 0
        self.admission_failed = False
        self.partial_sequence = None
        self.input_rejected = False
        self.source_id = "native-launch-" + uuid.uuid4().hex
        if services.inspect_snapshot is None:
            raise NativeHistoryUnavailable()
        self.snapshot = prepare_snapshot(services, turn=turn, provider=PROVIDER, runtime=RUNTIME,
                                         wire_format=WIRE_FORMAT, validate_captures=self._captures)
        users = [record for record in self.snapshot.source_records
                 if record["turn"] == turn and record["type"] == "user"]
        if len(users) != 1:
            raise NativeHistoryUnavailable()
        self.input_binding = {"launch": self.source_id, "user": users[0]}
        self.historical = self.snapshot.public_history
        current = self.snapshot.current_exchange
        if len(current) != 1 or current[0]["type"] != "user" or current[0]["turn"] != turn:
            raise NativeHistoryUnavailable()
        self.user_text = current[0]["text"]
        self.initial_history = self.historical + current
        self.captures = self._captures(self.snapshot)

    def _snapshot(self):
        snapshot = self.services.refresh_snapshot(provider=PROVIDER, wire_format=WIRE_FORMAT)
        if not snapshot.complete or snapshot.history_through_turn != self.turn - 1:
            raise NativeHistoryUnavailable()
        return snapshot

    def _captures(self, snapshot):
        records = {record["seq"]: record for record in snapshot.source_private_segments}
        captures = []
        for segment in snapshot.private_segments:
            record = records[segment["seq"]]
            data = record.get("capture")
            if data is None:
                if _opaque(segment["response"]["output"]):
                    raise NativeHistoryUnavailable()
                continue
            capture = NativeCapture.from_dict(data)
            if (capture.source_response.get("content") != segment["response"]["output"]
                    or normalized_response(capture.source_response, self.names) != segment["response"]["public"]):
                raise NativeHistoryUnavailable()
            # Retain the structural checks above; additionally reject Python's
            # bool/int equality where the captured JSON types differ.
            if (history_digest(capture.source_response.get("content")) != history_digest(segment["response"]["output"])
                    or history_digest(normalized_response(capture.source_response, self.names)) != history_digest(segment["response"]["public"])):
                raise NativeHistoryUnavailable()
            captures.append((segment, capture))
        return captures

    def _initial(self, model):
        bootstrap = wire.bootstrap(PROVIDER, self.policy)
        state = None
        updates = list(self.snapshot.owned_context_updates)
        captures = self.captures
        # Visibility belongs to each original request, not the later restored
        # conversation. Validate even optional captures that cannot be reused.
        for segment, capture in captures:
            if capture.projected_prefix["tools"] != _visible_tools(
                    self.initial_history, segment["response"]["anchor"]):
                raise NativeHistoryUnavailable()
        latest = {segment["source_turn"]: capture for segment, capture in captures}
        incompatible = any(_opaque(capture.source_response["content"]) and (
            capture.model != model or self.account_binding is None
            or capture.account_binding != self.account_binding) for _, capture in captures)
        if incompatible:
            # Required phase comes from retained responses, never from native
            # omission or an unknown account marker. Optional source stays saved.
            if any(_opaque(capture.source_response["content"]) and
                   latest[segment["source_turn"]].source_response.get("stop_reason") == "tool_use"
                   for segment, capture in captures):
                raise NativeHistoryUnavailable()
            captures = []
        target = {"runtime": RUNTIME, "model": model, "protocol": WIRE_FORMAT}
        if self.captures:
            first = self.captures[0][1].projected_prefix
            bootstrap = {"system": first["system"], "tools": first["tools"]}
        if captures:
            state = {"version": 3, "provider": PROVIDER, "target": target,
                     "bootstrap": copy.deepcopy(bootstrap), "updates": [],
                     "responses": [], "input": []}
            for segment, capture in captures:
                if capture.model != model and _opaque(capture.source_response["content"]):
                    raise NativeHistoryUnavailable()
                prefix = capture.projected_prefix
                if prefix["system"] != bootstrap["system"]:
                    raise NativeHistoryUnavailable()
                response = copy.deepcopy(segment["response"])
                response.update(input=prefix["messages"], output_digest=wire.digest(response["output"]))
                state["responses"].append(response)
                state["input"] = copy.deepcopy(prefix["messages"])
            # Only declarations retained in this source belong to its captured
            # prefix. Neutral later declarations are merged separately below.
            for update in captures[-1][1].context_updates:
                state["updates"].append({
                    "turn": update["turn"], "anchor": _anchor(self.initial_history, update["turn"]),
                    "item": {"role": "system", "content": update["text"]}})
        if any(update["turn"] >= self.turn for update in updates):
            raise NativeHistoryUnavailable()
        try:
            public, messages, state = wire.initial_native_anthropic(
                self.initial_history, state, target=target, bootstrap=bootstrap,
                turn=self.turn, context_update=self.update, owned_context_updates=updates,
                project_response=lambda blocks: normalized_response({"content": blocks}, self.names))
        except ProviderError:
            raise NativeHistoryUnavailable() from None
        self.updates = [{"turn":u["turn"],"text":u["item"]["content"]} for u in state["updates"]]
        # Explicit context positions are recovered from ordered user/turn facts,
        # not from path-like or timestamp-like user strings.
        cursor = 0
        for update in self.updates:
            user = next(e for e in self.initial_history if e["type"]=="user" and e["turn"]==update["turn"])
            while cursor < len(messages):
                if (messages[cursor]=={"role":"user","content":user["text"]}
                        and cursor+1<len(messages) and messages[cursor+1]=={"role":"system","content":update["text"]}):
                    self.bindings.append({"turn":update["turn"],"user_message_index":cursor,"update_message_index":cursor+1})
                    cursor += 2
                    break
                cursor += 1
            else:
                raise NativeHistoryUnavailable()
        self.public = public
        return bootstrap,messages

    def validate_input(self, receipt):
        if (self.input_rejected or not isinstance(receipt, dict)
                or set(receipt) != {"binding", "count", "origin", "text", "forbidden"}
                or receipt["binding"] != self.input_binding
                or type(receipt["count"]) is not int or receipt["count"] != 1
                or receipt["origin"] != {"kind": "sdk"}
                or receipt["text"] != self.user_text or receipt["forbidden"] != []):
            self.input_rejected = True
            raise NativeHistoryUnavailable()

    def inspect(self):
        snapshot = self.services.inspect_snapshot(provider=PROVIDER, wire_format=WIRE_FORMAT)
        if not snapshot.complete or snapshot.history_through_turn != self.turn - 1:
            raise NativeHistoryUnavailable()
        return snapshot

    def assemble(self, native_body, *, input_receipt, account_binding=None):
        if not isinstance(native_body,dict) or not isinstance(native_body.get("model"),str):
            raise NativeProtocolError()
        # Current input ownership comes from the engine-stamped SDK submission,
        # not concatenated send-time attachments or reminder/path text patterns.
        self.validate_input(input_receipt)
        snapshot = self._snapshot()
        if snapshot.public_history != self.historical:
            raise NativeHistoryUnavailable()
        if self.model is None:
            if native_body["model"] != self.expected_model:
                raise NativeHistoryUnavailable()
            self.account_binding = account_binding
            self.model = native_body["model"]
            bootstrap,messages = self._initial(self.model)
            public = self.public
        else:
            if native_body["model"] != self.model or self.response is None:
                raise NativeHistoryUnavailable()
            retained_opaque = _opaque(self.response["content"]) or any(
                message.get("role") == "assistant" and isinstance(message.get("content"), list)
                and _opaque(message["content"]) for message in self.body["messages"])
            if (retained_opaque and self.account_binding is not None and account_binding is not None
                    and self.account_binding != account_binding):
                raise NativeHistoryUnavailable()
            bootstrap = {key:copy.deepcopy(self.body[key]) for key in ("system","tools")}
            messages = copy.deepcopy(self.body["messages"])
            messages.append({"role":"assistant","content":copy.deepcopy(self.response["content"])})
            public = self.public + normalized_response(self.response, self.names)
            results = []
            current = snapshot.current_exchange
            for call in self.pending:
                matches = [e for e in current if e["type"]=="tool_call" and e["call_id"]==call["call_id"]]
                outcomes = [e for e in current if e["type"]=="tool_result" and e["call_id"]==call["call_id"]]
                if len(matches)!=1 or len(outcomes)!=1 or public_entry(matches[0])!={"type":"tool_call",**call}:
                    raise NativeHistoryUnavailable()
                result=outcomes[0]
                public.append(public_entry(result))
                results.append({"type":"tool_result","tool_use_id":call["call_id"],
                                "content":wire.result_text(result),"is_error":result["outcome"]!="completed"})
            if results:
                messages.append({"role":"user","content":results})
            elif self.response.get("stop_reason") != "tool_use":
                raise NativeHistoryUnavailable()
        body = copy.deepcopy(native_body)
        body.update(system=copy.deepcopy(bootstrap["system"]),tools=_visible_tools(public),messages=messages)
        body.pop("metadata",None)
        # Request options are native-owned; no hidden tool/search/code catalogs
        # may survive outside the explicitly reconstructed system/tools/messages.
        allowed={"model","messages","system","tools","max_tokens","thinking","context_management",
                 "output_config","stream","temperature","top_p","top_k","stop_sequences","service_tier","speed","tool_choice"}
        if set(body)-allowed:
            raise NativeHistoryUnavailable()
        if body.get("tool_choice",{"type":"auto"})!={"type":"auto"}:
            raise NativeHistoryUnavailable()
        for edit in body.get("context_management",{}).get("edits",[]):
            if edit!={"type":"clear_thinking_20251015","keep":"all"}:
                raise NativeHistoryUnavailable()
        if self.body is not None and (body["system"]!=self.body["system"]
                or body["messages"][:len(self.body["messages"])]!=self.body["messages"]):
            raise NativeHistoryUnavailable()
        # Unknown observations do not erase a known boundary for material
        # retained in this uninterrupted loop. Captures still record only the
        # current request's observed marker, never an inferred identity.
        if account_binding is not None:
            self.account_binding = account_binding
        self.request_account_binding = account_binding
        self.public = public
        self.body,self.response,self.pending = body,None,[]
        self.admission = None
        return copy.deepcopy(body)

    def admit_request(self, expected_digest):
        snapshot = self._snapshot()
        if snapshot.digest != expected_digest or snapshot.public_history != self.historical:
            raise NativeHistoryUnavailable()
        self.admission = snapshot

    def admit_generation(self, expected_digest, scope):
        """Persist the first engine request, then admit its exact readback only."""
        try:
            if (self.admission_failed or self.body is None
                    or self.admitted_generations != len(self.sequences)):
                raise NativeHistoryUnavailable()
            self.admit_request(expected_digest)
            snapshot = self.admission
            if (scope.get("turn") != self.turn or set(scope) != {"conversation_id", "turn", "launch_id"}
                    or any(not isinstance(scope[k], str) or not scope[k] for k in ("conversation_id", "launch_id"))):
                raise NativeHistoryUnavailable()
            launches = [r for r in snapshot.source_records if r["turn"] == self.turn and r["type"] == "launch"]
            users = [r for r in snapshot.source_records if r["turn"] == self.turn and r["type"] == "user"]
            if len(launches) != 1 or len(users) != 1:
                raise NativeHistoryUnavailable()
            generation = {"id": str(uuid.uuid4()), "ordinal": self.admitted_generations + 1,
                "scope": copy.deepcopy(scope), "launch": {k: launches[0][k] for k in ("seq", "digest")},
                "request": copy.deepcopy(self.body), "request_digest": history_digest(self.body),
                "admission": {"sequence": snapshot.sequence, "digest": snapshot.digest,
                              "snapshot": json.loads(snapshot.payload)},
                "prior_captures": [_reference(r) for r in snapshot.source_private_segments if r["segment"]["complete"]],
                "account_binding": self.request_account_binding, "context_updates": copy.deepcopy(self.updates),
                "context_bindings": copy.deepcopy(self.bindings)}
            if self.request_admission is None:
                if self.admitted_generations or self.sequences:
                    raise NativeHistoryUnavailable()
                source = native_partial.make_request_admission(generation=generation,
                    user={k: users[0][k] for k in ("seq", "digest")})
                capture = NativeCapture(model=self.model,
                    projected_prefix={k: self.body[k] for k in ("system", "tools", "messages")},
                    source_response=source, context_updates=tuple(self.updates), context_bindings=tuple(self.bindings),
                    account_binding=self.request_account_binding)
                fields = dict(provider=PROVIDER, wire_format=WIRE_FORMAT,
                    source_id="native-request-" + uuid.UUID(generation["id"]).hex,
                    compatible_runtimes=(RUNTIME,), required_runtimes=(), complete=False,
                    response={"anchor": sum(e["type"] != "assistant" for e in snapshot.public_history + snapshot.current_exchange),
                              "public": [], "output": []})
                sequence = self.services.append_segment(**fields, capture=capture)
                if type(sequence) is not int or sequence != snapshot.sequence + 1:
                    raise NativeHistoryUnavailable()
                record = {"seq": sequence, "turn": self.turn, "type": "private_segment", "source_turn": self.turn,
                          "segment": private_segment(runtime=RUNTIME, **fields), "capture": capture.to_dict()}
                refreshed = self._snapshot()
                expected = json.loads(snapshot.payload)
                expected["sequence"] = sequence
                expected["source_private_segments"].append(record)
                expected["source_records"].append({"seq": sequence, "turn": self.turn,
                                                   "type": "private_segment", "digest": history_digest(record)})
                expected["owned_context_updates"] = copy.deepcopy(self.updates)
                if not _same(json.loads(refreshed.payload), expected):
                    raise NativeHistoryUnavailable()
                self.request_admission = _reference(record)
                self.admission = refreshed
                generation["admission"] = {"sequence": refreshed.sequence, "digest": refreshed.digest,
                                            "snapshot": json.loads(refreshed.payload)}
            if self.request_admission is None:
                raise NativeHistoryUnavailable()
            current_receipts = _request_receipts(self.admission)
            owned = current_receipts.get(self.turn)
            if (owned is None or not _same(_reference(owned[0]), self.request_admission)
                    or not _same(owned[1].source_response["generation"]["scope"], scope)):
                raise NativeHistoryUnavailable()
            validate_partial_request(self.admission, model=self.model,
                account_binding=self.request_account_binding,
                projected_prefix={k: self.body[k] for k in ("system", "tools", "messages")},
                context_updates=self.updates, context_bindings=self.bindings)
            self.generation = generation
            self.admitted_generations += 1
        except Exception:
            self.admission_failed = True
            self.admission = None
            raise

    def capture(self,response):
        if self.body is None or self.response is not None or response.get("model")!=self.model:
            raise NativeHistoryUnavailable()
        snapshot=self.admission
        if snapshot is None or snapshot.public_history!=self.historical:
            raise NativeHistoryUnavailable()
        current=snapshot.current_exchange
        anchor=sum(e["type"]!="assistant" for e in self.historical+current)
        public=normalized_response(response,self.names)
        capture=NativeCapture(model=self.model,projected_prefix={k:copy.deepcopy(self.body[k]) for k in ("system","tools","messages")},
            source_response=response,context_updates=tuple(self.updates),context_bindings=tuple(self.bindings),
            account_binding=self.request_account_binding)
        identity = uuid.UUID(self.generation["id"]).hex if self.generation is not None and self.generation["ordinal"] == 1 else uuid.uuid4().hex
        sequence=self.services.append_segment(provider=PROVIDER,wire_format=WIRE_FORMAT,
            source_id="native-response-"+identity,compatible_runtimes=(RUNTIME,),required_runtimes=(RUNTIME,),
            response={"anchor":anchor,"public":public,"output":response["content"]},complete=True,capture=capture)
        self.sequences.append(sequence)
        self.response=copy.deepcopy(response)
        self.pending=[{key:entry[key] for key in ("call_id","name","arguments")} for entry in public if entry["type"]=="tool_call"]

    def stop_reference(self):
        """Observe an already durable Stop after this exact request admission."""
        if self.generation is None or self.admission is None:
            raise NativeHistoryUnavailable()
        snapshot = self.inspect()
        refs = snapshot.source_records
        if not _same(refs[:len(self.admission.source_records)], self.admission.source_records):
            raise NativeHistoryUnavailable()
        stops = [r for r in refs if r["turn"] == self.turn and r["type"] == "stop"
                 and r["seq"] > self.admission.sequence]
        if len(stops) != 1:
            raise NativeHistoryUnavailable()
        return {k: stops[0][k] for k in ("seq", "digest")}

    def capture_partial(self, *, raw, fragment_id, stop):
        """Called only after the gateway closes admission and joins handlers."""
        if (self.partial_sequence is not None or self.request_admission is None or self.generation is None
                or self.admission_failed or self.admitted_generations != len(self.sequences) + 1
                or not _same(self.stop_reference(), stop)):
            raise NativeHistoryUnavailable()
        before = self.inspect()
        current = [r for r in before.source_private_segments if r.get("source_turn", r["turn"]) == self.turn]
        expected_sequences = sorted([self.request_admission["seq"], *self.sequences])
        if [r["seq"] for r in current] != expected_sequences:
            raise NativeHistoryUnavailable()
        source = native_partial.make_observation(generation=self.generation, raw=raw,
            fragment_id=fragment_id, request_admission=self.request_admission,
            closure={"reason": "stop", "stop": stop, "http_status": 200,
                     "admission_closed": True, "handler_ended": True,
                     "admitted_request_count": self.admitted_generations})
        generation = self.generation
        capture = NativeCapture(model=generation["request"]["model"],
            projected_prefix={k: generation["request"][k] for k in ("system", "tools", "messages")},
            source_response=source, context_updates=tuple(generation["context_updates"]),
            context_bindings=tuple(generation["context_bindings"]), account_binding=generation["account_binding"])
        fields = dict(provider=PROVIDER, wire_format=WIRE_FORMAT,
            source_id="native-partial-" + uuid.UUID(generation["id"]).hex,
            compatible_runtimes=(RUNTIME,), required_runtimes=(), complete=False,
            response={"anchor": sum(e["type"] != "assistant" for e in self.admission.public_history + self.admission.current_exchange),
                      "public": source["observation"]["public"], "output": []})
        sequence = self.services.append_segment(**fields, capture=capture)
        if type(sequence) is not int or sequence != before.sequence + 1:
            raise NativeHistoryUnavailable()
        record = {"seq": sequence, "turn": self.turn, "type": "private_segment", "source_turn": self.turn,
                  "segment": private_segment(runtime=RUNTIME, **fields), "capture": capture.to_dict()}
        after = self.inspect()
        expected = json.loads(before.payload)
        expected["sequence"] = sequence
        expected["source_private_segments"].append(record)
        expected["source_records"].append({"seq": sequence, "turn": self.turn, "type": "private_segment",
                                          "digest": history_digest(record)})
        if not _same(json.loads(after.payload), expected):
            raise NativeHistoryUnavailable()
        self.partial_sequence = sequence

    def finish(self, *, complete):
        snapshot=self.inspect()
        complete = (complete and not self.admission_failed
                    and (self.request_admission is None or self.admitted_generations == len(self.sequences)))
        self.services.finish_capture(source_id=self.source_id,complete=complete,
            segment_sequences=tuple(sorted([*self.sequences, *([self.request_admission["seq"]] if self.request_admission else []),
                                            *([self.partial_sequence] if self.partial_sequence is not None else [])])),
            through_seq=snapshot.sequence)
