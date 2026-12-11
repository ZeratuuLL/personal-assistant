"""Pure evidence codec for an interrupted, non-executable Responses prefix.

This module grants no history authority. The reader must bind every reference to
actual records and independently reconstruct the admitted request. An item.done
can establish a complete reasoning item; an added item never does. No I/O occurs.
"""
import base64
import copy
import hashlib
import json
import math
import re
import uuid

ADMISSION_TYPE = "codex_request_admission"
TYPE = "codex_partial_stream"
VERSION = 1
PARAGRAPH = "\n\n"
_REQUEST_KEYS = {"model", "input", "instructions", "tools", "stream", "store", "reasoning", "text",
                 "parallel_tool_calls", "tool_choice", "include", "max_output_tokens", "temperature", "top_p"}
_RESPONSE_KEYS = {"id", "object", "created_at", "status", "model", "output", "error", "incomplete_details",
                  "instructions", "max_output_tokens", "parallel_tool_calls", "previous_response_id",
                  "reasoning", "store", "temperature", "text", "tool_choice", "tools", "top_p", "usage",
                  "user", "metadata", "service_tier", "background", "max_tool_calls", "prompt_cache_key",
                  "prompt_cache_retention", "safety_identifier", "top_logprobs", "truncation", "completed_at"}


def _require(condition):
    if not condition:
        raise ValueError("Unsupported Codex partial observation.")


def _json(value):
    if value is None or type(value) in (str, bool, int):
        return
    if type(value) is float:
        _require(math.isfinite(value))
    elif type(value) is list:
        for item in value:
            _json(item)
    elif type(value) is dict:
        _require(all(type(key) is str for key in value))
        for item in value.values():
            _json(item)
    else:
        _require(False)


def _bytes(value):
    _json(value)
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                      allow_nan=False).encode("utf-8")


def digest(value):
    return hashlib.sha256(_bytes(value)).hexdigest()


def _same(left, right):
    return _bytes(left) == _bytes(right)


def _keys(value, required, optional=()):
    _require(isinstance(value, dict) and set(required) <= set(value)
             and set(value) <= set(required) | set(optional))


def _text(value):
    return isinstance(value, str) and bool(value)


def _integer(value, minimum=0):
    return type(value) is int and value >= minimum


