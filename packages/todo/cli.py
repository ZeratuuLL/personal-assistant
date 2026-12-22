"""Private todo command: ``bin/todo OPERATION [--json]``, its JSON arguments on standard input.

The ``todo`` tool definition (``packages/domain_api/definitions/todo.json``) owns the field
names, bounds and combinations. This module only hands them to the operations, which
validate every value they store.
"""
import argparse
import json
import sys

from .models import TodoError, invalid
from .operations import (add_operation, list_items, list_values, show, status,
                         transition_operation, update_operation)
from .render import render
from .store import Store, present

EXIT_CODES = {"INVALID_INPUT": 2, "BUSY": 3, "WRITE_OUTCOME_UNKNOWN": 4}
_FILTERS = {"kind": "item_kind", "tags": "tag_values", "people": "people_values",
            "locations": "location_values", "timezone": "timezone_name"}
_ADD = {**_FILTERS, "kind": "record_kind", "notes": "note", "due": "due_value", "due_text": "due_phrase",
        "origin": "origin_kind", "quote": "origin_quote", "by": "origin_by"}


def _renamed(arguments, names):
    return {names.get(name, name): value for name, value in arguments.items()}


def _add(store, arguments):
    return add_operation(store, **_renamed(arguments, _ADD))


def _list(store, arguments):
    due_state = arguments.pop("due_state", None)
    return list_items(store.read(), overdue=due_state == "overdue", undated=due_state == "undated",
                      **_renamed(arguments, _FILTERS))


def _values(store, arguments):
    return list_values(store.read(), **_renamed(arguments, {"kind": "item_kind", "status": "status_filter"}))


def _update(store, arguments):
    reference, expected = arguments.pop("reference"), arguments.pop("expected_revision", None)
    for name in arguments.pop("clear", ()):
        arguments[name] = "" if name == "notes" else None
    return update_operation(store, reference, _renamed(arguments, {"timezone": "due_timezone"}),
                            expected_revision=expected)


def _status(store, arguments):
    try:
        with store.locked_document() as document:
            size = store.path.stat().st_size if present(store.path) else None
    except (TodoError, OSError) as error:
        code = getattr(error, "code", "STORAGE_ERROR")
        if code not in {"STORE_MALFORMED", "SCHEMA_TOO_NEW", "STORAGE_ERROR"}:
            raise
        return {"schema_version": "todo.v1", "status": "ok", "condition": code,
                "malformed": code == "STORE_MALFORMED"}
    return status(document, size is not None, size or 0)


def _transition(action):
    return lambda store, arguments: transition_operation(store, action=action, **arguments)


OPERATIONS = {
    "add": _add, "list": _list, "show": lambda store, arguments: show(store.read(), **arguments),
    "values": _values, "update": _update, "complete": _transition("complete"),
    "reopen": _transition("reopen"), "delete": _transition("delete"), "status": _status,
}


def read_arguments():
    try:
        arguments = json.loads(sys.stdin.buffer.read())
    except ValueError:
        arguments = None
    if not isinstance(arguments, dict):
        invalid("Give the arguments as one JSON object on standard input.")
    return arguments


def error_result(error):
    return {"schema_version": "todo.v1", "status": "error", "code": error.code,
            "message": error.message, "write_outcome": error.write_outcome}


def main(argv=None, *, store=None):
    parser = argparse.ArgumentParser(prog="bin/todo", description="Manage saved tasks and notes. "
                                     "Arguments are one JSON object on standard input.")
    parser.add_argument("operation", choices=OPERATIONS)
    parser.add_argument("--json", action="store_true", help="print the versioned JSON result")
    args = parser.parse_args(argv)
    error, exit_code = None, 0
    try:
        result = OPERATIONS[args.operation](store or Store(), read_arguments())
    except TodoError as caught:
        error, exit_code = caught, EXIT_CODES.get(caught.code, 1)
    except KeyboardInterrupt:
        error, exit_code = TodoError("CANCELLED", "Todo operation interrupted; inspect state before retrying.",
                                     write_outcome="unknown"), 130
    except Exception:
        error, exit_code = TodoError("INTERNAL_ERROR", "Todo operation failed unexpectedly; no item contents were printed.",
                                     write_outcome="unknown"), 1
    if error is not None:
        result = error_result(error)
        if error.detail:
            print(f"Error detail: {error.detail}", file=sys.stderr)
    output = json.dumps(result, ensure_ascii=False, allow_nan=False) if args.json else render(result)
    print(output, file=sys.stderr if error is not None else sys.stdout)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
