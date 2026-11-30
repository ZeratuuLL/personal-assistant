"""The tool description and the supported-command listing.

Audience: the executable (``--describe``, ``--list``), the future decoder and the acceptance
tooling.

- ``description()`` is what a model host shows for the tool: the name ``run_cli``, a
  model-facing description, the input schema of the four request shapes the backend
  accepts, and the wait limit.
- ``listing(catalog)`` is every supported command, one entry per catalog ID, with every
  launcher spelling, its entry point, class, tags, providers and parameters, plus the
  launchers whose ``--help`` alone is supported (entry ``HP-1``). Excluded commands are
  never listed.
"""
from . import WAIT_LIMIT_SECONDS
from . import catalog as catalog_module

TOOL_NAME = "run_cli"

_NON_EMPTY_TEXT = {"type": "string", "minLength": 1}

INPUT_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "oneOf": [
        {"title": "Run a command",
         "type": "object", "additionalProperties": False, "required": ["command"],
         "properties": {
             "command": {**_NON_EMPTY_TEXT,
                         "description": "One command line, written exactly as the skill instructions write it."},
             "payload": {"type": "object",
                         "description": "The JSON document for a command that takes "
                                        "--arguments-file - or --request-file -."}}},
        {"title": "Job status",
         "type": "object", "additionalProperties": False, "required": ["job"],
         "properties": {"job": {**_NON_EMPTY_TEXT, "description": "The job id of a running command."}}},
        {"title": "Cancel a job",
         "type": "object", "additionalProperties": False, "required": ["job", "cancel"],
         "properties": {"job": {**_NON_EMPTY_TEXT, "description": "The job id of a running command."},
                        "cancel": {"const": True}}},
        {"title": "Read a diagnostic",
         "type": "object", "additionalProperties": False, "required": ["diagnostic"],
         "properties": {"diagnostic": {**_NON_EMPTY_TEXT,
                                       "description": "A diagnostic file path a command printed."}}},
    ],
}


def _description_text(wait_limit: int) -> str:
    return (
        "Run one of this repository's documented commands and return its result as JSON. "
        'Send {"command": "<command line>"} with the command line written exactly as the skill '
        "instructions write it. When the command uses --arguments-file - or --request-file -, "
        'send the JSON document as "payload" instead of writing a file. The command line is not '
        "a shell: pipes, redirection, variables and chained commands are not supported. "
        f"A command still running after {wait_limit} seconds returns status \"running\" with a job id; "
        'send {"job": ID} to check it or {"job": ID, "cancel": true} to stop it. When a command '
        'prints a diagnostic file path, send {"diagnostic": PATH} to read that file. '
        "A rejected result means nothing was run."
    )


def description(wait_limit: int = WAIT_LIMIT_SECONDS) -> dict:
    """The tool description: name, description, input schema and wait limit."""
    return {
        "name": TOOL_NAME,
        "description": _description_text(wait_limit),
        "input_schema": INPUT_SCHEMA,
        "wait_limit_seconds": wait_limit,
    }


def command_spellings(launcher: catalog_module.Launcher, words) -> list[str]:
    """Every way to write the launcher followed by ``words``, primary spelling first.

    An npm alias that supplies arguments is listed only when ``words`` begin with them; the
    supplied arguments are then left out of what is written.
    """
    words = list(words)
    if launcher.kind == "bin":
        return [" ".join([spelling, *words]) for spelling in launcher.spellings()]
    spellings = [_npm(launcher.name, words)]
    for alias in launcher.aliases:
        supplied = list(alias.supplies)
        if words[:len(supplied)] == supplied:
            spellings.append(_npm(alias.script, words[len(supplied):]))
    return spellings


def _npm(script: str, words: list[str]) -> str:
    return " ".join(["npm", "run", script, *(["--", *words] if words else [])])


def _parameters(command: catalog_module.Command) -> list[dict]:
    parameters = [
        {"name": positional.name, "kind": "positional", "required": positional.required,
         "repeatable": False, "numeric": None, "enum": None, "payload": False,
         "conditional": positional.conditional}
        for positional in command.positionals
    ]
    parameters += [
        {"name": option.name, "kind": option.kind, "required": option.required,
         "repeatable": option.repeatable, "numeric": option.numeric,
         "enum": list(option.enum) if option.enum is not None else None,
         "payload": option.payload, "conditional": option.conditional}
        for option in command.options
    ]
    return parameters


def listing(catalog: catalog_module.Catalog | None = None, wait_limit: int = WAIT_LIMIT_SECONDS) -> dict:
    """The supported-command listing for ``catalog`` (the repository's own by default)."""
    catalog = catalog if catalog is not None else catalog_module.load()
    commands = []
    for file, command in catalog.commands():
        entry = {
            "id": command.id,
            "command": command_spellings(file.launcher, command.words),
            "entry_point": file.entry_point,
            "class": command.command_class,
            "tags": list(command.tags),
            "providers": list(command.providers),
            "parameters": _parameters(command),
            "required_one_of": [list(group) for group in command.required_one_of],
        }
        if command.when_option is not None:
            entry["when_option"] = command.when_option
        commands.append(entry)
    help_launchers = [spelling for file in catalog.files if file.help
                      for spelling in command_spellings(file.launcher, ["--help"])]
    return {"wait_limit_seconds": wait_limit, "commands": commands, "help_launchers": help_launchers}