def _hash(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def _ref(value):
    _keys(value, ("seq", "digest"))
    _require(_integer(value["seq"], 1) and _hash(value["digest"]))


def _fragment_id(value):
    _require(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]+\.sse", value) is not None)


def _object(pairs):
    result = {}
    for key, value in pairs:
        _require(key not in result)
        result[key] = value
    return result


def _frames(raw):
    _require(isinstance(raw, bytes) and bool(raw))
    offset = 0
    for boundary in re.finditer(br"\r?\n\r?\n", raw):
        frame, offset = raw[offset:boundary.start()], boundary.end()
        declared, data = [], []
        # SSE lines end at wire LF/CRLF, not Unicode text separators inside
        # JSON strings. Decode each physical line without altering its payload.
        for raw_line in frame.split(b"\n"):
            line = raw_line.removesuffix(b"\r").decode("utf-8")
            if not line or line.startswith(":"):
                continue
            if line.startswith("event: "):
                declared.append(line[7:])
            elif line.startswith("data: "):
                data.append(line[6:])
            else:
                _require(False)
        if not data:
            _require(not declared)
            continue
        event = json.loads("\n".join(data), object_pairs_hook=_object,
                           parse_constant=lambda _: _require(False))
        _require(isinstance(event, dict) and (not declared or declared == [event.get("type")]))
        _bytes(event)  # Reject nonfinite overflow and invalid Unicode too.
        yield event
    _require(offset == len(raw))


def _part(part, *, reasoning):
    if reasoning:
        _keys(part, ("type", "text"))
        _require(part["type"] == "summary_text" and isinstance(part["text"], str))
        return "text"
    _require(isinstance(part, dict) and part.get("type") in ("output_text", "refusal"))
    field = "text" if part["type"] == "output_text" else "refusal"
    _keys(part, ("type", field), ("annotations", "logprobs") if field == "text" else ())
    _require(isinstance(part[field], str))
    for key in ("annotations", "logprobs"):
        if key in part:
            _require(isinstance(part[key], list) and all(isinstance(x, dict) for x in part[key]))
    return field


def _item(item, *, done):
    _require(isinstance(item, dict) and item.get("type") in ("message", "reasoning") and _text(item.get("id")))
    reasoning = item["type"] == "reasoning"
    if reasoning:
        _keys(item, ("type", "id", "summary"), ("status", "content", "encrypted_content"))
        _require(isinstance(item["summary"], list))
        if "encrypted_content" in item:
            _require(item["encrypted_content"] is None or isinstance(item["encrypted_content"], str))
        if item.get("content") is not None:
            _require(isinstance(item["content"], list))
            for block in item["content"]:
                _keys(block, ("type", "text"))
                _require(block["type"] == "reasoning_text" and isinstance(block["text"], str))
    else:
        _keys(item, ("type", "id", "role", "status", "content"), ("phase",))
        _require(item["role"] == "assistant" and isinstance(item["content"], list))
        _require(item.get("phase") in (None, "commentary", "final_answer"))
    if "status" in item:
        _require(item["status"] == ("completed" if done else "in_progress"))
    for part in item["summary" if reasoning else "content"]:
        _part(part, reasoning=reasoning)
    return reasoning


def decode_prefix(raw: bytes, *, model: str) -> dict:
    """Decode a whole-frame prefix, never response.completed or executable items.

    public is ordered by item/part. assistant_chunks contains only answer/refusal
    text and a paragraph separator on actual message item.done; summary text is
    carried separately as assistant_observation. completed_reasoning contains
    exact item.done values, without normalization or compatibility claims.
    """
    _require(_text(model))
    response_id, items, chunks, ids = None, [], [], set()
    numbered, previous_sequence, progressed = None, -1, False
    for event in _frames(raw):
        has_sequence = "sequence_number" in event
        if numbered is None:
            numbered = has_sequence
        _require(numbered == has_sequence)
        if has_sequence:
            sequence = event["sequence_number"]
            _require(_integer(sequence) and sequence == previous_sequence + 1)
            previous_sequence = sequence
        kind = event.get("type")
        extra = ("sequence_number",)
        if kind in ("response.created", "response.in_progress"):
            _keys(event, ("type", "response"), extra)
            response = event["response"]
            _keys(response, ("id", "model", "status", "output"), _RESPONSE_KEYS)
            _require(_text(response["id"]) and response["model"] == model
                     and response["status"] == "in_progress" and response["output"] == []
                     and response.get("error") is None and response.get("incomplete_details") is None)
            if kind == "response.created":
                _require(response_id is None)
                response_id = response["id"]
            else:
                _require(response_id == response["id"] and not items and not progressed)
                progressed = True
            continue
        _require(response_id is not None)
        if kind == "response.output_item.added":
            _keys(event, ("type", "output_index", "item"), extra)
            index, item = event["output_index"], event["item"]
            reasoning = _item(item, done=False)
            _require(_integer(index) and index == len(items) and item["id"] not in ids
                     and (not items or items[-1]["done"] is not None))
            ids.add(item["id"])
            parts = [{"index": i, "part": copy.deepcopy(part), "text_done": False, "done": False}
                     for i, part in enumerate(item["summary" if reasoning else "content"])]
            items.append({"index": index, "added": copy.deepcopy(item), "parts": parts, "done": None})
            if not reasoning:
                chunks.extend(part[_part(part, reasoning=False)] for part in item["content"])
            continue
        _require(items and items[-1]["done"] is None)
        state = items[-1]
        reasoning = state["added"]["type"] == "reasoning"
        index = event.get("output_index")
        _require(_integer(index) and index == state["index"])
        if kind == "response.output_item.done":
            _keys(event, ("type", "output_index", "item"), extra)
            item = event["item"]
            _require(_item(item, done=True) == reasoning and item["id"] == state["added"]["id"])
            field = "summary" if reasoning else "content"
            _require(all(part["done"] for part in state["parts"])
                     and _same(item[field], [part["part"] for part in state["parts"]]))
            if not reasoning:
                _require(_same({k: v for k, v in item.items() if k not in ("status", field)},
                               {k: v for k, v in state["added"].items() if k not in ("status", field)}))
                chunks.append(PARAGRAPH)
            state["done"] = copy.deepcopy(item)
            continue
        _require(event.get("item_id") == state["added"]["id"])
        index_field = "summary_index" if reasoning else "content_index"
        part_index = event.get(index_field)
        _require(_integer(part_index))
        base = "response.reasoning_summary_part" if reasoning else "response.content_part"
        required = ("type", "output_index", "item_id", index_field)
        if kind == base + ".added":
            _keys(event, (*required, "part"), extra)
            part = event["part"]
            text_field = _part(part, reasoning=reasoning)
            _require(part_index == len(state["parts"]) and
                     (not state["parts"] or state["parts"][-1]["done"]))
            state["parts"].append({"index": part_index, "part": copy.deepcopy(part), "text_done": False, "done": False})
            if not reasoning:
                chunks.append(part[text_field])
            continue
        _require(state["parts"] and part_index == len(state["parts"]) - 1)
        part = state["parts"][-1]
        _require(not part["done"])
        text_field = _part(part["part"], reasoning=reasoning)
        text_base = ("response.reasoning_summary_text" if reasoning else
                     "response.output_text" if text_field == "text" else "response.refusal")
        if kind == text_base + ".delta":
            _keys(event, (*required, "delta"), (*extra, "logprobs") if not reasoning and text_field == "text" else extra)
            _require(not part["text_done"] and isinstance(event["delta"], str))
            if "logprobs" in event:
                _require(isinstance(event["logprobs"], list) and all(isinstance(x, dict) for x in event["logprobs"]))
            part["part"][text_field] += event["delta"]
            if not reasoning:
                chunks.append(event["delta"])
        elif kind == text_base + ".done":
            field = "text" if text_field == "text" else "refusal"
            _keys(event, (*required, field), (*extra, "logprobs") if not reasoning and text_field == "text" else extra)
            _require(not part["text_done"] and isinstance(event[field], str)
                     and event[field] == part["part"][text_field])
            if "logprobs" in event:
                _require(isinstance(event["logprobs"], list) and all(isinstance(x, dict) for x in event["logprobs"]))
            part["text_done"] = True
        elif kind == base + ".done":
            _keys(event, (*required, "part"), extra)
            _part(event["part"], reasoning=reasoning)
            _require(_same(event["part"], part["part"]))
            part["done"] = True
        else:
            _require(False)
    _require(response_id is not None)
    public, completed_reasoning = [], []
    for state in items:
        reasoning = state["added"]["type"] == "reasoning"
        if reasoning:
            public.extend({"type": "assistant_observation", "kind": "reasoning_summary",
                           "text": part["part"]["text"], "status": "interrupted"}
                          for part in state["parts"] if part["part"]["text"])
            if state["done"] is not None:
                completed_reasoning.append(copy.deepcopy(state["done"]))
        else:
            text = "".join(part["part"][_part(part["part"], reasoning=False)] for part in state["parts"])
            if state["done"] is not None:
                text += PARAGRAPH
            if text:
                public.append({"type": "assistant", "text": text})
    return {"response_id": response_id, "model": model, "items": items,
            "assistant_chunks": chunks, "public": public, "completed_reasoning": completed_reasoning}


def _generation(generation):
    _keys(generation, ("id", "ordinal", "scope", "launch", "request", "request_digest", "admission",
                       "prior_captures", "account_binding", "origin_digest", "fragment_id",
                       "context_updates", "context_bindings"))
    _require(isinstance(generation["id"], str) and str(uuid.UUID(generation["id"])) == generation["id"]
             and _integer(generation["ordinal"], 1))
    scope = generation["scope"]
    _keys(scope, ("conversation_id", "turn", "launch_id"))
    _require(_text(scope["conversation_id"]) and _text(scope["launch_id"]) and _integer(scope["turn"], 1))
    _ref(generation["launch"])
    _require(_hash(generation["origin_digest"]))
    _fragment_id(generation["fragment_id"])
    request = generation["request"]
    _keys(request, ("model", "instructions", "tools", "input", "stream", "store"), _REQUEST_KEYS)
    _require(_text(request["model"]) and isinstance(request["instructions"], str)
             and isinstance(request["tools"], list) and isinstance(request["input"], list)
             and all(isinstance(item, dict) for item in request["tools"] + request["input"])
             and request["stream"] is True and request["store"] is False
             and generation["request_digest"] == digest(request))
    for key in ("reasoning", "text"):
        if key in request:
            _require(isinstance(request[key], dict))
    if "parallel_tool_calls" in request:
        _require(type(request["parallel_tool_calls"]) is bool)
    if "tool_choice" in request:
        _require(request["tool_choice"] == "auto")
    if "include" in request:
        _require(isinstance(request["include"], list) and all(_text(value) for value in request["include"]))
    if "max_output_tokens" in request:
        _require(_integer(request["max_output_tokens"], 1))
    for key in ("temperature", "top_p"):
        if key in request:
            _require(type(request[key]) in (int, float) and math.isfinite(request[key]))
    admission = generation["admission"]
    _keys(admission, ("sequence", "digest", "snapshot"))
    _require(_integer(admission["sequence"], 1) and isinstance(admission["snapshot"], dict)
             and type(admission["snapshot"].get("sequence")) is int
             and admission["snapshot"]["sequence"] == admission["sequence"]
             and admission["digest"] == digest(admission["snapshot"]))
    _require(isinstance(generation["prior_captures"], list))
    for reference in generation["prior_captures"]:
        _ref(reference)
    sequences = [reference["seq"] for reference in generation["prior_captures"]]
    _require(sequences == sorted(set(sequences)) and all(seq <= admission["sequence"] for seq in sequences)
             and generation["launch"]["seq"] <= admission["sequence"])
    marker = generation["account_binding"]
    _require(marker is None or isinstance(marker, str)
             and re.fullmatch(r"native-account-v1:sha256:[0-9a-f]{64}", marker) is not None)
    updates, bindings = generation["context_updates"], generation["context_bindings"]
    _require(isinstance(updates, list) and isinstance(bindings, list) and len(updates) == len(bindings))
    previous_turn, previous_index = 0, -1
    for update, binding in zip(updates, bindings):
        _keys(update, ("turn", "text"))
        _keys(binding, ("turn", "user_message_index", "update_message_index"))
        i, j = binding["user_message_index"], binding["update_message_index"]
        _require(_integer(update["turn"], 1) and previous_turn < update["turn"] <= scope["turn"]
                 and isinstance(update["text"], str) and type(binding["turn"]) is int
                 and binding["turn"] == update["turn"] and _integer(i) and _integer(j)
                 and previous_index < i and j == i + 1 and j < len(request["input"]))
        _keys(request["input"][i], ("role", "content"))
        _require(request["input"][i]["role"] == "user" and isinstance(request["input"][i]["content"], str)
                 and _same(request["input"][j], {"role": "developer", "content": update["text"]}))
        previous_turn, previous_index = update["turn"], j
    _require(previous_turn == scope["turn"])
    _bytes(generation)


def make_request_admission(*, generation: dict, user: dict) -> dict:
    result = {"type": ADMISSION_TYPE, "version": VERSION, "output": [],
              "generation": copy.deepcopy(generation), "user": copy.deepcopy(user)}
    validate_request_admission(result)
    return result


def validate_request_admission(source: dict) -> dict:
    """Validate shape, not the source record, ACK, or snapshot's authority."""
    _keys(source, ("type", "version", "output", "generation", "user"))
    _require(source["type"] == ADMISSION_TYPE and type(source["version"]) is int
             and source["version"] == VERSION and source["output"] == [])
    _generation(source["generation"])
    _ref(source["user"])
    _require(source["user"]["seq"] < source["generation"]["launch"]["seq"])
    return copy.deepcopy(source["generation"])


def make_observation(*, generation: dict, raw: bytes, closure: dict, request_admission: dict) -> dict:
    result = {"type": TYPE, "version": VERSION, "output": [], "generation": copy.deepcopy(generation),
              "request_admission": copy.deepcopy(request_admission),
              "fragment": {"id": generation["fragment_id"], "encoding": "base64", "data": base64.b64encode(raw).decode("ascii"),
                           "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()},
              "observation": decode_prefix(raw, model=generation["request"]["model"]), "closure": copy.deepcopy(closure)}
    validate_observation(result)
    return result


def validate_observation(source: dict) -> dict:
    """Recompute exact evidence; caller must verify earlier receipt/Stop sources."""
    _keys(source, ("type", "version", "output", "generation", "request_admission", "fragment", "observation", "closure"))
    _require(source["type"] == TYPE and type(source["version"]) is int
             and source["version"] == VERSION and source["output"] == [])
    generation = source["generation"]
    _generation(generation)
    _ref(source["request_admission"])
    _require(source["request_admission"]["seq"] == generation["admission"]["sequence"] + 1)
    fragment = source["fragment"]
    _keys(fragment, ("id", "encoding", "data", "bytes", "sha256"))
    _require(fragment["id"] == generation["fragment_id"] and fragment["encoding"] == "base64"
             and isinstance(fragment["data"], str) and _integer(fragment["bytes"], 1) and _hash(fragment["sha256"]))
    raw = base64.b64decode(fragment["data"], validate=True)
    _require(base64.b64encode(raw).decode("ascii") == fragment["data"] and len(raw) == fragment["bytes"]
             and hashlib.sha256(raw).hexdigest() == fragment["sha256"])
    observed = decode_prefix(raw, model=generation["request"]["model"])
    _require(_same(observed, source["observation"]))
    closure = source["closure"]
    _keys(closure, ("reason", "http_status", "admission_closed", "handler_ended", "admitted_request_count", "stop"))
    _ref(closure["stop"])
    _require(closure["stop"]["seq"] > source["request_admission"]["seq"]
             and closure["reason"] == "stop" and type(closure["http_status"]) is int and closure["http_status"] == 200
             and closure["admission_closed"] is True and closure["handler_ended"] is True
             and type(closure["admitted_request_count"]) is int
             and closure["admitted_request_count"] == generation["ordinal"])
    return observed
