"""Validation: decide, from the definitions alone, whether a request may run.

Audience: the dispatcher and the tests of the rejection rules.

``validate(tool, arguments)`` compares a request with the tool definitions and nothing
else. It starts no process, uses no network and reads no credential or device state, so a
rejection proves that no part of the request ran.

Order of decisions:

1. Unsupported operation: the tool is not registered, the arguments are not an object, or
   the selector field is missing or names no operation of that tool. This comes before
   every field fault.
2. Invalid parameter, naming one field, in this order: a field the operation does not
   accept; a missing required field; a value of the wrong type or outside the field's
   declared constraints; a broken composition rule. A nested fault is named by its dotted
   path through declared object properties (``origin.address``). Values are never echoed,
   and neither are the caller-chosen keys of an open map; an unknown field is named only
   when its name is an ordinary identifier.
3. Otherwise a ``Request``: the tool, the operation, its effect class and the arguments
   with declared defaults applied.

An open map (``open_keys``) is checked only for structure here. Checking its keys against
the selected resource belongs to the owning tool, after this step and before any mutation.
"""
import re
from dataclasses import dataclass

import jsonschema

from . import definition as definition_module
from . import results
from .definition import ABSENT, Definition, holds, lookup, parse_formatted

_SAFE_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,39}")
_default_definitions: dict | None = None


@dataclass(frozen=True)
class Request:
    """A request that passed validation."""
    tool: str
    operation: str
    effect: str  # "read" or "write", from the definition
    arguments: dict  # the request's fields without the selector, declared defaults applied
    definition: Definition


def validate(tool, arguments, definitions: dict | None = None):
    """Return a rejection result (a ``dict``) or a ``Request``.

    ``definitions`` maps tool names to loaded definitions; by default the package's own
    ``definitions`` folder is loaded once.
    """
    if definitions is None:
        definitions = _package_definitions()
    definition = definitions.get(tool) if isinstance(tool, str) else None
    if definition is None or not isinstance(arguments, dict):
        return results.unsupported_operation()
    name = arguments.get(definition.selector)
    if not isinstance(name, str) or name not in definition.operations:
        return results.unsupported_operation()
    operation = definition.operations[name]
    supplied = {key: value for key, value in arguments.items() if key != definition.selector}

    for key in supplied:
        if key not in operation.fields:
            safe = isinstance(key, str) and _SAFE_NAME.fullmatch(key) is not None
            return results.invalid_parameter(key if safe else None)
    for key in operation.required:
        if key not in supplied:
            return results.invalid_parameter(key)
    for key, value in supplied.items():
        fault = _value_fault(definition.fields[key], key, value)
        if fault is not None:
            return results.invalid_parameter(fault)
    complete = {**definition.defaults(name), **supplied}
    for rule in operation.rules:
        fault = _rule_fault(rule, supplied, complete, definition)
        if fault is not None:
            return results.invalid_parameter(fault)
    return Request(definition.tool, name, operation.effect, complete, definition)


def check_examples(definition: Definition) -> list[str]:
    """Problems with a definition's examples: each must validate and map to a command."""
    problems = []
    for operation in definition.operations.values():
        for index, example in enumerate(operation.examples):
            where = f"{definition.tool}.{operation.name} example {index + 1}"
            outcome = validate(definition.tool, example, {definition.tool: definition})
            if results.is_rejection(outcome):
                problems.append(f"{where}: {outcome['message']}")
            elif outcome.operation != operation.name:
                problems.append(f"{where}: selects {outcome.operation}")
            else:
                definition.command(operation.name, outcome.arguments)
    return problems


def _package_definitions() -> dict:
    global _default_definitions
    if _default_definitions is None:
        _default_definitions = definition_module.load_all()
    return _default_definitions


def _value_fault(field: dict, name: str, value) -> str | None:
    """The dotted name of the first fault in a field's value, or ``None``."""
    validator = jsonschema.Draft202012Validator(definition_module.value_schema(field))
    error = jsonschema.exceptions.best_match(validator.iter_errors(value))
    if error is not None:
        parts, node = [name], field
        for step in error.absolute_path:
            if isinstance(step, int):
                node = node.get("items", {})
            elif step in node.get("properties", {}):
                parts.append(step)
                node = node["properties"][step]
            else:
                break  # a caller-chosen key of an open map: the map is what gets named
        if error.validator == "required" and isinstance(error.instance, dict):
            parts.extend([child for child in node.get("required", ()) if child not in error.instance][:1])
        return ".".join(parts)
    return _format_fault(field, name, value)


def _format_fault(field: dict, name: str, value) -> str | None:
    if "format" in field:
        return name if parse_formatted(value, field["format"]) is None else None
    if isinstance(value, list) and "items" in field:
        return next((fault for fault in (_format_fault(field["items"], name, item) for item in value) if fault), None)
    if isinstance(value, dict):
        children = field.get("properties")
        if children is None:
            child = field.get("values")
            return next((name for item in value.values() if child and _format_fault(child, name, item)), None)
        for key, item in value.items():
            fault = _format_fault(children[key], f"{name}.{key}", item)
            if fault:
                return fault
    return None


def _rule_fault(rule: dict, supplied: dict, complete: dict, definition: Definition) -> str | None:
    """The field a broken RULE names, or ``None`` when the rule holds."""
    kind = rule["kind"]
    if kind in ("exactly_one_of", "at_least_one_of", "conflicts"):
        present = [name for name in rule["fields"] if name in supplied]
        if len(present) > 1 and kind != "at_least_one_of":
            return present[1]
        if not present and kind != "conflicts":
            return rule["fields"][0]
        return None
    if kind == "requires":
        if rule["field"] not in supplied:
            return None
        return next((name for name in rule["fields"] if name not in supplied), None)
    if kind == "required_if":
        return rule["field"] if rule["field"] not in supplied and holds(rule["when"], complete) else None
    if kind == "forbidden_if":
        return rule["field"] if rule["field"] in supplied and holds(rule["when"], complete) else None
    if kind == "allowed_values":
        value = lookup(complete, rule["field"])
        if value is ABSENT or not holds(rule["when"], complete):
            return None
        items = value if isinstance(value, list) else [value]
        return None if all(item in rule["values"] for item in items) else rule["field"]
    if kind == "before":
        first, second = _comparable(rule["first"], complete, definition), _comparable(rule["second"], complete, definition)
        try:
            in_order = first is None or second is None or first < second or (rule.get("allow_equal", False) and first == second)
        except TypeError:  # values that cannot be ordered against each other are left to the tool
            return None
        return None if in_order else rule["second"]
    if kind == "unique_by":
        value = lookup(complete, rule["field"])
        keys = [item[rule["key"]] for item in value if isinstance(item, dict) and rule["key"] in item] \
            if isinstance(value, list) else []
        return rule["field"] if any(keys.count(key) > 1 for key in keys) else None
    raise ValueError(f"unknown rule kind: {kind}")


def _comparable(name: str, arguments: dict, definition: Definition):
    """A field's value in a form the ``before`` rule can order, or ``None``."""
    value = arguments.get(name)
    field = definition.fields[name]
    if "format" in field:
        return parse_formatted(value, field["format"])
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None
