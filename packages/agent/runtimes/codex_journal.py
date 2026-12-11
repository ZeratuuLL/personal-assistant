"""Source-bound OpenAI native history; native bodies are never history authority."""
import copy
import hashlib
import json
import re
import uuid

from ..api import wire
from ..context import NativeHistoryUnavailable, history_digest, private_segment, public_entry
from .base import NativeCapture, native_item_matches
from . import codex_partial
from .native_journal import prepare_snapshot

PROVIDER = "openai"
WIRE_FORMAT = "openai-native-v1"
RUNTIME = "codex-local"


def visible_tools(public):
    return wire.visible_tools(PROVIDER, public)


def _request_tools():
    """Reuse identical declarations only inside one pure reconstruction call."""
    values = {}
    def project(public):
        loaded = wire.loaded_skills(public)
        if loaded not in values:
            values[loaded] = visible_tools(public)
        return values[loaded]
    return project


def response_public(output):
    public = []
    for item in output:
        if item["type"] == "function_call":
            public.append({"type": "tool_call", "call_id": item["call_id"],
                           "name": item["name"], "arguments": json.loads(item["arguments"])})
        elif item["type"] == "message":
            text = "".join(b["text"] if b["type"] == "output_text" else b["refusal"]
                           for b in item["content"])
            if text:
                public.append({"type": "assistant", "text": text + "\n\n"})
        elif item["type"] != "reasoning":
            raise NativeHistoryUnavailable()
    return public


def _opaque(output):
    return any(item.get("type") == "reasoning" for item in output)


def _same(left, right):
    return codex_partial.digest(left) == codex_partial.digest(right)


def _reference(record):
    return {"seq": record["seq"], "digest": history_digest(record)}


def _receipt(record, refs):
    capture = NativeCapture.from_dict(record["capture"])
    generation = codex_partial.validate_request_admission(capture.source_response)
    segment = private_segment(**record["segment"])
    turn = generation["scope"]["turn"]
    request = generation["request"]
    identity = (f"codex-request-v1:{generation['origin_digest']}:{history_digest(generation['scope'])}:"
                f"{generation['launch']['digest']}:{turn}:{uuid.UUID(generation['id']).hex}")
    if (record["type"] != "private_segment"
            or any(type(record[k]) is not int for k in ("seq", "turn", "source_turn"))
            or record["turn"] != turn or record["source_turn"] != turn
            or refs.get(record["seq"], {}).get("digest") != history_digest(record)
            or capture.declared_pair != (PROVIDER, WIRE_FORMAT)
            or (segment["provider"], segment["runtime"], segment["wire_format"]) != (PROVIDER, RUNTIME, WIRE_FORMAT)
            or segment["complete"] or segment["compatible_runtimes"] != [RUNTIME] or segment["required_runtimes"] != []
            or segment["source_id"] != identity
            or segment["response"]["public"] != [] or segment["response"]["output"] != []
            or record["seq"] != generation["admission"]["sequence"] + 1
            or capture.model != request["model"] or capture.account_binding != generation["account_binding"]
            or not _same(capture.projected_prefix, {k: request[k] for k in ("instructions", "tools", "input")})
            or not _same(capture.context_updates, generation["context_updates"])
            or not _same(capture.context_bindings, generation["context_bindings"])):
        raise NativeHistoryUnavailable()
    for reference, kind in ((generation["launch"], "launch"), (capture.source_response["user"], "user")):
        found = refs.get(reference["seq"], {})
        if found.get("turn") != turn or found.get("type") != kind or found.get("digest") != reference["digest"]:
            raise NativeHistoryUnavailable()
    return generation, capture


def _partial_sources(snapshot):
    """Read source-only observations from the reader's reconciled snapshot.

    complete is the Store reader's import/attestation verdict, not an inference
    from a decodable fragment. Fingerprints bind the original private records;
    no partial is promoted into private_segments or a completed response.
    """
    try:
        document = json.loads(snapshot.payload)
        if (not snapshot.complete or snapshot.issues
                or snapshot.digest != history_digest(document)
                or (document["provider"], document["runtime"], document["wire_format"]) != (PROVIDER, RUNTIME, WIRE_FORMAT)):
            raise NativeHistoryUnavailable()
        refs = {r["seq"]: r for r in snapshot.source_records}
        records = {r["seq"]: r for r in snapshot.source_private_segments}
        result = []
        for record in records.values():
            source = record.get("capture", {}).get("source_response", {})
            if source.get("type") != codex_partial.TYPE or record["source_turn"] > snapshot.history_through_turn:
                continue
            capture = NativeCapture.from_dict(record["capture"])
            observed = codex_partial.validate_observation(source)
            segment = private_segment(**record["segment"])
            receipt = records[source["request_admission"]["seq"]]
            generation, original = _receipt(receipt, refs)
            if (refs[record["seq"]]["digest"] != history_digest(record)
                    or not _same(source["request_admission"], _reference(receipt))
                    or not _same(source["generation"], generation)
                    or record["source_turn"] != generation["scope"]["turn"]
                    or record["turn"] != record["source_turn"]
                    or capture.declared_pair != (PROVIDER, WIRE_FORMAT)
                    or (segment["provider"], segment["runtime"], segment["wire_format"]) != (PROVIDER, RUNTIME, WIRE_FORMAT)
                    or segment["complete"] is not False or segment["required_runtimes"] != []
                    or segment["compatible_runtimes"] != [RUNTIME] or segment["response"]["output"] != []
                    or segment["source_id"] != receipt["segment"]["source_id"].replace("codex-request-v1:", "codex-partial-v1:", 1)
                    or not _same(segment["response"]["public"], observed["public"])
                    or capture.model != original.model or capture.account_binding != original.account_binding
                    or not _same(capture.projected_prefix, original.projected_prefix)
                    or not _same(capture.context_updates, original.context_updates)
                    or not _same(capture.context_bindings, original.context_bindings)
                    or not receipt["seq"] < record["seq"]
                    or any(not any(r["type"] == kind and r["seq"] > record["seq"] for r in refs.values())
                           for kind in ("history_import", "history_evidence"))):
                raise NativeHistoryUnavailable()
            result.append(({"seq": record["seq"], "source_turn": record["source_turn"], **segment}, capture))
        return result
    except (KeyError, TypeError, ValueError, IndexError):
        raise NativeHistoryUnavailable() from None


