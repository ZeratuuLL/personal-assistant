"""The tool definition format: one JSON file per task tool, loaded and checked here.

Loading reads only the definition files. A file ``definitions/<tool>.json`` holds::

    {"tool": "sample", "description": "...", "selector": "operation",
     "launcher": ["npm", "run", "sample", "--"],
     "command": ["$words", "$fields", "--json"],
     "max_invocation_seconds": 1500,
     "fields": {NAME: FIELD}, "operations": {NAME: OPERATION},
     "errors": {CODE: LINE}, "readiness": [{"marker", "streams", "message"}]}

- ``selector`` names the request field that picks the operation.
- ``launcher`` and ``command`` are written once and serve every operation. ``command`` is a
  template: a literal word, ``"$words"`` (the operation's ``words``, by default its own
  name), ``"$effect"`` (``read`` or ``write``), ``"$fields"`` (see below), or an explicit PART.
- ``max_invocation_seconds`` is the maximum substantiated whole-invocation bound across
  operations, including human waiting and cleanup. Hosts must strictly exceed it.
  Legacy operation bounds remain readable; compact operations inherit the tool bound.
- FIELD is a JSON Schema subset (``type``, ``description``, ``default``, ``enum``, bounds,
  ``pattern``, ``format`` ``date``/``date-time``, ``items``, ``properties``, ``required``;
  ``open_keys`` with ``values``/``maxProperties`` for a map with caller-chosen keys).
- OPERATION: ``description``, ``effect``, ``fields`` (accepted, in command order),
  ``required``, ``rules``, ``examples``; and only when it differs from the tool:
  ``words``, ``command`` (its own template), ``parts``, ``payload``.

**Fields to options.** ``"$fields"`` writes each accepted field by the default rule:
``check_in`` becomes ``--check-in VALUE``; booleans use ``true``/``false``, arrays repeat
the pair, and objects become compact JSON. Only exceptions are declared: on the FIELD, ``"option":
"--other"`` or ``"part": PART`` (``null`` for no word); on one OPERATION, ``"parts": {FIELD:
PART}``. A PART is ``{"field": PATH}``, ``{"option", "field"}`` (with ``join``, ``json``,
``map``, or ``absent``: the value written when the field is absent), ``{"option", "value"}``, ``{"flag"}`` (with ``field`` and ``equals``) or ``{"each":
PATH, "args": [...]}``; any PART may carry ``"when": CONDITION``.

**Standard input.** With ``"payload": true`` on the tool, a field that no word uses goes
into the JSON document on standard input, under its ``"key"`` or its own name. Use no
``"$fields"`` in such a template. For Notion, declare once::

    "launcher": ["bin/notion"], "payload": true,
    "command": ["call", "$words", "--intent", "$effect", "--source", "notion",
                {"option": "--profile", "field": "profile"},
                {"option": "--workspace", "field": "workspace"},
                "--arguments-file", "-", "--json"]

A call operation then needs only ``"words": ["notion-search"]``, its ``effect`` and field
lists (plus description, rules and examples). A ``payload`` object on an operation adds
constants or nested exceptions using ``{"$field": PATH}``; referenced fields are excluded
from automatic payload entries. Use ``"payload": false`` on non-call operations to disable
inherited stdin. ``part: null`` explicitly suppresses a field in ``$fields``. A ``part`` may
also be a list of PARTs for one field that supplies several options.

**Rules**, one object each: ``{"exactly_one_of": [..]}``, ``{"at_least_one_of": [..]}``,
``{"conflicts": [..]}``, ``{"requires": [A, B..]}`` (A needs the others), ``{"required_if": A,
"when": C}``, ``{"forbidden_if": A, "when": C}``, ``{"allowed_values": A, "values": [..],
"when": C}``, ``{"before": [A, B], "allow_equal": false}``, ``{"unique_by": [A, KEY]}``,
``{"each_requires": [A, KEY]}`` (every item of the array A carries KEY).
CONDITION: ``{"field": A, "present"|"equals"|"in"|"contains": V}`` or ``{"not": CONDITION}``.

**Errors.** ``errors`` maps a code to the assistant's line, or to ``{"line", "uncertain",
"details", "public_code"}``; ``public_code`` is an optional model-facing alias;
backend matching always uses the original code. ``errors_from`` names a tool whose table
this one shares. ``failure_paths`` lists where a result in parts reports codes (``sections.failure.code``).

The earlier long form (a ``command`` object and ``max_invocation_seconds`` on every
operation, rules with ``"kind"``) still loads; it is what the short form expands to.
"""
import copy
import dataclasses
import datetime
import json
import re
from dataclasses import dataclass
from pathlib import Path

