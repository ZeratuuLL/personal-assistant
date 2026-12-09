"""The contract a runtime description fulfils.

A description translates one installed runtime for the shared turn driver: how to
launch or resume it, what its output lines mean, and how a failed exit is
classified. The driver never reads a vendor format and never infers success from
reply text; only an explicit ``Final`` from ``parse`` can complete a turn.
"""
from dataclasses import dataclass, field
from pathlib import Path
import json
import threading
from collections.abc import Callable
from typing import Protocol

# Codes a description may report through ``Final`` or ``exit_error``.
RUNTIME_ERROR_CODES = ("runtime_not_logged_in", "model_or_effort_rejected", "effort_unsupported",
                       "session_unavailable", "runtime_failed", "context_limit_exceeded",
                       "api_key_required", "api_key_rejected")


@dataclass(frozen=True)
class Text:
    """Reply text, delivered in the order parsed and saved only after a completed turn."""
    text: str


@dataclass(frozen=True)
class Native:
    """Runtime-owned session state to merge into the conversation's saved ``native`` dict."""
    data: dict
    # Acceptance proves only the submitted input, never later execution outcomes.
    input_accepted: bool = False
    # Separate host evidence for the complete finalized historical prefix.
    history_covered_through_turn: int | None = None


@dataclass(frozen=True)
class Final:
    """The runtime's own end-of-turn indication. Exactly one per turn is expected."""
    ok: bool
    error_code: str | None = None


@dataclass(frozen=True)
class HistorySnapshot:
    """Immutable captured ledger, distinct from native consumption/coverage proof.

    payload is canonical JSON bytes. Accessors decode fresh copies so callers
    cannot mutate the snapshot or its digest through nested lists/dictionaries.
    Private segments contain protocol blocks, never authentication or progress.
    """
    sequence: int
    digest: str
    complete: bool
    issues: tuple[str, ...]
    payload: bytes = field(repr=False)

    @property
    def public_history(self) -> list[dict]:
        return json.loads(self.payload)["public_history"]

    @property
    def history_through_turn(self) -> int:
        """Selected historical boundary, never an acknowledgment of consumption."""
        return json.loads(self.payload)["history_through_turn"]

    @property
    def current_exchange(self) -> list[dict]:
        """One active public exchange, preserved separately for current-wire validation."""
        return json.loads(self.payload)["current_exchange"]

    @property
    def private_segments(self) -> list[dict]:
        return json.loads(self.payload)["private_segments"]

    @property
    def source_records(self) -> list[dict]:
        return json.loads(self.payload)["source_records"]

    @property
    def source_private_segments(self) -> list[dict]:
        """Every private source capture, including material inapplicable to this target."""
        return json.loads(self.payload)["source_private_segments"]

    @property
    def source_continuations(self) -> dict:
        """Unmodified private source blobs; availability is not completeness proof."""
        return json.loads(self.payload)["source_continuations"]

    @property
    def continuation(self) -> dict:
        """Compatible existing v2 representation; incomplete capture cannot forward."""
        if not self.complete:
            from ..context import NativeHistoryUnavailable
            raise NativeHistoryUnavailable()
        document = json.loads(self.payload)
        return {"version": 2, "provider": document["provider"],
                "responses": [segment["response"] for segment in document["private_segments"]]}


@dataclass(frozen=True)
class TurnContext:
    """What the driver gives ``launch`` for one turn: where it runs, a private folder, and its event sink."""
    conversation_id: str
    turn: int
    checkout: Path
    private_dir: Path
    sink_address: str
    sink_token: str
    # Prior public history beyond proven coverage; current user input is separate.
    history: list[dict] = field(default_factory=list)
    history_through_turn: int = 0
    # None preserves unknown legacy acceptance; zero is known empty.
    input_accepted_through_turn: int | None = 0
    snapshot: HistorySnapshot | None = None


@dataclass(frozen=True)
class Launch:
    """What ``launch`` returns: arguments, added environment, and per-turn files the driver removes at the end."""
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
        """

    def parse(self, line: str) -> list[Text | Native | Final]:
        """Meaning of one stdout line, without its newline."""

    def exit_error(self, exit_code: int, stderr: str) -> str:
        """Error code for a turn that ended without one clean ``Final``."""


@dataclass(frozen=True)
class AssistantMessage:
    """One complete public assistant text segment, staged until successful settlement.

    ``Text`` streams display deltas; this event records the whole segment exactly
    once, in its position among calls/results. Never persist it for a failed turn.
    """
    text: str


@dataclass(frozen=True)
class ToolCall:
    """A complete structured call. Persist before dispatch; never execute history.

    ``call_id`` is the model's public correlation ID, not a private trace ID.
    Arguments contain task data only, never execution/authentication metadata.
    """
    call_id: str
    name: str
    arguments: dict


@dataclass(frozen=True)
class ToolResult:
    """The full public result, including exact skill expansion text.

    Outcome is completed, failed, cancelled or uncertain. Cancellation/loss does
    not imply a write failed; adapters preserve any known partial result.
    """
    call_id: str
    result: object
    outcome: str = "completed"


@dataclass(frozen=True)
class Usage:
    """Normalized public token/cost accounting, without provider request metadata."""
    data: dict


@dataclass(frozen=True)
class Continuation:
    """Opaque protocol state, private to this provider's compatible wire exchange.

    Store separately from public history, unchanged. Do not forward to another
    provider, inspect it as task content or discard it while its adapter needs it.
    """
    provider: str
    data: object


RuntimeEvent = Text | AssistantMessage | ToolCall | ToolResult | Usage | Continuation | Native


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
    """A complete public conversation and selected settings for one API turn.

    History includes the current user message. Provider-private continuation is
    passed separately only to its originating adapter. No credentials live here.
    """
    conversation_id: str
    turn: int
    runtime: str
    model: str
    effort: str
    history: list[dict]
    continuation: object = None
    snapshot: HistorySnapshot | None = None


@dataclass(frozen=True)
class ManagedCallbacks:
    """Runner-owned event and private execution hooks.

    ``event`` is ordered and synchronous: persist ToolCall before dispatch and
    ToolResult before the next request. Buffer AssistantMessage until success.
    ``tool_event`` carries app-only progress/readiness, never model history.
    ``on_child`` records private pid/pgid/call_id before utility launch release;
    failure must prevent utility execution. Callbacks may reject late events.
    """
    event: Callable[[RuntimeEvent], None]
    tool_event: Callable[[dict], None]
    on_child: Callable[[dict], None]


class ManagedRuntime(Protocol):
    """App-owned driver; run in a runner-owned thread, with no native subprocess.

    ``run`` returns exactly one Final after all owned work stops. Exceptions are
    failures, never success inferred from text. Cancellation aborts active HTTP
    and domain work and prevents any next call/request. No automatic retries.
    Catalog declarations follow the existing Runtime catalog contract.
    """
    name: str
    efforts: tuple[str, ...]
    catalog: tuple[CatalogModel, ...]

    def run(self, request: ManagedRequest, callbacks: ManagedCallbacks,
            cancel: Cancellation) -> Final:
        """Execute this turn once; historical calls/results are inert input data."""
