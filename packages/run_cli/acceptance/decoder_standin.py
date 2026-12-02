"""The stand-in decoder of the future-decoder test.

Audience: the decoder-path unit tests and anyone checking the decoder path by hand.

``decode(text, handle)`` finds tool calls in raw model text with the documented call
encoding, forwards the input of every call to the tool the description names, unchanged,
to ``handle`` (the backend's callable contract), and records what came back. A call to any
other tool, and text outside a call, is recorded as not forwarded and goes nowhere.

It knows no skill and no command: it never validates, rewrites, re-quotes or retries an
input, starts nothing itself and writes no file.
"""
from ..describe import description
from ..encoding import extract_calls


def decode(text, handle) -> list[dict]:
    """One record per call found in ``text``, in order."""
    tool_name = description()["name"]
    records = []
    for call in extract_calls(text):
        if call["name"] == tool_name:
            records.append({"call": call, "forwarded": True, "result": handle(call["arguments"])})
        else:
            records.append({"call": call, "forwarded": False, "result": None})
    return records
