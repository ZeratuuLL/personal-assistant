"""The reference call encoding for a decoder that reads raw model text.

Audience: the reference decoder (``packages.domain_api.decoder``) and its tests.

A call is the text ``<tool_call>``, one JSON object ``{"name": ..., "arguments": ...}``,
then ``</tool_call>``; whitespace is allowed around the object. ``extract_calls(text)``
returns the calls in order. Everything else, including fenced shell blocks and malformed
blocks, yields nothing. A block whose JSON repeats a key in one object is malformed. The
decoder (``packages.domain_api.decoder``) forwards the ``arguments`` of a call to a
registered tool unchanged; this module only finds the calls.
"""
import json

OPEN = "<tool_call>"
CLOSE = "</tool_call>"


def _no_repeated_keys(pairs):
    document = dict(pairs)
    if len(document) != len(pairs):
        raise ValueError("a key is repeated")
    return document


_decoder = json.JSONDecoder(object_pairs_hook=_no_repeated_keys)


def extract_calls(text) -> list[dict]:
    """Every well-formed call in ``text``, in order, as ``{"name": ..., "arguments": ...}``."""
    calls = []
    if not isinstance(text, str):
        return calls
    position = text.find(OPEN)
    while position != -1:
        start = _skip_space(text, position + len(OPEN))
        call, end = _call_at(text, start)
        if call is not None:
            calls.append(call)
            position = text.find(OPEN, end)
        else:
            position = text.find(OPEN, position + len(OPEN))
    return calls


def format_call(arguments, name: str) -> str:
    """The encoded text of one call."""
    return OPEN + json.dumps({"name": name, "arguments": arguments}, ensure_ascii=False) + CLOSE


def _call_at(text: str, start: int):
    try:
        value, end = _decoder.raw_decode(text, start)
    except ValueError:
        return None, start
    end = _skip_space(text, end)
    if not text.startswith(CLOSE, end):
        return None, start
    if not (isinstance(value, dict) and set(value) == {"name", "arguments"} and isinstance(value["name"], str)):
        return None, start
    return {"name": value["name"], "arguments": value["arguments"]}, end + len(CLOSE)


def _skip_space(text: str, index: int) -> int:
    while index < len(text) and text[index] in " \t\r\n":
        index += 1
    return index
