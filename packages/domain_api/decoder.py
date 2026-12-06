"""The reference decoder: raw model text in, an answer for every tool call the model emitted.

Audience: a host that runs its own model loop, and anyone checking the decoder path.

``decode(text, sink)`` reads raw model text and handles the tool calls in it in the order
they appear. It returns one record per emitted call::

    {"call": {"name": ..., "arguments": ...} | None, "forwarded": BOOL, "call_id": ID | None, "result": {...}}

``result`` is the short tool response the model gets back. Every emitted call has one.
``call_id`` is for the host's own records (events and the private trace are filed under
it); it is never inside ``result``.

**What is an emitted call.** The reference encoding (``packages.run_cli.encoding``) writes
a call as ``<tool_call>{"name": ..., "arguments": ...}</tool_call>``. The model has emitted
a call wherever the opening tag ``<tool_call>`` stands outside a fenced code block and is
followed, after optional white space, by ``{``. Everything else is prose and gets no
record and no answer: ordinary text, anything inside a fenced block (the lines between
triple-backtick or triple-tilde fences, including an example call), a mention of the tag that is not
followed by an object, and JSON that is not inside the tags.

**How an emitted call is answered.**

- *Malformed*: the object does not parse, repeats a key, is not followed by
  ``</tool_call>``, or is not exactly a text ``name`` and ``arguments``. The answer is the
  invalid-parameter rejection. It names ``name`` or ``arguments`` when that part is missing
  or wrong, and an extra key by its name when the name is an ordinary identifier;
  otherwise it names nothing. Nothing is forwarded.
- *Unregistered name*: the answer is the unsupported-operation rejection. The registered
  names are the bindings the generator derives from the definitions: the tool's name for
  its read operations and ``<tool>_write`` for its write operations.
- *Arguments that are not an object*: invalid parameter, naming ``arguments``.
- *An operation of the tool's other binding* (a write through the read name, or the
  reverse): unsupported operation, not forwarded, so being allowed to read never allows a
  write.
- *Otherwise* the ``arguments`` go to ``dispatch`` exactly as written and its result is the
  answer: task data, an error summary, or the validator's own rejection for an unknown
  operation or an invalid field.

No answer echoes a value the model supplied. ``sink`` receives the events of every
forwarded call (``events``), each carrying that call's ``call_id``.

The decoder knows no skill and no command. It never rewrites, re-quotes or retries an
input, starts nothing itself and writes no file.
"""
import json
import re

from packages.run_cli.encoding import CLOSE, OPEN

from . import definition as definition_module
from . import dispatch as dispatch_module
from . import generate, results, trace

_FENCE = re.compile(r"(?m)^ {0,3}(`{3,}|~{3,})")
_SAFE_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,39}")
_SPACE = " \t\r\n"


def registered(definitions: dict) -> dict:
    """The registered binding names: name -> (definition, the operation names it reaches)."""
    names = {}
    for definition in definitions.values():
        for name, _effect, operations in generate.bindings(definition):
            names[name] = (definition, frozenset(operation.name for operation in operations))
    return names


def emitted_calls(text) -> list[tuple]:
    """Every call the model emitted, in order.

    Each item is ``("call", {"name": ..., "arguments": ...})`` for a well-formed call or
    ``("malformed", PARAMETER)`` where ``PARAMETER`` is the part to name, or ``None``.
    """
    if not isinstance(text, str):
        return []
    fenced = _fenced_spans(text)
    found = []
    position = text.find(OPEN)
    while position != -1:
        start = _skip_space(text, position + len(OPEN))
        after = position + len(OPEN)
        if not any(low <= position < high for low, high in fenced) and text.startswith("{", start):
            item, end = _read_call(text, start)
            found.append(item)
            after = end if item[0] == "call" else after
        position = text.find(OPEN, after)
    return found


def decode(text, sink=None, *, definitions: dict | None = None, catalog=None) -> list[dict]:
    """Answer every tool call the model emitted in ``text``, in order; one record per call.

    ``definitions`` and ``catalog`` default to the repository's own.
    """
    if definitions is None:
        definitions = definition_module.load_all()
    names = registered(definitions)
    records = []
    for kind, value in emitted_calls(text):
        if kind == "malformed":
            records.append(_refused(None, results.invalid_parameter(value)))
            continue
        binding = names.get(value["name"])
        if binding is None:
            records.append(_refused(value, results.unsupported_operation()))
            continue
        definition, operations = binding
        arguments = value["arguments"]
        if not isinstance(arguments, dict):
            records.append(_refused(value, results.invalid_parameter("arguments")))
            continue
        selected = arguments.get(definition.selector)
        if isinstance(selected, str) and selected in definition.operations and selected not in operations:
            records.append(_refused(value, results.unsupported_operation()))
            continue
        call_id = trace.call_id_for()
        result = dispatch_module.dispatch(definition.tool, arguments, sink, call_id,
                                          definitions=definitions, catalog=catalog)
        records.append({"call": value, "forwarded": True, "call_id": call_id, "result": result})
    return records


def _refused(call, result: dict) -> dict:
    return {"call": call, "forwarded": False, "call_id": None, "result": result}


def _no_repeated_keys(pairs):
    document = dict(pairs)
    if len(document) != len(pairs):
        raise ValueError("a key is repeated")
    return document


_json = json.JSONDecoder(object_pairs_hook=_no_repeated_keys)


def _read_call(text: str, start: int) -> tuple[tuple, int]:
    """The call object that starts at ``start``, as an ``emitted_calls`` item, and where it ends."""
    try:
        value, end = _json.raw_decode(text, start)
    except (ValueError, RecursionError):
        return ("malformed", None), start
    end = _skip_space(text, end)
    if not text.startswith(CLOSE, end) or not isinstance(value, dict):
        return ("malformed", None), start
    if not isinstance(value.get("name"), str):
        return ("malformed", "name"), start
    if "arguments" not in value:
        return ("malformed", "arguments"), start
    extra = [key for key in value if key not in ("name", "arguments")]
    if extra:
        return ("malformed", extra[0] if _SAFE_NAME.fullmatch(extra[0]) else None), start
    return ("call", {"name": value["name"], "arguments": value["arguments"]}), end + len(CLOSE)


def _fenced_spans(text: str) -> list[tuple[int, int]]:
    """The character ranges inside fenced code blocks; an unclosed fence runs to the end."""
    spans = []
    opened = None  # (start offset, fence character, fence length)
    for match in _FENCE.finditer(text):
        fence = match.group(1)
        if opened is None:
            opened = (match.start(), fence[0], len(fence))
        elif fence[0] == opened[1] and len(fence) >= opened[2]:
            spans.append((opened[0], match.end()))
            opened = None
    if opened is not None:
        spans.append((opened[0], len(text)))
    return spans


def _skip_space(text: str, index: int) -> int:
    while index < len(text) and text[index] in _SPACE:
        index += 1
    return index
