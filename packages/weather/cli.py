"""Command-line boundary: ``bin/weather search`` and ``bin/weather get``.

Audience: the skill that invokes ``bin/weather`` and this module's tests.

Every command writes exactly one JSON document to stdout (``--help`` prints usage
instead). Invalid input is rejected before any network activity with a
``status: invalid_input`` document and exit code 2. For ``get``, exit 0 means the weather section is ``ok`` or ``partial``
and 1 means it is ``unavailable``; air-quality and alert outcomes never change the
exit code, so consumers read section statuses. ``search`` exits 0 for ``ok`` or
``no_results`` and 1 when the search was ``unavailable``.

``main(argv)`` is importable and returns the exit code. Only the ``__main__`` block
ends the process: it flushes stdout and stderr and calls ``os._exit`` so that daemon
threads still blocked on DNS, TLS or a stalled read cannot extend process life
beyond the deadline.
"""
import argparse
import json
import os
import sys

from . import models, report
from .timewindow import InvalidInput
from .units import UNIT_SYSTEMS


class _Parser(argparse.ArgumentParser):
    """argparse errors become invalid input instead of a process exit."""

    def error(self, message):
        raise InvalidInput(f"Invalid arguments: {message}. Run bin/weather --help.")


def build_parser() -> argparse.ArgumentParser:
    root = _Parser(prog="bin/weather",
                   description="Provider-independent hourly weather, air quality and alerts for one local day.")
    commands = root.add_subparsers(dest="command", required=True)
    search = commands.add_parser("search", help="List place candidates for a name or postal code; never selects one.")
    search.add_argument("query")
    search.add_argument("--country", help="Two-letter ISO 3166-1 country code to narrow the search")
    get = commands.add_parser("get", help="One local day of hourly weather, air quality and alerts.")
    get.add_argument("--latitude", type=float, required=True)
    get.add_argument("--longitude", type=float, required=True)
    get.add_argument("--timezone", required=True, help="IANA zone of the place, such as America/New_York")
    get.add_argument("--date", required=True, help="YYYY-MM-DD, today, or tomorrow in that zone")
    get.add_argument("--units", choices=UNIT_SYSTEMS, default="metric")
    get.add_argument("--country", help="Two-letter country code of the chosen candidate; enables official all-clear alerts")
    get.add_argument("--deadline", type=float, default=models.DEFAULT_DEADLINE,
                     help=f"Seconds from the first request to the printed document "
                          f"({models.MIN_DEADLINE:g}-{models.MAX_DEADLINE:g}, default {models.DEFAULT_DEADLINE:g})")
    return root


def _emit(document: dict, code: int) -> int:
    sys.stdout.write(json.dumps(document, ensure_ascii=False, allow_nan=False) + "\n")
    return code


def main(argv=None) -> int:
    """Run one command and return its exit code; never exits the interpreter."""
    argv = list(sys.argv[1:] if argv is None else argv)
    try:
        try:
            args = build_parser().parse_args(argv)
        except SystemExit as stop:  # --help
            return int(stop.code or 0)
        if args.command == "search":
            result = report.run_search(models.parse_search(args.query, args.country))
        else:
            query = models.parse_query(latitude=args.latitude, longitude=args.longitude, timezone=args.timezone,
                                       date=args.date, units=args.units, country=args.country,
                                       deadline=args.deadline)
            result = report.run(query)
    except InvalidInput as exc:
        return _emit(models.invalid_input_document(str(exc)), 2)
    return _emit(result.document, result.exit_code)


if __name__ == "__main__":
    exit_code = main()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(exit_code)
