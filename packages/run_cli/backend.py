"""The launch helper: the fixed argument vector that starts a classified command.

Audience: the task-tool executor (``packages.domain_api.execute``). This is a private
engine part; nothing here accepts a request from an assistant.

A command the classifier accepted is started without a shell, in the catalog's repository
root:

- a ``bin`` launcher as ``REPO/bin/NAME ARGS``;
- an ``npm`` launcher as ``npm run --silent SCRIPT -- ARGS`` (no ``--`` without arguments;
  ``--silent`` keeps npm's own banner out of the command's output).

The arguments are the invocation's own words, unchanged and in order. Nothing is added,
quoted or expanded.
"""
from .catalog import Catalog
from .classify import Invocation


def command_argv(invocation: Invocation, catalog: Catalog) -> list[str]:
    """The argument vector that starts a classified command's launcher."""
    words = list(invocation.words)
    if invocation.launcher.kind == "bin":
        return [str(catalog.repo_root / "bin" / invocation.launcher.name), *words]
    return ["npm", "run", "--silent", invocation.launcher.name, *(["--", *words] if words else [])]
