"""The tool definition format: one JSON file per task tool, loaded and checked here.

Audience: the owners who write a tool's definition, and the validator, dispatcher,
executor and generator that read one. Loading reads only the definition files; it starts
nothing and touches no credential.

A definition file lives in ``packages/domain_api/definitions/<tool>.json``::

    {"tool": "sample",
     "description": "One line for the model.",
     "selector": "operation",
     "fields": {NAME: FIELD, ...},
     "operations": {NAME: OPERATION, ...},
     "errors": {"CODE": "Short line for the assistant.", ...},
     # or {"CODE": {"line": "...", "details": {"DETAIL": "Line for that confirmed case."}}}
     "readiness": [{"marker": "Sign in in the opened tab", "streams": ["stderr"],
                    "message": "Sign in in the Chrome window that just opened."}]}

``selector`` names the request field that picks the operation (``operation``, ``view``,
...). Every request carries it; it is not declared again under ``fields``.

**FIELD** declares a parameter once for the whole tool, so it means the same thing in every
operation that accepts it. It is a small subset of JSON Schema plus three keys of ours:

- ``type``: ``string``, ``integer``, ``number``, ``boolean``, ``array`` or ``object`` (required);
- ``description`` (required at the top level) and ``default`` (applied when the field is absent);
- ``enum``, ``minimum``, ``maximum``, ``minLength``, ``maxLength``, ``pattern``;
- ``format``: ``date`` (``YYYY-MM-DD``) or ``date-time`` (ISO 8601), for strings;
- arrays: ``items`` (a FIELD), ``minItems``, ``maxItems``, ``uniqueItems``;
- objects: ``properties`` (name to FIELD) and ``required``. Any key that is not declared is
  rejected;
- open maps: ``"open_keys": true`` on an object makes it task data with caller-chosen keys
  (Notion property names). It declares no ``properties``. Only its structure is checked
  here: non-empty keys, ``maxProperties``, and ``values`` (a FIELD every value must fit)
  when given. The owning tool checks the keys against the selected resource's schema in a
  later stage. An open map is data: its keys never select a tool, an operation or a target.

**OPERATION**::

    {"description": "One line for the model.",
     "effect": "read",
     "fields": ["query", "limit"],
     "required": ["query"],
     "rules": [RULE, ...],
     "command": COMMAND,
     "max_invocation_seconds": 90,
     "examples": [{"operation": "search", "query": "x"}]}

``effect`` is ``read`` or ``write`` and belongs to the operation; no request field can
change it. ``fields`` lists the declared fields this operation accepts; any other field in
a request is an invalid parameter.

``max_invocation_seconds`` is a conservative bound, in whole seconds, on one complete
supported call of this operation: admission, every sequential step the utility takes,
every window in which it may wait for a person, cleanup and delivery of the result. The
owner works it out from the actual execution path; it is a declaration, and nothing stops
a call at that time. A host's call and idle limits must be strictly greater than every
declared bound, which ``check_call_limit(limit_seconds, definitions)`` verifies: it fails
on a limit that is equal to or below a bound, and on an operation that declares none.
Every operation must declare it. Until all tool files do, loading accepts a missing value
unless it is asked to refuse one (``require_bound=True``); ``check_call_limit`` always
refuses one.

**RULE** states one composition rule. A rule only looks at top-level fields.

- ``{"kind": "exactly_one_of", "fields": [...]}``
- ``{"kind": "at_least_one_of", "fields": [...]}``
- ``{"kind": "conflicts", "fields": [...]}``: at most one of them is present
- ``{"kind": "requires", "field": A, "fields": [...]}``: when A is present, so are the others
- ``{"kind": "required_if", "field": A, "when": CONDITION}``
- ``{"kind": "forbidden_if", "field": A, "when": CONDITION}``
- ``{"kind": "allowed_values", "field": A, "values": [...], "when": CONDITION}``: while the
  condition holds, A (or every element of an array A) is one of the values. Use it for
  what one provider supports
- ``{"kind": "before", "first": A, "second": B, "allow_equal": false}``: when both are
  present A comes before B. Both are numbers, or strings of the same ``format``
- ``{"kind": "unique_by", "field": A, "key": K}``: the objects in array A differ in key K

**CONDITION** is one of ``{"field": A, "present": true}``, ``{"field": A, "equals": V}``,
``{"field": A, "in": [...]}``, ``{"field": A, "contains": V}`` (A is an array) or
``{"not": CONDITION}``. A field that is absent and has no default satisfies only
``present: false`` and ``not``.

**COMMAND** is the private mapping to an existing catalog command. It never reaches the
model. ``Definition.command`` turns a validated request into fixed words, without a shell::

    {"launcher": ["npm", "run", "flight", "--"],
     "args": ["search", PART, ...],
     "payload": TEMPLATE}

A PART is a literal word, or one of:

- ``{"field": PATH}``: the value as one word (each element, for an array)
- ``{"option": "--name", "field": PATH}``: ``--name VALUE``; for an array one pair per
  element, or one pair with ``"join": ","``
- ``{"option": "--name", "value": "literal"}``
- ``{"flag": "--name"}``, or ``{"flag": "--name", "field": PATH}`` which is written when the
  value is true (``"equals": false`` to write it when false)
- ``{"each": PATH, "args": [PART, ...]}``: the parts once per element of an array; inside,
  a PATH is relative to the element and ``"."`` is the element itself

A dictionary PART may carry ``"when": CONDITION`` and ``"map": {VALUE: WORD}`` to translate
an enumeration. A ``field`` part, with or without ``option``, may carry ``"json": true``:
the whole value, array or object included, is then written as one word of compact JSON
(``--rooms '[{"hotel":"A","room":"King"}]'``). A part whose field is absent writes nothing.
``PATH`` is a field name or a dotted path into a declared object (``origin.address``).

Top-level field names are lower-case with underscores. A property declared inside an
object may instead be spelled as the utility spells it (``checkIn``), so an object the
tool returned can be passed back unchanged; a PATH follows the declared spelling. ``payload`` is the JSON document
for the command's standard input: any JSON in which ``{"$field": PATH}`` is replaced by
that value, and a key or element whose value is absent is dropped.

``errors`` maps each code the tool's utility can report to the short line the assistant
sees. An entry is that line as text, or ``{"line": "...", "uncertain": true}`` for a code
after which a write may already have taken effect (an outcome that could not be read
back, a connection lost after sending). A write-classed call that fails with such a code
is returned marked uncertain, with the fixed note not to repeat it blindly; for a
read-classed call the mark changes nothing. ``Definition.errors`` gives the line in
either form and ``Definition.uncertain_errors`` the marked codes. ``readiness`` lists the output lines that mean a person must act now; the executor
pushes ``message`` to the host when ``marker`` appears on one of ``streams``.

``failure_paths`` is optional: ``["sections.failure.code"]``. It names where the tool's own
JSON result reports a failure code below its top level, for a tool that answers in parts
(the hotel result has one section per account, each with its own ``failure``). A path is
dotted names from the top of the result; a list on the way stands for each of its
elements. When a call fails as a whole, the dispatcher reads the codes found there and
looks them up in ``errors`` like any other code. Without this key only the top-level
``error``, ``code`` and ``status`` fields of a result are read.
"""
import copy
import datetime
import json
import re
import dataclasses
from dataclasses import dataclass
from pathlib import Path

