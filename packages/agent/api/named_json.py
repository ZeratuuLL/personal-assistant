"""Pure named-json-v1 framing. Tool validation and execution belong to Registry."""
from dataclasses import dataclass
import json
import math
import uuid

CODEC = "named-json-v1"
SCHEMA = {
    "type": "object",
    "properties": {
        "text": {"type": "string"},
        "calls": {"type": "array", "items": {
            "type": "object", "properties": {
                "name": {"type": "string"}, "arguments_json": {"type": "string"}},
            "required": ["name", "arguments_json"], "additionalProperties": False}},
    },
    "required": ["text", "calls"], "additionalProperties": False,
}


class ProtocolError(ValueError):
    def __init__(self):
        super().__init__("Invalid named-json-v1 response")


def _fail(*_):
    raise ProtocolError()


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            _fail()
        result[key] = value
    return result


_DECODER = json.JSONDecoder(object_pairs_hook=_pairs, parse_constant=_fail)


def _json_value(value):
    """Reject non-JSON values and Unicode that cannot be emitted as UTF-8."""
    if isinstance(value, str):
        if any(0xD800 <= ord(c) <= 0xDFFF for c in value):
            _fail()
    elif value is None or type(value) in (bool, int):
        pass
    elif type(value) is float:
        if not math.isfinite(value):
            _fail()
    elif isinstance(value, list):
        for item in value:
            _json_value(item)
    elif isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str):
                _fail()
            _json_value(key)
            _json_value(item)
    else:
        _fail()


def _load(raw):
    if not isinstance(raw, str):
        _fail()
    try:
        value = _DECODER.decode(raw)
        _json_value(value)
        return value
    except (ValueError, RecursionError, OverflowError):
        raise ProtocolError() from None


@dataclass(frozen=True)
class Call:
    name: str
    arguments_json: str
    arguments: dict


@dataclass(frozen=True)
class Response:
    text: str
    calls: tuple[Call, ...]


def decode(raw: str) -> Response:
    """Validate the entire envelope and every argument object before returning."""
    envelope = _load(raw)
    if (not isinstance(envelope, dict) or set(envelope) != {"text", "calls"}
            or not isinstance(envelope["text"], str) or not isinstance(envelope["calls"], list)):
        _fail()
    calls = []
    for item in envelope["calls"]:
        if (not isinstance(item, dict) or set(item) != {"name", "arguments_json"}
                or not isinstance(item["name"], str) or not isinstance(item["arguments_json"], str)):
            _fail()
        arguments = _load(item["arguments_json"])
        if not isinstance(arguments, dict):
            _fail()
        calls.append(Call(item["name"], item["arguments_json"], arguments))
    return Response(envelope["text"], tuple(calls))


