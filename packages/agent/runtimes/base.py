"""The contract a runtime description fulfils.

A description translates one installed runtime for the shared turn driver: how to
launch or resume it, what its output lines mean, and how a failed exit is
classified. The driver never reads a vendor format and never infers success from
reply text; only an explicit ``Final`` from ``parse`` can complete a turn.
"""
from dataclasses import dataclass, field
from pathlib import Path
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


@dataclass(frozen=True)
class TurnContext:
    """What the turn driver gives a description for one launch.

    ``private_dir`` is a folder under the app's storage for files only this turn needs.
    ``sink_address`` (``HOST:PORT`` on loopback) and ``sink_token`` name the turn's event
    sink: a tool server started for this turn presents the token on its first line and
    then writes its events there (see ``runner.EventSink``). The driver also puts both in
    the runtime's environment, as ``PA_EVENT_SINK`` and ``PA_EVENT_TOKEN``.
    """
    conversation_id: str
    turn: int
    checkout: Path
    private_dir: Path
    sink_address: str
    sink_token: str


@dataclass(frozen=True)
class Launch:
    """How to start a runtime for one turn, from a description that needs more than arguments.

    ``env`` is added to the runtime's environment. ``files`` are per-turn files the
    description wrote; the driver removes them when the turn ends, however it ends.
    """
    argv: list[str]
    env: dict[str, str] = field(default_factory=dict)
    files: tuple[Path, ...] = ()


# Reasons a description may give for a model catalog it could not read (``CatalogFailed``,
# ``CatalogProbe.failure``). Anything else it gives is reported as ``catalog_failed``.
CATALOG_PROBE_REASONS = ("runtime_not_logged_in", "catalog_failed")


@dataclass(frozen=True)
class CatalogModel:
    """One model a runtime offers for a new selection.

    ``id`` is the exact value passed to ``Runtime.argv`` as the model. ``efforts``
    are the efforts this model takes, in the runtime's order: an empty tuple when
    it takes none, and None when the runtime does not say, which is never filled
    in from another model or from ``Runtime.efforts``.
    """
    id: str
    label: str | None = None                 # shown to the user; the id when None
    resolved_id: str | None = None           # what an alias currently stands for, when the runtime says
    efforts: tuple[str, ...] | None = None
    default_effort: str | None = None        # one of ``efforts``, when the runtime names one


class CatalogFailed(Exception):
    """Raised by ``CatalogProbe.read`` when the runtime refuses or garbles the listing."""

    def __init__(self, reason: str = "catalog_failed"):
        super().__init__(reason)
        self.reason = reason


class CatalogProbe(Protocol):
    """One exchange with a runtime process that lists its models and sends no user turn.

    The description owns everything vendor-specific: the arguments, what is
    written to the process and what its output means. The catalog driver
    (``model_catalog``) owns the process: it starts ``argv`` in a clean
    environment with the native login, writes each returned line plus a newline
    to stdin, feeds every stdout line to ``read``, keeps stdin open until
    ``result`` is not None, and ends the process group under one deadline.

    A probe object serves one exchange and is not reused. ``read`` may raise:
    ``CatalogFailed`` names the reason, any other exception counts as
    ``catalog_failed``. ``result`` returns the whole catalog or None; a listing
    that arrives in pages is returned only when every page has been read.
    """

    def argv(self) -> list[str]:
        """Arguments after the executable."""

    def open(self) -> list[str]:
        """Lines to write first, each without its newline."""

    def read(self, line: str) -> list[str]:
        """Take one stdout line, without its newline; return further lines to write."""

    def result(self) -> list[CatalogModel] | None:
        """The complete catalog once it has been read, else None."""

    def failure(self, exit_code: int | None, stderr: str) -> str:
        """Reason (``CATALOG_PROBE_REASONS``) when the output ended before a result."""


class Runtime(Protocol):
    """A runtime description.

    Beyond the members below, a description may say which models it offers, in one
    of two ways the catalog driver looks for by name:

    - ``catalog_probe() -> CatalogProbe``: a fresh probe for the installed runtime;
    - ``catalog: tuple[CatalogModel, ...]``: a fixed catalog declared outright, for
      stand-in descriptions in tests. It is used as given, with no process.

    A description with neither has no catalog (``unsupported``), and then no model
    can be newly selected for it: nothing is guessed from ``efforts``.
    """
    name: str                  # the runtime name used over HTTP
    executable: str            # resolved on PATH at each launch
    efforts: tuple[str, ...]   # every documented value; a selection is checked per model, not against this

    def argv(self, model: str, effort: str, native: dict) -> list[str]:
        """Arguments after the executable. The prompt arrives on stdin.

        An empty ``native`` starts a session; otherwise the line resumes the saved
        one and never starts a fresh session for an existing conversation.

        A description that needs per-turn files, environment or the turn's event sink
        defines ``launch(model, effort, native, context: TurnContext) -> Launch``
        instead. The driver looks for it by name and then never calls ``argv``.
        """

    def parse(self, line: str) -> list[Text | Native | Final]:
        """Meaning of one stdout line, without its newline."""

    def exit_error(self, exit_code: int, stderr: str) -> str:
        """Error code for a turn that ended without one clean ``Final``."""
