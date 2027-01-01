"""The contract a runtime description fulfils.

A description translates one installed runtime for the shared turn driver: how to
launch or resume it, what its output lines mean, and how a failed exit is
classified. The driver never reads a vendor format and never infers success from
reply text; only an explicit ``Final`` from ``parse`` can complete a turn.
"""
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
import threading
from collections.abc import Callable
from typing import Protocol, TypedDict

# Codes a description may report through ``Final`` or ``exit_error``.
RUNTIME_ERROR_CODES = ("runtime_not_logged_in", "model_or_effort_rejected", "effort_unsupported",
                       "session_unavailable", "runtime_failed", "context_limit_exceeded",
                       "api_key_required", "api_key_rejected", "local_model_start_failed")


class Refused(Exception):
    """A message that cannot run now, refused before anything of it is saved. ``message`` is for the person."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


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


class Picture(TypedDict):
    """One picture of a user message."""
    path: str         # absolute path of the saved file; a readable file when the backend is called
    media_type: str   # "image/jpeg" today; decide by this, not by the file name


@dataclass(frozen=True)
class TurnContext:
    """What the driver gives ``launch`` for one turn: where it runs, a private folder, and its event sink."""
    conversation_id: str
    turn: int
    checkout: Path
    private_dir: Path
    sink_address: str
    sink_token: str
    # Trusted app clock for this launch, separate from the user input.
    context_update: str = ""
    browser_installation: object = None
    # The current message. Earlier pictures live in the CLI's own session and are not given again.
    text: str = ""
    pictures: tuple[Picture, ...] = ()


@dataclass(frozen=True)
class Launch:
    """What ``launch`` returns: arguments, added environment, and per-turn files the driver removes at the end.

    ``stdin`` is written to the process in place of the message's text; None means the text.
    """
    argv: list[str]
    env: dict[str, str] = field(default_factory=dict, repr=False)
    files: tuple[Path, ...] = ()
    stdin: str | None = field(default=None, repr=False)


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
    family: str | None = None               # family of the resolved ID, when independently known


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
        """

    def parse(self, line: str) -> list["Text | Thinking | Native | Final | ToolCall | ToolResult"]:
        """Meaning of one stdout line, without its newline.

        A call of our tool server is given with its arguments, and its result as printed when it
        is the tool's own; of a skill load only the outcome. A tool record of an unknown shape is skipped,
        never raised.
        """

    def exit_error(self, exit_code: int, stderr: str) -> str:
        """Error code for a turn that ended without one clean ``Final``."""


@dataclass(frozen=True)
class Thinking:
    """A piece of the model's thinking, to show and save for the person only: never reply text or history.

    A parser starts each of the provider's thinking items with a blank-line piece. ``calls_before`` is how
    many calls precede it in a response whose calls are given only once it is complete.
    """
    text: str
    calls_before: int = 0


@dataclass(frozen=True)
class AssistantMessage:
    """One ordered public assistant segment, separate from streamed text deltas."""
    text: str


@dataclass(frozen=True)
class ToolCall:
    """A structured call with its public correlation ID and task arguments."""
    call_id: str
    name: str
    arguments: dict


@dataclass(frozen=True)
class ToolResult:
    """The full public result (None when a CLI did not print the tool's own) and its outcome: completed,
    failed, cancelled or uncertain."""
    call_id: str
    result: object
    outcome: str = "completed"


def tool_outcome(result) -> str:
    """How a call ended, by the result our dispatcher gave."""
    if isinstance(result, dict) and result.get("status") in ("error", "rejected"):
        return ("uncertain" if result.get("uncertain") else
                "cancelled" if result.get("error") == "cancelled" else "failed")
    return "completed"


def shown_outcome(result) -> str:
    """The outcome shown to the person for a task call: a success only when the result confirms it."""
    if (not isinstance(result, dict) or result.get("uncertain")
            or result.get("status") not in ("ok", "error", "rejected")):
        return "uncertain"
    return tool_outcome(result)


def printed_result(content) -> tuple[dict | None, str]:
    """A task call's result and outcome, by the content a CLI printed: a string, or a list of blocks.

    Only our server's own JSON body counts. Anything else, such as the CLI's notice of a lost
    connection or of an answer it cut, gives no result and leaves the outcome unknown.
    """
    try:
        body = json.loads(_printed_text(content))
    except (KeyError, TypeError, ValueError, RecursionError):
        return None, "uncertain"
    ours = isinstance(body, dict) and body.get("status") in ("ok", "error", "rejected")
    return body if ours else None, shown_outcome(body)


