"""Consistency check: the command catalog against the frozen inventory and the real parsers.

Audience: ``bin/run_cli --check`` (which only calls ``main``), maintainers adding a command,
and the acceptance audits. Run directly with ``python -m packages.run_cli.check``.

What is compared (plan contract 2.8):

- **Inventory.** Every catalog file loads; its IDs, classes, tags and providers equal the
  frozen inventory (``acceptance/data/inventory.json``).
- **Subcommand parsers** (weather, place-info, route-plan, google, notion), read in-process
  from each launcher's own argparse parser: per command, option names, flag or value,
  enumerations, numeric types, required exclusive groups and required parameters. Entries
  sharing words (route-plan ``plan``) are compared as their union, with the ``when_option``
  option optional. A positional with choices on a leaf parser (route-plan ``auth
  status|enroll``) counts as subcommands.
- **Flat parsers** (slack, device-state): the action choices equal the catalog commands plus
  exclusions; catalog options are among the parser's and every parser option is used; flag
  or value, enumerations and numeric types are equal; every catalog requirement is marked
  ``conditional``.
- **TypeScript tables** (flight, browser, hotel, hotel-connector), printed by
  ``tools/describe-ts.ts``: commands and option names per command, flag or value where the
  table says; requirements as for flat parsers. Hotel's inline commands have no exported
  per-command table and are listed as "not compared".
- **Coverage.** Every real subcommand is a catalog command or an ``excluded`` entry.

Output: one plain-text line per item, then a result line. Exit 0 when nothing diverges, 1
when anything diverges, 2 when the check could not run (a parser cannot be imported, or the
Node toolchain cannot print the TypeScript tables). ``conditional`` items and unreadable
launchers are listed but never counted as divergences. The check starts no launcher.
"""
import argparse
import importlib
import json
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

from . import catalog as catalog_module

PACKAGE_DIR = Path(__file__).resolve().parent
INVENTORY_FILE = PACKAGE_DIR / "acceptance" / "data" / "inventory.json"
DESCRIBE_TS = Path("packages") / "run_cli" / "tools" / "describe-ts.ts"

# Launchers read in-process: bin name -> (module, parser factory).
SUBCOMMAND_PARSERS = {
    "weather": ("packages.weather.cli", "build_parser"),
    "place-info": ("packages.place_info.cli", "parser"),
    "route-plan": ("packages.route_planning.cli", "parser"),
    "google": ("packages.google_workspace.cli", "parser"),
    "notion": ("packages.notion.cli", "parser"),
}
FLAT_PARSERS = {
    "slack": ("packages.slack.client", "build_parser"),
    "device-state": ("packages.device_state.cli", "build_parser"),
}
# npm scripts read from the TypeScript tables.
TS_LAUNCHERS = ("flight", "browser", "hotel", "hotel-connector")
# npm scripts with no readable option table.
UNREADABLE = {
    "setup": "scripts/setup.mjs has no exported option table",
    "build:browser-extension": "packages/browser-extension/build.mjs has no exported option table",
}


class CannotRun(Exception):
    """The check could not read something it must compare."""


@dataclass
class ReadOption:
    kind: str
    required: bool = False
    enum: tuple | None = None
    numeric: str | None = None


@dataclass
class ReadCommand:
    """One command as a parser or table declares it."""
    options: dict = field(default_factory=dict)  # name -> ReadOption
    positionals: list = field(default_factory=list)  # [(NAME, required)]
    required_groups: set = field(default_factory=set)  # {frozenset(option names)}


@dataclass
class Expected:
    """One command as the catalog declares it; entries sharing words are merged.

    In a merge an option is required when any entry requires it, except the entry's own
    ``when_option``: one parser serves all the entries, so it must require the same.
    """
    label: str
    options: dict  # name -> (catalog Option, effective required)
    positionals: list  # [(NAME, effective required, catalog Positional)]
    required_one_of: set
    commands: tuple


class Report:
    def __init__(self):
        self.lines: list[str] = []
        self.divergences = 0

    def diverge(self, launcher: str, scope: str, message: str):
        self.divergences += 1
        self.lines.append(f"DIVERGENCE {launcher} {scope}: {message}")

    def conditional(self, launcher: str, scope: str, reason: str):
        self.lines.append(f"CONDITIONAL {launcher} {scope}: {reason}")

    def not_compared(self, launcher: str, why: str):
        self.lines.append(f"NOT COMPARED {launcher}: {why}")

    def checked(self, launcher: str, what: str):
        self.lines.append(f"CHECKED {launcher}: {what}")


