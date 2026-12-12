"""Public history projection and provider-native continuation, with no elision."""
import copy
import hashlib
import json

from ..context import history_digest, public_entry
from ..runtimes.base import AssistantMessage, ToolCall
from .transport import ProviderError, decode_json

PROTOCOLS = {"openai": "responses-v1", "anthropic": "messages-2026-10-21"}


def loaded_skills(public):
    """Canonical loads established by completed, call-ID-paired loader results.

    The caller supplies authoritative public history. A loader success is its
    string result, not equality with a currently installed skill revision.
    Ambiguous/repeated IDs cannot establish visibility; this is not an ACL.
    """
    from ...domain_api import generate
    from ...domain_api.invoke import EXPAND_SKILL_DETAILS
    calls, results, ambiguous = {}, {}, set()
    for entry in public:
        kind, identity = entry.get("type"), entry.get("call_id")
        if kind not in ("tool_call", "tool_result") or not isinstance(identity, str) or not identity:
            continue
        if kind == "tool_call":
            if identity in calls or identity in results:
                ambiguous.add(identity)
            calls[identity] = entry
        else:
            if identity not in calls or identity in results:
                ambiguous.add(identity)
            results[identity] = entry
    loaded = set()
    for identity, result in results.items():
        if identity in ambiguous:
            continue
        call = calls.get(identity, {})
        arguments = call.get("arguments")
        if (call.get("name") == EXPAND_SKILL_DETAILS and isinstance(arguments, dict)
                and set(arguments) == {"name"} and isinstance(arguments["name"], str)
                and arguments["name"] in generate.SKILLS and result.get("outcome") == "completed"
                and isinstance(result.get("result"), str)):
            loaded.add(arguments["name"])
    return tuple(name for name in generate.SKILLS if name in loaded)


def visible_tools(provider, public):
    """Project shared normal definitions without modifying their schemas."""
    from ...domain_api.invoke import visible_definitions
    definitions = visible_definitions(loaded_skills(public))
    if provider == "openai":
        return [{"type": "function", "name": item["name"], "description": item["description"],
                 "parameters": copy.deepcopy(item["input_schema"]), "strict": False} for item in definitions]
    return [{"name": item["name"], "description": item["description"],
             "input_schema": copy.deepcopy(item["input_schema"]), "strict": False} for item in definitions]


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def result_text(entry):
    result = entry["result"]
    if entry.get("outcome", "completed") != "completed":
        result = {"result": result, "outcome": entry["outcome"]}
    return result if isinstance(result, str) else encoded(result)


def history_input(provider, history):
    output = []
    for entry in history:
        kind = entry["type"]
        if kind in ("user", "assistant"):
            item = {"role": kind, "content": entry["text"]}
        elif kind in ("turn_end", "assistant_observation", "native_tool_attempt", "native_tool_result"):
            # Engine-owned history data, not an actual user submission or reply.
            item = {"role": "user", "content": encoded(entry)}
        elif provider == "openai":
            if kind == "tool_call":
                item = {"type": "function_call", "call_id": entry["call_id"],
                        "name": entry["name"], "arguments": encoded(entry["arguments"])}
            else:
                item = {"type": "function_call_output", "call_id": entry["call_id"],
                        "output": result_text(entry)}
        elif kind == "tool_call":
            item = {"role": "assistant", "content": [{"type": "tool_use", "id": entry["call_id"],
                    "name": entry["name"], "input": entry["arguments"]}]}
        else:
            item = {"role": "user", "content": [{"type": "tool_result", "tool_use_id": entry["call_id"],
                    "content": result_text(entry), "is_error": entry["outcome"] != "completed"}]}
        output.append(item)
    return output


def digest(value):
    return hashlib.sha256(encoded(value).encode("utf-8")).hexdigest()


def _unavailable():
    raise ProviderError("session_unavailable")