import jsonschema

PACKAGE_DIR = Path(__file__).resolve().parent
DEFAULT_DIRECTORY = PACKAGE_DIR / "definitions"

_NAME = {"type": "string", "pattern": "^[a-z][a-z0-9_]*$"}
_NAMES = {"type": "array", "items": _NAME, "uniqueItems": True}
_NESTED_NAME = {"type": "string", "pattern": "^[A-Za-z][A-Za-z0-9_]*$"}
_PATH = {"type": "string", "pattern": r"^(\.|[a-z][a-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*)$"}
_SCALAR = {"type": ["string", "number", "boolean"]}

SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object", "additionalProperties": False,
    "required": ["tool", "description", "selector", "fields", "operations", "errors", "readiness"],
    "properties": {
        "tool": _NAME,
        "description": {"type": "string", "minLength": 1},
        "selector": _NAME,
        "fields": {"type": "object", "propertyNames": _NAME, "additionalProperties": {
            "allOf": [{"$ref": "#/$defs/field"}, {"required": ["description"]}]}},
        "operations": {"type": "object", "minProperties": 1, "propertyNames": _NAME,
                       "additionalProperties": {"$ref": "#/$defs/operation"}},
        "errors": {"type": "object", "propertyNames": {"type": "string", "pattern": "^[A-Za-z][A-Za-z0-9_]*$"},
                   "additionalProperties": {"oneOf": [
                       {"type": "string", "minLength": 1},
                       {"type": "object", "additionalProperties": False, "required": ["line"],
                        "properties": {"line": {"type": "string", "minLength": 1},
                                       "uncertain": {"type": "boolean"},
                                       "details": {"type": "object", "minProperties": 1,
                                                   "propertyNames": {"type": "string",
                                                                     "pattern": "^[A-Za-z][A-Za-z0-9_]*$"},
                                                   "additionalProperties": {"type": "string", "minLength": 1}}}}]}},
        "readiness": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["marker", "streams", "message"],
            "properties": {"marker": {"type": "string", "minLength": 1},
                           "streams": {"type": "array", "minItems": 1, "uniqueItems": True,
                                       "items": {"enum": ["stdout", "stderr"]}},
                           "message": {"type": "string", "minLength": 1}}}},
        "failure_paths": {"type": "array", "minItems": 1, "uniqueItems": True, "items": {
            "type": "string", "pattern": r"^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$"}},
    },
    "$defs": {
        "field": {
            "type": "object", "additionalProperties": False, "required": ["type"],
            "properties": {
                "type": {"enum": ["string", "integer", "number", "boolean", "array", "object"]},
                "description": {"type": "string", "minLength": 1},
                "default": {},
                "enum": {"type": "array", "minItems": 1},
                "minimum": {"type": "number"}, "maximum": {"type": "number"},
                "minLength": {"type": "integer", "minimum": 0}, "maxLength": {"type": "integer", "minimum": 0},
                "pattern": {"type": "string"},
                "format": {"enum": ["date", "date-time"]},
                "items": {"$ref": "#/$defs/field"},
                "minItems": {"type": "integer", "minimum": 0}, "maxItems": {"type": "integer", "minimum": 0},
                "uniqueItems": {"type": "boolean"},
                "properties": {"type": "object", "propertyNames": _NESTED_NAME,
                               "additionalProperties": {"$ref": "#/$defs/field"}},
                "required": {"type": "array", "items": _NESTED_NAME, "uniqueItems": True},
                "open_keys": {"const": True},
                "values": {"$ref": "#/$defs/field"},
                "maxProperties": {"type": "integer", "minimum": 0},
            },
        },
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
             "properties": {"kind": {"const": "unique_by"}, "field": _NAME, "key": _NAME}},
        ]},
        "part": {"oneOf": [
            {"type": "string", "minLength": 1},
            {"type": "object", "additionalProperties": False, "required": ["field"],
             "properties": {"field": _PATH, "json": {"const": True}, "map": {"$ref": "#/$defs/map"},
                            "when": {"$ref": "#/$defs/condition"}}},
            {"type": "object", "additionalProperties": False, "required": ["option", "field"],
             "properties": {"option": {"$ref": "#/$defs/option"}, "field": _PATH, "join": {"type": "string"},
                            "json": {"const": True},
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
        "operation": {
            "type": "object", "additionalProperties": False,
            "required": ["description", "effect", "fields", "command"],
            "properties": {
                "description": {"type": "string", "minLength": 1},
                "effect": {"enum": ["read", "write"]},
                "fields": _NAMES,
                "required": _NAMES,
                "rules": {"type": "array", "items": {"$ref": "#/$defs/rule"}},
                "command": {
                    "type": "object", "additionalProperties": False, "required": ["launcher", "args"],
                    "properties": {
                        "launcher": {"type": "array", "minItems": 1, "items": {"type": "string", "minLength": 1}},
                        "args": {"type": "array", "items": {"$ref": "#/$defs/part"}},
                        "payload": {"type": "object"}}},
                "max_invocation_seconds": {"type": "integer", "minimum": 1},
                "examples": {"type": "array", "items": {"type": "object"}},
            },
        },
    },
}

_VALUE_KEYWORDS = ("type", "enum", "minimum", "maximum", "minLength", "maxLength", "pattern",
                   "minItems", "maxItems", "uniqueItems", "required", "maxProperties")
ABSENT = object()  # a field the request does not carry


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
    rules: tuple[dict, ...]
    command: dict
    examples: tuple[dict, ...]
    max_invocation_seconds: int | None = None  # None only while a tool file has not declared it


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
        words = [*mapping["launcher"], *_parts(mapping["args"], arguments, arguments)]
        payload = _fill(mapping["payload"], arguments) if "payload" in mapping else None
        return Command(tuple(words), None if payload is ABSENT else payload)


def load(path, *, require_bound: bool = False) -> Definition:
    """Load and check one definition file. Raises ``DefinitionError`` naming the file.

    With ``require_bound`` an operation without ``max_invocation_seconds`` is refused.
    """
    path = Path(path)
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise DefinitionError(f"{path.name}: cannot be read as JSON: {exc}") from exc
    error = jsonschema.exceptions.best_match(jsonschema.Draft202012Validator(SCHEMA).iter_errors(document))
    if error is not None:
        where = "/".join(str(part) for part in error.absolute_path) or "(top level)"
        raise DefinitionError(f"{path.name}: {where}: {error.message}")
    definition = Definition(
        tool=document["tool"], description=document["description"], selector=document["selector"],
        fields=document["fields"],
        operations={name: Operation(
            name=name, description=raw["description"], effect=raw["effect"], fields=tuple(raw["fields"]),
            required=tuple(raw.get("required", ())), rules=tuple(raw.get("rules", ())),
            command=raw["command"], examples=tuple(raw.get("examples", ())),
            max_invocation_seconds=raw.get("max_invocation_seconds"))
            for name, raw in document["operations"].items()},
        errors={code: entry if isinstance(entry, str) else entry["line"]
                for code, entry in document["errors"].items()},
        readiness=tuple(document["readiness"]), path=path,
        failure_paths=tuple(document.get("failure_paths", ())),
        error_details={code: dict(entry["details"]) for code, entry in document["errors"].items()
                       if isinstance(entry, dict) and entry.get("details")},
        uncertain_errors=frozenset(code for code, entry in document["errors"].items()
                                   if isinstance(entry, dict) and entry.get("uncertain")))
    _check(definition)
    if require_bound:
        missing = missing_bounds({definition.tool: definition})
        if missing:
            raise DefinitionError(f"{path.name}: no max_invocation_seconds for {', '.join(missing)}")
    return definition


def missing_bounds(definitions: dict) -> list[str]:
    """Every ``tool.operation`` that declares no ``max_invocation_seconds``, in order."""
    return [f"{definition.tool}.{operation.name}" for definition in definitions.values()
            for operation in definition.operations.values() if operation.max_invocation_seconds is None]


def check_call_limit(limit_seconds, definitions: dict) -> int:
    """Confirm a host limit is strictly greater than every declared invocation bound.

    ``limit_seconds`` is the host's effective call or idle limit in seconds (convert a
    limit kept in milliseconds first). Returns the largest declared bound. Raises
    ``CallLimitError`` when the limit is not a positive number, when any operation
    declares no bound, or when the limit is equal to or below a bound; the message names
    the operations concerned. This checks configuration only; no call is timed by it.
    """
    if isinstance(limit_seconds, bool) or not isinstance(limit_seconds, (int, float)) or not limit_seconds > 0:
        raise CallLimitError("the call limit is not a positive number of seconds")
    missing = missing_bounds(definitions)
    if missing:
        raise CallLimitError(f"no max_invocation_seconds for {', '.join(missing)}")
    bounds = {f"{definition.tool}.{operation.name}": operation.max_invocation_seconds
              for definition in definitions.values() for operation in definition.operations.values()}
    short = [f"{name} ({bound} s)" for name, bound in bounds.items() if not limit_seconds > bound]
    if short:
        raise CallLimitError(f"the call limit of {limit_seconds} s does not exceed {', '.join(short)}")
    return max(bounds.values(), default=0)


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
    if path == ".":
        return arguments
    value = arguments
    for part in path.split("."):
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
    if not isinstance(value, str):
        return None
    try:
        if format_name == "date":
            return datetime.date.fromisoformat(value) if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) else None
        if re.match(r"\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}", value):
            return datetime.datetime.fromisoformat(value)
    except ValueError:
        pass
    return None


def _same(left, right) -> bool:
    # JSON equality: true is not 1.
    return type(left) is type(right) and left == right or (
        not isinstance(left, bool) and not isinstance(right, bool)
        and isinstance(left, (int, float)) and isinstance(right, (int, float)) and left == right)


def _check(definition: Definition) -> None:
    def fail(message: str):
        raise DefinitionError(f"{definition.path.name}: {message}")

    if definition.selector in definition.fields:
        fail(f"the selector {definition.selector} must not also be declared under fields")
    for name, field in definition.fields.items():
        _check_field(field, name, fail)
        if "default" in field:
            if jsonschema.Draft202012Validator(value_schema(field)).is_valid(field["default"]) is False:
                fail(f"field {name}: its default does not fit the field")
    for operation in definition.operations.values():
        where = f"operation {operation.name}"
        accepted = set(operation.fields)
        for name in operation.fields:
            if name not in definition.fields:
                fail(f"{where}: field {name} is not declared")
        for name in operation.required:
            if name not in accepted:
                fail(f"{where}: required field {name} is not among its fields")
            if "default" in definition.fields[name]:
                fail(f"{where}: required field {name} has a default")
        for rule in operation.rules:
            named = [*rule.get("fields", ()), *(rule[key] for key in ("field", "first", "second") if key in rule)]
            named += _condition_fields(rule.get("when"))
            for name in named:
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
    elif isinstance(value, float):
        text = repr(value)
    elif isinstance(value, (dict, list)):
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    else:
        text = str(value)
    return (mapping or {}).get(text, text)


def _parts(parts, scope, arguments: dict) -> list[str]:
    """The words of a list of PARTs. ``scope`` is what a PATH is relative to."""
    words: list[str] = []
    for part in parts:
        if isinstance(part, str):
            words.append(part)
            continue
        if "when" in part and not holds(part["when"], arguments):
            continue
        if "each" in part:
            elements = lookup(scope, part["each"])
            for element in elements if isinstance(elements, list) else ():
                words.extend(_parts(part["args"], element, arguments))
            continue
        if "flag" in part:
            if "field" not in part or lookup(scope, part["field"]) is part.get("equals", True):
                words.append(part["flag"])
            continue
        if "value" in part:
            words.extend((part["option"], part["value"]))
            continue
        value = lookup(scope, part["field"])
        if value is ABSENT:
            continue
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
