"""Command-line entry: ``bin/agent serve`` and ``bin/agent chat``.

``serve`` runs the one server for a storage root. ``chat`` hands its arguments to
``chat.main(argv)``, imported only when that command is used.
"""
import argparse
import sys

from . import server


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="bin/agent", description="Local conversation service for Codex and Claude Code.")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="Run the server on 127.0.0.1.")
    serve.add_argument("--port", type=int, default=server.DEFAULT_PORT, help=f"default {server.DEFAULT_PORT}")
    commands.add_parser("chat", help="Terminal client for a running server.", add_help=False)
    if argv[:1] == ["chat"]:
        from . import chat
        return chat.main(argv[1:])
    args = parser.parse_args(argv)
    return server.serve(args.port)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