import jsonschema

PACKAGE_DIR = Path(__file__).resolve().parent
DEFAULT_DIRECTORY = PACKAGE_DIR / "definitions"
ABSENT = object()  # a field the request does not carry
LIST_RULES = ("exactly_one_of", "at_least_one_of", "conflicts")
RULE_KINDS = (*LIST_RULES, "requires", "required_if", "forbidden_if", "allowed_values", "before", "unique_by",
              "each_requires")

_NAME = {"type": "string", "pattern": "^[a-z][a-z0-9_]*$"}
_NESTED_NAME = {"type": "string", "pattern": "^[A-Za-z][A-Za-z0-9_]*$"}
_PATH = {"type": "string", "pattern": r"^(\.|[a-z][a-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*)$"}
_NAMES = {"type": "array", "items": _NAME, "uniqueItems": True}
_TEXT = {"type": "string", "minLength": 1}
_TEXTS = {"type": "array", "items": _TEXT}
_BOUND = {"type": "integer", "minimum": 1}
_FIELD = {"$ref": "#/$defs/field"}
_VALUE_KEYWORDS = ("type", "enum", "minimum", "maximum", "minLength", "maxLength", "pattern",
                   "minItems", "maxItems", "uniqueItems", "required", "maxProperties")
SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["tool", "description", "selector", "fields", "operations", "errors", "readiness"],
    "properties": {
        "tool": _NAME, "description": _TEXT, "selector": _NAME, "launcher": {**_TEXTS, "minItems": 1},
        "command": {"type": "array", "items": {"$ref": "#/$defs/part"}}, "payload": {"const": True}, "max_invocation_seconds": _BOUND,
        "errors_from": _NAME,
        "failure_paths": {"type": "array", "minItems": 1, "uniqueItems": True,
                          "items": {"type": "string", "pattern": r"^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$"}},
        "fields": {"type": "object", "propertyNames": _NAME,
                   "additionalProperties": {"allOf": [_FIELD, {"required": ["description"]}]}},
        "operations": {"type": "object", "minProperties": 1, "propertyNames": _NAME, "additionalProperties": {
            "type": "object", "additionalProperties": False, "required": ["description", "effect", "fields"],
            "properties": {
                "description": _TEXT, "effect": {"enum": ["read", "write"]}, "fields": _NAMES, "required": _NAMES,
                "rules": {"type": "array", "items": {"type": "object"}}, "examples": {"type": "array", "items": {"type": "object"}},
                "words": _TEXTS, "command": {"type": ["array", "object"]}, "parts": {"type": "object", "propertyNames": _NAME},
                "payload": {"oneOf": [{"type": "object"}, {"const": False}]}, "max_invocation_seconds": _BOUND}}},
        "errors": {"type": "object", "propertyNames": _NESTED_NAME, "additionalProperties": {"oneOf": [_TEXT, {
            "type": "object", "additionalProperties": False, "required": ["line"],
            "properties": {"line": _TEXT, "uncertain": {"type": "boolean"},
                           "public_code": {"type": "string", "pattern": r"^[A-Za-z][A-Za-z0-9_]*$(?!\n)"},
                           "details": {"type": "object", "minProperties": 1,
                                       "propertyNames": _NESTED_NAME, "additionalProperties": _TEXT}}}]}},
        "readiness": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["marker", "streams", "message"],
            "properties": {"marker": _TEXT, "message": _TEXT,
                           "streams": {"type": "array", "minItems": 1, "uniqueItems": True,
                                       "items": {"enum": ["stdout", "stderr"]}}}}},
    },
    "$defs": {"field": {
        "type": "object", "additionalProperties": False, "required": ["type"],
        "properties": {
            "type": {"enum": ["string", "integer", "number", "boolean", "array", "object"]},
            "description": _TEXT, "default": {}, "enum": {"type": "array", "minItems": 1},
            "minimum": {"type": "number"}, "maximum": {"type": "number"}, "pattern": _TEXT,
            "minLength": {"type": "integer", "minimum": 0}, "maxLength": {"type": "integer", "minimum": 0}, "format": {"enum": ["date", "date-time"]},
            "items": _FIELD, "minItems": {"type": "integer", "minimum": 0}, "maxItems": {"type": "integer", "minimum": 0},
            "uniqueItems": {"type": "boolean"}, "required": {"type": "array", "items": _NESTED_NAME, "uniqueItems": True},
            "properties": {"type": "object", "propertyNames": _NESTED_NAME, "additionalProperties": _FIELD},
            "open_keys": {"const": True}, "values": _FIELD, "maxProperties": {"type": "integer", "minimum": 0},
            "option": _TEXT, "part": {}, "key": _TEXT}}},
}

