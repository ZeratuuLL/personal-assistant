"""The command catalog: the maintained definitions of every supported command.

Audience: ``classify``, the execution backend, the listing and the consistency check.

One JSON file per launcher lives in ``packages/run_cli/catalog/``. ``load`` validates every
file against ``SCHEMA`` and then checks what a schema cannot express (unique ids and
launcher spellings, names that refer to declared options). Loading reads only those files;
it starts nothing and never touches the commands themselves.

File format::

    {"launcher": {"kind": "bin", "name": "weather"},
     "entry_point": "packages/weather/cli.py",
     "help": true,
     "diagnostics": [],
     "excluded": [],
     "commands": [
      {"id": "W-1", "words": ["search"], "class": "R", "tags": [], "providers": ["Open-Meteo"],
       "positionals": [{"name": "QUERY", "required": true}],
       "options": [{"name": "--country", "kind": "value"}]}]}

- ``launcher``: ``{"kind": "bin", "name": N}`` is ``bin/N`` and ``./bin/N``;
  ``{"kind": "npm", "script": S}`` is ``npm run S`` and ``npm run S -- ARGS``. An npm
  launcher may list ``aliases``: other scripts that are the same launcher, each with the
  arguments its package script ``supplies``. Supplied arguments count for matching only.
- ``help``: ``LAUNCHER --help`` alone is entry ``HP-1``.
- ``words``: the literal words after the launcher that select the command.
- ``when_option``: selects this entry over another with the same words when that option is present.
- option ``kind`` is ``flag`` or ``value``; ``numeric`` is ``integer`` or ``number``;
  ``enum`` is a closed list of values; ``payload`` marks an option whose value must be ``-``
  with the document sent as the request's payload.
- ``conditional`` (with a ``reason``) marks a requirement the utility's own parser leaves
  optional and enforces later. The classifier treats it as required.
- ``required_one_of``: lists of option names of which at least one must be present.
- ``diagnostics``: ``{"marker": TEXT, "streams": [...]}``, what the launcher prints before
  a diagnostic file path.
- ``excluded``: ``{"words": [...], "id": "EX-n"}``, real subcommands deliberately not supported.
"""
import json
from dataclasses import dataclass
from pathlib import Path

import jsonschema

HELP_ENTRY_ID = "HP-1"
PACKAGE_DIR = Path(__file__).resolve().parent
DEFAULT_DIRECTORY = PACKAGE_DIR / "catalog"
DEFAULT_REPO_ROOT = PACKAGE_DIR.parent.parent

_OPTION_NAME = {"type": "string", "pattern": "^--[A-Za-z0-9][A-Za-z0-9-]*$"}
_WORDS = {"type": "array", "items": {"type": "string", "minLength": 1}}
_CONDITIONAL_NEEDS_REASON = {
    "if": {"properties": {"conditional": {"const": True}}, "required": ["conditional"]},
    "then": {"required": ["reason"]},
}

SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "additionalProperties": False,
    "required": ["launcher", "entry_point", "help", "diagnostics", "excluded", "commands"],
    "properties": {
        "launcher": {"oneOf": [
            {"type": "object", "additionalProperties": False, "required": ["kind", "name"],
             "properties": {"kind": {"const": "bin"},
                            "name": {"type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9_.-]*$"}}},
            {"type": "object", "additionalProperties": False, "required": ["kind", "script"],
             "properties": {"kind": {"const": "npm"},
                            "script": {"$ref": "#/$defs/script"},
                            "aliases": {"type": "array", "items": {
                                "type": "object", "additionalProperties": False,
                                "required": ["script", "supplies"],
                                "properties": {"script": {"$ref": "#/$defs/script"}, "supplies": _WORDS}}}}},
        ]},
        "entry_point": {"type": ["string", "null"], "minLength": 1},
        "help": {"type": "boolean"},
        "diagnostics": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["marker", "streams"],
            "properties": {"marker": {"type": "string", "minLength": 1},
                           "streams": {"type": "array", "minItems": 1, "uniqueItems": True,
                                       "items": {"enum": ["stdout", "stderr"]}}}}},
        "excluded": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["words", "id"],
            "properties": {"words": {**_WORDS, "minItems": 1},
                           "id": {"type": "string", "pattern": "^EX-[0-9]+$"}}}},
        "commands": {"type": "array", "items": {"$ref": "#/$defs/command"}},
    },
    "$defs": {
        "script": {"type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9:_.-]*$"},
        "command": {
            "type": "object", "additionalProperties": False,
            "required": ["id", "words", "class", "tags"],
            "properties": {
                "id": {"type": "string", "pattern": "^[A-Z]+-[0-9]+$"},
                "words": _WORDS,
                "when_option": _OPTION_NAME,
                "class": {"type": "string", "minLength": 1},
                "tags": {"type": "array", "items": {"type": "string"}},
                "providers": {"type": "array", "items": {"type": "string"}},
                "positionals": {"type": "array", "items": {
                    "type": "object", "additionalProperties": False, "required": ["name"],
                    "properties": {"name": {"type": "string", "pattern": "^[A-Z][A-Z0-9_-]*$"},
                                   "required": {"type": "boolean"},
                                   "conditional": {"type": "boolean"},
                                   "reason": {"type": "string", "minLength": 1}},
                    **_CONDITIONAL_NEEDS_REASON}},
                "options": {"type": "array", "items": {
                    "type": "object", "additionalProperties": False, "required": ["name", "kind"],
                    "properties": {"name": _OPTION_NAME,
                                   "kind": {"enum": ["flag", "value"]},
                                   "required": {"type": "boolean"},
                                   "repeatable": {"type": "boolean"},
                                   "conditional": {"type": "boolean"},
                                   "reason": {"type": "string", "minLength": 1},
                                   "numeric": {"enum": ["integer", "number"]},
                                   "enum": {"type": "array", "minItems": 1, "items": {"type": "string"}},
                                   "payload": {"type": "boolean"}},
                    **_CONDITIONAL_NEEDS_REASON}},
                "required_one_of": {"type": "array", "items": {
                    "type": "array", "minItems": 1, "items": _OPTION_NAME}},
            },
        },
    },
}


