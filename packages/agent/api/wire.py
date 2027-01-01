"""Public history projection and provider-native continuation, with no elision."""
import base64
import copy
import hashlib
import json
from pathlib import Path

from ..context import public_history
from ..runtimes.base import AssistantMessage, ToolCall
from ..store import utf16_length
from .transport import ProviderError, decode_json

PROTOCOLS = {"openai": "responses-v1", "anthropic": "messages-2026-10-21"}
# Per provider: digests of earlier deployed bootstraps, then of the current one.
# Chats saved under an earlier bootstrap resume and keep their own policy.
# Editing assistant-mode.md, the skill list or a skill description changes the
# bootstrap: move the current digest into the earlier ones and pin the new
# digest(bootstrap(provider, assistant_mode.text_with_skills())).
BOOTSTRAP_UPGRADES = {
    "openai": ((
        "d59b3ba501c0bfde82dd7bf29fc43727a626124ffdd80a001c6daf470772966b",  # 0a13e8b8
        "8b7f1c9ba006eea1cf8f0f4f282345f9523543273a763347729bd960b398bf88",  # 4b1c5356: returned URLs
        "a6a1cc4c540f863f652b7ec2a55a5841d9775aa5582e3e244b1e5b429ab9b4ed",  # todo skill
        "3b4768c77b5085541642ae7529f68c048b84e5a56a7f2c4c93da234e63bcc475",  # 7bbd99dc
        "9054f9cb1eac8e0ef804b4e8b47a6ee2fca469d8afbb78437e0c1e3aede974fb",  # reminders branch
        "b91bdcb7bce60bc45b66dee7c5be155c138e734a2b65bedd17704a8abd2a3866",  # location branch
        "38c6c4d13f0ba90ce0f93ccc3750eb95115f32d8a9148b7986b8eb1caf451628",  # reminders and location joined
    ), "8818452aca11b6dd353777c36522cc33be37b41ee3bea083a805feed2ce3f651"),  # monarch skill
    "anthropic": ((
        "207e8b230cb9a85126781b02d65363e3676a800eabe6d97ac55febcb4eadf246",
        "1017953769e6d83feeb422f8c5c08dfdef067eb02223db46e7561d06451bdde3",
        "16c4415233eb73317c1b8201db97fbd331808df853da6593d0e76067b425aef8",
        "e88988e0dd8284bdcfef84ad666e59858798f1ec223fd6ec3ecf2063d79f6bef",  # 7bbd99dc
        "8b9ea2403432af445fef16e173708a85541c74a418263b80b125e56958bccf78",  # reminders branch
        "b1dc00f43a0f555ed103dabba1de7d04292a3211bec648c33808d12e7138c974",  # location branch
        "f6d399a23b5642ae066a17153a3fef7ada3daaa581bf39f45bf8122d8d4a56ab",  # reminders and location joined
    ), "926b3cef0a9ff1f23d75877705a8dc307211a0e88a5e6a49dea0b2ba523cb9bb"),  # monarch skill
}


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
    """Project shared normal definitions without modifying their schemas.

    They are the ones calls run against, loaded once per process: a replay asks for them often.
    """
    from ...domain_api.invoke import Registry, visible_definitions
    definitions = visible_definitions(loaded_skills(public), definitions=Registry().definitions)
    if provider == "openai":
        return [{"type": "function", "name": item["name"], "description": item["description"],
                 "parameters": copy.deepcopy(item["input_schema"]), "strict": False} for item in definitions]
    return [{"name": item["name"], "description": item["description"],
             "input_schema": copy.deepcopy(item["input_schema"]), "strict": False} for item in definitions]


def request_tools(provider, public):
    """The request's ``tools``. Claude's stay as first sent; ``offer_loaded_tools`` adds the rest."""
    return visible_tools(provider, public if provider == "openai" else [])


def offer_loaded_tools(provider, wire, public):
    """Give Claude the tools of skills loaded since the last request, in a message at the end.

    Changing ``tools`` would invalidate all earlier thinking. Called where a request ends, and at
    the same places when a saved chat is rendered again, so what was sent never changes.
    https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/change-tools-or-instructions
    """
    if provider == "openai":
        return
    from ...domain_api.generate import SKILL_TOOLS
    new = {name for skill in loaded_skills(public) for name in SKILL_TOOLS[skill]}
    new.difference_update(block["tool"]["definition"]["name"] for message in wire
                          if message["role"] == "system" and isinstance(message["content"], list)
                          for block in message["content"])
    added = [tool for tool in visible_tools(provider, public) if tool["name"] in new] if new else []
    if added:
        wire.append({"role": "system", "content": [
            {"type": "tool_addition", "tool": {"type": "tool_definition", "definition": tool}} for tool in added]})


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def result_text(entry):
    result = entry["result"]
    if entry.get("outcome", "completed") != "completed":
        result = {"result": result, "outcome": entry["outcome"]}
    return result if isinstance(result, str) else encoded(result)


