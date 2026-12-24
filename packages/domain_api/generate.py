"""Build the host tool schemas, the skill index and the parameter reference from committed sources.

**Builders** (pure; they read only the committed definitions and ``skills/<name>/SKILL.md``,
and need no generated file on disk):

- ``tools_document(definitions=None)``: ``{"tools": [...]}``, one entry per definition with its
  ``name``, ``read_only``, ``operations``, ``description`` and ``input_schema``.
- ``skills_document()``: ``{"skills": [...]}``, the maintained text of the skills in ``SKILLS``,
  each ``{"id", "skill", "kind", "description", "text"}`` with ``id`` the skill's directory name.
- ``skill_text(identifier)``: one skill's text; an identifier outside ``SKILLS`` raises
  ``UnknownSkill`` and nothing is read.

**Tools.** Each definition is one tool that offers all its operations. ``read_only`` says that
none of them makes changes. The description lists the operations that change things apart from
the others, with the condition for using them.

**Host schemas.** ``input_schema`` is one flat object: the selector, as an enumeration of the
operations, plus every field they accept with its constraints, default and description; unknown
properties are refused. Host schemas take no top-level ``oneOf``/``anyOf``/``allOf``, so the tool
description lists each operation with what it needs, and each field's description says which
operations use it and carries every rule about it. The validator stays the authority for every rule.

**What hosts keep.** What a model must see to choose an operation belongs in the tool
description and must fit ``DESCRIPTION_LIMIT``, because hosts may cut a longer one. Codex also
removes every field description from an input schema over a size limit, 5,000 bytes unless its
configuration raises it (codex-cli 0.175.0).

**Reference.** ``generated/parameters.md`` is the one committed output. Per tool: a parameters
table, an operations table (effect, required and other accepted parameters) and the rules in
words. Regenerate and check it from the repository root::

    uv run --frozen python -m packages.domain_api.generate           # write generated/parameters.md
    uv run --frozen python -m packages.domain_api.generate --check   # exit 1 when it is stale
"""
import argparse
import json
import sys
from pathlib import Path

from . import definition as definition_module

PACKAGE_DIR = Path(__file__).resolve().parent
REFERENCE_FILE = PACKAGE_DIR / "generated" / "parameters.md"
SKILLS_DIR = PACKAGE_DIR.parents[1] / "skills"
# The skills whose maintained text ``skill_text`` may return, by directory under ``skills/``.
SKILLS = ("calendar-events", "flight-search", "gmail-reading", "hotel-search", "meeting-scheduling",
          "notion", "place-info", "route-planning", "slack", "todo", "weather")
# The tools named by each authored skill; a tool no skill names is always visible.
SKILL_TOOLS = {
    "calendar-events": ("calendar",),
    "flight-search": ("flight",),
    "gmail-reading": ("gmail",),
    "hotel-search": ("hotel",),
    "meeting-scheduling": ("gmail", "calendar"),
    "notion": ("notion",),
    "place-info": ("map",),
    "route-planning": ("map",),
    "slack": ("slack",),
    "todo": ("todo",),
    "weather": ("weather",),
}
# Longest tool description allowed; Claude Code cuts one loaded at startup at 4,096 characters.
DESCRIPTION_LIMIT = 4000
_SCHEMA_KEYS = ("type", "enum", "minimum", "maximum", "minLength", "maxLength", "pattern", "format",
                "minItems", "maxItems", "uniqueItems", "maxProperties")


# ---------------------------------------------------------------- wording

def _names(fields) -> str:
    quoted = [f"`{name}`" for name in fields]
    return quoted[0] if len(quoted) == 1 else ", ".join(quoted[:-1]) + " and " + quoted[-1]


def _either(fields) -> str:
    quoted = [f"`{name}`" for name in fields]
    return quoted[0] if len(quoted) == 1 else ", ".join(quoted[:-1]) + " or " + quoted[-1]


def _value(value) -> str:
    return json.dumps(value, ensure_ascii=False)


