"""The contract a runtime description fulfils.

A description translates one installed runtime for the shared turn driver: how to
launch or resume it, what its output lines mean, and how a failed exit is
classified. The driver never reads a vendor format and never infers success from
reply text; only an explicit ``Final`` from ``parse`` can complete a turn.
"""
from dataclasses import dataclass, field
from pathlib import Path
import json
import re
import threading
from collections.abc import Callable
from subprocess import Popen
from typing import Protocol, TypedDict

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


@dataclass(frozen=True, repr=False)
class NativeCLIInput:
    """Logical input the CLI adapter encodes in its supported input format."""
    message_id: str
    text: str
    history_instruction: str = ""


@dataclass(frozen=True, repr=False)
class NativeInputReceipt:
    """The CLI's echo of the submitted top-level user message."""
    message_id: str
    session_id: str
    text: str


@dataclass(frozen=True, repr=False)
class NativeObservation:
    """One full top-level host frame, without transport or private reasoning."""
    session_id: str
    message_id: str
    kind: str
    blocks: tuple[dict, ...]


@dataclass(frozen=True, repr=False)
class NativeObservationGap:
    """One top-level host output frame lacking at least one source identifier."""
    session_id: str | None
    message_id: str | None
    kind: str
    blocks: tuple[dict, ...]


@dataclass(frozen=True)
class Final:
    """The runtime's own end-of-turn indication. Exactly one per turn is expected."""
    ok: bool
    error_code: str | None = None