def _source_target(segment, capture):
    return capture.model, capture.account_binding, segment["source_id"].split(":")[1]


def _prepare_partial_snapshot(services, snapshot, *, turn, validate_captures):
    """Let the Store validate a prior sealed observation's exact public import."""
    previous = turn - 1
    sources = [r for r in snapshot.source_private_segments if r["source_turn"] == previous]
    partials = [r for r in sources if r.get("capture", {}).get("source_response", {}).get("type") == codex_partial.TYPE]
    if not partials:
        return None
    if len(partials) != 1:
        raise NativeHistoryUnavailable()
    record = partials[0]
    if set(snapshot.issues) != {f"turn:{previous}:capture_incomplete",
                               f"segment:{record['seq']}:partial_observation_unreconciled"}:
        raise NativeHistoryUnavailable()
    refs = snapshot.source_records
    selected = [r for r in refs if r["turn"] == previous]
    if any(sum(r["type"] == kind for r in selected) != 1
           for kind in ("launch", "stop", "native_text_witness", "admission_seal", "end")):
        raise NativeHistoryUnavailable()
    end = next(r for r in selected if r["type"] == "end")
    if any(r["seq"] > end["seq"] and r["type"] in ("history_import", "history_evidence") for r in refs):
        raise NativeHistoryUnavailable()  # Preserve failed/non-atomic earlier attempts.
    observed = codex_partial.validate_observation(record["capture"]["source_response"])
    validate_captures(snapshot)
    entries = [public_entry(e) for e in snapshot.public_history if e["turn"] == previous]
    if (not entries or entries[0]["type"] != "user" or entries[-1]["type"] != "turn_end"
            or entries[-1]["status"] not in ("cancelled", "interrupted")
            or any(e["type"] in ("assistant", "assistant_observation") for e in entries)):
        raise NativeHistoryUnavailable()
    original = copy.deepcopy(entries)
    cursor = 0
    anchor = sum(e["type"] != "assistant" for e in snapshot.public_history if e["turn"] < previous)
    by_seq = {r["seq"]: r for r in refs}
    for saved in sources:
        if history_digest(saved) != by_seq[saved["seq"]]["digest"]:
            raise NativeHistoryUnavailable()
        kind = saved.get("capture", {}).get("source_response", {}).get("type")
        if kind == codex_partial.ADMISSION_TYPE:
            continue
        response = saved["segment"]["response"]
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
            if entry["type"] in ("assistant", "assistant_observation"):
                entries.insert(cursor, copy.deepcopy(entry))
                cursor += 1
                anchor += entry["type"] != "assistant"
            elif entry["type"] == "tool_call":
                matches = [i for i, e in enumerate(entries) if e["type"] == "tool_call" and e["call_id"] == entry["call_id"]]
                results = [e for e in entries if e["type"] == "tool_result" and e["call_id"] == entry["call_id"]]
                if len(matches) != 1 or matches[0] < cursor or len(results) != 1 or not _same(entries[matches[0]], entry):
                    raise NativeHistoryUnavailable()
                while cursor <= matches[0]:
                    anchor += entries[cursor]["type"] != "assistant"
                    cursor += 1
            else:
                raise NativeHistoryUnavailable()
    if not _same([e for e in entries if e["type"] not in ("assistant", "assistant_observation")], original):
        raise NativeHistoryUnavailable()
    sequences = tuple(r["seq"] for r in sources)
    source_id = f"{RUNTIME}-partial-{previous}-{snapshot.digest}"
    services.import_public_history(target_turn=previous, source_id=source_id, entries=tuple(entries),
        capture_sequences=sequences, through_seq=snapshot.sequence, refines=())
    services.attest_history(target_turn=previous, source_id=source_id, complete=True,
        segment_sequences=sequences, supersedes=end["seq"])
    refreshed = services.refresh_snapshot(provider=PROVIDER, wire_format=WIRE_FORMAT)
    actual = [public_entry(e) for e in refreshed.public_history if e["turn"] == previous]
    if (not refreshed.complete or refreshed.history_through_turn != previous or not _same(actual, entries)
            or not _same(refreshed.source_records[:len(refs)], refs)):
        raise NativeHistoryUnavailable()
    return refreshed