SCHEMA["$defs"].update({
    "condition": {"oneOf": [
        {"type": "object", "additionalProperties": False, "required": ["not"],
         "properties": {"not": {"$ref": "#/$defs/condition"}}},
        {"type": "object", "additionalProperties": False, "required": ["field"],
         "minProperties": 2, "maxProperties": 2,
         "properties": {"field": _PATH, "present": {"type": "boolean"}, "equals": {},
                        "in": {"type": "array", "minItems": 1}, "contains": {}}},
    ]},
    "rule": {"oneOf": [
        {"type": "object", "additionalProperties": False, "required": ["kind", "fields"],
         "properties": {"kind": {"enum": ["exactly_one_of", "at_least_one_of", "conflicts"]},
                        "fields": {**_NAMES, "minItems": 2}}},
        {"type": "object", "additionalProperties": False, "required": ["kind", "field", "fields"],
         "properties": {"kind": {"const": "requires"}, "field": _NAME, "fields": {**_NAMES, "minItems": 1}}},
        {"type": "object", "additionalProperties": False, "required": ["kind", "field", "when"],
         "properties": {"kind": {"enum": ["required_if", "forbidden_if"]}, "field": _NAME,
                        "when": {"$ref": "#/$defs/condition"}}},
        {"type": "object", "additionalProperties": False, "required": ["kind", "field", "values", "when"],
         "properties": {"kind": {"const": "allowed_values"}, "field": _NAME,
                        "values": {"type": "array", "minItems": 1},
                        "when": {"$ref": "#/$defs/condition"}}},
        {"type": "object", "additionalProperties": False, "required": ["kind", "first", "second"],
         "properties": {"kind": {"const": "before"}, "first": _NAME, "second": _NAME,
                        "allow_equal": {"type": "boolean"}}},
        {"type": "object", "additionalProperties": False, "required": ["kind", "field", "key"],
         "properties": {"kind": {"enum": ["unique_by", "each_requires"]}, "field": _NAME, "key": _NAME}},
    ]},
    "part": {"oneOf": [
        {"type": "string", "minLength": 1},
        {"type": "object", "additionalProperties": False, "required": ["field"],
         "properties": {"field": _PATH, "json": {"const": True}, "map": {"$ref": "#/$defs/map"},
                        "when": {"$ref": "#/$defs/condition"}}},
        {"type": "object", "additionalProperties": False, "required": ["option", "field"],
         "properties": {"option": {"$ref": "#/$defs/option"}, "field": _PATH, "join": {"type": "string"},
                        "json": {"const": True}, "absent": {"type": "string"},
                        "map": {"$ref": "#/$defs/map"}, "when": {"$ref": "#/$defs/condition"}}},
        {"type": "object", "additionalProperties": False, "required": ["option", "value"],
         "properties": {"option": {"$ref": "#/$defs/option"}, "value": {"type": "string"},
                        "when": {"$ref": "#/$defs/condition"}}},
        {"type": "object", "additionalProperties": False, "required": ["flag"],
         "properties": {"flag": {"$ref": "#/$defs/option"}, "field": _PATH, "equals": {"type": "boolean"},
                        "when": {"$ref": "#/$defs/condition"}}},
        {"type": "object", "additionalProperties": False, "required": ["each", "args"],
         "properties": {"each": _PATH, "args": {"type": "array", "items": {"$ref": "#/$defs/part"}},
                        "when": {"$ref": "#/$defs/condition"}}},
    ]},
    "option": {"type": "string", "pattern": "^--[A-Za-z0-9][A-Za-z0-9-]*$"},
    "map": {"type": "object", "additionalProperties": {"type": "string"}},
})