# ---------------------------------------------------------------- catalog side

def _expected(commands) -> Expected:
    commands = tuple(commands)
    options: dict = {}
    for command in commands:
        for option in command.options:
            effective = option.required and not option.conditional and option.name != command.when_option
            if option.name in options:
                options[option.name] = (options[option.name][0], options[option.name][1] or effective)
            else:
                options[option.name] = (option, effective)
    first = next((command for command in commands if command.positionals), commands[0])
    positionals = [(p.name, p.required and not p.conditional, p) for p in first.positionals]
    groups = {frozenset(group) for command in commands for group in command.required_one_of}
    label = "/".join(command.id for command in commands) + " (" + (" ".join(commands[0].words) or "no words") + ")"
    return Expected(label, options, positionals, groups, commands)


def _by_words(file) -> dict:
    grouped: dict = {}
    for command in file.commands:
        grouped.setdefault(command.words, []).append(command)
    return {words: _expected(commands) for words, commands in grouped.items()}


def _launcher_label(file) -> str:
    return file.launcher.spellings()[0]


# ---------------------------------------------------------------- argparse side

def _option_name(action) -> str:
    return next((name for name in action.option_strings if name.startswith("--")), action.option_strings[0])


def _numeric(action):
    return {int: "integer", float: "number"}.get(action.type)


def _read_option(action) -> ReadOption:
    return ReadOption(kind="flag" if action.nargs == 0 else "value", required=bool(action.required),
                      enum=tuple(str(choice) for choice in action.choices) if action.choices else None,
                      numeric=_numeric(action))


def _skip(action) -> bool:
    return isinstance(action, (argparse._HelpAction, argparse._VersionAction))


def _optionals(parser) -> dict:
    return {_option_name(action): _read_option(action) for action in parser._actions
            if action.option_strings and not _skip(action)}


def _positionals(parser) -> list:
    return [action for action in parser._actions
            if not action.option_strings and not isinstance(action, argparse._SubParsersAction)]


def _positional(action) -> tuple:
    return (action.dest.upper(), action.nargs not in ("?", "*"))


def _groups(parser) -> set:
    return {frozenset(_option_name(action) for action in group._group_actions)
            for group in parser._mutually_exclusive_groups if group.required}


def read_subcommands(parser) -> dict:
    """``{words: ReadCommand}`` for every leaf of an argparse subcommand tree."""
    found: dict = {}

    def walk(current, path, inherited):
        options = {**inherited, **_optionals(current)}
        sub = next((a for a in current._actions if isinstance(a, argparse._SubParsersAction)), None)
        if sub is not None:
            seen = set()
            for name, child in sub.choices.items():
                if id(child) not in seen:
                    seen.add(id(child))
                    walk(child, path + (name,), options)
            return
        positionals = _positionals(current)
        selector = next((a for a in positionals if a.choices), None)
        rest = [_positional(a) for a in positionals if a is not selector]
        groups = _groups(current)
        if selector is None:
            found[path] = ReadCommand(options, rest, groups)
        else:
            for choice in selector.choices:
                found[path + (str(choice),)] = ReadCommand(dict(options), list(rest), set(groups))

    walk(parser, (), {})
    return found


def read_flat(parser) -> tuple:
    """``(actions, shared ReadCommand)`` for a parser with one action positional."""
    positionals = _positionals(parser)
    selector = next(a for a in positionals if a.choices)
    shared = ReadCommand(_optionals(parser), [_positional(a) for a in positionals if a is not selector],
                         _groups(parser))
    return [str(choice) for choice in selector.choices], shared


def _load_parser(module_name: str, factory: str):
    try:
        return getattr(importlib.import_module(module_name), factory)()
    except Exception as exc:  # any failure to build the parser means the check cannot run
        raise CannotRun(f"cannot read the parser {module_name}.{factory}: {type(exc).__name__}: {exc}") from exc


# ---------------------------------------------------------------- TypeScript side