def _picture_data(picture):
    return base64.b64encode(Path(picture["path"]).read_bytes()).decode("ascii")


def _picture_message(provider, entry):
    """A user message's pictures in order, then its text when it has some.

    https://platform.claude.com/docs/en/build-with-claude/vision
    https://developers.openai.com/api/docs/guides/images-vision
    """
    if provider == "openai":
        content = [{"type": "input_image", "image_url": f"data:{picture['media_type']};base64,{_picture_data(picture)}"}
                   for picture in entry["pictures"]]
    else:
        content = [{"type": "image", "source": {"type": "base64", "media_type": picture["media_type"],
                                                "data": _picture_data(picture)}} for picture in entry["pictures"]]
    if entry["text"]:
        content.append({"type": "input_text" if provider == "openai" else "text", "text": entry["text"]})
    return {"role": "user", "content": content}


def history_input(provider, history):
    output = []
    for entry in history:
        kind = entry["type"]
        if kind == "user" and "pictures" in entry:
            item = _picture_message(provider, entry)
        elif kind in ("user", "assistant"):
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


def initial(provider, history, continuation, *, target, bootstrap, context_updates):
    """Render the owned ledger and saved provider outputs; never execute history.

    Version 3 is the deployed format. Its redundant input/projection witnesses
    are checked once on import; version 5 stores only output blocks and clocks.
    Native private state is never accepted as API continuation.
    """
    try:
        if not history or history[-1]["type"] != "user" or target["protocol"] != PROTOCOLS[provider]:
            _unavailable()
        public = [{k: copy.deepcopy(v) for k, v in e.items() if k != "turn"} for e in history]
        updates = {u["turn"]: u["text"] for u in context_updates}
        turns = [e["turn"] for e in history if e["type"] == "user"]
        if (len(updates) != len(context_updates) or set(updates) != set(turns)
                or any(type(n) is not int or not isinstance(text, str) for n, text in updates.items())):
            _unavailable()
        old = continuation
        earlier, latest = BOOTSTRAP_UPGRADES[provider]
        if old is not None and digest(old.get("bootstrap")) in earlier and digest(bootstrap) == latest:
            bootstrap = old["bootstrap"]
        state = {"version": 5, "provider": provider, "target": copy.deepcopy(target),
                 "bootstrap": copy.deepcopy(bootstrap), "context_updates": copy.deepcopy(context_updates),
                 "responses": []}
        if old is not None:
            if (type(old.get("version")) is not int or old["version"] not in (3, 5)
                    or old["provider"] != provider or old["bootstrap"] != bootstrap):
                _unavailable()
            prior = (old["context_updates"] if old["version"] == 5 else
                     [{"turn": u["turn"], "text": u["item"]["content"]} for u in old["updates"]])
            if any(updates.get(u["turn"]) != u["text"] for u in prior):
                _unavailable()
            # The model may change between turns. Private reasoning still goes back unchanged: each
            # provider ignores what the selected model cannot read, without an error or a charge.
            # https://platform.claude.com/docs/en/build-with-claude/preserved-thinking#switch-models-and-back
            # https://developers.openai.com/api/docs/guides/reasoning#reasoning-item-removal-across-requests
            if {k: v for k, v in old["target"].items() if k != "model"} != {
                    k: v for k, v in target.items() if k != "model"}:
                _unavailable()
            state["responses"] = [{k: copy.deepcopy(r[k]) for k in ("anchor", "output", "output_digest")}
                                  for r in old["responses"]]
        native = copy.deepcopy(bootstrap.get("prefix", []))
        cursor = anchor = 0
        seen = set()

        def append(entry, original):
            native.extend(history_input(provider, [entry]))
            if entry["type"] == "user":
                native.append({"role": "developer" if provider == "openai" else "system",
                               "content": updates[original["turn"]]})

        for index, response in enumerate(state["responses"]):
            at, output = response["anchor"], response["output"]
            if type(at) is not int or at < anchor or digest(output) != response["output_digest"]:
                _unavailable()
            projected = [public_event(e) for e in (openai_events(output) if provider == "openai"
                                                   else anthropic_events(output))]
            while anchor < at and cursor < len(public):
                append(public[cursor], history[cursor])
                anchor += public[cursor]["type"] != "assistant"
                cursor += 1
            if anchor != at:
                _unavailable()
            if old["version"] == 3:
                witness = old["responses"][index]
                if encoded(witness["public"]) != encoded(projected) or encoded(witness["input"]) != encoded(native):
                    _unavailable()
            else:
                offer_loaded_tools(provider, native, public[:cursor])
            calls = {e["call_id"]: e for e in projected if e["type"] == "tool_call"}
            ids = [e["call_id"] for e in projected if e["type"] == "tool_call"]
            if len(calls) != len(ids) or seen.intersection(ids):
                _unavailable()
            seen.update(ids)
            # Stop can leave streamed fragments coalesced across provider block
            # boundaries. Match only the ordered prefix of this anchored response.
            texts = [e["text"] for e in projected if e["type"] == "assistant"]
            text = "".join(texts)
            source_turn = history[cursor - 1]["turn"] if cursor else None
            encountered, results = set(), {}
            while cursor < len(public):
                entry = public[cursor]
                if history[cursor]["turn"] != source_turn:
                    break
                if entry["type"] == "assistant" and (text or texts and entry["text"] == ""):
                    if not text.startswith(entry["text"]):
                        _unavailable()
                    text = text[len(entry["text"]):]
                elif entry["type"] == "assistant" and (not calls or set(results) != set(calls)):
                    _unavailable()  # No intervening completed call can start another response.
                elif entry["type"] == "tool_call" and entry["call_id"] in calls:
                    if encoded(entry) != encoded(calls[entry["call_id"]]):
                        _unavailable()
                    encountered.add(entry["call_id"])
                elif entry["type"] == "tool_result" and entry["call_id"] in encountered:
                    results[entry["call_id"]] = entry
                else:
                    break
                anchor += entry["type"] != "assistant"
                cursor += 1
            paired = []
            for identity in calls:
                entry = results.get(identity, {"outcome": "uncertain" if identity in encountered else "cancelled",
                                              "result": None if identity in encountered else {"status": "not_executed"}})
                paired.append({"call_id": identity, "text": result_text(entry), "outcome": entry["outcome"]})
            append_output(provider, native, output, paired)
        while cursor < len(public):
            append(public[cursor], history[cursor])
            cursor += 1
        if old is not None and old["version"] == 3 and encoded(native[:len(old["input"])]) != encoded(old["input"]):
            _unavailable()
        offer_loaded_tools(provider, native, public)
        return public, native, state
    except (KeyError, TypeError, ValueError, AttributeError, ProviderError):
        _unavailable()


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