def condition_text(condition: dict) -> str:
    """A CONDITION in words."""
    if "not" in condition:
        inner = condition["not"]
        if "present" in inner:
            return condition_text({"field": inner["field"], "present": not inner["present"]})
        return "not (" + condition_text(inner) + ")" if "not" in inner else _negated(inner)
    field = f"`{condition['field']}`"
    if "present" in condition:
        return f"{field} is given" if condition["present"] else f"{field} is not given"
    if "equals" in condition:
        return f"{field} is {_value(condition['equals'])}"
    if "in" in condition:
        return f"{field} is one of {', '.join(_value(v) for v in condition['in'])}"
    return f"{field} includes {_value(condition['contains'])}"


def _negated(condition: dict) -> str:
    field = f"`{condition['field']}`"
    if "equals" in condition:
        return f"{field} is not {_value(condition['equals'])}"
    if "in" in condition:
        return f"{field} is none of {', '.join(_value(v) for v in condition['in'])}"
    return f"{field} does not include {_value(condition['contains'])}"


def rule_text(rule: dict) -> str:
    """A composition RULE in words, as the reference and the host descriptions show it."""
    kind = rule["kind"]
    if kind == "exactly_one_of":
        return f"Give exactly one of {_either(rule['fields'])}; if several are given, the rejection names one of them."
    if kind == "at_least_one_of":
        return f"Give at least one of {_either(rule['fields'])}."
    if kind == "conflicts":
        return f"Give at most one of {_either(rule['fields'])}; if several are given, the rejection names one of them."
    if kind == "requires":
        return f"`{rule['field']}` needs {_names(rule['fields'])}."
    if kind == "required_if":
        return f"`{rule['field']}` is required when {condition_text(rule['when'])}."
    if kind == "forbidden_if":
        when = rule["when"]
        if "not" in when:
            return f"`{rule['field']}` is only allowed when {condition_text(when['not'])}."
        return f"`{rule['field']}` is not allowed when {condition_text(when)}."
    if kind == "allowed_values":
        values = ", ".join(_value(v) for v in rule["values"])
        return f"`{rule['field']}` may only be {values} when {condition_text(rule['when'])}."
    if kind == "before":
        relation = "on or before" if rule.get("allow_equal") else "before"
        return f"`{rule['first']}` must be {relation} `{rule['second']}` when both are given."
    if kind == "unique_by":
        return f"Each item of `{rule['field']}` must have a different `{rule['key']}`."
    if kind == "each_requires":
        return f"Each item of `{rule['field']}` needs `{rule['key']}`."
    raise ValueError(f"unknown rule kind {kind}")


# ---------------------------------------------------------------- tools and schemas

def field_schema(field: dict) -> dict:
    """The host schema of one declared field: its value schema plus description and default."""
    schema = {key: field[key] for key in _SCHEMA_KEYS if key in field}
    if "items" in field:
        schema["items"] = field_schema(field["items"])
    if field["type"] == "object":
        if field.get("open_keys"):
            schema["propertyNames"] = {"minLength": 1}
            schema["additionalProperties"] = field_schema(field["values"]) if "values" in field else True
        else:
            schema["properties"] = {name: field_schema(child) for name, child in field.get("properties", {}).items()}
            if field.get("required"):
                schema["required"] = list(field["required"])
            schema["additionalProperties"] = False
    if "description" in field:
        schema["description"] = field["description"]
    if "default" in field:
        schema["default"] = field["default"]
    return schema


def _common_required(operations: list) -> dict[str, list[str]]:
    """Fields needed by every operation of a tool, or by all but one of three or more,
    stated once: ``{field: [operations that do not need it]}``."""
    if len(operations) < 2:
        return {}
    common = {}
    for operation in operations:
        for name in operation.required:
            if name in common:
                continue
            without = [op.name for op in operations if name not in op.required]
            if not without or (len(without) == 1 and len(operations) >= 3):
                common[name] = without
    return common


def _common_lines(common: dict) -> list[str]:
    groups: dict[tuple, list[str]] = {}
    for name, without in common.items():
        groups.setdefault(tuple(without), []).append(name)
    return [f"Every operation{' except ' + ', '.join(without) if without else ''} needs {_names(names)}."
            for without, names in groups.items()]