def read_ts_tables(repo_root: Path, node: str = "node") -> dict:
    """The raw tables ``tools/describe-ts.ts`` prints, read with Node and tsx."""
    try:
        done = subprocess.run([node, "--import", "tsx", str(DESCRIBE_TS)], cwd=repo_root,
                              capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CannotRun(f"the Node toolchain could not print the TypeScript tables: {exc}") from exc
    if done.returncode != 0:
        last = (done.stderr.strip().splitlines() or ["no error output"])[-1]
        raise CannotRun(f"the Node toolchain could not print the TypeScript tables (exit {done.returncode}): {last}")
    try:
        return json.loads(done.stdout)
    except ValueError as exc:
        raise CannotRun(f"the TypeScript tables are not JSON: {exc}") from exc


def normalize_ts(script: str, raw: dict) -> tuple:
    """``(commands, shared option table or None)`` for one TypeScript launcher.

    ``commands`` maps words to ReadCommand. For hotel only the layer commands are readable;
    the shared table is ``cliOptions`` (everything but ``help``).
    """
    if script == "flight":
        groups, flags = raw["commandGroups"], set(raw["flagOptions"])
        commands = {}
        for key, names in raw["commandOptions"].items():
            head, _, tail = key.partition("-")
            words = (head, tail) if head in groups and tail else (key,)
            commands[words] = ReadCommand({"--" + n: ReadOption("flag" if n in flags else "value") for n in names})
        return commands, None
    if script == "browser":
        options = {name: ReadOption("value") for name in raw["options"]}
        return {(name,): ReadCommand(dict(options)) for name in raw["commands"]}, None
    if script == "hotel-connector":
        values = set(raw["valueFlags"])
        return {(mode,): ReadCommand({n: ReadOption("value" if n in values else "flag") for n in names})
                for mode, names in raw["allowed"].items()}, None
    if script == "hotel":
        table = {"--" + name: ReadOption("flag" if spec.get("type") == "boolean" else "value")
                 for name, spec in raw["cliOptions"].items() if name != "help"}
        commands = {}
        for command, names in raw["commandFlags"].items():
            commands[(command,)] = ReadCommand({"--" + n: table.get("--" + n, ReadOption("value"))
                                                for n in [*raw["commonFlags"], *names]})
        return commands, table
    raise CannotRun(f"no TypeScript table reader for npm run {script}")


# ---------------------------------------------------------------- comparisons

def _compare_option(report, launcher, scope, name, option, read: ReadOption, *, values=True):
    if option.kind != read.kind:
        report.diverge(launcher, scope, f"{name} is a {option.kind} in the catalog but a {read.kind} in the parser")
    if not values:
        return
    if set(option.enum or ()) != set(read.enum or ()):
        report.diverge(launcher, scope, f"{name} enumeration differs: catalog {list(option.enum or [])}, "
                                        f"parser {list(read.enum or [])}")
    if option.numeric != read.numeric:
        report.diverge(launcher, scope, f"{name} numeric type differs: catalog {option.numeric}, parser {read.numeric}")


def compare_full(report, launcher, expected: Expected, read: ReadCommand):
    """A subcommand parser's command against the catalog, in every compared respect."""
    scope = expected.label
    for name in sorted(set(read.options) - set(expected.options)):
        report.diverge(launcher, scope, f"option {name} is in the parser but not the catalog")
    for name in sorted(set(expected.options) - set(read.options)):
        report.diverge(launcher, scope, f"option {name} is in the catalog but not the parser")
    for name in sorted(set(expected.options) & set(read.options)):
        option, required = expected.options[name]
        _compare_option(report, launcher, scope, name, option, read.options[name])
        if required != read.options[name].required:
            report.diverge(launcher, scope, f"{name} is {'required' if required else 'optional'} in the catalog "
                                            f"but {'required' if read.options[name].required else 'optional'} in the parser")
    catalog_positionals = [(name, required) for name, required, _ in expected.positionals]
    if catalog_positionals != read.positionals:
        report.diverge(launcher, scope, f"positionals differ: catalog {catalog_positionals}, parser {read.positionals}")
    if expected.required_one_of != read.required_groups:
        report.diverge(launcher, scope, f"required exclusive groups differ: catalog "
                                        f"{sorted(sorted(g) for g in expected.required_one_of)}, "
                                        f"parser {sorted(sorted(g) for g in read.required_groups)}")


def _requirements_unreadable(report, launcher, expected: Expected, source: str):
    """Where requirements cannot be read, each catalog requirement must be ``conditional``."""
    for name, required, positional in expected.positionals:
        if required:
            report.diverge(launcher, expected.label, f"positional {name} is required but {source} cannot express "
                                                     "per-command requirements; mark it conditional with a reason")
    for name, (option, required) in sorted(expected.options.items()):
        if required:
            report.diverge(launcher, expected.label, f"{name} is required but {source} cannot express per-command "
                                                     "requirements; mark it conditional with a reason")
    for group in sorted(sorted(g) for g in expected.required_one_of):
        report.conditional(launcher, f"{expected.label} required_one_of {'/'.join(group)}",
                           f"{source} cannot express it; the utility enforces at least one, so it is not compared")


def _coverage(report, launcher, real: set, file):
    known = {command.words for command in file.commands} | {item.words for item in file.excluded}
    for words in sorted(real - known):
        report.diverge(launcher, " ".join(words), "real subcommand is neither a catalog command nor excluded")
    for words in sorted({command.words for command in file.commands} - real):
        report.diverge(launcher, " ".join(words) or "(no words)", "catalog command is not a real subcommand")
    for words in sorted({item.words for item in file.excluded} - real):
        report.diverge(launcher, " ".join(words), "excluded entry is not a real subcommand")


def check_subcommand_parser(report, file, parser):
    launcher = _launcher_label(file)
    read = read_subcommands(parser)
    expected = _by_words(file)
    _coverage(report, launcher, set(read), file)
    for words, item in expected.items():
        if words in read:
            compare_full(report, launcher, item, read[words])
    report.checked(launcher, f"{len(expected)} command(s) against its argparse parser")


def check_flat_parser(report, file, parser):
    launcher = _launcher_label(file)
    actions, shared = read_flat(parser)
    expected = _by_words(file)
    for words in expected:
        if len(words) != 1:
            report.diverge(launcher, " ".join(words), "a flat parser selects a command by one word")
    _coverage(report, launcher, {(action,) for action in actions}, file)
    used_options, used_positionals = set(), set()
    shared_positionals = dict(shared.positionals)
    for item in expected.values():
        for name, (option, _) in sorted(item.options.items()):
            if name not in shared.options:
                report.diverge(launcher, item.label, f"option {name} is in the catalog but not the parser")
                continue
            used_options.add(name)
            _compare_option(report, launcher, item.label, name, option, shared.options[name])
        for name, _, _ in item.positionals:
            if name not in shared_positionals:
                report.diverge(launcher, item.label, f"positional {name} is in the catalog but not the parser")
            used_positionals.add(name)
        _requirements_unreadable(report, launcher, item, "the flat parser")
    for name in sorted(set(shared.options) - used_options):
        report.diverge(launcher, "(shared)", f"parser option {name} is used by no catalog command")
    for name in sorted(set(shared_positionals) - used_positionals):
        report.diverge(launcher, "(shared)", f"parser positional {name} is used by no catalog command")
    report.checked(launcher, f"{len(expected)} command(s) against its flat argparse parser")


def check_ts(report, file, raw: dict):
    launcher = _launcher_label(file)
    script = file.launcher.name
    commands, table = normalize_ts(script, raw)
    expected = _by_words(file)
    source = "the option table"
    if table is None:
        _coverage(report, launcher, set(commands), file)
    else:
        for words in sorted(set(commands) - {c.words for c in file.commands}):
            report.diverge(launcher, " ".join(words), "real subcommand is neither a catalog command nor excluded")
        report.not_compared(launcher, "coverage of subcommands handled inline in cli.ts (no exported command table)")
    used = set()
    for words, item in expected.items():
        for name, _, _ in item.positionals:
            report.diverge(launcher, item.label, f"positional {name} is in the catalog but the table has no positionals")
        _requirements_unreadable(report, launcher, item, source)
        used.update(item.options)
        read = commands.get(words)
        if read is None:
            if table is None:
                continue  # reported by coverage
            report.not_compared(launcher, f"{item.label} per-command option set (inline in cli.ts); "
                                          "only its option names and kinds were checked against cliOptions")
            for name, (option, _) in sorted(item.options.items()):
                if name not in table:
                    report.diverge(launcher, item.label, f"option {name} is in the catalog but not cliOptions")
                else:
                    _compare_option(report, launcher, item.label, name, option, table[name], values=False)
            continue
        for name in sorted(set(read.options) - set(item.options)):
            report.diverge(launcher, item.label, f"option {name} is in the table but not the catalog")
        for name in sorted(set(item.options) - set(read.options)):
            report.diverge(launcher, item.label, f"option {name} is in the catalog but not the table")
        for name in sorted(set(item.options) & set(read.options)):
            _compare_option(report, launcher, item.label, name, item.options[name][0], read.options[name], values=False)
    if table is not None:
        for name in sorted(set(table) - used):
            report.diverge(launcher, "(cliOptions)", f"table option {name} is used by no catalog command")
    report.checked(launcher, f"{len(expected)} command(s) against its TypeScript tables")


def check_inventory(report, loaded, inventory: dict):
    entries = {entry["id"]: entry for entry in inventory["entries"] if entry.get("launcher")}
    catalog_ids = {}
    for file, command in loaded.commands():
        catalog_ids[command.id] = (file, command)
    for entry_id in sorted(set(entries) - set(catalog_ids)):
        report.diverge("inventory", entry_id, "inventory entry has no catalog command")
    for entry_id in sorted(set(catalog_ids) - set(entries)):
        report.diverge("inventory", entry_id, "catalog command is not in the frozen inventory")
    for entry_id in sorted(set(entries) & set(catalog_ids)):
        entry, (_, command) = entries[entry_id], catalog_ids[entry_id]
        for key, have in (("class", command.command_class), ("tags", list(command.tags)),
                          ("providers", list(command.providers))):
            if have != entry[key]:
                report.diverge("inventory", entry_id, f"{key} is {have!r} in the catalog but {entry[key]!r} in the inventory")
    report.checked("inventory", f"{len(catalog_ids)} catalog command(s) against the frozen inventory")


def _list_conditionals(report, loaded):
    for file in loaded.files:
        launcher = _launcher_label(file)
        for command in file.commands:
            for item in (*command.positionals, *command.options):
                if item.conditional:
                    report.conditional(launcher, f"{command.id} {item.name}", item.reason or "")


# ---------------------------------------------------------------- entry points

def run_check(catalog_dir=None, repo_root=None, *, inventory_file=INVENTORY_FILE, node="node",
              ts_tables=None, parsers=None) -> tuple:
    """Run the check and return ``(exit status, report lines)``.

    ``ts_tables`` replaces the Node-printed tables and ``parsers`` (``{bin name: factory}``)
    replaces the in-process parser factories; both exist for tests.
    """
    report = Report()
    repo_root = Path(repo_root) if repo_root is not None else catalog_module.DEFAULT_REPO_ROOT
    try:
        loaded = catalog_module.load(catalog_dir, repo_root)
    except catalog_module.CatalogError as exc:
        report.diverge("catalog", "load", str(exc))
        return 1, report.lines + [f"FAILED: {report.divergences} divergence(s)"]
    try:
        check_inventory(report, loaded, json.loads(Path(inventory_file).read_text(encoding="utf-8")))
        _list_conditionals(report, loaded)
        parsers = parsers or {}
        known_bin = set(SUBCOMMAND_PARSERS) | set(FLAT_PARSERS)
        for name in sorted(known_bin - {f.launcher.name for f in loaded.files if f.launcher.kind == "bin"}):
            report.diverge(f"bin/{name}", "(launcher)", "the launcher has a parser but no catalog file")
        for script in sorted((set(TS_LAUNCHERS) | set(UNREADABLE))
                             - {f.launcher.name for f in loaded.files if f.launcher.kind == "npm"}):
            report.diverge(f"npm run {script}", "(launcher)", "the launcher has no catalog file")
        tables = None
        for file in loaded.files:
            name, launcher = file.launcher.name, _launcher_label(file)
            if file.launcher.kind == "bin" and name in known_bin:
                flat = name in FLAT_PARSERS
                factory = parsers.get(name)
                parser = factory() if factory else _load_parser(*(FLAT_PARSERS if flat else SUBCOMMAND_PARSERS)[name])
                (check_flat_parser if flat else check_subcommand_parser)(report, file, parser)
            elif file.launcher.kind == "npm" and name in UNREADABLE:
                report.not_compared(" / ".join(file.launcher.spellings()), UNREADABLE[name])
            elif file.launcher.kind == "npm" and name in TS_LAUNCHERS:
                if tables is None:
                    tables = ts_tables if ts_tables is not None else read_ts_tables(repo_root, node)
                if name not in tables:
                    raise CannotRun(f"the TypeScript tables have no entry for npm run {name}")
                check_ts(report, file, tables[name])
            else:
                report.diverge(launcher, "(launcher)", "the check has no reader for this launcher; add one to check.py")
    except CannotRun as exc:
        return 2, report.lines + [f"ERROR: could not run: {exc}"]
    if report.divergences:
        return 1, report.lines + [f"FAILED: {report.divergences} divergence(s)"]
    return 0, report.lines + ["OK: no divergence"]


def main(argv: list[str] | None = None) -> int:
    """Print the report and return its exit status (0, 1 or 2)."""
    argv = sys.argv[1:] if argv is None else argv
    if argv:
        print("ERROR: could not run: the check takes no arguments")
        return 2
    status, lines = run_check()
    sys.stdout.write("".join(line + "\n" for line in lines))
    sys.stdout.flush()
    return status


if __name__ == "__main__":
    sys.exit(main())
