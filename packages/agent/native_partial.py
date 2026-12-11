"""Pure, conservative decoding of a stopped Anthropic text-stream observation.

This is private source evidence, never a completed model response. Producers and
history readers share this decoder. It performs no I/O, execution or allocation
of generation identities; unsupported bytes remain the producer's private data.
"""
import base64
import copy
import hashlib
import json
import re
import uuid

TYPE = "native_partial_stream"
ADMISSION_TYPE = "native_request_admission"
VERSION = 1
PARAGRAPH = "\n\n"
_REQUEST_KEYS = {
    "model", "messages", "system", "tools", "max_tokens", "thinking", "context_management",
    "output_config", "stream", "temperature", "top_p", "top_k", "stop_sequences",
    "service_tier", "speed", "tool_choice",
}


def _require(condition):
    if not condition:
        raise ValueError("Unsupported native partial observation.")


def _bytes(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                      allow_nan=False).encode("utf-8")


def digest(value):
    return hashlib.sha256(_bytes(value)).hexdigest()


def _text(value):
    return isinstance(value, str) and bool(value)


def _integer(value, minimum=0):
    return type(value) is int and value >= minimum


def _hash(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value) is not None


def _keys(value, required, optional=()):
    _require(isinstance(value, dict) and set(required) <= set(value)
             and set(value) <= set(required) | set(optional))


def _scope(value):
    _keys(value, ("conversation_id", "turn", "launch_id"))
    _require(_text(value["conversation_id"]) and _text(value["launch_id"]) and _integer(value["turn"], 1))


def _ref(value):
    _keys(value, ("seq", "digest"))
    _require(_integer(value["seq"], 1) and _hash(value["digest"]))