def validate_admitted_request(snapshot, *, receipt_sequence: int) -> dict:
    """Validate an actual post-receipt snapshot without callbacks or side effects.

    Receipt authority comes from its actual stored record and source fingerprint.
    Its preappend document is compared to the exact single-record extension; it
    is never turned into a replacement HistorySnapshot. Reconstruction uses only
    the supplied snapshot's public history, complete captures and paired results.
    """
    try:
        document = json.loads(snapshot.payload)
        if (type(receipt_sequence) is not int or receipt_sequence < 1
                or type(snapshot.sequence) is not int or snapshot.sequence != receipt_sequence
                or document["sequence"] != receipt_sequence or snapshot.digest != history_digest(document)
                or snapshot.complete is not True or snapshot.issues != () or document["issues"] != []
                or (document["provider"], document["runtime"], document["wire_format"]) != (PROVIDER, RUNTIME, WIRE_FORMAT)):
            raise NativeHistoryUnavailable()
        refs = snapshot.source_records
        if (any(type(r["seq"]) is not int or type(r["turn"]) is not int for r in refs)
                or [r["seq"] for r in refs] != list(range(1, receipt_sequence + 1))):
            raise NativeHistoryUnavailable()
        by_seq = {r["seq"]: r for r in refs}
        records = snapshot.source_private_segments
        if [r["seq"] for r in records] != sorted(set(r["seq"] for r in records)):
            raise NativeHistoryUnavailable()
        if not records or records[-1]["seq"] != receipt_sequence:
            raise NativeHistoryUnavailable()
        for record in records:
            if by_seq.get(record["seq"]) != {"seq": record["seq"], "turn": record["turn"],
                                            "type": "private_segment", "digest": history_digest(record)}:
                raise NativeHistoryUnavailable()
        receipt = records[-1]
        generation, capture = _receipt(receipt, by_seq)
        turn = generation["scope"]["turn"]
        pre = generation["admission"]["snapshot"]
        expected = copy.deepcopy(pre)
        expected["sequence"] = receipt_sequence
        expected["source_records"].append(by_seq[receipt_sequence])
        expected["source_private_segments"].append(receipt)
        updates = {u["turn"]: u["text"] for u in expected["owned_context_updates"]}
        for update in capture.context_updates:
            number, text = update["turn"], update["text"]
            if number in updates and updates[number] != text:
                raise NativeHistoryUnavailable()
            updates[number] = text
        expected["owned_context_updates"] = [{"turn": n, "text": updates[n]} for n in sorted(updates)]
        if (generation["admission"]["digest"] != history_digest(pre) or not _same(expected, document)
                or not _same(capture.context_updates, snapshot.owned_context_updates)
                or snapshot.history_through_turn != turn - 1 or document["through_turn"] != turn - 1
                or not _same(generation["prior_captures"], [_reference(r) for r in records[:-1] if r["segment"]["complete"]])):
            raise NativeHistoryUnavailable()
        current = snapshot.current_exchange
        if (not current or current[0]["type"] != "user"
                or any(type(e["turn"]) is not int or e["turn"] != turn for e in current)
                or sum(e["type"] == "user" for e in current) != 1
                or any(e["type"] not in ("user", "tool_call", "tool_result") for e in current)
                or any(type(e["turn"]) is not int or not 0 < e["turn"] < turn for e in snapshot.public_history)
                or receipt["segment"]["response"]["anchor"] != sum(e["type"] != "assistant"
                    for e in snapshot.public_history + current)):
            raise NativeHistoryUnavailable()
        launches = [r for r in refs if r["turn"] == turn and r["type"] == "launch"]
        users = [r for r in refs if r["turn"] == turn and r["type"] == "user"]
        if len(launches) != 1 or len(users) != 1:
            raise NativeHistoryUnavailable()
        active = [r for r in records if r["source_turn"] == turn]
        receipts = [r for r in active if r.get("capture", {}).get("source_response", {}).get("type") == codex_partial.ADMISSION_TYPE]
        complete = [r for r in active if r["segment"]["complete"]]
        if (len(active) != len(receipts) + len(complete) or len(receipts) != generation["ordinal"]
                or len(complete) != generation["ordinal"] - 1):
            raise NativeHistoryUnavailable()
        generation_ids = set()
        for index, earlier in enumerate(receipts, 1):
            previous, previous_capture = _receipt(earlier, by_seq)
            if (previous["id"] in generation_ids or previous["ordinal"] != index
                    or not _same(previous["scope"], generation["scope"])
                    or previous["origin_digest"] != generation["origin_digest"]
                    or previous["request"]["model"] != generation["request"]["model"]
                    or not _same(previous["admission"]["snapshot"]["source_records"], refs[:earlier["seq"]-1])):
                raise NativeHistoryUnavailable()
            generation_ids.add(previous["id"])
            if index < generation["ordinal"]:
                following = complete[index-1]
                next_receipt = receipts[index]
                saved = NativeCapture.from_dict(following["capture"])
                if (not earlier["seq"] < following["seq"] < next_receipt["seq"]
                        or following["segment"]["source_id"] != earlier["segment"]["source_id"].replace("codex-request-v1:", "codex-native-v1:", 1)
                        or not _same(saved.projected_prefix, previous_capture.projected_prefix)
                        or not _same(saved.context_updates, previous_capture.context_updates)
                        or not _same(saved.context_bindings, previous_capture.context_bindings)
                        or saved.account_binding != previous_capture.account_binding
                        or not any(i["type"] == "function_call" for i in saved.source_response["output"])):
                    raise NativeHistoryUnavailable()
        historical = snapshot.private_segments
        selected = historical + [{"seq": r["seq"], "source_turn": turn, **r["segment"]} for r in complete]
        source_records = {r["seq"]: r for r in records}
        captures = []
        for segment in selected:
            record = source_records[segment["seq"]]
            saved = NativeCapture.from_dict(record["capture"])
            source = re.fullmatch(r"codex-native-v1:([0-9a-f]{64}):([0-9a-f]{64}):([0-9a-f]{64}):([1-9][0-9]*):[0-9a-f]{32}",
                                  segment["source_id"])
            source_turn = segment["source_turn"]
            if (source is None or type(source_turn) is not int or int(source[4]) != source_turn
                    or source[3] not in {r["digest"] for r in refs if r["turn"] == source_turn and r["type"] == "launch"}
                    or saved.declared_pair != (PROVIDER, WIRE_FORMAT)
                    or not _same(segment, {"seq": record["seq"], "source_turn": record["source_turn"], **record["segment"]})
                    or not segment["complete"] or segment["runtime"] != RUNTIME
                    or (segment["provider"], segment["wire_format"]) != (PROVIDER, WIRE_FORMAT)
                    or saved.source_response.get("model") != saved.model or saved.source_response.get("status") != "completed"
                    or not _same(saved.source_response["output"], segment["response"]["output"])
                    or not _same(response_public(saved.source_response["output"]), segment["response"]["public"])):
                raise NativeHistoryUnavailable()
            if source_turn == turn and (source[1] != generation["origin_digest"]
                    or source[2] != history_digest(generation["scope"]) or saved.model != capture.model):
                raise NativeHistoryUnavailable()
            captures.append((segment, saved))
        latest = {s["source_turn"]: c for s, c in captures}
        incompatible = [(s, c) for s, c in captures if _opaque(c.source_response["output"]) and (
            c.model != capture.model or capture.account_binding is None or c.account_binding != capture.account_binding
            or not s["source_id"].startswith("codex-native-v1:"+generation["origin_digest"]+":"))]
        if any(s["source_turn"] == turn or any(i["type"] == "function_call" for i in latest[s["source_turn"]].source_response["output"])
               for s, _ in incompatible):
            raise NativeHistoryUnavailable()
        initial = snapshot.public_history + current
        partials = _partial_sources(snapshot)
        sources = sorted(captures + partials, key=lambda item: (item[0]["source_turn"], item[0]["seq"]))
        policy = sources[0][1].projected_prefix["instructions"] if sources else capture.projected_prefix["instructions"]
        target = capture.model, capture.account_binding, generation["origin_digest"]
        tools = _request_tools()
        # Validate original prefixes even when optional incompatible material is
        # omitted from this target's request. Its source remains in the snapshot.
        if incompatible:
            _restore_items(snapshot.public_history,
                           [u for u in snapshot.owned_context_updates if u["turn"] < turn],
                           policy, captures[:len(historical)], partials=partials, partial_target=target, strict=True, tools=tools)
        retained = [(s, c) for s, c in captures if s["source_turn"] == turn] if incompatible else captures
        items, bindings = _restore_items(initial, snapshot.owned_context_updates, policy, retained,
                                        partials=partials, partial_target=target, strict=True, tools=tools)
        active_calls = [e for r in complete for e in r["segment"]["response"]["public"] if e["type"] == "tool_call"]
        actual_calls = [public_entry(e) for e in current if e["type"] == "tool_call"]
        if (len(active_calls) != len(actual_calls) or len({e["call_id"] for e in active_calls}) != len(active_calls)
                or not _same({e["call_id"]: e for e in active_calls}, {e["call_id"]: e for e in actual_calls})
                or not _same(capture.context_bindings, bindings)
                or not _same(capture.projected_prefix, {"instructions": policy, "input": items, "tools": tools(initial)})):
            raise NativeHistoryUnavailable()
        return copy.deepcopy(generation)
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, wire.ProviderError):
        raise NativeHistoryUnavailable() from None


