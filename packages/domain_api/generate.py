"""Generate the host tool schemas, binding names and parameter reference from the definitions.

Audience: the owner of the generated JSON (regenerates it when a definition changes), main
(produces and commits the Markdown reference), and the tool server, which lists exactly the
bindings in ``generated/tools.json``.

Run from the repository root::

    uv run --frozen python -m packages.domain_api.generate --only json       # write generated/tools.json
    uv run --frozen python -m packages.domain_api.generate --only markdown   # write generated/parameters.md
    uv run --frozen python -m packages.domain_api.generate --only skills     # write generated/skills.json
    uv run --frozen python -m packages.domain_api.generate --check           # exit 1 when any is stale

``--check`` (optionally with ``--only``) writes nothing; it exits 0 when the files equal what
the definitions produce, 1 when one is stale or missing, 2 when a definition cannot be loaded.

**Bindings.** Each tool gives one binding per effect class it has: the read binding is named
after the tool (``weather``) and offers only its read operations; the write binding is named
``<tool>_write`` and offers only its write operations. A host can therefore allow reads
without writes. A binding's request is the tool's own request: the dispatcher validates it
against the full definition, and a binding only ever forwards its own operations.

**Host schemas.** A binding's ``input_schema`` is one flat object: the selector, as an
enumeration of the binding's operations, plus every field those operations accept, with its
type, constraints, pattern, format, default and description; unknown properties are refused.
Host tool schemas accept no ``oneOf``/``anyOf``/``allOf`` at the top level, so the rest is
text. The tool description stays under ``DESCRIPTION_LIMIT`` characters: the tool, its access
class, the fields (nearly) every operation needs, and one line per operation with the fields
it needs. Each field's description says which operations use or require it and carries every
composition rule about it. The validator stays the authority for every rule.

**Skill text.** ``generated/skills.json`` (``--only skills``) holds the maintained text of the
ten skills in ``SKILLS`` and of the reference files allowlisted in ``SKILL_REFERENCES``, as
text: ``{"id", "skill", "kind", "description", "text"}`` per entry, with ``id`` the skill's
directory name or ``<skill>/<reference file name without .md>``. No path is stored, so the
``skill_text`` binding can serve an entry by declared identifier with no file read.

**Reference.** The Markdown reference lists, per tool and operation, its binding, effect,
parameters (type, required or optional, default, constraints) and rules in words, and the
definition's examples. The output is deterministic: the same definitions give the same bytes.
"""
import argparse
import json
import sys
from pathlib import Path

from . import definition as definition_module

PACKAGE_DIR = Path(__file__).resolve().parent
GENERATED_DIR = PACKAGE_DIR / "generated"
TOOLS_FILE = GENERATED_DIR / "tools.json"
REFERENCE_FILE = GENERATED_DIR / "parameters.md"
SKILLS_FILE = GENERATED_DIR / "skills.json"
SKILLS_DIR = PACKAGE_DIR.parents[1] / "skills"
# The skills whose maintained text ``skill_text`` may return, by directory under ``skills/``.
SKILLS = ("calendar-events", "flight-search", "gmail-reading", "hotel-search", "meeting-scheduling",
          "notion", "place-info", "route-planning", "slack", "weather")
# Allowlisted reference files under ``skills/<skill>/references/``: file name -> description.
# Only files listed here are included; nothing else is read.
SKILL_REFERENCES: dict[str, dict[str, str]] = {}
WRITE_SUFFIX = "_write"
# Longest binding description allowed; hosts may cut tool descriptions near 2048 characters.
DESCRIPTION_LIMIT = 1900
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
    raise ValueError(f"unknown rule kind {kind}")


# ---------------------------------------------------------------- bindings and schemas

def binding_name(tool: str, effect: str) -> str:
    return tool if effect == "read" else tool + WRITE_SUFFIX