def _usage(value):
    _keys(value, (), ("input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
    _require(all(_integer(count) for count in value.values()))


def _object(pairs):
    result = {}
    for key, value in pairs:
        _require(key not in result)
        result[key] = value
    return result


def decode_text_prefix(raw: bytes, *, model: str) -> dict:
    """Decode only a complete-frame prefix without message_stop or opaque state.

    chunks follow the native Text event convention: initial text, each text delta,
    and two newlines only for a real content_block_stop. An open block gains none.
    """
    _require(isinstance(raw, bytes) and bool(raw) and _text(model))
    message, blocks, chunks, metadata = None, [], [], None
    offset = 0
    for boundary in re.finditer(br"\r?\n\r?\n", raw):
        frame = raw[offset:boundary.start()]
        offset = boundary.end()
        lines = frame.decode("utf-8").splitlines()
        declared, data = [], []
        for line in lines:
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
        kind = event.get("type")
        if kind == "ping":
            _keys(event, ("type",))
        elif kind == "message_start":
            _keys(event, ("type", "message"))
            _require(message is None)
            message = event["message"]
            _keys(message, ("id", "type", "role", "model", "content", "stop_reason", "stop_sequence", "usage"))
            _require(_text(message["id"]) and message["type"] == "message" and message["role"] == "assistant"
                     and message["model"] == model and message["content"] == []
                     and message["stop_reason"] is None and message["stop_sequence"] is None)
            _usage(message["usage"])
        elif kind == "content_block_start":
            _keys(event, ("type", "index", "content_block"))
            block = event["content_block"]
            _keys(block, ("type", "text"))
            _require(message is not None and metadata is None and _integer(event["index"])
                     and event["index"] == len(blocks) and (not blocks or blocks[-1]["stopped"])
                     and block["type"] == "text" and isinstance(block["text"], str))
            blocks.append({"index": event["index"], "text": block["text"], "stopped": False})
            if block["text"]:
                chunks.append(block["text"])
        elif kind == "content_block_delta":
            _keys(event, ("type", "index", "delta"))
            delta = event["delta"]
            _keys(delta, ("type", "text"))
            _require(blocks and metadata is None and _integer(event["index"])
                     and event["index"] == len(blocks) - 1 and not blocks[-1]["stopped"]
                     and delta["type"] == "text_delta" and isinstance(delta["text"], str))
            blocks[-1]["text"] += delta["text"]
            chunks.append(delta["text"])
        elif kind == "content_block_stop":
            _keys(event, ("type", "index"))
            _require(blocks and metadata is None and _integer(event["index"])
                     and event["index"] == len(blocks) - 1 and not blocks[-1]["stopped"])
            blocks[-1]["stopped"] = True
            chunks.append(PARAGRAPH)
        elif kind == "message_delta":
            _keys(event, ("type", "delta"), ("usage",))
            _keys(event["delta"], ("stop_reason", "stop_sequence"))
            _require(message is not None and metadata is None and all(block["stopped"] for block in blocks)
                     and event["delta"]["stop_reason"] in ("end_turn", "max_tokens", "stop_sequence", "refusal")
                     and (event["delta"]["stop_sequence"] is None or isinstance(event["delta"]["stop_sequence"], str)))
            if "usage" in event:
                _usage(event["usage"])
            metadata = event
        else:
            _require(False)
    _require(offset == len(raw) and message is not None)
    public = [{"type": "assistant", "text": block["text"] + (PARAGRAPH if block["stopped"] else "")}
              for block in blocks if block["text"] or block["stopped"]]
    return {"message": message, "blocks": blocks, "chunks": chunks, "public": public, "message_delta": metadata}


def _generation(generation):
    _keys(generation, ("id", "ordinal", "scope", "launch", "request", "request_digest", "admission",
                       "prior_captures", "account_binding", "context_updates", "context_bindings"))
    _require(isinstance(generation["id"], str) and str(uuid.UUID(generation["id"])) == generation["id"]
             and _integer(generation["ordinal"], 1))
    _scope(generation["scope"])
    _ref(generation["launch"])
    request = generation["request"]
    _keys(request, ("model", "system", "tools", "messages", "stream"), _REQUEST_KEYS)
    _require(_text(request["model"]) and isinstance(request["system"], (str, list))
             and isinstance(request["tools"], list) and isinstance(request["messages"], list)
             and request["stream"] is True and generation["request_digest"] == digest(request))
    admission = generation["admission"]
    _keys(admission, ("sequence", "digest", "snapshot"))
    _require(_integer(admission["sequence"], 1) and isinstance(admission["snapshot"], dict)
             and admission["snapshot"].get("sequence") == admission["sequence"]
             and admission["digest"] == digest(admission["snapshot"]))
    _require(isinstance(generation["prior_captures"], list))
    for reference in generation["prior_captures"]:
        _ref(reference)
    sequences = [reference["seq"] for reference in generation["prior_captures"]]
    _require(sequences == sorted(set(sequences)))
    marker = generation["account_binding"]
    _require(marker is None or isinstance(marker, str)
             and re.fullmatch("native-account-v1:sha256:[0-9a-f]{64}", marker) is not None)
    _require(isinstance(generation["context_updates"], list) and isinstance(generation["context_bindings"], list))


def make_request_admission(*, generation: dict, user: dict) -> dict:
    """Encode the engine's pre-forward first-request receipt; infer no ACK."""
    result = {"type": ADMISSION_TYPE, "version": VERSION,
              "generation": copy.deepcopy(generation), "user": copy.deepcopy(user)}
    validate_request_admission(result)
    return result


def validate_request_admission(source: dict) -> dict:
    """Validate the receipt schema; the reader binds its earlier source record."""
    _keys(source, ("type", "version", "generation", "user"))
    _require(source["type"] == ADMISSION_TYPE and type(source["version"]) is int and source["version"] == VERSION)
    _generation(source["generation"])
    _require(source["generation"]["ordinal"] == 1)
    _ref(source["user"])
    return copy.deepcopy(source["generation"])


def make_observation(*, generation: dict, raw: bytes, fragment_id: str, closure: dict,
                     request_admission: dict) -> dict:
    """Build the shared supported observation; the caller supplies observed facts."""
    result = {"type": TYPE, "version": VERSION, "generation": copy.deepcopy(generation),
              "request_admission": copy.deepcopy(request_admission),
              "fragment": {"id": fragment_id, "encoding": "base64", "data": base64.b64encode(raw).decode("ascii"),
                           "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()},
              "observation": decode_text_prefix(raw, model=generation["request"]["model"]),
              "closure": copy.deepcopy(closure)}
    validate_observation(result)
    return result


def validate_observation(source: dict) -> dict:
    """Recompute the text-only state from retained bytes; no filename is trusted."""
    _keys(source, ("type", "version", "generation", "request_admission", "fragment", "observation", "closure"))
    _require(source["type"] == TYPE and type(source["version"]) is int and source["version"] == VERSION)
    _generation(source["generation"])
    _ref(source["request_admission"])
    fragment = source["fragment"]
    _keys(fragment, ("id", "encoding", "data", "bytes", "sha256"))
    _require(isinstance(fragment["id"], str) and re.fullmatch("[A-Za-z0-9_-]+\\.sse", fragment["id"]) is not None
             and fragment["encoding"] == "base64" and isinstance(fragment["data"], str)
             and _integer(fragment["bytes"], 1) and _hash(fragment["sha256"]))
    raw = base64.b64decode(fragment["data"], validate=True)
    _require(base64.b64encode(raw).decode("ascii") == fragment["data"] and len(raw) == fragment["bytes"]
             and hashlib.sha256(raw).hexdigest() == fragment["sha256"])
    observed = decode_text_prefix(raw, model=source["generation"]["request"]["model"])
    _require(_bytes(observed) == _bytes(source["observation"]))
    closure = source["closure"]
    _keys(closure, ("reason", "http_status", "admission_closed", "handler_ended", "admitted_request_count", "stop"))
    _ref(closure["stop"])
    _require(closure["reason"] == "stop" and type(closure["http_status"]) is int and closure["http_status"] == 200
             and closure["admission_closed"] is True and closure["handler_ended"] is True
             and type(closure["admitted_request_count"]) is int
             and closure["admitted_request_count"] == source["generation"]["ordinal"])
    return observed