def _restore_items(initial, updates, policy, captures, *, strict=False, partials=(), partial_target=None,
                   check_prefixes=True, tools=None):
    tools = _request_tools() if tools is None else tools
    def equal(left, right):
        return left == right and (not strict or history_digest(left) == history_digest(right))

    items, bindings, cursor, anchor = [], [], 0, 0
    updates = {u["turn"]: u["text"] for u in updates}
    applied, call_ids = set(), set()

    def append(entry):
        nonlocal anchor
        items.extend(wire.history_input(PROVIDER, [entry]))
        anchor += entry["type"] != "assistant"
        if entry["type"] == "user" and entry["turn"] in updates:
            number = entry["turn"]
            if number in applied:
                raise NativeHistoryUnavailable()
            applied.add(number)
            bindings.append({"turn": number, "user_message_index": len(items)-1,
                             "update_message_index": len(items)})
            items.append({"role": "developer", "content": updates[number]})

    sources = list(captures)  # Preserve the reader's established complete-capture order.
    for partial in sorted(partials, key=lambda item: (item[0]["source_turn"], item[0]["seq"])):
        key = partial[0]["source_turn"], partial[0]["seq"]
        position = next((i for i, (s, _) in enumerate(sources)
                         if (s["source_turn"], s["seq"]) > key), len(sources))
        sources.insert(position, partial)
    for source_index, (segment, capture) in enumerate(sources):
        response = segment["response"]
        at = response["anchor"]
        if type(at) is not int or at < anchor:
            raise NativeHistoryUnavailable()
        while anchor < at and cursor < len(initial):
            append(initial[cursor]); cursor += 1
        prefix = capture.projected_prefix
        compared_items, compared_bindings = items, bindings
        earlier = sources[:source_index]
        earlier_partials = [(s, c) for s, c in earlier if not s["complete"]]
        if check_prefixes and earlier_partials and partial_target != _source_target(segment, capture):
            # Validate an older request with its own original compatibility, even
            # when this target must render that source's summaries generically.
            compared_items, compared_bindings = _restore_items(initial[:cursor],
                [{"turn": n, "text": updates[n]} for n in sorted(applied)], policy,
                [(s, c) for s, c in earlier if s["complete"]], strict=strict,
                partials=earlier_partials, partial_target=_source_target(segment, capture), check_prefixes=False, tools=tools)
        if check_prefixes and (anchor != at or history_digest(prefix["input"]) != history_digest(compared_items) or prefix["instructions"] != policy
                or history_digest(prefix["tools"]) != history_digest(tools(initial[:cursor]))):
            raise NativeHistoryUnavailable()
        if check_prefixes and strict and (not _same(capture.context_bindings, compared_bindings)
                or not _same(capture.context_updates, [{"turn": n, "text": updates[n]} for n in sorted(applied)])):
            raise NativeHistoryUnavailable()
        if not segment["complete"]:
            observed = capture.source_response["observation"]
            actual = initial[cursor:cursor+len(observed["public"])]
            if (any(e["turn"] != segment["source_turn"] for e in actual)
                    or not _same([public_entry(e) for e in actual], observed["public"])):
                raise NativeHistoryUnavailable()
            position = 0
            compatible = (partial_target == _source_target(segment, capture)
                          and capture.account_binding is not None)
            for state in observed["items"]:
                reasoning = state["added"]["type"] == "reasoning"
                if reasoning:
                    count = sum(bool(p["part"]["text"]) for p in state["parts"])
                else:
                    text = "".join(p["part"].get("text", p["part"].get("refusal", "")) for p in state["parts"])
                    count = int(bool(text + ("\n\n" if state["done"] else "")))
                entries = actual[position:position+count]
                if reasoning and state["done"] is not None and compatible:
                    # Only the exact decoded item.done supplies these particular
                    # ordered summary entries. Added/open encrypted data is inert.
                    if not any(_same(state["done"], item) for item in observed["completed_reasoning"]):
                        raise NativeHistoryUnavailable()
                    items.append(copy.deepcopy(state["done"]))
                else:
                    items.extend(wire.history_input(PROVIDER, entries))
                position += count
            if position != len(actual):
                raise NativeHistoryUnavailable()
            cursor += len(actual)
            anchor += sum(e["type"] != "assistant" for e in actual)
            continue
        output = capture.source_response["output"]
        expected = response_public(output)
        calls = {e["call_id"]: e for e in expected if e["type"] == "tool_call"}
        if len(calls) != sum(e["type"] == "tool_call" for e in expected) or call_ids.intersection(calls):
            raise NativeHistoryUnavailable()
        call_ids.update(calls)
        texts = [e for e in expected if e["type"] == "assistant"]
        encountered, results = set(), {}
        while cursor < len(initial):
            entry = public_entry(initial[cursor])
            kind = entry["type"]
            if kind == "assistant" and texts and equal(entry, texts[0]):
                texts.pop(0)
            elif kind == "tool_call" and entry["call_id"] in calls:
                if not equal(entry, calls[entry["call_id"]]) or entry["call_id"] in encountered:
                    raise NativeHistoryUnavailable()
                encountered.add(entry["call_id"])
            elif kind == "tool_result" and entry["call_id"] in encountered:
                if entry["call_id"] in results:
                    raise NativeHistoryUnavailable()
                results[entry["call_id"]] = entry
            else:
                break
            cursor += 1
            anchor += kind != "assistant"
        # Never manufacture a historical acknowledgment or replay a call.
        if set(results) != set(calls):
            raise NativeHistoryUnavailable()
        items.extend(copy.deepcopy(output))
        for call_id in calls:
            items.extend(wire.history_input(PROVIDER, [results[call_id]]))
    for entry in initial[cursor:]:
        append(entry)
    if applied != set(updates):
        raise NativeHistoryUnavailable()
    return items, bindings