def _operation_summary(operation, common=()) -> str:
    """One short line: the operation, what it does and which fields it needs beyond ``common``."""
    required = [name for name in operation.required if name not in common]
    needs = [_names(required)] if required else []
    needs += [f"one of {_either(rule['fields'])}" for rule in operation.rules
              if rule["kind"] in ("exactly_one_of", "at_least_one_of")]
    line = f"- {operation.name}: {operation.description}"
    return line + (f" Needs {'; '.join(needs)}." if needs else "")


def rule_subjects(rule: dict) -> list[str]:
    """The fields whose description carries the rule."""
    if rule["kind"] in ("exactly_one_of", "at_least_one_of", "conflicts"):
        return list(rule["fields"])
    if rule["kind"] == "before":
        return [rule["first"], rule["second"]]
    return [rule["field"]]


def _field_notes(field: str, operations: list) -> list[str]:
    """Where a field is used and the rules about it, for its host description."""
    users = [operation for operation in operations if field in operation.fields]
    notes = []
    others = [operation for operation in operations if field not in operation.fields]
    if others:
        label, named = ("Not used by", others) if len(others) < len(users) else ("Used by", users)
        notes.append(f"{label}: {', '.join(operation.name for operation in named)}.")
    needed = [operation.name for operation in users if field in operation.required]
    if needed and len(needed) < len(users):
        notes.append(f"Required by: {', '.join(needed)}.")
    texts: dict[str, list[str]] = {}
    for operation in users:
        for rule in operation.rules:
            if field in rule_subjects(rule):
                texts.setdefault(rule_text(rule), []).append(operation.name)
    for text, owners in texts.items():
        prefix = "" if len(owners) == len(users) else f"In {', '.join(owners)}: "
        notes.append(prefix + text)
    return notes


def tool_entry(definition) -> dict:
    """One host tool: name, whether it only reads, operations, description and input schema.

    The description stays short: the tool, then one line per operation with the fields it needs,
    the operations that make changes last. Which operations use a field, and every composition
    rule, are written in that field's own description; the reference has the full tables.
    """
    operations = list(definition.operations.values())
    fields = []
    for operation in operations:
        fields += [field for field in operation.fields if field not in fields]
    properties = {definition.selector: {
        "type": "string", "enum": [operation.name for operation in operations],
        "description": "The operation to run. Each field's description says which operations use it "
                       "and any rule it must follow; other fields are rejected."}}
    for field in fields:
        schema = field_schema(definition.fields[field])
        notes = _field_notes(field, operations)
        if notes:
            schema["description"] = " ".join([schema["description"], *notes])
        properties[field] = schema
    common = _common_required(operations)
    reads = [_operation_summary(op, common) for op in operations if op.effect == "read"]
    writes = [_operation_summary(op, common) for op in operations if op.effect == "write"]
    lines = [definition.description, *_common_lines(common)]
    if reads:
        lines += ["Operations that only read:", *reads]
    if writes:
        lines += ["Operations that make changes; use only for a change the person authorized:", *writes]
    return {"name": definition.tool, "read_only": not writes,
            "operations": [operation.name for operation in operations],
            "description": "\n".join(lines),
            "input_schema": {"type": "object", "properties": properties,
                             "required": [definition.selector], "additionalProperties": False}}


def tools_document(definitions: dict | None = None) -> dict:
    """The host tool list, by name, built from the definitions."""
    definitions = definition_module.load_all() if definitions is None else definitions
    return {"tools": [tool_entry(definitions[tool]) for tool in sorted(definitions)]}


# ---------------------------------------------------------------- skill text

class UnknownSkill(KeyError):
    """An identifier that names none of ``SKILLS``."""