class TextStream:
    """Incremental JSON envelope parser exposing only root string ``text``.

    Keys and the calls array use the standard JSON decoder. Its incomplete input
    stays buffered until more data or finish(). The root text string is decoded
    incrementally with JSON escape and surrogate-pair rules. No partial calls or
    argument strings are exposed; finish() applies complete semantic validation.
    """
    def __init__(self):
        self._raw = ""
        self._pos = 0
        self._state = "start"
        self._keys = set()
        self._key = None
        self._high = None
        self._text = []
        self._finished = False
        self._failed = False

    def feed(self, fragment: str) -> str:
        if self._finished or self._failed or not isinstance(fragment, str):
            self._failed = True
            _fail()
        self._raw += fragment
        emitted = []
        try:
            while self._pos < len(self._raw):
                if self._state == "text":
                    if not self._string_character(emitted):
                        break
                    continue
                char = self._raw[self._pos]
                if char in " \t\r\n":
                    self._pos += 1
                    continue
                if self._state == "start":
                    if char != "{":
                        _fail()
                    self._pos += 1
                    self._state = "first_key"
                elif self._state in ("first_key", "key"):
                    if self._state == "first_key" and char == "}":
                        self._pos += 1
                        self._state = "done"
                        continue
                    if char != '"':
                        _fail()
                    try:
                        key, end = _DECODER.raw_decode(self._raw, self._pos)
                    except json.JSONDecodeError:
                        break
                    if key not in ("text", "calls") or key in self._keys:
                        _fail()
                    self._keys.add(key)
                    self._key, self._pos, self._state = key, end, "colon"
                elif self._state == "colon":
                    if char != ":":
                        _fail()
                    self._pos += 1
                    self._state = "value"
                elif self._state == "value":
                    if self._key == "text":
                        if char != '"':
                            _fail()
                        self._pos += 1
                        self._state = "text"
                    else:
                        if char != "[":
                            _fail()
                        try:
                            _, self._pos = _DECODER.raw_decode(self._raw, self._pos)
                        except json.JSONDecodeError:
                            break
                        self._state = "separator"
                elif self._state == "separator":
                    if char not in ",}":
                        _fail()
                    self._pos += 1
                    self._state = "key" if char == "," else "done"
                else:  # A completed root allows whitespace, never another value.
                    _fail()
            return "".join(emitted)
        except (ValueError, RecursionError, OverflowError):
            self._failed = True
            raise ProtocolError() from None

    def _string_character(self, emitted):
        char = self._raw[self._pos]
        width = 1
        if char == '"':
            if self._high is not None:
                _fail()
            self._pos += 1
            self._state = "separator"
            return True
        if ord(char) < 0x20:
            _fail()
        if char == "\\":
            if self._pos + 1 == len(self._raw):
                return False
            escape = self._raw[self._pos + 1]
            if escape == "u":
                if len(self._raw) < self._pos + 6:
                    return False
                digits = self._raw[self._pos + 2:self._pos + 6]
                if any(c not in "0123456789abcdefABCDEF" for c in digits):
                    _fail()
                char, width = chr(int(digits, 16)), 6
            else:
                escapes = {'"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}
                if escape not in escapes:
                    _fail()
                char, width = escapes[escape], 2
        self._pos += width
        point = ord(char)
        if self._high is not None:
            if not 0xDC00 <= point <= 0xDFFF:
                _fail()
            char = chr(0x10000 + ((self._high - 0xD800) << 10) + point - 0xDC00)
            self._high = None
        elif 0xD800 <= point <= 0xDBFF:
            self._high = point
            return True
        elif 0xDC00 <= point <= 0xDFFF:
            _fail()
        emitted.append(char)
        self._text.append(char)
        return True

    def finish(self) -> Response:
        if self._finished or self._failed:
            _fail()
        self._finished = True
        response = decode(self._raw)
        if self._state != "done" or self._high is not None or response.text != "".join(self._text):
            _fail()
        return response


def call_id(generation_id: str, call_index: int) -> str:
    """Derive correlation only; the caller allocates and persists the UUID."""
    try:
        identity = uuid.UUID(generation_id)
        if str(identity) != generation_id or type(call_index) is not int or call_index < 0:
            _fail()
    except (ValueError, AttributeError, TypeError):
        raise ProtocolError() from None
    return f"nj1_{identity.hex}_{call_index}"


def encode_results(records: list[dict]) -> str:
    """Encode ordered complete public results as ordinary app-owned content."""
    if not isinstance(records, list):
        _fail()
    ids, indices = set(), set()
    for record in records:
        if (not isinstance(record, dict) or set(record) != {"call_id", "call_index", "name", "outcome", "result"}
                or not isinstance(record["call_id"], str) or not record["call_id"]
                or type(record["call_index"]) is not int or record["call_index"] < 0
                or not isinstance(record["name"], str)
                or record["outcome"] not in ("completed", "failed", "cancelled", "uncertain")
                or record["call_id"] in ids or record["call_index"] in indices):
            _fail()
        ids.add(record["call_id"])
        indices.add(record["call_index"])
    try:
        _json_value(records)
        return json.dumps({"tool_results": records}, ensure_ascii=False, sort_keys=True,
                          separators=(",", ":"), allow_nan=False)
    except (ValueError, RecursionError, OverflowError):
        raise ProtocolError() from None