def shown_calls(provider, output):
    """How many of a response's items or blocks are calls, which a person sees."""
    kind = "function_call" if provider == "openai" else "tool_use"
    return sum(item.get("type") == kind for item in output)


def earlier_thinking(records, continuation):
    """Thinking in a local chat's saved responses, per turn as ``store.thinking`` gives it.

    For turns from before thinking was recorded. Each response is placed by its ``anchor``, which as in
    ``initial`` never goes back; a state that does not fit its records gives none.
    """
    try:
        place, turn, anchor = {}, None, 0   # by anchor: the turn, its text and its calls so far
        for entry in public_history(records, lambda row: None):
            if entry["turn"] != turn:
                turn, at, after = entry["turn"], 0, 0
            if entry["type"] == "assistant":
                at += utf16_length(entry["text"])
                continue
            after += entry["type"] == "tool_call"
            anchor += 1
            if entry["type"] != "turn_end":
                place[anchor] = turn, at, after
        found, previous = {}, 0
        for response in continuation["responses"]:
            anchor = response["anchor"]
            if type(anchor) is not int or anchor < previous:
                return {}
            previous = anchor
            turn, at, after = place[anchor]
            for index, item in enumerate(response["output"]):
                if item["type"] == "message":
                    at += sum(utf16_length(block.get("text", block.get("refusal"))) for block in item["content"])
                elif item["type"] == "reasoning":
                    # Splash saves the same thinking in both.
                    text = "\n\n".join(part["text"] for part in item.get("summary") or item.get("content") or ())
                    if text.strip():
                        found.setdefault(turn, []).append(
                            {"text": text, "at": at, "after": after + shown_calls("openai", response["output"][:index])})
        return found
    except (KeyError, TypeError, AttributeError):
        return {}


def bootstrap(provider, policy):
    from ...domain_api.invoke import loader_definition
    loader = loader_definition()
    if provider == "openai":
        return {"prefix": [{"role": "developer", "content": policy}],
                "tools": [{"type": "function", "name": loader["name"], "description": loader["description"],
                           "parameters": loader["input_schema"], "strict": False}]}
    return {"system": policy, "tools": [{**loader, "strict": False}]}


def payload(provider, model, effort, wire, bootstrap, max_output, *, tools, summary=None):
    if provider == "openai":
        return {"model": model, "input": wire,
                "stream": True, "store": False, "truncation": "disabled", "tool_choice": "auto",
                "service_tier": "default",
                "include": ["reasoning.encrypted_content"],
                "reasoning": {"effort": effort, **({"summary": summary} if summary else {})},
                "max_output_tokens": max_output, "tools": copy.deepcopy(tools)}
    # Requests only grow, so thinking stays valid. A chat can still outlive a release that changes a
    # tool, or predate offer_loaded_tools: current models refuse it unless its old thinking is dropped.
    # https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
    return {"model": model, "system": bootstrap["system"], "messages": wire, "stream": True,
            "max_tokens": max_output,
            "thinking": {"type": "adaptive", "display": "summarized",
                         "block_binding": {"prefix_mismatch_behavior": "drop_block"}},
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
