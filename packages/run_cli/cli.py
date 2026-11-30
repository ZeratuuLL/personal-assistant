"""The ``bin/run_cli`` executable for coding hosts that run commands in their own shell.

Audience: Claude Code, Codex and people running ``bin/run_cli`` from a terminal.

Request modes print exactly one result line (``results.dumps``) and exit 0:

    bin/run_cli WORD...                      run the command the words spell
    bin/run_cli --request                    one request object read from standard input
    bin/run_cli --job ID [--cancel]          job status, or cancel
    bin/run_cli --diagnostic PATH            diagnostic read

Administrative modes print no result object:

    bin/run_cli --describe                   the tool description as JSON, exit 0
    bin/run_cli --list                       the supported-command listing as JSON, exit 0
    bin/run_cli --check [ARGS]               the consistency check's report and exit status

``run_cli``'s options are recognized only as the first argument; a command always starts
with its launcher, so the two cannot collide. A request-mode option with the wrong
arguments, or a ``--request`` input that is not JSON, is answered as an unsupported command.

Payload for ``WORD...``: standard input is read only when a word is ``-`` or ends in ``=-``
(the only way to write a payload option's value) and standard input is not a terminal.
This keeps a host's open but silent standard input from blocking a command that takes no
payload. Empty input is no payload; JSON input is the payload; other text is passed on as
a payload that is not a JSON object, so the payload option is rejected by the classifier.
"""
import importlib
import json
import sys

from . import results
from .backend import Backend
from .describe import description, listing

CHECK_MODULE = "packages.run_cli.check"
CHECK_UNAVAILABLE = "The consistency check is unavailable: packages.run_cli.check is not installed."
_ADMIN_USAGE = "usage: bin/run_cli --describe | --list (no further arguments)"


def main(argv=None, stdin=None, stdout=None, stderr=None, backend: Backend | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    stdin = stdin if stdin is not None else sys.stdin
    stdout = stdout if stdout is not None else sys.stdout
    stderr = stderr if stderr is not None else sys.stderr
    first = argv[0] if argv else None

    if first in ("--describe", "--list"):
        if len(argv) != 1:
            print(_ADMIN_USAGE, file=stderr)
            return 2
        document = description() if first == "--describe" else listing((backend or Backend()).catalog)
        print(json.dumps(document, ensure_ascii=False, indent=2), file=stdout)
        return 0
    if first == "--check":
        return run_check(argv[1:], stdout)

    backend = backend or Backend()
    if first == "--request":
        result = backend.handle(_read_request(stdin)) if len(argv) == 1 else results.unsupported_command()
    elif first == "--job":
        if len(argv) == 2:
            result = backend.handle({"job": argv[1]})
        elif len(argv) == 3 and argv[2] == "--cancel":
            result = backend.handle({"job": argv[1], "cancel": True})
        else:
            result = results.unsupported_command()
    elif first == "--diagnostic":
        result = backend.handle({"diagnostic": argv[1]}) if len(argv) == 2 else results.unsupported_command()
    else:
        result = backend.handle_words(argv, _read_payload(argv, stdin))
    print(results.dumps(result), file=stdout)
    return 0


def run_check(argv: list[str], stdout) -> int:
    """Call ``packages.run_cli.check.main(argv)`` and pass its exit status through."""
    try:
        check = importlib.import_module(CHECK_MODULE)
    except ModuleNotFoundError as exc:
        if exc.name != CHECK_MODULE:
            raise
        print(CHECK_UNAVAILABLE, file=stdout)
        return 2
    return int(check.main(argv))


def _read_request(stdin):
    try:
        return json.loads(stdin.read())
    except ValueError:
        return None


def _read_payload(words: list[str], stdin):
    if not any(word == "-" or word.endswith("=-") for word in words):
        return None
    if stdin is None or stdin.closed or stdin.isatty():
        return None
    text = stdin.read()
    if not text.strip():
        return None
    try:
        return json.loads(text)
    except ValueError:
        return text


if __name__ == "__main__":
    sys.exit(main())