def bindings(definition) -> list[tuple[str, str, list]]:
    """``(binding name, effect, operations)`` for each effect class the tool has, reads first."""
    out = []
    for effect in ("read", "write"):
        operations = [op for op in definition.operations.values() if op.effect == effect]
        if operations:
            out.append((binding_name(definition.tool, effect), effect, operations))
    return out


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
    """Fields needed by every operation of a binding, or by all but one of three or more,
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
    if len(users) < len(operations):
        notes.append(f"Used by: {', '.join(operation.name for operation in users)}.")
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


def binding_entry(definition, name: str, effect: str, operations: list) -> dict:
    """One host tool: name, description, input schema, and what the server needs to route it.

    The description stays short: the tool, its access class, and one line per operation with
    the fields it needs. Which operations use a field, and every composition rule, are written
    in that field's own description; the reference has the full tables.
    """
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
    access = "Reads only; it changes nothing." if effect == "read" else \
        "Makes changes; use only for a change the person authorized."
    common = _common_required(operations)
    header = [definition.description, access, *_common_lines(common)]
    description = "\n".join([*header, "Operations:", *(_operation_summary(op, common) for op in operations)])
    return {"name": name, "tool": definition.tool, "effect": effect,
            "operations": [operation.name for operation in operations],
            "description": description,
            "input_schema": {"type": "object", "properties": properties,
                             "required": [definition.selector], "additionalProperties": False}}


def tools_document(definitions: dict) -> dict:
    """The generated tool list, ordered by tool then read before write."""
    return {"generated_by": "packages/domain_api/generate.py; edit the definitions, not this file",
            "tools": [binding_entry(definitions[tool], name, effect, operations)
                      for tool in sorted(definitions)
                      for name, effect, operations in bindings(definitions[tool])]}


def tools_json(definitions: dict) -> str:
    return json.dumps(tools_document(definitions), indent=1, ensure_ascii=False) + "\n"


# ---------------------------------------------------------------- Markdown reference

def _constraints(field: dict) -> str:
    notes = []
    if "enum" in field:
        notes.append("one of " + ", ".join(f"`{v}`" for v in field["enum"]))
    for key, word in (("minimum", "at least"), ("maximum", "at most")):
        if key in field:
            notes.append(f"{word} {field[key]}")
    if "minLength" in field or "maxLength" in field:
        notes.append(f"length {field.get('minLength', 0)}–{field.get('maxLength', '…')}")
    if "pattern" in field:
        notes.append(f"matches `{field['pattern']}`")
    if "format" in field:
        notes.append({"date": "a date, YYYY-MM-DD", "date-time": "an ISO 8601 date and time"}[field["format"]])
    if field["type"] == "array":
        if "minItems" in field or "maxItems" in field:
            notes.append(f"{field.get('minItems', 0)}–{field.get('maxItems', '…')} items")
        if field.get("uniqueItems"):
            notes.append("no repeats")
        if "items" in field:
            inner = _constraints(field["items"])
            notes.append(f"items: {field['items']['type']}" + (f", {inner}" if inner else ""))
    if field["type"] == "object":
        if field.get("open_keys"):
            notes.append("keys of your choice" + (f", at most {field['maxProperties']}" if "maxProperties" in field else ""))
        elif field.get("properties"):
            required = set(field.get("required", ()))
            notes.append("properties: " + ", ".join(
                f"`{name}` ({child['type']}{', required' if name in required else ''})"
                for name, child in field["properties"].items()))
    return "; ".join(notes)


def _cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\n", " ")


REFERENCE_AUDIENCE = ("Audience: assistants choosing task tool parameters, and developers maintaining "
                      "the tool definitions.")


ERROR_DETAIL_NOTE = ("An error result may also carry the optional field `detail`, when the tool has confirmed "
                     "a more specific case of that code. The `error` code is unchanged, and `message` is then "
                     "the detail's meaning:")


def _field_operations(definition, name: str) -> str:
    """The operations a field applies to, ``op (required)`` where that operation needs it."""
    operations = list(definition.operations.values())
    users = [op for op in operations if name in op.fields]
    others = [op.name for op in operations if name not in op.fields]
    needed = [name in op.required for op in users]
    if len(users) > 1 and len(others) <= 2 and len(others) < len(users) and len(set(needed)) == 1:
        scope = "all" if not others else "all except " + ", ".join(others)
        return scope + (" (required)" if needed[0] else "")
    return ", ".join(f"{op.name} (required)" if name in op.required else op.name for op in users)


REFERENCE_EXAMPLES = 3


def reference_examples(definition) -> list[dict]:
    """At most ``REFERENCE_EXAMPLES`` examples for the reference, each one valid request.

    The first example of each operation is a candidate; the ones that carry the most fields
    show the most and are kept, in operation order.
    """
    candidates = [op.examples[0] for op in definition.operations.values() if op.examples]
    ranked = sorted(range(len(candidates)), key=lambda index: (-len(candidates[index]), index))
    keep = sorted(ranked[:REFERENCE_EXAMPLES])
    return [candidates[index] for index in keep]


def reference_markdown(definitions: dict) -> str:
    """The parameter reference, generated from the definitions: one section per tool.

    Each section has the tool's bindings, its operations (the selector's values), one
    parameter table for the whole tool naming the operations each field applies to, the
    composition rules in words, the first example of each operation, and the error table.
    A tool whose error table lists details gets a second table: each detail under its code.
    """
    lines = ["# Task tool parameter reference", "", REFERENCE_AUDIENCE, "",
             "Generated by `packages/domain_api/generate.py` from `packages/domain_api/definitions/`. "
             "Do not edit by hand: change a definition and regenerate.", "",
             "Each tool has a read binding named after it and, when it has write operations, a "
             "separate write binding named `<tool>_write`. Every request names its operation in the "
             "selector field. A field the chosen operation does not use is rejected.", ""]
    for tool in sorted(definitions):
        definition = definitions[tool]
        lines += [f"## {tool}", "", definition.description, "",
                  "Bindings: " + "; ".join(f"`{name}` ({effect})" for name, effect, _ in bindings(definition)) + ".",
                  "", f"Operations (`{definition.selector}`):", ""]
        lines += [f"- `{op.name}` ({op.effect}): {op.description}" for op in definition.operations.values()]
        lines.append("")
        names = []
        for operation in definition.operations.values():
            names += [name for name in operation.fields if name not in names]
        if names:
            lines += ["| Parameter | Type | Operations | Default | Constraints | Description |",
                      "| --- | --- | --- | --- | --- | --- |"]
            for name in names:
                field = definition.fields[name]
                default = f"`{_value(field['default'])}`" if "default" in field else ""
                lines.append("| " + " | ".join(_cell(part) for part in (
                    f"`{name}`", field["type"], _field_operations(definition, name), default,
                    _constraints(field), field["description"])) + " |")
            lines.append("")
        rules: dict[str, list[str]] = {}
        for operation in definition.operations.values():
            for rule in operation.rules:
                rules.setdefault(rule_text(rule), []).append(operation.name)
        if rules:
            lines += ["Rules:", ""]
            lines += [f"- {', '.join(f'`{op}`' for op in owners)}: {text}" for text, owners in rules.items()]
            lines.append("")
        examples = reference_examples(definition)
        if examples:
            lines += ["Examples:", ""]
            for example in examples:
                lines += ["```json", json.dumps(example, ensure_ascii=False), "```", ""]
        if definition.errors:
            lines += ["Errors:", "", "| Code | Meaning |", "| --- | --- |"]
            lines += [f"| `{code}` | {_cell(text)} |" for code, text in definition.errors.items()]
            lines.append("")
        details = [(code, detail, text) for code, listed in definition.error_details.items()
                   for detail, text in listed.items()]
        if details:
            lines += [ERROR_DETAIL_NOTE, "", "| Code | Detail | Meaning |", "| --- | --- | --- |"]
            lines += [f"| `{code}` | `{detail}` | {_cell(text)} |" for code, detail, text in details]
            lines.append("")
    return "\n".join(lines).rstrip("\n") + "\n"


# ---------------------------------------------------------------- entry point

# ---------------------------------------------------------------- skill text index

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


def skills_document(skills_dir: Path = SKILLS_DIR) -> dict:
    """The skill text index: each declared skill's SKILL.md and allowlisted references, as text.

    Identifiers: a skill is its directory name (``weather``); a reference is
    ``<skill>/<file name without .md>`` (``flight-search/keychain``). Only ``SKILLS`` and
    ``SKILL_REFERENCES`` are read; nothing is globbed and no path is stored.
    """
    entries = []
    for skill in SKILLS:
        text = (skills_dir / skill / "SKILL.md").read_text(encoding="utf-8")
        meta = _front_matter(text)
        if meta.get("name") != skill or not meta.get("description"):
            raise ValueError(f"skills/{skill}/SKILL.md: front matter must name {skill} and describe it")
        entries.append({"id": skill, "skill": skill, "kind": "skill", "description": meta["description"],
                        "text": text})
        for file_name, description in SKILL_REFERENCES.get(skill, {}).items():
            text = (skills_dir / skill / "references" / file_name).read_text(encoding="utf-8")
            entries.append({"id": f"{skill}/{file_name.removesuffix('.md')}", "skill": skill, "kind": "reference",
                            "description": description, "text": text})
    return {"generated_by": "packages/domain_api/generate.py from skills/; edit the skills, not this file",
            "skills": entries}


def skills_json(skills_dir: Path = SKILLS_DIR) -> str:
    return json.dumps(skills_document(skills_dir), indent=1, ensure_ascii=False) + "\n"


OUTPUTS = {"json": (TOOLS_FILE, lambda definitions, skills_dir: tools_json(definitions)),
           "markdown": (REFERENCE_FILE, lambda definitions, skills_dir: reference_markdown(definitions)),
           "skills": (SKILLS_FILE, lambda definitions, skills_dir: skills_json(skills_dir))}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Generate tool schemas and the parameter reference.")
    parser.add_argument("--check", action="store_true", help="write nothing; exit 1 when output is stale")
    parser.add_argument("--only", choices=sorted(OUTPUTS),
                        help="limit to the tool JSON, the Markdown reference or the skill text index")
    parser.add_argument("--definitions", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--skills-dir", type=Path, default=SKILLS_DIR, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    try:
        definitions = definition_module.load_all(args.definitions)
    except definition_module.DefinitionError as exc:
        print(f"ERROR: {exc}")
        return 2
    stale = []
    for name in ([args.only] if args.only else sorted(OUTPUTS)):
        path, render = OUTPUTS[name]
        try:
            text = render(definitions, args.skills_dir)
        except (OSError, ValueError) as exc:
            print(f"ERROR: {name}: {exc}")
            return 2
        current = path.read_text(encoding="utf-8") if path.exists() else None
        if args.check:
            if current != text:
                stale.append(name)
                print(f"STALE {path.relative_to(PACKAGE_DIR.parents[1])}: "
                      f"{'missing' if current is None else 'differs from the definitions'}")
            else:
                print(f"OK {path.relative_to(PACKAGE_DIR.parents[1])}")
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            print(f"WROTE {path.relative_to(PACKAGE_DIR.parents[1])}")
    return 1 if stale else 0


if __name__ == "__main__":
    sys.exit(main())