def _source(provider, history, state, *, protocol):
    """Validate source declarations without changing their JSON field order."""
    if (not isinstance(state, dict) or state.get("version") != 3 or state.get("provider") != provider
            or provider not in ("openai", "anthropic") or not isinstance(state["target"], dict)
            or any(not isinstance(state["target"].get(k), str) or not state["target"][k]
                   for k in ("model", "protocol"))
            or any(not isinstance(state[k], list) for k in ("updates", "responses", "input"))):
        _unavailable()
    if state["target"]["protocol"] != protocol:
        _unavailable()
    bootstrap = state["bootstrap"]
    keys = {"prefix", "tools"} if provider == "openai" else {"system", "tools"}
    if (not isinstance(bootstrap, dict) or set(bootstrap) != keys or not isinstance(bootstrap["tools"], list)
            or (provider == "openai" and not isinstance(bootstrap["prefix"], list))
            or (provider == "anthropic" and not isinstance(bootstrap["system"], (str, list)))):
        _unavailable()
    anchors, count = {}, 0
    for entry in history:
        count += entry["type"] != "assistant"
        if entry["type"] == "user" and "turn" in entry:
            if entry["turn"] in anchors:
                _unavailable()
            anchors[entry["turn"]] = count
    turns, previous_anchor, previous_turn = set(), 0, 0
    for update in state["updates"]:
        if (set(update) != {"turn", "anchor", "item"} or type(update["turn"]) is not int
                or update["turn"] <= previous_turn or update["turn"] in turns
                or type(update["anchor"]) is not int or update["anchor"] <= previous_anchor
                or (anchors and update["turn"] not in anchors)
                or (update["turn"] in anchors and update["anchor"] != anchors[update["turn"]])
                or not isinstance(update["item"], dict) or set(update["item"]) != {"role", "content"}
                or update["item"]["role"] != ("developer" if provider == "openai" else "system")
                or not isinstance(update["item"]["content"], str)):
            _unavailable()
        users = [entry for entry in history if entry["type"] == "user"
                 and entry.get("turn") == update["turn"]]
        if users:
            pair = [{"role": "user", "content": users[0]["text"]}, update["item"]]
            if not any(state["input"][i:i + 2] == pair for i in range(len(state["input"]) - 1)):
                _unavailable()
        turns.add(update["turn"])
        previous_anchor, previous_turn = update["anchor"], update["turn"]
    declarations = state.get("context_updates", [])
    if "context_updates" in state and declarations != _declarations(state):
        _unavailable()
    return declarations


def _declarations(state):
    return [{"turn": u["turn"], "text": u["item"]["content"]}
            for u in sorted(state["updates"], key=lambda u: u["turn"])]


def validate_source(provider, history, state):
    """Pure saved-v3 validation/projection; no active user or clock capture.

    Returns fresh ``input``, explicit ``context_updates`` and ``covered_turns``.
    Coverage binds public model/action facts to this source, not provider
    consumption or current credential/model compatibility. Saved
    output digests retain their original insertion-order-sensitive format.
    """
    try:
        declarations = _source(provider, history, state, protocol=PROTOCOLS[provider])
        _, native, _, covered = _restore(provider, history, state)
        return {"input": copy.deepcopy(native), "context_updates": copy.deepcopy(declarations),
                "covered_turns": covered}
    except (KeyError, TypeError, ValueError, AttributeError, ProviderError):
        _unavailable()


def snapshot_context(snapshot, history, *, provider, continuation):
    """Accept only source coverage independently established by this backend."""
    sources, covered = set(), set()
    for origin, state in snapshot.source_continuations.items():
        if isinstance(state, dict) and state.get("version") == 3:
            validated = validate_source(origin, history, state)
            covered.update(validated["covered_turns"])
            sources.add(origin)
    native_starts = {entry["turn"] for entry in snapshot.source_records if entry["type"] == "native_tool_start"}
    allowed = {f"continuation:{origin}:source_not_established" for origin in sources}
    allowed.update(f"turn:{turn}:capture_evidence_missing" for turn in covered - native_starts)
    allowed.update(f"turn:{turn}:capture_incomplete" for turn in _cli_public_turns(snapshot, history))
    if any(issue not in allowed for issue in snapshot.issues):
        _unavailable()
    selected = snapshot.source_continuations.get(provider)
    if selected is not None and selected != continuation:
        _unavailable()
    responses = continuation.get("responses", []) if isinstance(continuation, dict) else []
    captured = [{key: response[key] for key in ("anchor", "public", "output")} for response in responses]
    if any(segment["response"] not in captured for segment in snapshot.private_segments):
        # Native required material needs its original prefix; an API cannot
        # silently present public text while dropping a required signed block.
        _unavailable()
    return snapshot.owned_context_updates


