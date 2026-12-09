"""Public history projection and provider-native continuation, with no elision."""
import copy
import hashlib
import json

from ..context import public_entry
from ..runtimes.base import AssistantMessage, ToolCall
from .transport import ProviderError, decode_json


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
        elif kind == "turn_end":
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


def initial(provider, history, continuation, *, target, bootstrap, turn, context_update):
    """Restore exact captured prefixes, then append one owned logical-turn update.

    v2 recorded outputs but not their policy/tools/time prefix. It cannot be
    migrated by guessing the context under which opaque blocks were produced.
    """
    try:
        return _initial(provider, history, continuation, target=target, bootstrap=bootstrap,
                        turn=turn, context_update=context_update)
    except (KeyError, TypeError, ValueError, AttributeError):
        # Missing/corrupt saved source is unavailable, never a guessed prefix.
        _unavailable()


def _initial(provider, history, continuation, *, target, bootstrap, turn, context_update):
    public = [public_entry(entry) for entry in history]
    if not public or public[-1]["type"] != "user":
        _unavailable()
    if continuation is None:
        state = {"version": 3, "provider": provider, "target": copy.deepcopy(target),
                 "bootstrap": copy.deepcopy(bootstrap), "updates": [], "responses": [], "input": []}
    else:
        state = copy.deepcopy(continuation)
        if (not isinstance(state, dict) or state.get("version") != 3 or state.get("provider") != provider
                or state.get("bootstrap") != bootstrap):
            _unavailable()
        if state.get("target") != target:
            # An unpriced/model-switch recovery can retain public-only output.
            # We have no proof that another target accepts signed/encrypted state.
            opaque = any(block.get("type") in ("reasoning", "thinking", "redacted_thinking")
                         for response in state["responses"] for block in response["output"])
            if opaque or {k: v for k, v in state["target"].items() if k != "model"} != {
                    k: v for k, v in target.items() if k != "model"}:
                _unavailable()
            state["target"] = copy.deepcopy(target)
    native, cursor, anchor = copy.deepcopy(bootstrap.get("prefix", [])), 0, 0
    updates = {}
    for update in state["updates"]:
        at = update["anchor"]
        if type(at) is not int or at <= 0 or at in updates:
            _unavailable()
        updates[at] = update
    applied = set()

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
        if digest(response["output"]) != response.get("output_digest"):
            _unavailable()
        at = response["anchor"]
        if type(at) is not int or at < anchor:
            _unavailable()
        while anchor < at and cursor < len(public):
            append_public(public[cursor])
            cursor += 1
        if anchor != at or native != response["input"]:
            _unavailable()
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
                if entry != calls[entry["call_id"]]:
                    _unavailable()
                encountered.add(entry["call_id"])
            elif kind == "tool_result" and entry["call_id"] in encountered:
                results[entry["call_id"]] = entry
            else:
                break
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
    if applied != set(updates) or native[:len(state["input"])] != state["input"]:
        _unavailable()
    previous = next((u for u in state["updates"] if u["turn"] == turn), None)
    if previous is not None:
        if previous["anchor"] != anchor:
            _unavailable()
    else:
        if any(u["turn"] >= turn for u in state["updates"]):
            _unavailable()
        item = {"role": "developer" if provider == "openai" else "system", "content": context_update()}
        state["updates"].append({"turn": turn, "anchor": anchor, "item": item})
        native.append(copy.deepcopy(item))
    state["input"] = copy.deepcopy(native)
    return public, native, state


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


def payload(provider, model, effort, wire, bootstrap, max_output):
    if provider == "openai":
        return {"model": model, "input": wire,
                "stream": True, "store": False, "truncation": "disabled", "tool_choice": "auto",
                "service_tier": "default",
                "include": ["reasoning.encrypted_content"], "reasoning": {"effort": effort},
                "max_output_tokens": max_output, "tools": copy.deepcopy(bootstrap["tools"])}
    return {"model": model, "system": bootstrap["system"], "messages": wire, "stream": True,
            "max_tokens": max_output, "thinking": {"type": "adaptive"},
            "service_tier": "standard_only", "speed": "standard",
            "output_config": {"effort": effort}, "tool_choice": {"type": "auto"},
            "tools": copy.deepcopy(bootstrap["tools"])}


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
