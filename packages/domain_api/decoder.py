"""The reference decoder: raw model text in, an answer for every tool call the model emitted.

A call is written ``<tool_call>{"name": ..., "arguments": {...}}</tool_call>``. The model
emitted one wherever the opening tag stands outside a Markdown fenced block and is followed
by ``{``. Other text is prose and gets no answer: a fenced block, tags included, is an
example and is never dispatched. ``decode`` handles the calls in order and returns one
record per call::

    {"call": {"name", "arguments"} | None, "forwarded": BOOL, "call_id": ID | None, "result": {...}}

- A block that does not parse, is not closed, or is not a text ``name`` with object
  ``arguments`` is answered with the invalid-parameter rejection.
- A name that is not a registered binding (the tool's name for its read operations,
  ``<tool>_write`` for its writes) is answered as an unsupported operation, and so is an
  operation of the tool's other binding: being allowed to read never allows a write.
- Otherwise the arguments go to ``dispatch`` unchanged and its result is the answer.

``call_id`` is for the host's records only; it is never inside ``result``.
"""
import json
import re

from . import definition as definition_module
from . import dispatch as dispatch_module
from . import results, trace

OPEN, CLOSE = "<tool_call>", "</tool_call>"
# A Markdown fenced block: from a fence line to the next fence line of the same kind, or to the end.
_FENCED = re.compile(r"(?ms)^ {0,3}(`{3,}|~{3,}).*?(?:^ {0,3}\1[`~]*[ \t]*$|\Z)")


def registered(definitions: dict) -> dict:
    """The registered binding names: name -> (definition, the operation names it reaches)."""
    names = {}
    for definition in definitions.values():
        for effect, name in (("read", definition.tool), ("write", definition.tool + "_write")):
            operations = frozenset(op.name for op in definition.operations.values() if op.effect == effect)
            if operations:
                names[name] = (definition, operations)
    return names


def emitted_calls(text) -> list:
    """Every call the model emitted, in order: ``{"name", "arguments"}``, or ``None`` for a malformed block."""
    text = _FENCED.sub("", text) if isinstance(text, str) else ""  # a fenced block is an example, not a call
    found, position = [], text.find(OPEN)
    while position != -1:
        start = position + len(OPEN)
        start += len(text[start:]) - len(text[start:].lstrip())
        position = text.find(OPEN, start)
        if not text.startswith("{", start):
            continue
        try:
            value, end = json.JSONDecoder().raw_decode(text, start)
        except ValueError:
            found.append(None)
            continue
        closed = text[end:].lstrip().startswith(CLOSE)
        well_formed = (closed and set(value) == {"name", "arguments"} and isinstance(value["name"], str)
                       and isinstance(value["arguments"], dict))
        found.append(value if well_formed else None)
        if closed:
            position = text.find(OPEN, end)
    return found


def decode(text, sink=None, *, definitions: dict | None = None, **options) -> list[dict]:
    """Answer every tool call the model emitted in ``text``, in order; one record per call."""
    definitions = definitions if definitions is not None else definition_module.load_all()
    names, records = registered(definitions), []
    for call in emitted_calls(text):
        record = {"call": call, "forwarded": False, "call_id": None}
        if call is None:
            record["result"] = results.invalid_parameter(None)
        elif call["name"] not in names:
            record["result"] = results.unsupported_operation()
        else:
            definition, operations = names[call["name"]]
            selected = call["arguments"].get(definition.selector)
            if isinstance(selected, str) and selected in definition.operations and selected not in operations:
                record["result"] = results.unsupported_operation()
            else:
                record.update(forwarded=True, call_id=trace.call_id_for())
                record["result"] = dispatch_module.dispatch(definition.tool, call["arguments"], sink, record["call_id"],
                                                            definitions=definitions, **options)
        records.append(record)
    return records