@dataclass(frozen=True)
class HistorySnapshot:
    """Immutable captured ledger, distinct from native consumption/coverage proof.

    payload is immutable JSON; digest binds its canonical form. Source object
    field order is retained for existing provider digests. Accessors decode fresh
    copies so callers cannot mutate nested lists/dictionaries or the digest.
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
    def owned_context_updates(self) -> list[dict]:
        """Explicit validated app declarations, including an active update."""
        return json.loads(self.payload)["owned_context_updates"]

    @property
    def cli_public_sources(self) -> list[dict]:
        """Validated ordinary CLI history facts, independent of provider captures."""
        return json.loads(self.payload).get("cli_public_sources", [])

    @property
    def continuation(self) -> dict:
        """Exact compatible v3 source or v2 presentation; never a readiness ack."""
        if not self.complete:
            from ..context import NativeHistoryUnavailable
            raise NativeHistoryUnavailable()
        document = json.loads(self.payload)
        if document.get("continuation_source_only"):
            from ..context import NativeHistoryUnavailable
            raise NativeHistoryUnavailable()
        if document.get("continuation") is not None:
            return document["continuation"]
        return {"version": 2, "provider": document["provider"],
                "responses": [segment["response"] for segment in document["private_segments"]]}


class PublicEntry(TypedDict, total=False):
    """An explicit inert public envelope; context.public_entry validates fields."""
    turn: int
    type: str
    text: str
    call_id: str
    name: str
    arguments: dict
    result: object
    outcome: str
    status: str
    error_code: str


class OwnedContextUpdate(TypedDict):
    """Trusted app context, declared separately from user/domain text."""
    turn: int
    text: str


class NativeContextBinding(TypedDict):
    turn: int
    user_message_index: int
    update_message_index: int


@dataclass(frozen=True, init=False, repr=False)
class NativeCapture:
    """Immutable projected request and full response body, never transport state.

    The native adapter proves normalization and exact user/context placement.
    This container validates its structural boundary and preserves literal data.
    """
    payload: bytes = field(repr=False)

    def __init__(self, *, model: str, projected_prefix: dict, source_response: dict,
                 context_updates: tuple[OwnedContextUpdate, ...] = (),
                 context_bindings: tuple[NativeContextBinding, ...] = (),
                 account_binding: str | None = None,
                 provider: str | None = None, wire_format: str | None = None):
        pair = provider, wire_format
        if pair == (None, None):
            version, policy_key, items_key = 1, "system", "messages"
            policy_types = (str, list)
        elif pair == ("openai", "openai-native-v1"):
            version, policy_key, items_key = 2, "instructions", "input"
            policy_types = (str,)
        else:
            raise ValueError("invalid native capture provider pair")
        if account_binding is not None and (
                not isinstance(account_binding, str)
                or re.fullmatch(r"native-account-v1:sha256:[0-9a-f]{64}", account_binding) is None):
            raise ValueError("invalid native account binding")
        if (not isinstance(model, str) or not model or not isinstance(projected_prefix, dict)
                or set(projected_prefix) != {policy_key, "tools", items_key}
                or not isinstance(projected_prefix[policy_key], policy_types)
                or not isinstance(projected_prefix["tools"], list)
                or not isinstance(projected_prefix[items_key], list)
                or not isinstance(source_response, dict)
                or (version == 2 and not isinstance(source_response.get("output"), list))):
            raise ValueError("invalid native capture envelope")
        updates, bindings = list(context_updates), list(context_bindings)
        turns = []
        for update in updates:
            if (not isinstance(update, dict) or set(update) != {"turn", "text"}
                    or type(update["turn"]) is not int or update["turn"] < 1
                    or not isinstance(update["text"], str)):
                raise ValueError("invalid owned context update")
            turns.append(update["turn"])
        if turns != sorted(set(turns)) or len(bindings) != len(updates):
            raise ValueError("ambiguous native context bindings")
        previous_update_index = -1
        for binding, turn in zip(bindings, turns):
            if (not isinstance(binding, dict)
                    or set(binding) != {"turn", "user_message_index", "update_message_index"}
                    or binding["turn"] != turn or type(binding["turn"]) is not int
                    or type(binding["user_message_index"]) is not int
                    or type(binding["update_message_index"]) is not int
                    or not previous_update_index < binding["user_message_index"] < binding["update_message_index"]
                       < len(projected_prefix[items_key])):
                raise ValueError("invalid native context binding")
            previous_update_index = binding["update_message_index"]
        document = {"version": version, "model": model, "projected_prefix": projected_prefix,
                    "source_response": source_response, "context_updates": updates,
                    "context_bindings": bindings}
        if version == 2:
            document.update(provider=provider, wire_format=wire_format)
        if account_binding is not None:
            document["account_binding"] = account_binding
        object.__setattr__(self, "payload", json.dumps(
            document, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
            allow_nan=False).encode("utf-8"))

    @classmethod
    def from_dict(cls, data: dict) -> "NativeCapture":
        required = {"version", "model", "projected_prefix", "source_response",
                    "context_updates", "context_bindings"}
        if (not isinstance(data, dict) or type(data.get("version")) is not int
                or data["version"] not in (1, 2)):
            raise ValueError("invalid native capture version")
        if data["version"] == 2:
            required |= {"provider", "wire_format"}
            if (data.get("provider"), data.get("wire_format")) != ("openai", "openai-native-v1"):
                raise ValueError("invalid native capture provider pair")
        if set(data) not in (required, required | {"account_binding"}):
            raise ValueError("invalid native capture version")
        if "account_binding" in data and data["account_binding"] is None:
            raise ValueError("unknown native account binding must be omitted")
        return cls(**{key: value for key, value in data.items() if key != "version"})

    def to_dict(self) -> dict:
        return json.loads(self.payload)

    @property
    def declared_pair(self) -> tuple[str, str] | None:
        """Persisted provenance only; untagged v1 inherits no invented pair."""
        document = self.to_dict()
        return None if document["version"] == 1 else (document["provider"], document["wire_format"])

    @property
    def items(self) -> list[dict]:
        document = self.to_dict()
        return document["projected_prefix"]["messages" if document["version"] == 1 else "input"]

    def user_text(self, index: int) -> str | None:
        """Recognize the variant's app-owned user item without normalization."""
        return self._item_text(index, user=True)

    def update_text(self, index: int) -> str | None:
        """Recognize explicitly bound app context, never discover it from text."""
        return self._item_text(index, user=False)

    def _item_text(self, index: int, *, user: bool) -> str | None:
        document = self.to_dict()
        items = document["projected_prefix"]["messages" if document["version"] == 1 else "input"]
        if type(index) is not int or not 0 <= index < len(items):
            return None
        item = items[index]
        if not isinstance(item, dict) or not isinstance(item.get("content"), str):
            return None
        if document["version"] == 2:
            # D2's projected user shape and the app-owned developer clock shape.
            # Raw vendor text blocks are not interchangeable with these items.
            role = "user" if user else "developer"
            return item["content"] if set(item) == {"role", "content"} and item["role"] == role else None
        # Preserve legacy v1 recognition and serialized bytes, including its
        # existing supported roles for an explicitly indexed context update.
        roles = ("user",) if user else ("system", "developer", "user")
        return item["content"] if item.get("role") in roles else None

    @property
    def account_binding(self) -> str | None:
        """Observed account/origin digest only; absence is unknown, never proof."""
        return self.to_dict().get("account_binding")

    @property
    def model(self) -> str:
        return self.to_dict()["model"]

    @property
    def projected_prefix(self) -> dict:
        return self.to_dict()["projected_prefix"]

    @property
    def source_response(self) -> dict:
        return self.to_dict()["source_response"]

    @property
    def context_updates(self) -> list[OwnedContextUpdate]:
        return self.to_dict()["context_updates"]

    @property
    def context_bindings(self) -> list[NativeContextBinding]:
        return self.to_dict()["context_bindings"]


