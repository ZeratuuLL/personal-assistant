"""``bin/pa-trace``: print the private trace record of one tool call. For maintainers.

Audience: a maintainer investigating a call that returned ``unknown_error``. It is not a
tool of the assistant and is registered with no host.

    bin/pa-trace CALL_ID

The only argument is a call identifier. A path, a file name or any option is refused and
nothing is read: the command can only show a record of the trace store. Records are
already redacted when stored.

Exit status: 0 with the record as JSON on standard output; 1 when no record is kept for
that identifier (it was never recorded, or its 24 hours have passed); 2 for anything that
is not exactly one call identifier.
"""
import json
import sys

from . import trace

USAGE = "usage: bin/pa-trace CALL_ID  (a call identifier, never a path)"


def main(argv=None, stdout=None, stderr=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    stdout = stdout or sys.stdout
    stderr = stderr or sys.stderr
    if len(argv) != 1 or not trace.is_call_id(argv[0]):
        print(USAGE, file=stderr)
        return 2
    document = trace.lookup(argv[0])
    if document is None:
        print("No trace is kept for that call identifier.", file=stderr)
        return 1
    print(json.dumps(document, ensure_ascii=False, indent=2), file=stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
