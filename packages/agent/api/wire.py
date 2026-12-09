"""Public history projection and provider-native continuation, with no elision."""
import copy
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


def initial(provider, history, continuation):
    public = [public_entry(entry) for entry in history]
    if continuation is None:
        return public, history_input(provider, public), []
    if not isinstance(continuation, dict) or continuation.get("provider") != provider or continuation.get("version") != 2:
        raise ProviderError()
    responses = copy.deepcopy(continuation["responses"])
    wire, cursor, anchor = [], 0, 0
    for response in responses:
        target = response["anchor"]
        if type(target) is not int or target < anchor:
            raise ProviderError()
        while anchor < target and cursor < len(public):
            entry = public[cursor]
            wire.extend(history_input(provider, [entry]))
            anchor += entry["type"] != "assistant"
            cursor += 1
        if anchor != target:
            raise ProviderError()
        # Failed turns omit public assistant text. Stable anchors count only
        # user/call/result/outcome entries, so their private complete output can
        # still be correlated without publishing a failed reply.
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
                    raise ProviderError()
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
                # ToolCall is durable before invocation. A native proposed call
                # absent from public history was never dispatched; a persisted
                # call without a result remains uncertain, never replayed.
                entry = {"call_id": call_id, "outcome": "uncertain" if call_id in encountered else "cancelled",
                         "result": None if call_id in encountered else {"status": "not_executed"}}
            native_results.append({"call_id": call_id, "text": result_text(entry), "outcome": entry["outcome"]})
        append_output(provider, wire, response["output"], native_results)
    wire.extend(history_input(provider, public[cursor:]))
    return public, wire, responses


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


def payload(provider, model, effort, wire, policy, max_output):
    from ...domain_api.invoke import loader_definition
    loader = loader_definition()
    if provider == "openai":
        return {"model": model, "instructions": policy, "input": wire,
                "stream": True, "store": False, "truncation": "disabled", "tool_choice": "auto",
                "service_tier": "default",
                "include": ["reasoning.encrypted_content"], "reasoning": {"effort": effort},
                "max_output_tokens": max_output,
                "tools": [{"type": "function", "name": loader["name"], "description": loader["description"],
                           "parameters": loader["input_schema"], "strict": False}]}
    return {"model": model, "system": policy, "messages": wire, "stream": True,
            "max_tokens": max_output, "thinking": {"type": "adaptive"},
            "service_tier": "standard_only", "speed": "standard",
            "output_config": {"effort": effort}, "tool_choice": {"type": "auto"},
            "tools": [{**loader, "strict": False}]}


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