class DefinitionError(ValueError):
    """A definition file is missing, malformed or inconsistent."""


class CallLimitError(ValueError):
    """A host's call limit does not strictly exceed every declared invocation bound."""


@dataclass(frozen=True)
class Command:
    """What to start for one validated request: fixed words and, for some commands, a stdin document."""
    words: tuple[str, ...]
    payload: dict | None


@dataclass(frozen=True)
class Operation:
    name: str
    description: str
    effect: str  # "read" or "write"
    fields: tuple[str, ...]
    required: tuple[str, ...]
    rules: tuple[dict, ...]  # each as {"kind": ..., ...}
    command: dict  # {"launcher": [...], "args": [PART...], "payload": TEMPLATE}
    examples: tuple[dict, ...]
    max_invocation_seconds: int | None = None  # its own bound, else the tool's


@dataclass(frozen=True)
class Definition:
    tool: str
    description: str
    selector: str
    fields: dict  # name -> FIELD as written
    operations: dict  # name -> Operation
    errors: dict  # code -> short line, whichever form the file used
    readiness: tuple[dict, ...]
    path: Path | None = None
    uncertain_errors: frozenset = frozenset()  # codes after which a write may already have happened
    error_details: dict = dataclasses.field(default_factory=dict)  # code -> {detail: line}
    failure_paths: tuple[str, ...] = ()  # where a result reports failure codes below its top level
    public_error_codes: dict = dataclasses.field(default_factory=dict)  # backend code -> public alias

    @property
    def max_invocation_seconds(self) -> int | None:
        """Maximum whole-invocation bound; unknown if any operation is unbounded."""
        bounds = [operation.max_invocation_seconds for operation in self.operations.values()]
        return None if None in bounds else max(bounds, default=0)

    def value_schema(self, name: str) -> dict:
        """The JSON Schema a value of field ``name`` must fit."""
        return value_schema(self.fields[name])

    def defaults(self, operation: str) -> dict:
        """The declared defaults of the fields ``operation`` accepts."""
        return {name: copy.deepcopy(self.fields[name]["default"])
                for name in self.operations[operation].fields if "default" in self.fields[name]}

    def command(self, operation: str, arguments: dict) -> Command:
        """The private command for a request that has passed ``validate``."""
        mapping = self.operations[operation].command
        payload = _fill(mapping["payload"], arguments) if "payload" in mapping else None
        return Command((*mapping["launcher"], *_parts(mapping["args"], arguments, arguments)),
                       None if payload is ABSENT else payload)


