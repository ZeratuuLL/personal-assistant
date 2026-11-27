"""The contract a runtime description fulfils.

A description translates one installed runtime for the shared turn driver: how to
launch or resume it, what its output lines mean, and how a failed exit is
classified. The driver never reads a vendor format and never infers success from
reply text; only an explicit ``Final`` from ``parse`` can complete a turn.
"""
from dataclasses import dataclass
from typing import Protocol

# Codes a description may report through ``Final`` or ``exit_error``.
RUNTIME_ERROR_CODES = ("runtime_not_logged_in", "model_or_effort_rejected", "effort_unsupported",
                       "session_unavailable", "runtime_failed")


@dataclass(frozen=True)
class Text:
    """Reply text, delivered in the order parsed and saved only after a completed turn."""
    text: str


@dataclass(frozen=True)
class Native:
    """Runtime-owned session state to merge into the conversation's saved ``native`` dict."""
    data: dict


@dataclass(frozen=True)
class Final:
    """The runtime's own end-of-turn indication. Exactly one per turn is expected."""
    ok: bool
    error_code: str | None = None


class Runtime(Protocol):
    name: str                  # the runtime name used over HTTP
    executable: str            # resolved on PATH at each launch
    efforts: tuple[str, ...]   # documented values, checked when a conversation is created

    def argv(self, model: str, effort: str, native: dict) -> list[str]:
        """Arguments after the executable. The prompt arrives on stdin.

        An empty ``native`` starts a session; otherwise the line resumes the saved
        one and never starts a fresh session for an existing conversation.
        """

    def parse(self, line: str) -> list[Text | Native | Final]:
        """Meaning of one stdout line, without its newline."""

    def exit_error(self, exit_code: int, stderr: str) -> str:
        """Error code for a turn that ended without one clean ``Final``."""