def _cli_public_turns(snapshot, history):
    """Consume Store-validated CLI facts, without promoting snapshot completeness.

    The shared producer validates each runtime's app-public source and terminal
    seal against raw records; a Codex fact is not a vendor receipt. Here each
    fact still binds selected source references, ordered history and owned clock.
    """
    try:
        facts = getattr(snapshot, "cli_public_sources", [])
        if not isinstance(facts, list):
            _unavailable()
        if not facts:
            return set()
        if history_digest(json.loads(snapshot.payload)) != snapshot.digest:
            _unavailable()
        fields = {"version", "turn", "runtime", "launch_ref", "end_ref",
                  "terminal_source_digest", "public_digest", "clock_digest"}
        turns = set()
        for fact in facts:
            if (not isinstance(fact, dict) or set(fact) != fields
                    or type(fact["version"]) is not int or fact["version"] != 1
                    or type(fact["turn"]) is not int or not 0 < fact["turn"] <= snapshot.history_through_turn
                    or fact["turn"] in turns
                    or fact["runtime"] not in ("claude-code-local", "codex-local")):
                _unavailable()
            turn = fact["turn"]
            for key in ("terminal_source_digest", "public_digest", "clock_digest"):
                value = fact[key]
                if (not isinstance(value, str) or len(value) != 64
                        or any(c not in "0123456789abcdef" for c in value)):
                    _unavailable()
            for key, kind in (("launch_ref", "launch"), ("end_ref", "end")):
                ref = fact[key]
                if (not isinstance(ref, dict) or set(ref) != {"seq", "digest"}
                        or type(ref["seq"]) is not int):
                    _unavailable()
                matches = [entry for entry in snapshot.source_records
                           if entry["turn"] == turn and entry["type"] == kind]
                if (len(matches) != 1 or ref != {k: matches[0][k] for k in ("seq", "digest")}):
                    _unavailable()
            selected = [entry for entry in history if entry.get("turn") == turn]
            clocks = [entry for entry in snapshot.owned_context_updates if entry["turn"] == turn]
            if (fact["launch_ref"]["seq"] >= fact["end_ref"]["seq"] or not selected
                    or history_digest(selected) != fact["public_digest"]
                    or history_digest([entry for entry in snapshot.public_history if entry["turn"] == turn])
                    != fact["public_digest"]
                    or len(clocks) != 1 or history_digest(clocks[0]["text"]) != fact["clock_digest"]):
                _unavailable()
            turns.add(turn)
        return turns
    except (KeyError, TypeError, ValueError, AttributeError):
        _unavailable()


def initial(provider, history, continuation, *, target, bootstrap, turn, context_update,
            owned_context_updates=()):
    """Restore exact prefixes, projecting explicit foreign clocks once per turn."""
    try:
        if target["protocol"] != PROTOCOLS[provider]:
            _unavailable()
        return _initial(provider, history, continuation, target=target, bootstrap=bootstrap,
                        turn=turn, context_update=context_update, owned_context_updates=owned_context_updates,
                        validate=validate_source)
    except (KeyError, TypeError, ValueError, AttributeError):
        _unavailable()


