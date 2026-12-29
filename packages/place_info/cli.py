"""CLI boundary for explicit Google place-detail and nearby-search requests."""
import argparse
import json
import sys

from packages.route_planning.models import RouteError
from .models import GROUPS, parse_nearby, parse_request
from .render import render
from .service import PlaceBudget, get_nearby, get_place


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise RouteError("invalid_input", "Invalid command arguments. Run bin/place-info --help or bin/place-info COMMAND --help.")


def parser():
    root = Parser(description="Google Maps place opening hours, ratings and attributed reviews.")
    root.add_argument("--json", action="store_true", default=argparse.SUPPRESS)
    commands = root.add_subparsers(dest="command", required=True)
    get = commands.add_parser("get", help="Get explicitly selected information for one place.")
    get.add_argument("--json", action="store_true", default=argparse.SUPPRESS)
    location = get.add_mutually_exclusive_group(required=True)
    location.add_argument("--place-id")
    location.add_argument("--query")
    get.add_argument("--include", action="append", choices=GROUPS, required=True)
    get.add_argument("--language-code")
    nearby = commands.add_parser("nearby", help="Find up to five places near coordinates.")
    nearby.add_argument("--json", action="store_true", default=argparse.SUPPRESS)
    nearby.add_argument("--search", required=True, help="What to look for, such as coffee.")
    nearby.add_argument("--language-code")
    nearby.add_argument("near", metavar="LATITUDE,LONGITUDE", help="Write it last, after --, so that a negative latitude is accepted.")
    return root


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    as_json = "--json" in argv
    try:
        args = parser().parse_args(argv)
        as_json = getattr(args, "json", False)
        if args.command == "nearby":
            request, run = parse_nearby(near=args.near, search=args.search, language_code=args.language_code), get_nearby
        else:
            request, run = parse_request(place_id=args.place_id, query=args.query, include=args.include,
                                         language_code=args.language_code, json_output=as_json), get_place
        from packages.route_planning.credentials import get_key
        from packages.route_planning.client import GoogleClient
        with GoogleClient(get_key(), budget=PlaceBudget()) as client:
            result = run(request, client)
    except RouteError as error:
        result = {"schema_version": "place-info.v1", **error.as_dict()}
    except KeyboardInterrupt:
        result = {"schema_version": "place-info.v1", "status": "cancelled", "message": "Place lookup cancelled."}
    except Exception:
        result = {"schema_version": "place-info.v1", "status": "internal_error",
                  "message": "Place lookup failed unexpectedly; no provider details were printed."}
    try:
        output = json.dumps(result, ensure_ascii=False, allow_nan=False) if as_json else render(result)
    except Exception:
        result = {"schema_version": "place-info.v1", "status": "internal_error",
                  "message": "Place lookup output could not be rendered safely."}
        output = json.dumps(result, ensure_ascii=False) if as_json else render(result)
    print(output)
    return 0 if result["status"] in ("ok", "partial") else 2


if __name__ == "__main__":
    sys.exit(main())