def load(path, *, require_bound: bool = False) -> Definition:
    """Load and check one definition file. Raises ``DefinitionError`` naming the file.

    With ``require_bound`` an operation without a bound of its own or its tool's is refused.
    """
    path = Path(path)

    def fail(message: str):
        raise DefinitionError(f"{path.name}: {message}")

    document = _read(path)
    _check_schema(document, SCHEMA, fail)
    entries = _error_entries(path, document, set(), fail)
    definition = Definition(
        tool=document["tool"], description=document["description"], selector=document["selector"],
        fields=document["fields"],
        operations={name: Operation(
            name=name, description=raw["description"], effect=raw["effect"], fields=tuple(raw["fields"]),
            required=tuple(raw.get("required", ())), rules=tuple(_rule(rule, fail) for rule in raw.get("rules", ())),
            command=_command(document, name, raw, fail), examples=tuple(raw.get("examples", ())),
            max_invocation_seconds=raw.get("max_invocation_seconds", document.get("max_invocation_seconds")))
            for name, raw in document["operations"].items()},
        errors={code: entry if isinstance(entry, str) else entry["line"] for code, entry in entries.items()},
        readiness=tuple(document["readiness"]), path=path,
        failure_paths=tuple(document.get("failure_paths", ())),
        public_error_codes={code: entry["public_code"] for code, entry in entries.items()
                            if isinstance(entry, dict) and "public_code" in entry},
        error_details={code: dict(entry["details"]) for code, entry in entries.items()
                       if isinstance(entry, dict) and entry.get("details")},
        uncertain_errors=frozenset(code for code, entry in entries.items()
                                   if isinstance(entry, dict) and entry.get("uncertain")))
    _check(definition, fail)
    bound = document.get("max_invocation_seconds")
    if bound is not None and bound != definition.max_invocation_seconds:
        fail("the tool bound must be the maximum whole-invocation bound of its operations")
    if require_bound and missing_bounds({definition.tool: definition}):
        fail("no max_invocation_seconds for " + ", ".join(missing_bounds({definition.tool: definition})))
    return definition


def _read(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise DefinitionError(f"{path.name}: cannot be read as JSON: {exc}") from exc


def _error_entries(path: Path, document: dict, seen: set, fail) -> dict:
    if path in seen:
        fail("errors_from has a cycle")
    seen.add(path)
    entries = document["errors"]
    if "errors_from" in document:
        source = path.with_name(document["errors_from"] + ".json")
        shared = _read(source)
        _check_schema(shared, SCHEMA, fail)
        entries = {**_error_entries(source, shared, seen, fail), **entries}
    return entries


def load_all(directory=None, *, require_bound: bool = False) -> dict:
    """Every definition in ``directory`` (default: this package's ``definitions``), by tool name."""
    directory = Path(directory) if directory is not None else DEFAULT_DIRECTORY
    if not directory.is_dir():
        raise DefinitionError(f"definition directory not found: {directory}")
    definitions: dict[str, Definition] = {}
    for path in sorted(directory.glob("*.json")):
        definition = load(path, require_bound=require_bound)
        if definition.tool in definitions:
            raise DefinitionError(f"{path.name}: tool {definition.tool} is also in "
                                  f"{definitions[definition.tool].path.name}")
        definitions[definition.tool] = definition
    return definitions


def missing_bounds(definitions: dict) -> list[str]:
    """Every ``tool.operation`` with no invocation bound, in order."""
    return [f"{definition.tool}.{operation.name}" for definition in definitions.values()
            for operation in definition.operations.values() if operation.max_invocation_seconds is None]


def check_call_limit(limit_seconds, definitions: dict) -> int:
    """Confirm a host limit (in seconds) is strictly greater than every declared bound.

    Returns the largest bound. Raises ``CallLimitError`` when the limit is not a positive
    number, when an operation has no bound, or when the limit is equal to or below one.
    """
    if isinstance(limit_seconds, bool) or not isinstance(limit_seconds, (int, float)) or not limit_seconds > 0:
        raise CallLimitError("the call limit is not a positive number of seconds")
    if missing_bounds(definitions):
        raise CallLimitError(f"no max_invocation_seconds for {', '.join(missing_bounds(definitions))}")
    bounds = {f"{definition.tool}.{operation.name}": operation.max_invocation_seconds
              for definition in definitions.values() for operation in definition.operations.values()}
    short = [f"{name} ({bound} s)" for name, bound in bounds.items() if not limit_seconds > bound]
    if short:
        raise CallLimitError(f"the call limit of {limit_seconds} s does not exceed {', '.join(short)}")
    return max(bounds.values(), default=0)


def value_schema(field: dict) -> dict:
    """Translate a FIELD into the JSON Schema its values are checked against."""
    schema = {key: field[key] for key in _VALUE_KEYWORDS if key in field}
    if "items" in field:
        schema["items"] = value_schema(field["items"])
    if field["type"] == "object":
        if field.get("open_keys"):
            schema["propertyNames"] = {"minLength": 1}
            schema["additionalProperties"] = value_schema(field["values"]) if "values" in field else True
        else:
            schema["properties"] = {name: value_schema(child) for name, child in field.get("properties", {}).items()}
            schema["additionalProperties"] = False
    return schema


def lookup(arguments, path: str):
    """The value at a field name or dotted path, or ``ABSENT``."""
    value = arguments
    for part in () if path == "." else path.split("."):
        if not isinstance(value, dict) or part not in value:
            return ABSENT
        value = value[part]
    return value


def holds(condition: dict, arguments: dict) -> bool:
    """Whether a CONDITION holds for these arguments (defaults already applied by the caller)."""
    if "not" in condition:
        return not holds(condition["not"], arguments)
    value = lookup(arguments, condition["field"])
    if "present" in condition:
        return (value is not ABSENT) == condition["present"]
    if value is ABSENT:
        return False
    if "equals" in condition:
        return _same(value, condition["equals"])
    if "in" in condition:
        return any(_same(value, allowed) for allowed in condition["in"])
    return isinstance(value, list) and any(_same(item, condition["contains"]) for item in value)


def parse_formatted(value, format_name: str):
    """A ``date`` or ``date-time`` string as a date or datetime, or ``None`` when it is not one."""
    try:
        if format_name == "date":
            return datetime.date.fromisoformat(value) if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) else None
        if re.match(r"\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}", value):
            return datetime.datetime.fromisoformat(value)
    except (TypeError, ValueError):
        pass
    return None