def initial_native_anthropic(history, continuation, *, target, bootstrap, turn, context_update: str,
                             owned_context_updates=(), project_response):
    """Pure Claude native reconstruction after the native owner's guards.

    ``project_response(output_blocks)`` returns exact public assistant/tool-call
    entries using the native owner's paragraph/name normalization. This proves
    consistency only; the caller owns capture/account/model/required-state checks.
    API entry points never select this protocol or this projector.
    """
    def validate(provider, history, state):
        if (state["target"].get("runtime") != "claude-code-local" or not state["responses"]
                or state["target"].get("provider", "anthropic") != "anthropic"):
            _unavailable()
        _source(provider, history, state, protocol="anthropic-native-v1")
        _restore(provider, history, state, project_response=project_response)

    try:
        if (target.get("runtime") != "claude-code-local" or target.get("protocol") != "anthropic-native-v1"
                or target.get("provider", "anthropic") != "anthropic"
                or not isinstance(context_update, str) or not callable(project_response)):
            _unavailable()
        return _initial("anthropic", history, continuation, target=target, bootstrap=bootstrap, turn=turn,
                        context_update=lambda: context_update, owned_context_updates=owned_context_updates,
                        validate=validate, project_response=project_response)
    except (KeyError, TypeError, ValueError, AttributeError, ProviderError):
        _unavailable()


def _initial(provider, history, continuation, *, target, bootstrap, turn, context_update, owned_context_updates,
             validate, project_response=None):
    if not history or history[-1]["type"] != "user":
        _unavailable()
    if continuation is None:
        state = {"version": 3, "provider": provider, "target": copy.deepcopy(target),
                 "bootstrap": copy.deepcopy(bootstrap), "updates": [], "context_updates": [],
                 "responses": [], "input": []}
    else:
        validate(provider, history, continuation)
        state = copy.deepcopy(continuation)
        if state["bootstrap"] != bootstrap:
            _unavailable()
        if state["target"] != target:
            opaque = any(block.get("type") in ("reasoning", "thinking", "redacted_thinking")
                         for response in state["responses"] for block in response["output"])
            if opaque or {k: v for k, v in state["target"].items() if k != "model"} != {
                    k: v for k, v in target.items() if k != "model"}:
                _unavailable()
            state["target"] = copy.deepcopy(target)
    anchors, count = {}, 0
    for entry in history:
        count += entry["type"] != "assistant"
        if entry["type"] == "user" and "turn" in entry:
            anchors[entry["turn"]] = count
    if history[-1].get("turn", turn) != turn:
        _unavailable()
    anchors[turn] = count
    updates = {u["turn"]: u for u in state["updates"]}
    for declaration in owned_context_updates:
        if (set(declaration) != {"turn", "text"} or type(declaration["turn"]) is not int
                or declaration["turn"] not in anchors or not isinstance(declaration["text"], str)):
            _unavailable()
        number = declaration["turn"]
        update = {"turn": number, "anchor": anchors[number],
                  "item": {"role": "developer" if provider == "openai" else "system", "content": declaration["text"]}}
        if number in updates and updates[number] != update:
            _unavailable()
        updates[number] = update
    state["updates"] = sorted(updates.values(), key=lambda u: u["anchor"])
    # Existing response inputs and final captured input still constrain the
    # merged source. A new declaration cannot rewrite an old signed prefix.
    public, native, anchor, _ = _restore(provider, history, state, project_response=project_response)
    previous = updates.get(turn)
    if previous is not None:
        if previous["anchor"] != anchor:
            _unavailable()
    else:
        if any(u["turn"] >= turn for u in state["updates"]):
            _unavailable()
        item = {"role": "developer" if provider == "openai" else "system", "content": context_update()}
        state["updates"].append({"turn": turn, "anchor": anchor, "item": item})
        native.append(copy.deepcopy(item))
    state["context_updates"] = _declarations(state)
    state["input"] = copy.deepcopy(native)
    return public, native, state


