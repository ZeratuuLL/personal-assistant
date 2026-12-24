"""Private, immutable browser installation selection; never a task field or environment setting.

The installation is the joint Personal Assistant extension this Mac recorded: one public
field, `extensionId`, of its device record. The explicit pair is a private pin the agent
passes on to its tool servers and they pass on to the harness; it is not an operator choice.
With no record, or a record that exists but cannot be used, the server still starts and
only the calls that would use the browser refuse, each with a fixed sentence; there is no
other extension to fall back to. This module validates only that selector; each browser
adapter owns the read-only connection/pin/account preflight immediately before its work.
"""
import argparse
from dataclasses import dataclass
import json
from pathlib import Path
import re

from ..device_state.files import StateError, device_root, read_private

RECORD_REFUSED_CODE = "browser_installation_unavailable"
RECORD_REFUSED = ("The Personal Assistant extension recorded on this Mac is incomplete or unreadable, so browser "
                  "calls cannot run. Its setup needs the person's attention; see docs/setup.md.")
NOT_SET_UP = ("The Personal Assistant Chrome extension is not set up on this Mac. "
              "Complete the browser setup in docs/setup.md.")


@dataclass(frozen=True)
class BrowserInstallation:
    extension_id: str

    def __post_init__(self):
        if not isinstance(self.extension_id, str) or not re.fullmatch(r"[a-p]{32}", self.extension_id):
            raise ValueError("invalid browser installation")

    def startup_args(self) -> list[str]:
        return ["--browser-installation", "joint", "--browser-extension-id", self.extension_id]

    def utility_args(self) -> list[str]:
        return ["--installation", "joint", "--extension-id", self.extension_id]


class InstallationRefused(Exception):
    """A browser call with no usable joint record; its text is `NOT_SET_UP` or `RECORD_REFUSED`."""


@dataclass(frozen=True)
class UnusableRecord:
    """The deferred refusal of a joint record that exists but cannot be used (no fields, no content)."""

    def startup_args(self) -> list[str]:
        # A tool server launched for a turn reads the same record and defers the same refusal.
        return []


class _Once(argparse.Action):
    def __call__(self, parser, namespace, values, option_string=None):
        if getattr(namespace, self.dest, None) is not None:
            parser.error("duplicate browser installation selector")
        setattr(namespace, self.dest, values)


def add_arguments(parser):
    parser.add_argument("--browser-installation", choices=("joint",), action=_Once)
    parser.add_argument("--browser-extension-id", action=_Once)


def recorded(root=None) -> BrowserInstallation | UnusableRecord | None:
    """The joint installation recorded on this Mac; None when there is none.

    Reads `<device root>/browser-bridge-joint/connection.json` (its twin in TypeScript:
    `installationRoot('joint')`, browser-extension/src/installation-target.ts) through the
    bounded private-file reader and keeps only its public `extensionId`; the token and port
    never leave this function. `root` replaces the device root in tests. A record that is
    unreadable, malformed or without a valid id, or a `joint-bootstrap.json` without a
    connection (a setup in progress), is `UnusableRecord`, which keeps no file content.
    """
    folder = Path(root if root is not None else device_root()) / "browser-bridge-joint"
    connection = folder / "connection.json"
    if not connection.exists() and not connection.is_symlink():
        return UnusableRecord() if (folder / "joint-bootstrap.json").exists() else None
    try:
        return BrowserInstallation(json.loads(read_private(connection, 64 * 1024)).get("extensionId"))
    except (OSError, StateError, ValueError, UnicodeError, AttributeError):
        return UnusableRecord()


def from_arguments(args, root=None) -> BrowserInstallation | UnusableRecord | None:
    """The explicit pair, which never reads the record (invalid: ValueError); with neither flag, `recorded(root)`."""
    kind, extension_id = args.browser_installation, args.browser_extension_id
    if kind is None and extension_id is None:
        return recorded(root)
    if kind != "joint" or extension_id is None:
        raise ValueError("both browser installation selectors are required")
    return BrowserInstallation(extension_id)


def checked(value):
    if value is None or type(value) is UnusableRecord:
        return value
    if type(value) is not BrowserInstallation:
        raise ValueError("invalid browser installation")
    return BrowserInstallation(value.extension_id)


def _uses_browser(request) -> bool:
    if request.tool == "flight":
        return request.operation in ("search", "connection_status") and request.arguments.get("source") in ("alaska", "delta", "united")
    if request.tool == "hotel":
        return any(account.get("source") in ("ihg", "hilton", "marriott") for account in request.arguments.get("accounts", []))
    return False


def for_request(request, target) -> list[str]:
    """Called only after maintained request validation; metadata and Expedia omit it. A browser
    call with no record or an unusable one raises `InstallationRefused`; every other call runs as usual."""
    target = checked(target)
    if not _uses_browser(request):
        return []
    if target is None:
        raise InstallationRefused(NOT_SET_UP)
    if type(target) is UnusableRecord:
        raise InstallationRefused(RECORD_REFUSED)
    return target.utility_args()