class CodexJournal:
    def __init__(self, services, *, turn, selected_model, policy, context_update, scope):
        if (not selected_model or not isinstance(policy, str) or not isinstance(context_update, str)
                or services.inspect_snapshot is None or scope["turn"] != turn):
            raise NativeHistoryUnavailable()
        self.services, self.turn, self.model = services, turn, selected_model
        self.policy, self.update = policy, context_update
        self.account = self.origin_id = self.source_id = None
        self.scope = copy.deepcopy(scope)
        self.scope_id = history_digest(scope)
        self.launch_digest = None
        try:
            snapshot = services.refresh_snapshot(provider=PROVIDER, wire_format=WIRE_FORMAT)
            if snapshot.history_through_turn != turn - 1:
                raise NativeHistoryUnavailable()
            self.snapshot = (snapshot if snapshot.complete else _prepare_partial_snapshot(
                services, snapshot, turn=turn, validate_captures=self._captures))
            if self.snapshot is None:
                self.snapshot = prepare_snapshot(services, turn=turn, provider=PROVIDER, runtime=RUNTIME,
                                                 wire_format=WIRE_FORMAT, validate_captures=self._captures)
        except (ValueError, KeyError, TypeError, IndexError):
            raise NativeHistoryUnavailable() from None
        self.history = self.snapshot.public_history
        current = self.snapshot.current_exchange
        if len(current) != 1 or current[0]["type"] != "user" or current[0]["turn"] != turn:
            raise NativeHistoryUnavailable()
        self.user = current[0]["text"]
        self.initial = self.history + current
        self.public = [public_entry(e) for e in self.initial]
        self.updates = self.snapshot.owned_context_updates
        if any(u["turn"] >= turn for u in self.updates):
            raise NativeHistoryUnavailable()
        self.updates.append({"turn": turn, "text": context_update})
        self.bindings, self.items = [], []
        self.sequences, self.pending, self.outputs = [], [], []
        self.receipt_sequences = []
        self.generation = self.request_admission = self.partial_sequence = None
        self.admitted_generations = 0
        self.admission_failed = False
        self.body = self.response = self.admission = None
        self.thread_id = self.turn_id = None
        self._native_context = None
        self._input_bound = False
        self._restored = False

    def bind_source(self, *, origin, account_binding):
        if (self.source_id is not None or not isinstance(origin, str) or not origin
                or account_binding is not None and (not isinstance(account_binding, str)
                    or re.fullmatch(r"native-account-v1:sha256:[0-9a-f]{64}", account_binding) is None)):
            raise NativeHistoryUnavailable()
        self.origin_id = hashlib.sha256(origin.encode()).hexdigest()
        self.account = account_binding
        self.source_id = f"codex-native-v1:{self.origin_id}:{self.scope_id}"

    def _snapshot(self, *, inspect=False):
        callback = self.services.inspect_snapshot if inspect else self.services.refresh_snapshot
        snapshot = callback(provider=PROVIDER, wire_format=WIRE_FORMAT)
        if not snapshot.complete or snapshot.history_through_turn != self.turn - 1:
            raise NativeHistoryUnavailable()
        return snapshot

    def inspect(self):
        return self._snapshot(inspect=True)

    def bind_input(self, *, thread, text):
        # This receipt is issued only by the owned SDK controller after a fresh,
        # empty thread/start and immediately before its sole typed turn/start.
        if (self.source_id is None or self._input_bound or not isinstance(thread, dict) or thread.get("turns") != []
                or not isinstance(thread.get("id"), str) or not thread["id"] or text != self.user):
            raise NativeHistoryUnavailable()
        self.thread_id = thread["id"]
        self._input_bound = True

    def bind_turn(self, thread_id, turn_id):
        if (not self._input_bound or thread_id != self.thread_id or not isinstance(turn_id, str) or not turn_id
                or self.turn_id not in (None, turn_id)):
            raise NativeHistoryUnavailable()
        self.turn_id = turn_id

    def _captures(self, snapshot=None):
        snapshot = self.snapshot if snapshot is None else snapshot
        records = {r["seq"]: r for r in snapshot.source_private_segments}
        captures = []
        for segment in snapshot.private_segments:
            record = records[segment["seq"]]
            capture = NativeCapture.from_dict(record.get("capture"))
            source = re.fullmatch(r"codex-native-v1:([0-9a-f]{64}):([0-9a-f]{64}):([0-9a-f]{64}):([1-9][0-9]*):[0-9a-f]{32}",
                                  segment["source_id"])
            launches = [r for r in snapshot.source_records if r["type"] == "launch"
                        and r["turn"] == segment["source_turn"]]
            refs = {r["seq"]:r for r in snapshot.source_records}
            if (capture.declared_pair != (PROVIDER, WIRE_FORMAT)
                    or source is None or source[3] not in {r["digest"] for r in launches}
                    or int(source[4]) != segment["source_turn"]
                    or refs.get(record["seq"], {}).get("digest") != history_digest(record)
                    or record["segment"]["source_id"] != segment["source_id"]
                    or (segment["provider"], segment["wire_format"]) != capture.declared_pair
                    or capture.source_response.get("model") != capture.model
                    or capture.source_response["output"] != segment["response"]["output"]
                    or response_public(capture.source_response["output"]) != segment["response"]["public"]):
                raise NativeHistoryUnavailable()
            # Additional type check: retain every structural refusal above.
            if (history_digest(capture.source_response["output"]) != history_digest(segment["response"]["output"])
                    or history_digest(response_public(capture.source_response["output"])) != history_digest(segment["response"]["public"])):
                raise NativeHistoryUnavailable()
            captures.append((segment, capture))
        return captures

    def _restore(self, captures, *, check_prefixes=True):
        return _restore_items(self.initial, self.updates, self.policy, captures,
                              partials=_partial_sources(self.snapshot),
                              partial_target=(self.model, self.account, self.origin_id), check_prefixes=check_prefixes)

    def _initial(self):
        captures = self._captures()
        sources = sorted(captures + _partial_sources(self.snapshot),
                         key=lambda item: (item[0]["source_turn"], item[0]["seq"]))
        if sources:
            self.policy = sources[0][1].projected_prefix["instructions"]
        items, bindings = self._restore(captures)
        latest = {segment["source_turn"]: capture for segment, capture in captures}
        incompatible = []
        for segment, capture in captures:
            if _opaque(capture.source_response["output"]) and (
                    capture.model != self.model or self.account is None or capture.account_binding != self.account
                    or not segment["source_id"].startswith(f"codex-native-v1:{self.origin_id}:")):
                incompatible.append(segment["source_turn"])
        if incompatible:
            if any(any(i["type"] == "function_call" for i in latest[t].source_response["output"])
                   for t in incompatible):
                raise NativeHistoryUnavailable()
            items, bindings = self._restore([], check_prefixes=False)
        self.items, self.bindings = items, bindings
        self._restored = True

    def _native_source(self, raw):
        if not self._input_bound or not isinstance(raw.get("input"), list):
            raise NativeHistoryUnavailable()
        user = {"role": "user", "content": [{"type": "input_text", "text": self.user}]}
        current, context = 0, []
        for item in raw["input"]:
            if not isinstance(item, dict):
                raise NativeHistoryUnavailable()
            kind, role = item.get("type"), item.get("role")
            if role in ("user", "developer", "system") and kind in (None, "message"):
                plain = {k: v for k, v in item.items() if k not in ("id", "type", "status")}
                if plain == user:
                    current += 1
                else:
                    context.append(item)
            elif kind == "additional_tools" and role == "developer":
                context.append(item)
            elif kind in ("reasoning", "function_call", "message"):
                if not any(native_item_matches(original, item) for original in self.outputs):
                    raise NativeHistoryUnavailable()
            elif kind == "function_call_output":
                # Results must come from the durable shared ledger, not native text.
                if (set(item)-{"type", "id", "call_id", "output"}
                        or "id" in item and not isinstance(item["id"], str)
                        or not any(original == {k:v for k,v in item.items() if k != "id"} for original in self.items
                           if original.get("type") == "function_call_output")):
                    raise NativeHistoryUnavailable()
            else:
                raise NativeHistoryUnavailable()
        if current != 1:
            raise NativeHistoryUnavailable()
        # The only native user input on this new, empty SDK thread is the bound
        # submission. Its startup harness is retained privately as an immutable
        # observation; later unexplained additions are refused, never text-filtered.
        if self._native_context is None:
            if self.outputs:
                raise NativeHistoryUnavailable()
            self._native_context = copy.deepcopy(context)
        elif context != self._native_context:
            raise NativeHistoryUnavailable()

    def assemble(self, raw):
        if self.source_id is None:
            raise NativeHistoryUnavailable()
        snapshot = self._snapshot()
        if history_digest(snapshot.public_history) != history_digest(self.history) or raw.get("model") != self.model:
            raise NativeHistoryUnavailable()
        launches = [r for r in snapshot.source_records if r["type"] == "launch" and r["turn"] == self.turn]
        if len(launches) != 1 or self.launch_digest not in (None, launches[0]["digest"]):
            raise NativeHistoryUnavailable()
        if self.launch_digest is None:
            self.launch_digest = launches[0]["digest"]
            self.source_id += f":{self.launch_digest}:{self.turn}"
        if not self._restored:
            self._initial()
        elif self.response is None:
            raise NativeHistoryUnavailable()
        if self.response is not None:
            public = self.public + response_public(self.response["output"])
            items = self.items + copy.deepcopy(self.response["output"])
            for call in self.pending:
                matches = [e for e in snapshot.current_exchange if e["type"] == "tool_call" and e["call_id"] == call["call_id"]]
                results = [e for e in snapshot.current_exchange if e["type"] == "tool_result" and e["call_id"] == call["call_id"]]
                if (len(matches) != 1 or public_entry(matches[0]) != {"type": "tool_call", **call}
                        or len(results) != 1):
                    raise NativeHistoryUnavailable()
                result = public_entry(results[0]); public.append(result)
                items.extend(wire.history_input(PROVIDER, [result]))
            if not self.pending:
                raise NativeHistoryUnavailable()
            self.public, self.items = public, items
        self._native_source(raw)
        allowed = {"model", "input", "instructions", "tools", "stream", "store", "reasoning", "text",
                   "parallel_tool_calls", "tool_choice", "include", "max_output_tokens", "temperature", "top_p",
                   "client_metadata", "prompt_cache_key"}
        if set(raw)-allowed or raw.get("tool_choice", "auto") != "auto":
            raise NativeHistoryUnavailable()
        body = {k: copy.deepcopy(v) for k, v in raw.items() if k not in ("client_metadata", "prompt_cache_key")}
        body.update(model=self.model, instructions=self.policy, tools=visible_tools(self.public),
                    input=copy.deepcopy(self.items), stream=True, store=False)
        if self.body is not None and body["input"][:len(self.body["input"])] != self.body["input"]:
            raise NativeHistoryUnavailable()
        self.body, self.response, self.pending = body, None, []
        self.admission = snapshot
        return copy.deepcopy(body)

    def admit(self):
        snapshot = self._snapshot()
        if self.admission is None or snapshot.digest != self.admission.digest:
            raise NativeHistoryUnavailable()

    def admit_generation(self, fragment_id):
        """Allocate one receipt and authorize only its exact durable readback."""
        try:
            if (self.admission_failed or self.body is None or self.partial_sequence is not None
                    or self.admitted_generations != len(self.sequences)):
                raise NativeHistoryUnavailable()
            self.admit()
            snapshot = self.admission
            launches = [r for r in snapshot.source_records if r["turn"] == self.turn and r["type"] == "launch"]
            users = [r for r in snapshot.source_records if r["turn"] == self.turn and r["type"] == "user"]
            if len(launches) != 1 or len(users) != 1:
                raise NativeHistoryUnavailable()
            generation = {"id": str(uuid.uuid4()), "ordinal": self.admitted_generations + 1,
                "scope": copy.deepcopy(self.scope), "launch": {k: launches[0][k] for k in ("seq", "digest")},
                "request": copy.deepcopy(self.body), "request_digest": history_digest(self.body),
                "admission": {"sequence": snapshot.sequence, "digest": snapshot.digest, "snapshot": json.loads(snapshot.payload)},
                "prior_captures": [_reference(r) for r in snapshot.source_private_segments if r["segment"]["complete"]],
                "account_binding": self.account, "origin_digest": self.origin_id, "fragment_id": fragment_id,
                "context_updates": copy.deepcopy(self.updates), "context_bindings": copy.deepcopy(self.bindings)}
            source = codex_partial.make_request_admission(generation=generation, user={k: users[0][k] for k in ("seq", "digest")})
            capture = NativeCapture(model=self.model, provider=PROVIDER, wire_format=WIRE_FORMAT,
                projected_prefix={k: self.body[k] for k in ("instructions", "tools", "input")}, source_response=source,
                context_updates=tuple(self.updates), context_bindings=tuple(self.bindings), account_binding=self.account)
            fields = dict(provider=PROVIDER, wire_format=WIRE_FORMAT,
                source_id=self.source_id.replace("codex-native-v1:", "codex-request-v1:", 1)+":"+uuid.UUID(generation["id"]).hex,
                compatible_runtimes=(RUNTIME,), required_runtimes=(), complete=False,
                response={"anchor": sum(e["type"] != "assistant" for e in snapshot.public_history + snapshot.current_exchange),
                          "public": [], "output": []})
            sequence = self.services.append_segment(**fields, capture=capture)
            if type(sequence) is not int or sequence != snapshot.sequence + 1:
                raise NativeHistoryUnavailable()
            record = {"seq": sequence, "turn": self.turn, "type": "private_segment", "source_turn": self.turn,
                      "segment": private_segment(runtime=RUNTIME, **fields), "capture": capture.to_dict()}
            actual = self._snapshot()
            if (not _same(actual.source_private_segments[-1], record)
                    or not _same(validate_admitted_request(actual, receipt_sequence=sequence), generation)):
                raise NativeHistoryUnavailable()
            self.admission = actual
            self.generation, self.request_admission = generation, _reference(record)
            self.receipt_sequences.append(sequence)
            self.admitted_generations += 1
        except Exception:
            self.admission_failed = True
            self.admission = None
            raise

    def capture(self, response):
        if (self.source_id is None or self.admission is None or self.body is None or self.response is not None
                or response.get("model") != self.model or response.get("status") != "completed"):
            raise NativeHistoryUnavailable()
        public = response_public(response["output"])
        capture = NativeCapture(model=self.model, provider=PROVIDER, wire_format=WIRE_FORMAT,
            projected_prefix={k: copy.deepcopy(self.body[k]) for k in ("instructions", "tools", "input")},
            source_response=response, context_updates=tuple(self.updates), context_bindings=tuple(self.bindings),
            account_binding=self.account)
        identity = uuid.UUID(self.generation["id"]).hex if self.generation is not None else uuid.uuid4().hex
        fields = dict(provider=PROVIDER, wire_format=WIRE_FORMAT,
            source_id=self.source_id+":"+identity, compatible_runtimes=(RUNTIME,), required_runtimes=(RUNTIME,),
            response={"anchor": sum(e["type"] != "assistant" for e in self.history+self.admission.current_exchange),
                      "public": public, "output": response["output"]}, complete=True)
        seq = self.services.append_segment(**fields, capture=capture)
        record = {"seq": seq, "turn": self.turn, "type": "private_segment", "source_turn": self.turn,
                  "segment": private_segment(runtime=RUNTIME, **fields), "capture": capture.to_dict()}
        if self.generation is not None:
            actual = self.inspect()
            if (type(seq) is not int or seq <= self.admission.sequence
                    or not any(_same(r, record) for r in actual.source_private_segments)
                    or not _same(actual.source_records[:len(self.admission.source_records)], self.admission.source_records)):
                raise NativeHistoryUnavailable()
        self.sequences.append(seq)
        self.response = copy.deepcopy(response)
        self.outputs.extend(copy.deepcopy(response["output"]))
        self.pending = [{k: e[k] for k in ("call_id", "name", "arguments")} for e in public if e["type"] == "tool_call"]

    def stop_reference(self):
        if self.generation is None or self.admission is None:
            raise NativeHistoryUnavailable()
        refs = self.inspect().source_records
        if not _same(refs[:len(self.admission.source_records)], self.admission.source_records):
            raise NativeHistoryUnavailable()
        stops = [r for r in refs if r["turn"] == self.turn and r["type"] == "stop" and r["seq"] > self.admission.sequence]
        if len(stops) != 1:
            raise NativeHistoryUnavailable()
        return {k: stops[0][k] for k in ("seq", "digest")}

    def capture_partial(self, *, raw, fragment_id, stop):
        if (self.partial_sequence is not None or self.request_admission is None or self.generation is None
                or self.admission_failed or self.admitted_generations != len(self.sequences) + 1
                or fragment_id != self.generation["fragment_id"] or not _same(self.stop_reference(), stop)):
            raise NativeHistoryUnavailable()
        before = self.inspect()
        receipt = next((r for r in before.source_private_segments if r["seq"] == self.request_admission["seq"]), None)
        if (receipt is None or not _same(_reference(receipt), self.request_admission)
                or not _same(receipt["capture"]["source_response"]["generation"], self.generation)):
            raise NativeHistoryUnavailable()
        current = [r for r in before.source_private_segments if r["source_turn"] == self.turn]
        if [r["seq"] for r in current] != sorted([*self.receipt_sequences, *self.sequences]):
            raise NativeHistoryUnavailable()
        source = codex_partial.make_observation(generation=self.generation, raw=raw, request_admission=self.request_admission,
            closure={"reason": "stop", "stop": stop, "http_status": 200, "admission_closed": True,
                     "handler_ended": True, "admitted_request_count": self.admitted_generations})
        capture = NativeCapture(model=self.model, provider=PROVIDER, wire_format=WIRE_FORMAT,
            projected_prefix={k: self.generation["request"][k] for k in ("instructions", "tools", "input")},
            source_response=source, context_updates=tuple(self.generation["context_updates"]),
            context_bindings=tuple(self.generation["context_bindings"]), account_binding=self.generation["account_binding"])
        fields = dict(provider=PROVIDER, wire_format=WIRE_FORMAT,
            source_id=self.source_id.replace("codex-native-v1:", "codex-partial-v1:", 1)+":"+uuid.UUID(self.generation["id"]).hex,
            compatible_runtimes=(RUNTIME,), required_runtimes=(), complete=False,
            response={"anchor": sum(e["type"] != "assistant" for e in self.admission.public_history+self.admission.current_exchange),
                      "public": source["observation"]["public"], "output": []})
        sequence = self.services.append_segment(**fields, capture=capture)
        if type(sequence) is not int or sequence != before.sequence+1:
            raise NativeHistoryUnavailable()
        record = {"seq": sequence, "turn": self.turn, "type": "private_segment", "source_turn": self.turn,
                  "segment": private_segment(runtime=RUNTIME, **fields), "capture": capture.to_dict()}
        expected = json.loads(before.payload)
        expected["sequence"] = sequence
        expected["source_private_segments"].append(record)
        expected["source_records"].append({"seq": sequence, "turn": self.turn, "type": "private_segment", "digest": history_digest(record)})
        if not _same(json.loads(self.inspect().payload), expected):
            raise NativeHistoryUnavailable()
        self.partial_sequence = sequence

    def finish(self, *, complete):
        if self.source_id is None:
            return
        snapshot = self.inspect()
        complete = complete and not self.admission_failed and (not self.receipt_sequences or self.admitted_generations == len(self.sequences))
        self.services.finish_capture(source_id=self.source_id, complete=complete,
            segment_sequences=tuple(sorted([*self.receipt_sequences, *self.sequences,
                                           *([self.partial_sequence] if self.partial_sequence is not None else [])])),
            through_seq=snapshot.sequence)
