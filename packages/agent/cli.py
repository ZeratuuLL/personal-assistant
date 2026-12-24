"""Command-line entry: ``bin/agent serve`` and ``bin/agent chat``.

``serve`` runs the one server for a storage root. ``chat`` hands its arguments to
``chat.main(argv)``, imported only when that command is used.
"""
import argparse
import sys
from urllib.parse import urlsplit

from . import server
from ..domain_api import browser_installation


def _host_name(value: str) -> str:
    """A bare host name, lower-cased; a scheme, port, path or anything else is refused."""
    name = value.strip().lower()
    try:
        bare = bool(name) and urlsplit("//" + name).hostname == name
    except ValueError:
        bare = False
    if not bare:
        raise argparse.ArgumentTypeError("give a bare host name, without a scheme, port or path")
    return name


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="bin/agent", description="Local conversation service for native and API runtimes.")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="Run the server on 127.0.0.1.", allow_abbrev=False)
    serve.add_argument("--port", type=int, default=server.DEFAULT_PORT, help=f"default {server.DEFAULT_PORT}")
    browser_installation.add_arguments(serve)
    serve.add_argument("--allow-host", metavar="NAME", type=_host_name,
                       help="also answer requests addressed to this host name on any port, for a private proxy "
                            "on this Mac; the server still listens on 127.0.0.1 only")
    commands.add_parser("chat", help="Terminal client for a running server.", add_help=False)
    auth = commands.add_parser("auth", help="Enroll API keys or report stored enrollment.")
    actions = auth.add_subparsers(dest="action", required=True)
    from .credentials import PROVIDERS
    enroll = actions.add_parser("enroll", help="Enroll or replace a key at a hidden terminal prompt.")
    enroll.add_argument("provider", choices=PROVIDERS)
    actions.add_parser("status", help="Report enrollment, without validating keys with providers.")
    if argv[:1] == ["chat"]:
        from . import chat
        return chat.main(argv[1:])
    args = parser.parse_args(argv)
    if args.command == "auth":
        from .auth import enroll_api_key
        from .credentials import CredentialError, credential_statuses
        try:
            statuses = ({args.provider: enroll_api_key(args.provider)} if args.action == "enroll"
                        else credential_statuses())
        except CredentialError as error:
            print(error.message, file=sys.stderr)
            return 1
        for provider, status in statuses.items():
            print(f"{provider}: {status}")
        return 0
    try:
        target = browser_installation.from_arguments(args)
    except ValueError as error:
        parser.error(str(error))
    return server.serve(args.port, args.allow_host, browser_installation=target)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