def native_item_matches(original: dict, observed: dict) -> bool:
    """Native-only equivalences; forward the stored original, never this view.

    A client may omit a reasoning item's id when its encrypted content remains
    exact, add content:null to content-less reasoning, or omit a function call's
    output id while retaining its call_id. Every other field stays exact.
    This helper is deliberately not used by API or v3 source-prefix validation.
    """
    if not isinstance(original, dict) or not isinstance(observed, dict):
        return False
    def exact(value):
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    try:
        if exact(original) == exact(observed):
            return True
        if (original.get("type") == "function_call"
                and all(isinstance(original.get(key), str) and original[key]
                        for key in ("id", "call_id", "name"))
                and isinstance(original.get("arguments"), str)
                and set(observed) == set(original) - {"id"}):
            return exact({key: value for key, value in original.items() if key != "id"}) == exact(observed)
        if (original.get("type") == "reasoning"
                and all(isinstance(original.get(key), str) and original[key]
                        for key in ("id", "encrypted_content"))
                and "summary" in original):
            remaining = {key: value for key, value in original.items() if key != "id"}
            if set(observed) == set(remaining):
                return exact(remaining) == exact(observed)
            if ("content" not in original and set(observed) == set(remaining) | {"content"}
                    and observed["content"] is None):
                return exact(remaining) == exact(
                    {key: value for key, value in observed.items() if key != "content"})
        if (original.get("type") != "reasoning" or "content" in original
                or not {"id", "summary", "encrypted_content"} <= set(original)
                or set(observed) != set(original) | {"content"} or observed["content"] is not None):
            return False
        return exact(original) == exact(
            {key: value for key, value in observed.items() if key != "content"})
    except (TypeError, ValueError):
        return False


class RefreshSnapshot(Protocol):
    def __call__(self, *, provider: str, wire_format: str) -> HistorySnapshot: ...


class AppendSegment(Protocol):
    def __call__(self, *, provider: str, wire_format: str, source_id: str,
                 compatible_runtimes: tuple[str, ...], required_runtimes: tuple[str, ...],
                 response: dict, complete: bool, source_turn: int | None = None,
                 capture: NativeCapture | None = None) -> int: ...


