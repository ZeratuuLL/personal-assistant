"""Classification: unsupported command, invalid parameter, or a valid invocation.

Audience: the execution backend and the tests of the standard's rejection rules.

``classify`` compares already-split words with the catalog and nothing else. It starts no
process, uses no network and reads no credentials or device state, so a rejection proves
that no part of the request ran.

A request may be written as the skills write it, as the complete line that starts with
``bin/run_cli`` or ``./bin/run_cli``. Exactly one such leading word is dropped before
anything else is decided; a second one, or nothing after it, is an unsupported command.

Order of decisions:

1. The leading words must name a launcher and then a command (the longest ``words`` match
   wins). No match, an ``excluded`` match, or an npm launcher given arguments without
   ``--`` is an unsupported command. This comes before every parameter fault.
2. The remaining words are walked: a declared value option takes the next word as its
   value whatever that word looks like; ``--name=value`` is that option when ``--name`` is
   a declared value option; a declared flag takes nothing; any other word starting with
   ``--`` is an unknown parameter; everything else is a positional.
3. One fault is reported, in this order: unknown parameter; missing required parameter
   (required options and positionals, ``required_one_of``, then the payload rules); surplus
   positional; non-numeric value; value outside an enumeration. Values are never echoed.
4. Otherwise the request is valid and its words are delivered unchanged and in order.

Two cases the standard leaves open are passed through to the utility: a value option at
the end of the line with no value (unless it is a payload option), and a payload sent
with a command line that has no payload option (the payload is dropped).
"""
import re
from dataclasses import dataclass

from . import form, results
from .catalog import HELP_ENTRY_ID, Catalog, CatalogFile, Command

_NAMEABLE_OPTION = re.compile(r"--[A-Za-z0-9-]{1,40}")
_OWN_PREFIX = ("bin/run_cli", "./bin/run_cli")


@dataclass(frozen=True)
class InvokedLauncher:
    """The launcher as the request wrote it."""
    kind: str  # "bin" or "npm"
    name: str  # the bin name, or the npm script that was written (an alias stays an alias)


@dataclass(frozen=True)
class Invocation:
    """A valid request, ready to be started exactly once."""
    entry_id: str
    launcher: InvokedLauncher
    words: tuple[str, ...]  # the arguments to deliver after the launcher, as written
    payload: dict | None  # the document for the command's payload option, when it has one
    file: CatalogFile
    command: Command | None  # None for the help entry


def classify_text(text, payload, catalog: Catalog):
    """Split ``text`` by the command-line form, then ``classify``. A form error is REJ-U."""
    try:
        words = form.split(text)
    except form.FormError:
        return results.unsupported_command()
    return classify(words, payload, catalog)


def classify(words, payload, catalog: Catalog):
    """Return a rejection result (a ``dict``) or an ``Invocation``."""
    located = _launcher(words, catalog)
    if located is None:
        return results.unsupported_command()
    file, launcher, supplied, written = located
    effective = supplied + written
    if file.help and effective == ("--help",):
        return Invocation(HELP_ENTRY_ID, launcher, written, None, file, None)
    command, walk = _command(file, effective)
    if command is None:
        return results.unsupported_command()
    fault = _fault(command, walk, payload)
    if fault is not None:
        return fault
    carries_payload = any(option.payload and option.name in walk.values for option in command.options)
    return Invocation(command.id, launcher, written, payload if carries_payload else None, file, command)


def _launcher(words, catalog: Catalog):
    """Match the launcher; return the file, the launcher as written, supplied and written arguments."""
    if not isinstance(words, (list, tuple)) or not words or not all(isinstance(word, str) for word in words):
        return None
    words = tuple(words)
    if words[0] in _OWN_PREFIX:
        words = words[1:]  # one only: a second prefix names no launcher and is refused below
        if not words:
            return None
    first = words[0]
    for prefix in ("bin/", "./bin/"):
        if first.startswith(prefix):
            name = first[len(prefix):]
            file = catalog.bin_launcher(name)
            return None if file is None else (file, InvokedLauncher("bin", name), (), words[1:])
    if len(words) >= 3 and words[0] == "npm" and words[1] == "run":
        found = catalog.npm_launcher(words[2])
        if found is None:
            return None
        file, supplied = found
        if len(words) == 3:
            return file, InvokedLauncher("npm", words[2]), supplied, ()
        if words[3] != "--":
            return None
        return file, InvokedLauncher("npm", words[2]), supplied, words[4:]
    return None


@dataclass
class _Walk:
    values: dict  # option name -> its values in order; a value is None when the line ended
    flags: set
    positionals: list
    unknown: list


def _walk(command: Command, words) -> _Walk:
    kinds = {option.name: option.kind for option in command.options}
    walk = _Walk({}, set(), [], [])
    index = 0
    while index < len(words):
        word = words[index]
        index += 1
        name = word.split("=", 1)[0]
        if kinds.get(word) == "value":
            walk.values.setdefault(word, []).append(words[index] if index < len(words) else None)
            index += 1
        elif "=" in word and kinds.get(name) == "value":
            walk.values.setdefault(name, []).append(word.split("=", 1)[1])
        elif kinds.get(word) == "flag":
            walk.flags.add(word)
        elif word.startswith("--"):
            walk.unknown.append(name)
        else:
            walk.positionals.append(word)
    return walk


def _command(file: CatalogFile, effective):
    """Select the command for the words after the launcher; return it with its walk."""
    def matches(words):
        return effective[:len(words)] == words

    matched = [command for command in file.commands if matches(command.words)]
    if not matched:
        return None, None
    longest = max(len(command.words) for command in matched)
    if any(matches(excluded.words) and len(excluded.words) >= longest for excluded in file.excluded):
        return None, None
    candidates = [command for command in matched if len(command.words) == longest]
    rest = effective[longest:]
    plain = None
    for command in candidates:
        if command.when_option is None:
            plain = command
            continue
        walk = _walk(command, rest)
        if command.when_option in walk.values or command.when_option in walk.flags:
            return command, walk
    if plain is None:
        return None, None
    return plain, _walk(plain, rest)


def _fault(command: Command, walk: _Walk, payload):
    if walk.unknown:
        name = walk.unknown[0]
        return results.invalid_parameter(name if _NAMEABLE_OPTION.fullmatch(name) else None)

    present = set(walk.values) | walk.flags
    for option in command.options:
        if option.required and option.name not in present:
            return results.invalid_parameter(option.name)
    for position, positional in enumerate(command.positionals):
        if positional.required and position >= len(walk.positionals):
            return results.invalid_parameter(positional.name)
    for group in command.required_one_of:
        if not present.intersection(group):
            return results.invalid_parameter(group[0])
    for option in command.options:
        if option.payload and option.name in walk.values:
            if walk.values[option.name] != ["-"] or not isinstance(payload, dict):
                return results.invalid_parameter(option.name)

    if len(walk.positionals) > len(command.positionals):
        return results.invalid_parameter(command.positionals[-1].name if command.positionals else None)

    for option in command.options:
        if option.numeric and not all(_is_numeric(value, option.numeric)
                                      for value in walk.values.get(option.name, ()) if value is not None):
            return results.invalid_parameter(option.name)
    for option in command.options:
        if option.enum is not None and not all(value in option.enum
                                               for value in walk.values.get(option.name, ()) if value is not None):
            return results.invalid_parameter(option.name)
    return None


def _is_numeric(value: str, numeric: str) -> bool:
    """Whether Python's own ``int`` or ``float`` reads the value, as the utilities' parsers do."""
    try:
        int(value) if numeric == "integer" else float(value)
    except ValueError:
        return False
    return True
