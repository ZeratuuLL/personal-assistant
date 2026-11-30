"""Command-line entry: ``bin/agent serve`` and ``bin/agent chat``.

``serve`` runs the one server for a storage root. ``chat`` hands its arguments to
``chat.main(argv)``, imported only when that command is used.
"""
import argparse
import sys
from urllib.parse import urlsplit

from . import server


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
    parser = argparse.ArgumentParser(prog="bin/agent", description="Local conversation service for Codex and Claude Code.")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="Run the server on 127.0.0.1.")
    serve.add_argument("--port", type=int, default=server.DEFAULT_PORT, help=f"default {server.DEFAULT_PORT}")
    serve.add_argument("--allow-host", metavar="NAME", type=_host_name,
                       help="also answer requests addressed to this host name on any port, for a private proxy "
                            "on this Mac; the server still listens on 127.0.0.1 only")
    commands.add_parser("chat", help="Terminal client for a running server.", add_help=False)
    if argv[:1] == ["chat"]:
        from . import chat
        return chat.main(argv[1:])
    args = parser.parse_args(argv)
    return server.serve(args.port, args.allow_host)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