class CatalogError(ValueError):
    """A catalog file is missing, malformed or inconsistent."""


@dataclass(frozen=True)
class Option:
    name: str
    kind: str  # "flag" or "value"
    required: bool = False
    repeatable: bool = False
    conditional: bool = False
    reason: str | None = None
    numeric: str | None = None  # "integer" or "number"
    enum: tuple[str, ...] | None = None
    payload: bool = False


@dataclass(frozen=True)
class Positional:
    name: str
    required: bool = False
    conditional: bool = False
    reason: str | None = None


@dataclass(frozen=True)
class Command:
    id: str
    words: tuple[str, ...]
    command_class: str  # the "class" field
    tags: tuple[str, ...]
    providers: tuple[str, ...]
    positionals: tuple[Positional, ...]
    options: tuple[Option, ...]
    when_option: str | None
    required_one_of: tuple[tuple[str, ...], ...]

    def option(self, name: str) -> Option | None:
        return next((option for option in self.options if option.name == name), None)


@dataclass(frozen=True)
class Alias:
    script: str
    supplies: tuple[str, ...]


@dataclass(frozen=True)
class Launcher:
    kind: str  # "bin" or "npm"
    name: str  # the bin name, or the npm script
    aliases: tuple[Alias, ...] = ()

    def spellings(self) -> tuple[str, ...]:
        """Every way the launcher is written, primary first."""
        if self.kind == "bin":
            return (f"bin/{self.name}", f"./bin/{self.name}")
        return tuple(f"npm run {script}" for script in (self.name, *(alias.script for alias in self.aliases)))


@dataclass(frozen=True)
class Diagnostic:
    marker: str
    streams: tuple[str, ...]


@dataclass(frozen=True)
class Excluded:
    words: tuple[str, ...]
    id: str


@dataclass(frozen=True)
class CatalogFile:
    path: Path
    launcher: Launcher
    entry_point: str | None
    help: bool
    diagnostics: tuple[Diagnostic, ...]
    excluded: tuple[Excluded, ...]
    commands: tuple[Command, ...]


@dataclass(frozen=True)
class Catalog:
    directory: Path
    repo_root: Path
    files: tuple[CatalogFile, ...]

    def bin_launcher(self, name: str) -> CatalogFile | None:
        """The file whose launcher is ``bin/NAME``."""
        return next((file for file in self.files
                     if file.launcher.kind == "bin" and file.launcher.name == name), None)

    def npm_launcher(self, script: str) -> tuple[CatalogFile, tuple[str, ...]] | None:
        """The file whose launcher or alias is ``npm run SCRIPT``, with the arguments that script supplies."""
        for file in self.files:
            if file.launcher.kind != "npm":
                continue
            if file.launcher.name == script:
                return file, ()
            for alias in file.launcher.aliases:
                if alias.script == script:
                    return file, alias.supplies
        return None

    def commands(self) -> tuple[tuple[CatalogFile, Command], ...]:
        """Every command with its file, in file-name then file order."""
        return tuple((file, command) for file in self.files for command in file.commands)

    def command(self, entry_id: str) -> tuple[CatalogFile, Command] | None:
        return next((pair for pair in self.commands() if pair[1].id == entry_id), None)