class ImportPublicHistory(Protocol):
    def __call__(self, *, target_turn: int, source_id: str, entries: tuple[PublicEntry, ...],
                 capture_sequences: tuple[int, ...], through_seq: int,
                 refines: tuple[int, ...] = ()) -> int: ...


class AttestHistory(Protocol):
    def __call__(self, *, target_turn: int, source_id: str, complete: bool,
                 segment_sequences: tuple[int, ...], supersedes: int | None = None) -> int: ...


class FinishCapture(Protocol):
    def __call__(self, *, source_id: str, complete: bool, segment_sequences: tuple[int, ...],
                 through_seq: int) -> None: ...


@dataclass(frozen=True, init=False, repr=False)
class InvocationServices:
    """Child-only configuration for the app's scoped tool connection."""
    _invocation_env: bytes = field(repr=False)

    def __init__(self, *, invocation_env: dict[str, str]):
        allowed = {"PA_INVOCATION_ADDRESS", "PA_INVOCATION_TOKEN", "PA_INVOCATION_SCOPE"}
        if set(invocation_env) != allowed or any(not isinstance(v, str) or not v
                                                for v in invocation_env.values()):
            raise ValueError("invalid native invocation configuration")
        object.__setattr__(self, "_invocation_env", json.dumps(invocation_env).encode("utf-8"))

    @property
    def invocation_env(self) -> dict[str, str]:
        return json.loads(self._invocation_env)


@dataclass(frozen=True, init=False, repr=False)
class NativeServices(InvocationServices):
    """Private launch-bound callbacks for native HTTP capture."""
    refresh_snapshot: RefreshSnapshot = field(repr=False)
    append_segment: AppendSegment = field(repr=False)
    import_public_history: ImportPublicHistory = field(repr=False)
    attest_history: AttestHistory = field(repr=False)
    finish_capture: FinishCapture = field(repr=False)
    # Non-admitting inspection remains valid during drain until revocation or
    # settlement; the runner binds the latest snapshot to this launch.
    inspect_snapshot: RefreshSnapshot | None = field(default=None, repr=False)

    def __init__(self, *, invocation_env: dict[str, str], refresh_snapshot: RefreshSnapshot,
                 append_segment: AppendSegment, import_public_history: ImportPublicHistory,
                 attest_history: AttestHistory, finish_capture: FinishCapture,
                 inspect_snapshot: RefreshSnapshot | None = None):
        super().__init__(invocation_env=invocation_env)
        for name, callback in (("refresh_snapshot", refresh_snapshot), ("append_segment", append_segment),
                               ("import_public_history", import_public_history),
                               ("attest_history", attest_history), ("finish_capture", finish_capture)):
            if not callable(callback):
                raise ValueError("native service requires a callback")
            object.__setattr__(self, name, callback)
        if inspect_snapshot is not None and not callable(inspect_snapshot):
            raise ValueError("native inspection requires a callback")
        object.__setattr__(self, "inspect_snapshot", inspect_snapshot)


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
    native_services: InvocationServices | None = field(default=None, repr=False)
    # Trusted app clock for this launch, separate from the user input.
    context_update: str = ""
    native_input: NativeCLIInput | None = field(default=None, repr=False)


@dataclass(frozen=True)
class Launch:
    """What ``launch`` returns: arguments, added environment, and per-turn files the driver removes at the end."""
    argv: list[str]
    env: dict[str, str] = field(default_factory=dict, repr=False)
    files: tuple[Path, ...] = ()
    command_prefix: tuple[str, ...] = ()
    close: Callable[[], None] | None = field(default=None, repr=False, compare=False)
    # Native controllers use the owned pipes. Leave signaling and reaping to the runner,
    # including Popen.poll(), which can reap the leader.
    drive: Callable[[Popen, str, Callable[[Text], None], "Cancellation"], Final] | None = field(
        default=None, repr=False, compare=False)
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

    def parse(
        self, line: str,
    ) -> list[Text | Native | NativeInputReceipt | NativeObservation | NativeObservationGap | Final]:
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