def restore_native_anthropic(history, state, *, project_response):
    """Reconstruct an admitted native prefix, including the active tool exchange.

    Unlike initial_native_anthropic this does not add a user or a clock. The
    native owner supplies validated captures, declarations and actual outcomes.
    """
    try:
        if (state["target"].get("runtime") != "claude-code-local"
                or state["target"].get("provider", "anthropic") != "anthropic"):
            _unavailable()
        _source("anthropic", history, state, protocol="anthropic-native-v1")
        public, messages, _, _ = _restore("anthropic", history, state,
                                         project_response=project_response, strict_json=True)
        return public, messages
    except (KeyError, TypeError, ValueError, AttributeError, ProviderError):
        _unavailable()


def _restore(provider, history, state, *, project_response=None, strict_json=False):
    def equal(left, right):
        return left == right and (not strict_json or history_digest(left) == history_digest(right))

    public = [public_entry(entry) for entry in history]
    native, cursor, anchor = copy.deepcopy(state["bootstrap"].get("prefix", [])), 0, 0
    updates = {}
    for update in state["updates"]:
        at = update["anchor"]
        if type(at) is not int or at <= 0 or at in updates:
            _unavailable()
        updates[at] = update
    applied, matched, seen_calls = set(), set(), set()
    turn_at_anchor, count, active_turn = {}, 0, None
    for entry in history:
        if entry["type"] == "user":
            active_turn = entry.get("turn")
        count += entry["type"] != "assistant"
        turn_at_anchor[count] = active_turn
    candidates = {u["turn"] for u in state["updates"][-1:]}

    def append_public(entry):
        nonlocal anchor
        native.extend(history_input(provider, [entry]))
        anchor += entry["type"] != "assistant"
        if anchor in updates and anchor not in applied:
            if entry["type"] != "user":
                _unavailable()
            native.append(copy.deepcopy(updates[anchor]["item"]))
            applied.add(anchor)

    for response in state["responses"]:
        if project_response is None:
            events = openai_events(response["output"]) if provider == "openai" else anthropic_events(response["output"])
            projected = [public_event(event) for event in events]
        else:
            projected = project_response(copy.deepcopy(response["output"]))
        if (not isinstance(projected, list) or any(entry.get("type") not in ("assistant", "tool_call")
                or public_entry(entry) != entry for entry in projected)):
            _unavailable()
        ids = [entry["call_id"] for entry in projected if entry["type"] == "tool_call"]
        if project_response is not None and ids != [block["id"] for block in response["output"]
                                                    if block.get("type") == "tool_use"]:
            _unavailable()
        if (not equal(projected, response["public"])
                or digest(response["output"]) != response.get("output_digest")
                or len(ids) != len(set(ids)) or seen_calls.intersection(ids)):
            _unavailable()
        seen_calls.update(ids)
        at = response["anchor"]
        if type(at) is not int or at < anchor:
            _unavailable()
        while anchor < at and cursor < len(public):
            append_public(public[cursor])
            cursor += 1
        if anchor != at or not equal(native, response["input"]):
            _unavailable()
        if turn_at_anchor.get(at) is not None:
            candidates.add(turn_at_anchor[at])
        # Failed turns omit public assistant text. Stable anchors count only
        # user/call/result/outcome entries, retaining their captured native output.
        expected = response["public"]
        calls = {e["call_id"]: e for e in expected if e["type"] == "tool_call"}
        texts = [e for e in expected if e["type"] == "assistant"]
        results, encountered = {}, set()
        while cursor < len(public):
            entry = public[cursor]
            kind = entry["type"]
            if kind == "assistant" and texts and entry == texts[0]:
                texts.pop(0)
            elif kind == "tool_call" and entry["call_id"] in calls:
                if not equal(entry, calls[entry["call_id"]]):
                    _unavailable()
                encountered.add(entry["call_id"])
            elif kind == "tool_result" and entry["call_id"] in encountered:
                results[entry["call_id"]] = entry
            else:
                break
            matched.add(cursor)
            anchor += kind != "assistant"
            cursor += 1
        native_results = []
        for call_id in calls:
            entry = results.get(call_id)
            if entry is None:
                # Durable ToolCall precedes invocation. Missing persisted calls
                # were not executed; a persisted call without result is uncertain.
                entry = {"call_id": call_id, "outcome": "uncertain" if call_id in encountered else "cancelled",
                         "result": None if call_id in encountered else {"status": "not_executed"}}
            native_results.append({"call_id": call_id, "text": result_text(entry), "outcome": entry["outcome"]})
        append_output(provider, native, response["output"], native_results)
    for entry in public[cursor:]:
        append_public(entry)
    if applied != set(updates) or not equal(native[:len(state["input"])], state["input"]):
        _unavailable()
    # Replaying public projection does not establish its source. Every model
    # message/action in a covered turn must match captured output.
    uncovered = {entry.get("turn") for i, entry in enumerate(history)
                 if entry["type"] in ("assistant", "tool_call", "tool_result") and i not in matched}
    return public, native, anchor, sorted(candidates - uncovered)