def _same(left, right) -> bool:
    # JSON equality: true is not 1.
    return type(left) is type(right) and left == right or (
        not isinstance(left, bool) and not isinstance(right, bool)
        and isinstance(left, (int, float)) and isinstance(right, (int, float)) and left == right)


def _check_schema(value, schema: dict, fail) -> None:
    error = jsonschema.exceptions.best_match(
        jsonschema.Draft202012Validator({"$defs": SCHEMA["$defs"], **schema}).iter_errors(value))
    if error is not None:
        where = "/".join(map(str, error.absolute_path)) or "(top level)"
        fail(f"{where}: {error.message}")


def _rule(raw: dict, fail) -> dict:
    """Expand a compact rule, preserving the public ``kind`` representation."""
    if "kind" not in raw:
        kinds = [name for name in RULE_KINDS if name in raw]
        if len(kinds) != 1:
            fail("a rule must name exactly one supported kind")
        kind = kinds[0]
        value, rest = raw[kind], {key: item for key, item in raw.items() if key != kind}
        if kind in (*LIST_RULES, "requires", "before", "unique_by", "each_requires"):
            schema = {**_NAMES, "minItems": 2}
            if kind in ("before", "unique_by", "each_requires"):
                schema = {**schema, "maxItems": 2, "uniqueItems": False}
            _check_schema(value, schema, fail)
        if kind in LIST_RULES:
            fields = {"fields": value}
        elif kind == "requires":
            fields = {"field": value[0], "fields": value[1:]}
        elif kind == "before":
            fields = {"first": value[0], "second": value[1]}
        elif kind in ("unique_by", "each_requires"):
            fields = {"field": value[0], "key": value[1]}
        else:
            fields = {"field": value}
        if rest.keys() & fields.keys():
            fail("a compact rule repeats its fields")
        raw = {"kind": kind, **fields, **rest}
    _check_schema(raw, {"$ref": "#/$defs/rule"}, fail)
    return raw


