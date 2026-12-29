"""One ordinary CLI; secrets belong only in the interactive enrollment prompt."""
import argparse
import getpass
import json
from pathlib import Path
import sys
import warnings
from .models import RouteError, parse_request
from .planner import plan
from .render import render


class Parser(argparse.ArgumentParser):
    def error(self, message):
        # argparse can echo an unrecognized argument; suppress it, since it could
        # be an accidentally pasted secret. Help describes the accepted contract.
        raise RouteError("invalid_input", "Invalid command arguments. Run bin/route-plan --help or bin/route-plan plan --help.")

    def parse_args(self, args=None, namespace=None):
        # argparse reads a separate value such as -33.8,151.2 as an option, so join it to its flag.
        words = []
        for word in sys.argv[1:] if args is None else args:
            if words and words[-1] in ("--origin-coordinates", "--destination-coordinates"):
                words[-1] += "=" + word
            else:
                words.append(word)
        return super().parse_args(words, namespace)


def parser():
    p = Parser(description="Google Maps API route distance, traffic ETA and arrive-by planning.")
    p.add_argument("--json", action="store_true", default=argparse.SUPPRESS, help="Return versioned JSON (also accepted after the command).")
    commands = p.add_subparsers(dest="command", required=True)
    route = commands.add_parser("plan", help="Plan one trip or compare drive/transit.")
    route.add_argument("--json", action="store_true", default=argparse.SUPPRESS)
    route.add_argument("--request-file", help="JSON file, or - for stdin. Cannot be combined with trip flags.")
    for endpoint in ("origin", "destination"):
        group = route.add_mutually_exclusive_group()
        group.add_argument("--" + endpoint, help="Full street address.")
        group.add_argument("--" + endpoint + "-query", help="Named place with city, resolved with Places API (New).")
        group.add_argument("--" + endpoint + "-place-id", help="Google place ID.")
        group.add_argument("--" + endpoint + "-coordinates", help="Latitude,longitude, e.g. 47.6205,-122.3493.")
    route.add_argument("--mode", action="append", choices=["drive", "transit"], help="Default drive; repeat for comparison.")
    for flag in ("depart-at", "arrive-by", "arrival-deadline", "earliest-departure", "time-zone"):
        route.add_argument("--" + flag)
    route.add_argument("--buffer-minutes", type=float)
    route.add_argument("--transit-preference", choices=["any", "rail"])
    route.add_argument("--rail-only", action="store_true", default=None)
    route.add_argument("--units", choices=["metric", "imperial"])
    auth = commands.add_parser("auth", help="Secure local API-key enrollment, status and runtime authorization.")
    auth.add_argument("action", choices=["status", "enroll", "authorize"],
                      help="authorize (maintenance; npm run setup does this): allow this device's runtime to read the existing key (one macOS dialog).")
    auth.add_argument("--json", action="store_true", default=argparse.SUPPRESS)
    return p


def request_data(args):
    fields = vars(args).copy()
    for name in ("command", "json", "request_file"):
        fields.pop(name, None)
    fields = {k: v for k, v in fields.items() if v is not None}
    if args.request_file:
        if fields:
            raise RouteError("invalid_input", "Use either --request-file or trip flags, not both.")
        try:
            if args.request_file == "-":
                raw = sys.stdin.read(65537)
            else:
                with Path(args.request_file).open(encoding="utf-8") as stream:
                    raw = stream.read(65537)
            if len(raw) > 65536:
                raise RouteError("invalid_input", "Request JSON exceeds 64 KiB.")
            def unique(pairs):
                result = {}
                for key, value in pairs:
                    if key in result:
                        raise RouteError("invalid_input", "Request JSON contains duplicate fields.")
                    result[key] = value
                return result
            return json.loads(raw, object_pairs_hook=unique, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
        except (OSError, UnicodeError, ValueError):
            raise RouteError("invalid_input", "Could not read a valid UTF-8 JSON request. Check the request file or stdin.") from None
    data = {}
    if "mode" in fields:
        data["modes"] = fields.pop("mode")
    for endpoint in ("origin", "destination"):
        if endpoint in fields:
            data[endpoint] = {"address": fields.pop(endpoint)}
        for suffix, kind in (("query", "query"), ("place_id", "place_id"), ("coordinates", "lat_lng")):
            value = fields.pop(endpoint + "_" + suffix, None)
            if value is None:
                continue
            if kind == "lat_lng":
                try:
                    lat, lon = value.split(",")
                    value = {"latitude": float(lat), "longitude": float(lon)}
                except (ValueError, TypeError):
                    raise RouteError("invalid_input", "Coordinates must be latitude,longitude.") from None
            data[endpoint] = {kind: value}
    return {**data, **fields}


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    as_json = "--json" in argv
    try:
        args = parser().parse_args(argv)
        as_json = getattr(args, "json", False)
        from .credentials import authorize_existing, get_key, store_key
        if args.command == "auth":
            if args.action == "status":
                get_key()
                result = {"schema_version": "route-plan.v1", "status": "enrolled", "message": "A Google Maps key is readable in macOS Keychain. API validity, enablement and billing are not checked."}
            elif args.action == "authorize":
                authorize_existing()
                result = {"schema_version": "route-plan.v1", "status": "authorized", "message": "The saved Google Maps key was read once with macOS approval. Confirm prompt-free access with bin/route-plan auth status."}
            else:
                if not sys.stdin.isatty() or not sys.stderr.isatty():
                    raise RouteError("setup_required", "Run bin/route-plan auth enroll in an interactive terminal. Enter the key only at its hidden prompt, never in chat or command arguments.")
                with warnings.catch_warnings():
                    warnings.simplefilter("error", getpass.GetPassWarning)
                    try:
                        key = getpass.getpass("Google Maps API key (hidden): ")
                    except (getpass.GetPassWarning, EOFError):
                        raise RouteError("setup_required", "A hidden interactive terminal prompt is required for enrollment.") from None
                try:
                    store_key(key)
                finally:
                    del key
                result = {"schema_version": "route-plan.v1", "status": "enrolled", "message": "Key stored in macOS Keychain. Repeat the ordinary route request to verify API access."}
        else:
            request = parse_request(request_data(args))
            from .client import GoogleClient
            with GoogleClient(get_key()) as client:
                result = plan(request, client)
    except RouteError as error:
        result = {"schema_version": "route-plan.v1", **error.as_dict()}
    except KeyboardInterrupt:
        result = {"schema_version": "route-plan.v1", "status": "cancelled", "message": "Route planning cancelled."}
    except Exception:
        # No traceback at the public boundary: provider/client exceptions can
        # embed headers. Focused tests and internal debugging retain diagnostics.
        result = {"schema_version": "route-plan.v1", "status": "internal_error", "message": "Route planning failed unexpectedly. Run the route planner regression tests; no provider details were printed."}
    print(json.dumps(result, ensure_ascii=False, allow_nan=False) if as_json else render(result))
    if result["status"] == "needs_clarification" and result.get("clarification"):
        # Which kind of imprecise match it was, as a fixed word callers can select a message by.
        print(f"Error detail: {result['clarification']}", file=sys.stderr)
    return 0 if result["status"] in ("ok", "partial", "enrolled", "authorized") else 2


if __name__ == "__main__":
    sys.exit(main())