def load(directory=None, repo_root=None) -> Catalog:
    """Load and validate every ``*.json`` file in ``directory``.

    ``directory`` defaults to this package's ``catalog`` folder. ``repo_root`` defaults to
    the repository that contains this package; it is recorded for the modules that start
    launchers and is not read here. Raises ``CatalogError`` naming the file at fault.
    """
    directory = Path(directory) if directory is not None else DEFAULT_DIRECTORY
    repo_root = Path(repo_root) if repo_root is not None else DEFAULT_REPO_ROOT
    if not directory.is_dir():
        raise CatalogError(f"catalog directory not found: {directory}")
    validator = jsonschema.Draft202012Validator(SCHEMA)
    files = tuple(_load_file(path, validator) for path in sorted(directory.glob("*.json")))
    _check_across_files(files)
    return Catalog(directory=directory, repo_root=repo_root, files=files)


def _load_file(path: Path, validator) -> CatalogFile:
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise CatalogError(f"{path.name}: cannot be read as JSON: {exc}") from exc
    error = jsonschema.exceptions.best_match(validator.iter_errors(document))
    if error is not None:
        where = "/".join(str(part) for part in error.absolute_path) or "(top level)"
        raise CatalogError(f"{path.name}: {where}: {error.message}")
    raw_launcher = document["launcher"]
    if raw_launcher["kind"] == "bin":
        launcher = Launcher(kind="bin", name=raw_launcher["name"])
    else:
        launcher = Launcher(kind="npm", name=raw_launcher["script"], aliases=tuple(
            Alias(alias["script"], tuple(alias["supplies"])) for alias in raw_launcher.get("aliases", ())))
    file = CatalogFile(
        path=path,
        launcher=launcher,
        entry_point=document["entry_point"],
        help=document["help"],
        diagnostics=tuple(Diagnostic(item["marker"], tuple(item["streams"])) for item in document["diagnostics"]),
        excluded=tuple(Excluded(tuple(item["words"]), item["id"]) for item in document["excluded"]),
        commands=tuple(_command(raw) for raw in document["commands"]),
    )
    _check_file(file)
    return file


def _command(raw: dict) -> Command:
    return Command(
        id=raw["id"],
        words=tuple(raw["words"]),
        command_class=raw["class"],
        tags=tuple(raw["tags"]),
        providers=tuple(raw.get("providers", ())),
        positionals=tuple(Positional(name=item["name"], required=item.get("required", False),
                                     conditional=item.get("conditional", False), reason=item.get("reason"))
                          for item in raw.get("positionals", ())),
        options=tuple(Option(name=item["name"], kind=item["kind"], required=item.get("required", False),
                             repeatable=item.get("repeatable", False),
                             conditional=item.get("conditional", False), reason=item.get("reason"),
                             numeric=item.get("numeric"),
                             enum=tuple(item["enum"]) if "enum" in item else None,
                             payload=item.get("payload", False))
                      for item in raw.get("options", ())),
        when_option=raw.get("when_option"),
        required_one_of=tuple(tuple(group) for group in raw.get("required_one_of", ())),
    )


def _check_file(file: CatalogFile) -> None:
    def fail(message: str):
        raise CatalogError(f"{file.path.name}: {message}")

    selectors = set()
    for command in file.commands:
        names = [option.name for option in command.options]
        if len(set(names)) != len(names):
            fail(f"{command.id}: an option is declared twice")
        positional_names = [positional.name for positional in command.positionals]
        if len(set(positional_names)) != len(positional_names):
            fail(f"{command.id}: a positional is declared twice")
        seen_optional = False
        for positional in command.positionals:
            if positional.required and seen_optional:
                fail(f"{command.id}: required positional {positional.name} follows an optional one")
            seen_optional = seen_optional or not positional.required
        for option in command.options:
            if option.kind == "flag" and (option.numeric or option.enum is not None or option.payload):
                fail(f"{command.id}: flag {option.name} cannot have numeric, enum or payload")
        if command.when_option is not None and command.when_option not in names:
            fail(f"{command.id}: when_option {command.when_option} is not a declared option")
        for group in command.required_one_of:
            for name in group:
                if name not in names:
                    fail(f"{command.id}: required_one_of names undeclared option {name}")
        selector = (command.words, command.when_option)
        if selector in selectors:
            fail(f"{command.id}: another command has the same words and when_option")
        selectors.add(selector)
        if any(excluded.words == command.words for excluded in file.excluded):
            fail(f"{command.id}: its words are also listed as excluded")


def _check_across_files(files: tuple[CatalogFile, ...]) -> None:
    ids: dict[str, str] = {}
    spellings: dict[str, str] = {}
    for file in files:
        for command in file.commands:
            if command.id == HELP_ENTRY_ID:
                raise CatalogError(f"{file.path.name}: {HELP_ENTRY_ID} is declared by \"help\", not as a command")
            if command.id in ids:
                raise CatalogError(f"{file.path.name}: id {command.id} is also in {ids[command.id]}")
            ids[command.id] = file.path.name
        for spelling in file.launcher.spellings():
            if spelling in spellings:
                raise CatalogError(f"{file.path.name}: launcher {spelling} is also in {spellings[spelling]}")
            spellings[spelling] = file.path.name