def _command(tool: dict, name: str, raw: dict, fail) -> dict:
    """An operation's command in full: the tool's template with this operation's words and fields."""
    if isinstance(raw.get("command"), dict):
        _check_command(raw["command"], fail)
        return raw["command"]
    template = raw.get("command", tool.get("command"))
    if template is None or "launcher" not in tool:
        fail(f"operation {name}: no command, and the tool declares no launcher and command")
    _check_schema(template, {"type": "array", "items": {"$ref": "#/$defs/part"}}, fail)
    if set(raw.get("parts", {})) - set(raw["fields"]):
        fail(f"operation {name}: parts names a field the operation does not accept")
    payload = raw.get("payload")
    automatic_payload = tool.get("payload", False) and payload is not False
    used = _command_fields({"args": template, "payload": payload or {}})
    rest = [field for field in raw["fields"] if field not in used]
    args: list = []
    for word in template:
        if word == "$words":
            args += raw.get("words", [name])
        elif word == "$effect":
            args.append(raw["effect"])
        elif word == "$fields":
            for field in rest:
                declared = tool["fields"].get(field, {"type": "string"})
                option = declared.get("option", "--" + field.replace("_", "-"))
                default = {"option": option, "field": field}
                part = raw.get("parts", {}).get(field, declared.get("part", default))
                if isinstance(part, list):
                    args.extend(part)
                elif part is not None:
                    args.append(part)
            rest = []
        else:
            args.append(word)
    if rest and not automatic_payload:
        fail(f"operation {name}: no word or payload uses {', '.join(rest)}")
    document = {tool["fields"].get(field, {}).get("key", field): {"$field": field} for field in rest}
    document.update(payload or {})
    command = {"launcher": tool["launcher"], "args": args}
    if document or isinstance(payload, dict) or automatic_payload:
        command["payload"] = document
    _check_command(command, fail)
    return command


def _check_command(command: dict, fail) -> None:
    _check_schema(command, {
        "type": "object", "additionalProperties": False, "required": ["launcher", "args"],
        "properties": {"launcher": {**_TEXTS, "minItems": 1}, "payload": {"type": "object"},
                       "args": {"type": "array", "items": {"$ref": "#/$defs/part"}}}}, fail)


def _check(definition: Definition, fail) -> None:
    if definition.selector in definition.fields:
        fail(f"the selector {definition.selector} must not also be declared under fields")
    for name, field in definition.fields.items():
        _check_field(field, name, fail)
        if "default" in field and not jsonschema.Draft202012Validator(value_schema(field)).is_valid(field["default"]):
            fail(f"field {name}: its default does not fit the field")
    for operation in definition.operations.values():
        where, accepted = f"operation {operation.name}", set(operation.fields)
        for name in operation.fields:
            if name not in definition.fields:
                fail(f"{where}: field {name} is not declared")
        for name in operation.required:
            if name not in accepted or "default" in definition.fields[name]:
                fail(f"{where}: required field {name} is not among its fields, or has a default")
        for rule in operation.rules:
            if rule["kind"] not in RULE_KINDS:
                fail(f"{where}: unknown rule kind {rule['kind']}")
            named = [*rule.get("fields", ()), *(rule[key] for key in ("field", "first", "second") if key in rule)]
            for name in (*named, *_condition_fields(rule.get("when"))):
                if name.split(".")[0] not in accepted:
                    fail(f"{where}: a {rule['kind']} rule names {name}, which is not among its fields")
        for name in _command_fields(operation.command):
            if name not in accepted:
                fail(f"{where}: its command uses {name}, which is not among its fields")


