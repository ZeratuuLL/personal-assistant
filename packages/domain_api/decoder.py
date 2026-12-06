"""The reference decoder: raw model text in, registered tool calls forwarded to the dispatcher.

Audience: a host that runs its own model loop, and anyone checking the decoder path.

``decode(text, sink)`` finds tool calls in raw model text with the reference call encoding
(``packages.run_cli.encoding``: ``<tool_call>{"name": ..., "arguments": ...}</tool_call>``)
and handles them in the order they appear. It returns one record per call::

    {"call": {"name": ..., "arguments": ...}, "forwarded": True, "call_id": "c-...", "result": {...}}
    {"call": {...}, "forwarded": False, "call_id": None, "result": None | REJECTION}

- A call whose ``name`` is a **registered binding** is forwarded: its ``arguments`` go to
  ``dispatch`` exactly as written, and the dispatcher's result is recorded. The registered
  names are the bindings the generator derives from the definitions: the tool's name for
  its read operations and ``<tool>_write`` for its write operations.
- A binding only reaches its own operations. A call that names an operation of the other
  binding of the same tool (a write through the read name, or the reverse) is answered
  with the unsupported-operation rejection and is not forwarded, so being allowed to read
  never allows a write.
- Any other name is recorded as not forwarded, with no result. Text outside a call,
  including prose, fenced shell blocks and malformed blocks, yields nothing at all.

``sink`` receives the events of every forwarded call (``events``), each carrying that
call's ``call_id``; the same identifier is on the record, and the private trace is filed
under it.

The decoder knows no skill and no command. It never rewrites, re-quotes or retries an
input, starts nothing itself and writes no file.
"""
from packages.run_cli.encoding import extract_calls

from . import definition as definition_module
from . import dispatch as dispatch_module
from . import generate, results, trace


def registered(definitions: dict) -> dict:
    """The registered binding names: name -> (definition, the operation names it reaches)."""
    names = {}
    for definition in definitions.values():
        for name, _effect, operations in generate.bindings(definition):
            names[name] = (definition, frozenset(operation.name for operation in operations))
    return names


def decode(text, sink=None, *, definitions: dict | None = None, catalog=None) -> list[dict]:
    """Handle every tool call in ``text`` in order; return one record per call.

    ``definitions`` and ``catalog`` default to the repository's own.
    """
    if definitions is None:
        definitions = definition_module.load_all()
    names = registered(definitions)
    records = []
    for call in extract_calls(text):
        binding = names.get(call["name"])
        if binding is None:
            records.append({"call": call, "forwarded": False, "call_id": None, "result": None})
            continue
        definition, operations = binding
        arguments = call["arguments"]
        selected = arguments.get(definition.selector) if isinstance(arguments, dict) else None
        if isinstance(selected, str) and selected in definition.operations and selected not in operations:
            records.append({"call": call, "forwarded": False, "call_id": None,
                            "result": results.unsupported_operation()})
            continue
        call_id = trace.call_id_for()
        result = dispatch_module.dispatch(definition.tool, arguments, sink, call_id,
                                          definitions=definitions, catalog=catalog)
        records.append({"call": call, "forwarded": True, "call_id": call_id, "result": result})
    return records