def append_output(provider, wire, output, results):
    if provider == "openai":
        wire.extend(copy.deepcopy(output))
        wire.extend({"type": "function_call_output", "call_id": r["call_id"], "output": r["text"]}
                    for r in results)
    else:
        wire.append({"role": "assistant", "content": copy.deepcopy(output)})
        if results:
            wire.append({"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": r["call_id"], "content": r["text"],
                 "is_error": r["outcome"] != "completed"} for r in results]})


def public_event(event):
    if isinstance(event, AssistantMessage):
        return {"type": "assistant", "text": event.text}
    return {"type": "tool_call", "call_id": event.call_id, "name": event.name,
            "arguments": copy.deepcopy(event.arguments)}


def bootstrap(provider, policy):
    from ...domain_api.invoke import loader_definition
    loader = loader_definition()
    if provider == "openai":
        return {"prefix": [{"role": "developer", "content": policy}],
                "tools": [{"type": "function", "name": loader["name"], "description": loader["description"],
                           "parameters": loader["input_schema"], "strict": False}]}
    return {"system": policy, "tools": [{**loader, "strict": False}]}


def payload(provider, model, effort, wire, bootstrap, max_output, *, tools):
    if provider == "openai":
        return {"model": model, "input": wire,
                "stream": True, "store": False, "truncation": "disabled", "tool_choice": "auto",
                "service_tier": "default",
                "include": ["reasoning.encrypted_content"], "reasoning": {"effort": effort},
                "max_output_tokens": max_output, "tools": copy.deepcopy(tools)}
    return {"model": model, "system": bootstrap["system"], "messages": wire, "stream": True,
            "max_tokens": max_output, "thinking": {"type": "adaptive"},
            "service_tier": "standard_only", "speed": "standard",
            "output_config": {"effort": effort}, "tool_choice": {"type": "auto"},
            "tools": copy.deepcopy(tools)}


def call(call_id, name, arguments):
    if not isinstance(call_id, str) or not call_id or not isinstance(name, str) or not isinstance(arguments, dict):
        raise ProviderError()
    return ToolCall(call_id, name, arguments)


def openai_events(items):
    events = []
    for item in items:
        kind = item["type"]
        if kind == "message":
            if item.get("status") != "completed" or item.get("role") != "assistant":
                raise ProviderError()
            for block in item["content"]:
                if block["type"] not in ("output_text", "refusal"):
                    raise ProviderError()
                text = block["text"] if block["type"] == "output_text" else block["refusal"]
                events.append(AssistantMessage(text))
        elif kind == "function_call":
            if item.get("status") != "completed":
                raise ProviderError()
            events.append(call(item["call_id"], item["name"], decode_json(item["arguments"])))
        elif kind != "reasoning":
            raise ProviderError()  # No provider-hosted tools are authorized.
    return events


def anthropic_events(blocks):
    events = []
    for block in blocks:
        if block["type"] == "text":
            events.append(AssistantMessage(block["text"]))
        elif block["type"] == "tool_use":
            events.append(call(block["id"], block["name"], block["input"]))
        elif block["type"] not in ("thinking", "redacted_thinking"):
            raise ProviderError()
    return events