def _check_field(field: dict, where: str, fail) -> None:
    kind = field["type"]
    if field.get("open_keys") and (kind != "object" or "properties" in field or "required" in field):
        fail(f"field {where}: open_keys belongs on an object without properties")
    if ("values" in field or "maxProperties" in field) and not field.get("open_keys"):
        fail(f"field {where}: values and maxProperties need open_keys")
    if "format" in field and kind != "string":
        fail(f"field {where}: format belongs on a string")
    if kind == "array" and "items" not in field:
        fail(f"field {where}: an array declares its items")
    if "pattern" in field:
        try:
            re.compile(field["pattern"])
        except re.error:
            fail(f"field {where}: its pattern is not a regular expression")
    for name in field.get("required", ()):
        if name not in field.get("properties", {}):
            fail(f"field {where}: required property {name} is not declared")
    for name, child in field.get("properties", {}).items():
        _check_field(child, f"{where}.{name}", fail)
    for key in ("items", "values"):
        if key in field:
            _check_field(field[key], f"{where} {key}", fail)


def _condition_fields(condition) -> list[str]:
    if condition is None:
        return []
    return _condition_fields(condition["not"]) if "not" in condition else [condition["field"]]


def _command_fields(command: dict) -> set[str]:
    """The top-level fields a COMMAND reads."""
    found: set[str] = set()

    def parts(items, relative: bool):
        for part in items:
            if not isinstance(part, dict):
                continue
            found.update(path.split(".")[0] for path in _condition_fields(part.get("when")))
            path = part.get("each", part.get("field"))
            if path is not None and not relative and path != ".":
                found.add(path.split(".")[0])
            if "each" in part:
                parts(part["args"], True)

    def template(node):
        if isinstance(node, dict):
            if set(node) == {"$field"}:
                found.add(str(node["$field"]).split(".")[0])
            else:
                for child in node.values():
                    template(child)
        elif isinstance(node, list):
            for child in node:
                template(child)

    parts(command["args"], False)
    template(command.get("payload", {}))
    return found


def _word(value, mapping: dict | None) -> str:
    if isinstance(value, bool):
        text = "true" if value else "false"
    elif isinstance(value, (dict, list)):
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    else:
        text = repr(value) if isinstance(value, float) else str(value)
    return (mapping or {}).get(text, text)


def _parts(parts, scope, arguments: dict) -> list[str]:
    """The words of a list of PARTs. ``scope`` is what a PATH is relative to."""
    words: list[str] = []
    for part in parts:
        if isinstance(part, str):
            words.append(part)
        elif "when" in part and not holds(part["when"], arguments):
            continue
        elif "each" in part:
            elements = lookup(scope, part["each"])
            for element in elements if isinstance(elements, list) else ():
                words.extend(_parts(part["args"], element, arguments))
        elif "flag" in part:
            if "field" not in part or lookup(scope, part["field"]) is part.get("equals", True):
                words.append(part["flag"])
        elif "value" in part:
            words.extend((part["option"], part["value"]))
        elif "absent" in part and lookup(scope, part["field"]) is ABSENT:
            words.extend((part["option"], part["absent"]))
        elif (value := lookup(scope, part["field"])) is not ABSENT:
            if part.get("json"):
                values = [json.dumps(value, ensure_ascii=False, separators=(",", ":"))]
            else:
                values = [_word(item, part.get("map")) for item in (value if isinstance(value, list) else [value])]
            if "option" not in part:
                words.extend(values)
            elif "join" in part and isinstance(value, list):
                words.extend((part["option"], part["join"].join(values)))
            else:
                for item in values:
                    words.extend((part["option"], item))
    return words


def _fill(node, arguments: dict):
    """A payload TEMPLATE with its ``$field`` nodes replaced; ``ABSENT`` when the node drops out."""
    if isinstance(node, dict):
        if set(node) == {"$field"}:
            value = lookup(arguments, node["$field"])
            return value if value is ABSENT else copy.deepcopy(value)
        filled = {key: _fill(child, arguments) for key, child in node.items()}
        return {key: value for key, value in filled.items() if value is not ABSENT}
    if isinstance(node, list):
        return [value for value in (_fill(child, arguments) for child in node) if value is not ABSENT]
    return node