def _printed_text(content):
    if isinstance(content, list):
        return "".join(block["text"] if block["type"] == "text" else None for block in content)
    return content


def printed_load(content, error: bool) -> tuple[None, str]:
    """The same for a skill load, which answers with the skill's text: that text is not returned.

    ``error`` is whether the CLI marks the answer as one. Then only our own error body says how it ended.
    """
    result, outcome = printed_result(content)
    if result is None and not error:
        try:
            outcome = "completed" if _printed_text(content).strip() else "uncertain"
        except (AttributeError, KeyError, TypeError):
            pass
    return None, outcome


def usable(value) -> bool:
    """Whether a call ID or tool name a CLI printed is plain text that can be saved."""
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.:-]+", value) is not None


@dataclass(frozen=True)
class Usage:
    """Normalized public token/cost accounting, without provider request metadata."""
    data: dict


@dataclass(frozen=True)
class Continuation:
    """Opaque state stored separately and reused only on a compatible provider exchange."""
    provider: str
    data: object


RuntimeEvent = Text | Thinking | AssistantMessage | ToolCall | ToolResult | Usage | Continuation | Native


class Cancellation:
    """Turn-owned cancellation shared by transport and tool execution.

    Register abort callbacks before starting work. Registration racing with stop
    calls the abort immediately. Callbacks must be thread-safe, nonblocking and
    idempotent; unregister when work is finished. Stop is permanent and does not
    settle a turn: the runner owns settlement and rejects late events.
    """

    def __init__(self):
        self._guard = threading.Lock()
        self._cancelled = False
        self._callbacks: dict[object, Callable[[], None]] = {}

    @property
    def cancelled(self) -> bool:
        with self._guard:
            return self._cancelled

    def register(self, callback: Callable[[], None]) -> Callable[[], None]:
        key = object()
        with self._guard:
            cancelled = self._cancelled
            if not cancelled:
                self._callbacks[key] = callback
        if cancelled:
            callback()

        def unregister() -> None:
            with self._guard:
                self._callbacks.pop(key, None)
        return unregister

    def cancel(self) -> None:
        with self._guard:
            if self._cancelled:
                return
            self._cancelled = True
            callbacks = list(self._callbacks.values())
            self._callbacks.clear()
        for callback in callbacks:
            try:
                callback()
            except Exception:
                # One abort failure must not prevent the other owned work from stopping.
                # The runner still waits for driver completion before settling.
                continue


@dataclass(frozen=True)
class ManagedRequest:
    """Public history through the current question, selected settings and separate private continuation.

    A ``user`` entry of ``history`` has ``pictures``, a list of ``Picture`` in order, only when its
    message has some. The driver reads the files and sends every picture of every user entry on each
    request, before that message's text, which can be empty. A picture it cannot read or send fails the turn.
    """
    conversation_id: str
    turn: int
    runtime: str
    model: str
    effort: str
    history: list[dict]
    continuation: object = None
    context_updates: list[dict] = field(default_factory=list)
    browser_installation: object = None


@dataclass(frozen=True)
class ManagedCallbacks:
    """Runner-owned event and private execution hooks.

    ``event`` is synchronous and ordered: persist calls before dispatch and results
    before the next request. ``tool_event`` carries app-only progress and readiness.
    ``on_child`` must durably record utility ownership before releasing launch.
    ``location`` gives the ``location`` tool's result for this turn's message.
    """
    event: Callable[[RuntimeEvent], None]
    tool_event: Callable[[dict], None]
    on_child: Callable[[dict], None]
    location: Callable[[], dict]


class ManagedRuntime(Protocol):
    """App-owned driver with the existing runtime catalog contract.

    ``run`` returns one Final after owned work stops. Cancellation aborts HTTP
    and domain work and prevents new requests. History is inert and work never retries.

    A driver may also have ``reserve(model) -> release``: called before a message is saved, it
    holds what the turn needs or raises ``Refused``; ``release()`` is called once the turn's work ended.
    """
    name: str
    efforts: tuple[str, ...]
    catalog: tuple[CatalogModel, ...]

    def run(self, request: ManagedRequest, callbacks: ManagedCallbacks,
            cancel: Cancellation) -> Final:
        """Execute this turn once; historical calls/results are inert input data."""