def _front_matter(text: str) -> dict:
    """The ``name`` and ``description`` of a SKILL.md front matter block."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        raise ValueError("no front matter")
    meta = {}
    for line in lines[1:]:
        if line.strip() == "---":
            return meta
        key, _, value = line.partition(":")
        if key.strip() in ("name", "description"):
            meta[key.strip()] = value.strip()
    raise ValueError("front matter is not closed")


def skill_text(identifier, skills_dir: Path = SKILLS_DIR) -> str:
    """The maintained text of one declared skill. Anything else is refused before any read."""
    if not isinstance(identifier, str) or identifier not in SKILLS:
        raise UnknownSkill(identifier)
    return (skills_dir / identifier / "SKILL.md").read_bytes().decode("utf-8")


def skills_document(skills_dir: Path = SKILLS_DIR) -> dict:
    """The skill index: each declared skill's text with its front-matter description."""
    entries = []
    for skill in SKILLS:
        text = skill_text(skill, skills_dir)
        meta = _front_matter(text)
        if meta.get("name") != skill or not meta.get("description"):
            raise ValueError(f"skills/{skill}/SKILL.md: front matter must name {skill} and describe it")
        entries.append({"id": skill, "skill": skill, "kind": "skill", "description": meta["description"], "text": text})
    return {"skills": entries}


# ---------------------------------------------------------------- Markdown reference

def _cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\n", " ")


def _type(field: dict) -> str:
    """A field's type or allowed values, with its default."""
    if "enum" in field:
        text = " \\| ".join(f"`{value}`" for value in field["enum"])
    elif field["type"] == "array" and "items" in field:
        inner = field["items"]
        text = "list of " + (" \\| ".join(f"`{v}`" for v in inner["enum"]) if "enum" in inner else inner["type"])
    else:
        text = field["type"] + (f" ({field['format']})" if "format" in field else "")
    return text + (f", default `{_value(field['default'])}`" if "default" in field else "")


def _list(names) -> str:
    return ", ".join(f"`{name}`" for name in names) or "—"


def reference_markdown(definitions: dict) -> str:
    """The parameter reference: per tool a parameters table, an operations table and the rules."""
    lines = ["# Task tool parameter reference", "",
             "Generated by `packages/domain_api/generate.py` from `packages/domain_api/definitions/`. "
             "Do not edit by hand: change a definition and regenerate.", "",
             "Each tool offers all the operations listed for it. A request names its operation in the "
             "selector field; a field the chosen operation does not accept is rejected.", ""]
    for tool in sorted(definitions):
        definition = definitions[tool]
        operations = list(definition.operations.values())
        names = []
        for operation in operations:
            names += [name for name in operation.fields if name not in names]
        lines += [f"## {tool}", "", definition.description, "",
                  "| Parameter | Type or values | Description |", "| --- | --- | --- |"]
        lines += [f"| `{name}` | {_type(definition.fields[name])} | {_cell(definition.fields[name]['description'])} |"
                  for name in names]
        lines += ["", f"| Operation (`{definition.selector}`) | Effect | Required | Also accepted |", "| --- | --- | --- | --- |"]
        lines += [f"| `{op.name}` | {op.effect} | {_list(op.required)} | "
                  f"{_list(name for name in op.fields if name not in op.required)} |" for op in operations]
        rules: dict[str, list[str]] = {}
        for operation in operations:
            for rule in operation.rules:
                rules.setdefault(rule_text(rule), []).append(operation.name)
        if rules:
            lines += ["", "Rules:", ""]
            lines += [f"- {', '.join(f'`{op}`' for op in owners)}: {text}" for text, owners in rules.items()]
        lines.append("")
    return "\n".join(lines).rstrip("\n") + "\n"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write or check the parameter reference.")
    parser.add_argument("--check", action="store_true", help="write nothing; exit 1 when the reference is stale")
    parser.add_argument("--definitions", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    try:
        text = reference_markdown(definition_module.load_all(args.definitions))
    except definition_module.DefinitionError as exc:
        print(f"ERROR: {exc}")
        return 2
    where = REFERENCE_FILE.relative_to(PACKAGE_DIR.parents[1])
    if not args.check:
        REFERENCE_FILE.write_text(text, encoding="utf-8")
        print(f"WROTE {where}")
        return 0
    current = REFERENCE_FILE.read_text(encoding="utf-8") if REFERENCE_FILE.exists() else None
    print(f"OK {where}" if current == text else f"STALE {where}: {'missing' if current is None else 'differs from the definitions'}")
    return 0 if current == text else 1


if __name__ == "__main__":
    sys.exit(main())
