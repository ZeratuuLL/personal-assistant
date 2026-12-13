"""Turn driver: one turn at a time per conversation, with one final outcome each.

A user request launches its runtime exactly once; nothing here retries or resends.
The outcome follows fixed rules (``_outcome``): only one ``Final(ok=True)`` together
with exit code 0 completes a turn, and reply text never implies success. A
conversation's lock is held from the turn's first record to its ``end`` record.

A turn launches with the model and effort saved in the conversation's metadata at
that moment and resumes the saved native session, so settings changed between
turns (``Turns.when_idle``) take effect on the next turn of the same session and
never on one already running. The ``launch`` record keeps what the turn ran with.

Reply text is delivered as it arrives but kept in memory until the turn ends. Only
a completed turn saves it, as ``reply`` in its ``end`` record, so the reply and its
outcome are one append. A failed, cancelled or interrupted turn, and a server that
dies mid-reply, leave the user message and no reply text.

Each ``user`` and ``end`` record names who owns the next turn (``next_actor``): a
user message hands it to the agent, and only a completed turn hands it back to the
user. A turn that did not complete also saves the reason shown for it (``REASONS``).

``recover`` runs once at startup, before the listener opens: every turn left open
by an earlier server is closed as interrupted and never relaunched, and its
runtime group is ended only when the recorded child identity still matches.

Task-tool events: ``EventSink`` is one loopback listener. Each turn gets a random
token; a tool server started for the turn writes ``{"sink": 1, "token": TOKEN}`` and
then one event per line (``packages/domain_api/events.py``). They go on the turn's
stream as ``tool_progress`` (a call started), ``tool_readiness`` (``message`` says
what a person must do now) and ``tool_result`` (``status``), each with ``turn`` and
``call_id``. A turn that ends by itself first waits, at most ``DRAIN_SECONDS``, for
its tool server's connection to close, so a result written as the runtime exits
comes before the final event. Bridge turns also wait within that bound after a
stop so a drained sink can be certified. A stop accepted before the outcome is
decided controls the outcome. A call still open then is ended as ``lost``, or ``cancelled`` when the turn was stopped. Display events are
not saved by default; structured runtime calls/results and usage are saved as they arrive.
Ordinary native CLI text observations and app-owned tool facts also form a local transcript.
Managed drivers return one Final through the same settlement path. Their complete
assistant segments are saved only in successful end.history; Text is UI streaming.
"""
import json
import os
import queue
import secrets
import select
import shutil
import signal
import socket
import sys
import threading
import time
from contextlib import closing, contextmanager
from pathlib import Path
from subprocess import TimeoutExpired

from . import assistant_mode, cli_history, procs
from .api.usage import summarize
from .context import (NativeHistoryUnavailable, admission_seal_for, build_context, can_continue_native_session,
                      history_digest, history_evidence, invocation_identity_origin, native_history, public_entry,
                      public_history)
from .runtimes.base import (RUNTIME_ERROR_CODES, AssistantMessage, Cancellation, Continuation, Final,
                            InvocationServices, Launch, ManagedCallbacks, ManagedRequest, Native, NativeCapture,
                            NativeInputReceipt, NativeObservation, NativeObservationGap, NativeServices, Text,
                            ToolCall, ToolResult, TurnContext, Usage)
from .store import Store, open_turn

STDERR_KEPT_CHARS = 65536
SINK_ENV, TOKEN_ENV = "PA_EVENT_SINK", "PA_EVENT_TOKEN"
DRAIN_SECONDS = 5.0
NATIVE_HISTORY_PAIRS = frozenset({("anthropic", "anthropic-native-v1"), ("openai", "openai-native-v1")})
ORDINARY_CLIS = frozenset({"claude-code-local", "codex-local"})

# The reason shown for a turn that did not complete: by error code for a failed turn, by status
# for an interrupted one. It is saved in the ``end`` record and sent with the final event.
REASONS = {
    "runtime_not_installed": "runtime not installed",
    "runtime_not_logged_in": "login required",
    "model_or_effort_rejected": "model or effort rejected",
    "effort_unsupported": "model or effort rejected",
    "runtime_failed": "runtime failed",
    "context_limit_exceeded": "context limit exceeded",
    "api_key_required": "API key required",
    "api_key_rejected": "API key rejected",
    "session_unavailable": "runtime session unavailable",
    "interrupted": "turn interrupted",
}


class Busy(Exception):
    """The conversation already has a turn in progress."""


class _Turn:
    def __init__(self, conversation_id: str, number: int):
        self.conversation_id = conversation_id
        self.number = number
        self.events: queue.Queue = queue.Queue()
        self.guard = threading.Lock()   # orders stop requests against the spawn
        self.stop: str | None = None    # "cancelled" or "interrupted" once requested
        self.proc = None
        self.drive_cleanup: threading.Event | None = None
        self.drive_cleanup_failed = False
        self.cancel = Cancellation()
        self.driver_done = False
        self.history: list[dict] | None = None
        self.pending: set[str] = set()
        self.children: list[dict] = []
        self.meta: dict = {}
        self.native_context: TurnContext | None = None
        self.native: dict = {}
        self.native_pair: tuple[str, str] | None = None
        self.native_cli = False
        self.cli_input = None
        self.cli_receipt: NativeInputReceipt | None = None
        self.cli_input_accepted = False
        self.cli_input_refused = False
        self.cli_observations: set[str] = set()
        self.codex_input = None
        self.codex_thread = None
        self.codex_transport = None
        self.native_tool_start = None
        self.native_tool_calls: set[str] = set()
        self.invocation_server = None
        self.invocation_unregister = None
        self.launch_id = secrets.token_hex(16)
        self.launch_acknowledged = False
        self.invocation_scope = {"conversation_id": conversation_id, "turn": number, "launch_id": self.launch_id}
        self.launch_close = None
        self.native_service_key = None
        self.native_capture_proof = None
        self.native_preflight = False
        self.managed_preflight = False
        self.managed_callback_count = 0
        self.user_record = None
        self.reply: list[str] = []      # exact chunks enqueued as public text events
        self.done = threading.Event()
        self.settled = False            # the outcome is decided; a stop request no longer changes it
        self.token: str | None = None   # the turn's place at the event sink
        self.files: tuple = ()          # per-turn files to remove when the turn ends
        self.calls: set | None = set()  # tool calls that started and have no result; None once settled
        self.calls_guard = threading.Lock()

    @property
    def scoped_invocations(self) -> bool:
        return self.native_cli or self.native_pair is not None

    def tool_event(self, event: dict) -> None:
        """Put one task-tool event on the stream: a call's start, its readiness sentence or its result."""
        kind, call_id = event["kind"], event["call_id"]
        data = {"turn": self.number, "call_id": call_id}
        with self.guard:
            if (not self.settled and self.native_tool_start is not None
                    and kind == "progress" and event.get("stage") == "started"
                    and call_id not in self.native_tool_calls):
                self.native_tool_start(call_id)
                self.native_tool_calls.add(call_id)
        with self.calls_guard:
            if self.calls is None or self.stop or (kind == "progress" and event["stage"] != "started"):
                return
            if kind == "result":
                self.calls.discard(call_id)
                data["status"] = event["status"]
            else:
                self.calls.add(call_id)
                if kind == "readiness":
                    data["message"] = event["message"]
            self.events.put((f"tool_{kind}", data))

    def settle_calls(self, status: str) -> None:
        """End every call still open as ``status``; nothing of the tool server is shown after this."""
        with self.calls_guard:
            for call_id in sorted(self.calls):
                self.events.put(("tool_result", {"turn": self.number, "call_id": call_id, "status": status}))
            self.calls = None


class _InvocationLedger:
    """One fsynced record binds execution deduplication and its public fact.

    Private invocation identity is a sibling of the public envelope, excluded by
    public_entry. Never acknowledge a separate private begin before its call fact.
    """

    def __init__(self, store: Store, turn: _Turn):
        self.store, self.turn = store, turn

    def lookup(self, execution_id):
        with self.turn.guard:
            return self._lookup(execution_id)

    def _lookup(self, execution_id):
        return next((record["invocation"] for record in reversed(self.store.records(self.turn.conversation_id))
                     if record.get("invocation", {}).get("execution_id") == execution_id), None)

    def commit(self, record):
        turn = self.turn
        with turn.guard:
            if turn.settled or (turn.driver_done and record["phase"] != "result"):
                raise RuntimeError("invocation owner ended")
            origin = invocation_identity_origin(record)
            if origin is None:
                raise ValueError("invalid invocation identity origin")
            prior = self._lookup(record["execution_id"])
            if prior == record:
                return
            call_id = record["binding"]["host_call_id"]
            if record["binding"] != {**turn.invocation_scope, "host_call_id": call_id}:
                raise ValueError("invocation binding mismatch")
            if record["phase"] == "begin":
                if (turn.stop or prior is not None or call_id in turn.pending
                        or (turn.scoped_invocations and not turn.launch_acknowledged)):
                    raise RuntimeError("invocation begin refused")
                fields = {"call_id": call_id, "name": record["name"], "arguments": record["arguments"]}
                kind = "tool_call"
            elif record["phase"] == "result":
                if prior is None or prior["phase"] != "begin":
                    raise RuntimeError("invocation result refused")
                if invocation_identity_origin(prior) != origin:
                    raise ValueError("invocation identity origin changed")
                fields = {"call_id": call_id, "result": record["result"], "outcome": record["outcome"]}
                kind = "tool_result"
            else:
                raise ValueError("invalid invocation phase")
            self.store.append(turn.conversation_id, turn.number, kind, **fields, invocation=record)
            if kind == "tool_call":
                turn.pending.add(call_id)
            else:
                turn.pending.discard(call_id)


class EventSink:
    """The loopback listener for task-tool events; see the module text."""

    def __init__(self):
        self._server = socket.create_server(("127.0.0.1", 0))
        self.address = f"127.0.0.1:{self._server.getsockname()[1]}"
        self._turns: dict[str, _Turn] = {}
        # Every accepted connection not yet read to its end -> its token, or None until its first line is read.
        self._open: dict[socket.socket, str | None] = {}
        self._marks: dict[str, bool] = {}           # outstanding markers and whether each was read
        self._changed = threading.Condition()
        threading.Thread(target=self._accept, daemon=True).start()

    def open(self, turn: _Turn) -> str:
        token = secrets.token_hex(16)
        self._turns[token] = turn
        return token

    def drain(self, token: str, stopped, *, certify=False) -> bool:
        """Confirm a sent marker was read and this turn's connections are drained.

        Once the marker is read, every earlier connection has been accepted and
        counted. A bridge uses the bounded wait even if Stop has been received.
        """
        deadline, mark = time.monotonic() + DRAIN_SECONDS, secrets.token_hex(8)
        with self._changed:
            self._marks[mark] = False
        sent = False
        try:
            with socket.create_connection(self._server.getsockname(), max(0.0, deadline - time.monotonic())) as marker:
                marker.settimeout(max(0.0, deadline - time.monotonic()))
                marker.sendall((json.dumps({"mark": mark}) + "\n").encode("utf-8"))
                sent = True
        except OSError:
            pass  # Without a marker, wait for counted connections but cannot certify.

        def drained():
            return (not sent or self._marks[mark]) and not any(
                owner in (None, token) for owner in self._open.values())

        with self._changed:
            self._changed.wait_for(lambda: (not certify and stopped()) or drained(),
                                   max(0.0, deadline - time.monotonic()))
            confirmed = sent and (certify or not stopped()) and drained()
            del self._marks[mark]
        self._turns.pop(token, None)
        return confirmed

    def wake(self) -> None:
        with self._changed:
            self._changed.notify_all()

    def _accept(self) -> None:
        while True:
            connection, _ = self._server.accept()
            with self._changed:  # counted here, before its reader runs
                self._open[connection] = None
            threading.Thread(target=self._read, args=(connection,), daemon=True).start()

    def _read(self, connection: socket.socket) -> None:
        try:
            with connection, connection.makefile("r", encoding="utf-8") as reader:
                try:
                    hello = json.loads(reader.readline() or "{}")
                except json.JSONDecodeError:
                    return
                if not isinstance(hello, dict):
                    return
                token, turn = hello.get("token"), self._turns.get(hello.get("token"))
                if turn is None:
                    mark = hello.get("mark")
                    with self._changed:
                        if isinstance(mark, str) and mark in self._marks:
                            self._marks[mark] = True
                    return
                with self._changed:
                    self._open[connection] = token
                for line in reader:
                    turn.tool_event(json.loads(line))
        finally:
            with self._changed:
                del self._open[connection]
                self._changed.notify_all()


def _classified(code) -> str:
    return code if code in RUNTIME_ERROR_CODES else "runtime_failed"


def _outcome(stop, finals, exit_code, exit_error) -> tuple[str, str | None]:
    if stop:
        return stop, None
    if len(finals) == 1:
        final = finals[0]
        if final.ok and exit_code == 0:
            return "completed", None
        if not final.ok and final.error_code:
            return "failed", _classified(final.error_code)
    return "failed", _classified(exit_error())


def _ending(status: str, error_code: str | None = None, reply: str = "") -> dict:
    """Fields of a turn's ``end`` record; only a completed turn keeps a reply and returns the turn to the user."""
    fields = {"status": status}
    if error_code:
        fields["error_code"] = error_code
    reason = REASONS[error_code] if error_code else REASONS.get(status)
    if reason:
        fields["reason"] = reason
    if status == "completed":
        fields["reply"] = reply
    fields["next_actor"] = "user" if status == "completed" else "agent"
    return fields


class Turns:
    def __init__(self, store: Store, cwd: str, lookup):
        self.store = store
        self.cwd = cwd
        self.lookup = lookup            # runtime name -> description or None
        self._guard = threading.Lock()
        # Per conversation: the turn lock, and an entry lock that orders turn starts against ``when_idle``.
        self._locks: dict[str, tuple[threading.Lock, threading.Lock]] = {}
        self._running: dict[str, _Turn] = {}
        self.sink = EventSink()

    def _conversation_locks(self, conversation_id: str) -> tuple[threading.Lock, threading.Lock]:
        with self._guard:
            return self._locks.setdefault(conversation_id, (threading.Lock(), threading.Lock()))

    def when_idle(self, conversation_id: str, change):
        """Run ``change()`` between turns and return its result; ``Busy`` while a turn is in progress.

        No turn of this conversation starts while ``change`` runs: a turn sent at
        that moment waits for it and then launches with what it saved.
        """
        lock, entry = self._conversation_locks(conversation_id)
        with entry:
            if lock.locked():
                raise Busy(conversation_id)
            return change()

    def start(self, conversation_id: str, text: str) -> queue.Queue:
        """Record the user message and run the turn; events arrive on the returned queue, then None."""
        lock, entry = self._conversation_locks(conversation_id)
        with entry:  # the turn lock is only ever taken here, so ``when_idle`` can rely on its state
            acquired = lock.acquire(blocking=False)
        if not acquired:
            raise Busy(conversation_id)
        try:
            saved = self.store.records(conversation_id)
            turn = _Turn(conversation_id, saved[-1]["turn"] + 1 if saved else 1)
            turn.meta = self.store.meta(conversation_id)
            user = self.store.append(conversation_id, turn.number, "user", text=text, next_actor="agent",
                                     **{key: turn.meta[key] for key in ("runtime", "model", "effort")})
            turn.user_record = dict(user)
            with self._guard:
                self._running[conversation_id] = turn
        except BaseException:
            lock.release()
            raise
        turn.events.put(("turn_started", {"seq": user["seq"], "turn": turn.number}))
        threading.Thread(target=self._run, args=(turn, text, lock), daemon=True).start()
        return turn.events

    def cancel(self, conversation_id: str) -> bool:
        """Cancel the running turn and return once its final record is written; False when none runs."""
        return self._stop(conversation_id, "cancelled")

    def interrupt(self, conversation_id: str) -> bool:
        """Stop the running turn because its only listener left; it ends as interrupted, never as completed."""
        return self._stop(conversation_id, "interrupted")

    def shutdown(self) -> None:
        """Close every running turn as interrupted before the server exits."""
        with self._guard:
            running = list(self._running)
        for conversation_id in running:
            self._stop(conversation_id, "interrupted")

    def _stop(self, conversation_id: str, status: str) -> bool:
        with self._guard:
            turn = self._running.get(conversation_id)
        if turn is None:
            return False
        stop_error = None
        with turn.guard:
            accepted = not turn.settled     # a stop is accepted until the outcome is decided
            if accepted and turn.stop is None:
                turn.stop = status
                try:
                    self.store.append(turn.conversation_id, turn.number, "stop", status=status)
                except Exception as error:
                    stop_error = error  # Still stop owned work if durable acknowledgment fails.
            proc = turn.proc
            drive_cleanup = turn.drive_cleanup
        if accepted:
            turn.cancel.cancel()
            self.sink.wake()
            if proc is not None:
                if drive_cleanup is None:
                    procs.terminate(proc)
                else:
                    self._stop_driven_child(turn, proc, drive_cleanup)
        turn.done.wait()
        if stop_error is not None:
            raise stop_error
        return accepted

    def _run(self, turn: _Turn, text: str, lock: threading.Lock) -> None:
        authority_seal = None
        invocations_drained = False
        authority_budget = DRAIN_SECONDS

        def authority_step(step):
            nonlocal authority_budget
            started = time.monotonic()
            try:
                return step(authority_budget)
            finally:
                authority_budget = max(0.0, authority_budget - (time.monotonic() - started))

        def close_invocations():
            nonlocal authority_seal, invocations_drained
            try:
                if scoped_launch:
                    authority_seal = authority_step(turn.invocation_server.authority.seal)
            finally:
                invocations_drained = authority_step(lambda timeout: turn.invocation_server.close(timeout=timeout))

        try:
            status, error_code = self._drive(turn, text)
        except Exception as error:
            # Driver exceptions may contain credentials or provider response bodies.
            print("Agent turn failed.", file=sys.stderr)
            turn.cancel.cancel()
            code = "session_unavailable" if isinstance(error, NativeHistoryUnavailable) else "runtime_failed"
            status, error_code = turn.stop or "failed", None if turn.stop else code
        finally:
            # Close admission immediately, but keep results of admitted calls
            # writable until the authority has drained and settlement begins.
            with turn.guard:
                turn.driver_done = True
                scoped = turn.scoped_invocations
                scoped_launch = scoped and turn.launch_acknowledged
            cleanup_failed = turn.drive_cleanup_failed
            if cleanup_failed:
                print("Agent turn cleanup failed.", file=sys.stderr)
            # Resource closers may drain callbacks, so never hold the turn guard.
            closers = []
            if turn.invocation_server is not None:
                authority = turn.invocation_server.authority
                if scoped:
                    closers.append(lambda: authority_step(authority.request_stop))
                else:
                    closers.append(authority.cancel_all)
            closers.extend(lambda child=child: procs.terminate_owned(child) for child in turn.children)
            if turn.proc is not None:
                proc = turn.proc
                if turn.drive_cleanup is None:
                    closers.append(lambda: procs.terminate(proc))
                else:
                    def reap_native_child():
                        if not self._reap_driven_child(turn, proc):
                            raise RuntimeError("native child cleanup unconfirmed")
                    closers.append(reap_native_child)
                closers.extend(stream.close for stream in (proc.stdin, proc.stdout, proc.stderr))
            if turn.invocation_server is not None:
                close_server = close_invocations if scoped else turn.invocation_server.close
                closers.extend((close_server, turn.invocation_unregister))
            if turn.launch_close is not None:
                closers.append(turn.launch_close)
                turn.launch_close = None
            for close in closers:
                try:
                    close()
                except Exception:
                    cleanup_failed = True
                    print("Agent turn cleanup failed.", file=sys.stderr)
            with turn.guard:
                turn.proc = None
                turn.native_service_key = None
            if cleanup_failed:
                turn.native_capture_proof = None
                if not turn.stop:
                    status, error_code = "failed", "runtime_failed"
        sink_drained = False
        if turn.token is not None:
            sink_drained = self.sink.drain(turn.token, lambda: turn.stop is not None, certify=scoped_launch)
        with turn.guard:  # decided once: an accepted stop is the outcome, never a completion
            if turn.stop:
                status, error_code = turn.stop, None
            turn.settled = True
        turn.settle_calls("lost" if status in ("completed", "failed") else "cancelled")
        for path in turn.files:
            try:
                Path(path).unlink(missing_ok=True)
            except OSError:
                cleanup_failed = True
                print("Agent turn cleanup failed.", file=sys.stderr)
                if not turn.stop:
                    status, error_code = "failed", "runtime_failed"
        with turn.guard:
            records = self.store.records(turn.conversation_id)
            self._settle_tool_results(turn, records)
            witness_seq = None
            if scoped_launch and status in ("cancelled", "interrupted"):
                records, witness_seq = self._append_native_text_witness(turn, records)
                cleanup_failed = cleanup_failed or witness_seq is None
            ending = _ending(status, error_code, "".join(turn.reply))
            if status == "completed" and turn.history is not None:
                ending["history"] = turn.history
                ending["reply"] = "".join(item["text"] for item in turn.history if item["type"] == "assistant")
            if turn.invocation_server is not None:
                seal = None
                if (authority_seal is not None and invocations_drained is True
                        and sink_drained is True and not cleanup_failed):
                    seal = self._append_admission_seal(turn, records, authority_seal)
                    if seal is not None:
                        records.append(seal)
                if turn.cli_input_accepted and not turn.cli_input_refused:
                    try:
                        self.store.set_native(turn.conversation_id, turn.native, runtime=turn.meta["runtime"],
                                              input_accepted_through_turn=turn.number)
                        provisional = {"seq": records[-1]["seq"] + 1, "turn": turn.number, "type": "end", **ending}
                        proof = cli_history.terminal_evidence(records, turn.number, provisional)
                        if proof is not None:
                            ending["native_cli_history"] = proof
                    except (OSError, KeyError, TypeError, ValueError):
                        print("Agent CLI history settlement unconfirmed.", file=sys.stderr)
                if seal is not None and status == "completed" and turn.codex_transport is not None:
                    ending["codex_input_transport"] = turn.codex_transport
                ending["history_evidence"] = self._native_history_evidence(turn, ending, records, seal, witness_seq)
                if "codex_input_transport" in ending:
                    provisional = {"seq": records[-1]["seq"] + 1, "turn": turn.number, "type": "end", **ending}
                    if admission_seal_for([*records, provisional], turn.number, ordinary_cli=True) is None:
                        ending.pop("codex_input_transport")
                        ending["history_evidence"] = self._native_history_evidence(turn, ending, records, seal)
                if (status == "completed" and turn.codex_input and turn.codex_input["mode"] in ("bootstrap", "handoff")
                        and "codex_input_transport" not in ending):
                    status, error_code = "failed", "session_unavailable"
                    ending = _ending(status, error_code)
                    ending["history_evidence"] = self._native_history_evidence(turn, ending, records, seal)
            elif self._before_native_entry(turn, records, cleanup_failed):
                ending["pre_launch"] = True
                provisional = {"seq": records[-1]["seq"] + 1, "turn": turn.number, "type": "end", **ending}
                source = [row for row in records if row["turn"] == turn.number] if turn.native_cli else records
                ending["history_evidence"] = history_evidence(
                    [*source, provisional], turn=turn.number, source_id="native-preflight:" + turn.launch_id,
                    complete=True, segment_sequences=())
            else:
                preflight = self._preflight_evidence(turn, ending, cleanup_failed)
                if preflight is not None:
                    ending["history_evidence"] = preflight
            end = self.store.append(turn.conversation_id, turn.number, "end", **ending)
        usage = summarize(self.store.records(turn.conversation_id))
        # The turn is over once its end record is saved: free the conversation before the client
        # hears the outcome, so what it sends next (a turn, a settings change) is not refused as busy.
        with self._guard:
            del self._running[turn.conversation_id]
        lock.release()
        turn.done.set()
        if status != "interrupted":  # a stopping server sends no final event
            turn.events.put((f"turn_{status}", {
                **{key: end[key] for key in ("seq", "turn", "next_actor", "error_code", "reason") if key in end},
                "usage": usage["turns"].get(turn.number), "conversation_usage": usage["conversation"]}))
        turn.events.put(None)

    def _settle_tool_results(self, turn: _Turn, records: list[dict]) -> None:
        calls = {record["call_id"] for record in records
                 if record["turn"] == turn.number and record["type"] == "tool_call"}
        results = {record["call_id"] for record in records
                   if record["turn"] == turn.number and record["type"] == "tool_result"}
        unresolved = calls - results
        for call_id in sorted(unresolved):
            records.append(self.store.append(turn.conversation_id, turn.number, "tool_result",
                                             **_uncertain_fields(records, turn.number, call_id)))
        if turn.history is not None:
            # An acknowledgment can fail after the result reaches disk. Reconcile
            # it and the new uncertainties in the same order as the durable log.
            reconciled = unresolved | (calls & turn.pending)
            turn.history.extend(public_entry(record) for record in records
                                if record["turn"] == turn.number and record["type"] == "tool_result"
                                and record["call_id"] in reconciled)

    def _append_native_text_witness(self, turn: _Turn, records: list[dict]) -> tuple[list[dict], int | None]:
        through_seq = records[-1]["seq"]
        kind = "native_text_witness"
        fields = {"version": 1, "launch_id": turn.launch_id, "scope": dict(turn.invocation_scope),
                  "chunks": list(turn.reply), "through_seq": through_seq}
        expected = {"seq": through_seq + 1, "turn": turn.number, "type": kind, **fields}
        saved = None
        try:
            receipt_digest = history_digest(expected)
            records_digest = history_digest([*records, expected])
            receipt = self.store.append(turn.conversation_id, turn.number, kind, **fields)
            saved = self.store.records(turn.conversation_id)
            if (type(receipt) is dict and history_digest(receipt) == receipt_digest
                    and history_digest(saved) == records_digest):
                return saved, through_seq + 1
        except Exception:
            pass
        # A failed acknowledgment can leave a durable row. Keep it without certifying it.
        turn.native_capture_proof = None
        print("Agent native text witness write unconfirmed.", file=sys.stderr)
        return saved if saved is not None else self.store.records(turn.conversation_id), None

    def _append_admission_seal(self, turn: _Turn, records: list[dict], receipt: dict) -> dict | None:
        launches = [record for record in records if record["turn"] == turn.number and record["type"] == "launch"]
        scope = turn.invocation_scope
        if turn.native_cli:
            launch_kind = {"native_cli": True}
        else:
            provider, wire_format = turn.native_pair
            launch_kind = {"native_pair": {"provider": provider, "wire_format": wire_format}}
        if (len(launches) != 1 or launches[0].get("invocation_scope") != scope
                or launches[0].get("launch_id") != turn.launch_id
                or any(launches[0].get(key) != value for key, value in launch_kind.items())
                or receipt["scope"] != scope or receipt["drained"] is not True):
            return None
        admitted = {}
        for record in records:
            if record["turn"] != turn.number or record["type"] not in ("tool_call", "tool_result"):
                continue
            invocation = record.get("invocation")
            origin = invocation_identity_origin(invocation)
            if record["type"] == "tool_call":
                if origin is None or (not turn.native_cli and origin != "native") or invocation.get("phase") != "begin":
                    return None
                identity = invocation.get("execution_id")
                if (not isinstance(identity, str) or identity in admitted
                        or invocation.get("binding") != {**scope, "host_call_id": record["call_id"]}):
                    return None
                admitted[identity] = origin
            elif ((invocation is not None or turn.native_cli)
                  and (origin is None or admitted.get(invocation.get("execution_id")) != origin)):
                return None
        if sorted(admitted) != receipt["admitted"]:
            return None
        return self.store.append(turn.conversation_id, turn.number, "admission_seal",
                                 launch_id=turn.launch_id,
                                 seal={"version": 1, **receipt, "through_seq": records[-1]["seq"]})

    @staticmethod
    def _native_history_evidence(turn: _Turn, ending: dict, records: list[dict], seal: dict | None,
                                 witness_seq: int | None = None) -> dict:
        provisional = {"seq": records[-1]["seq"] + 1, "turn": turn.number, "type": "end", **ending}
        sources = [*records, provisional]
        proof = turn.native_capture_proof
        if proof is None or proof["through_seq"] != records[-1]["seq"]:
            incomplete = history_evidence(
                sources, turn=turn.number, source_id=turn.launch_id, complete=False,
                segment_sequences=[r["seq"] for r in records if r["type"] == "private_segment"
                                   and r.get("source_turn", r["turn"]) == turn.number])
            # Bind the real seal reference even in the provisional end. The
            # evidence manifest is excluded when taking the end's source digest.
            provisional["history_evidence"] = incomplete
            if proof is None or seal is None or records[-1] is not seal:
                return incomplete
            proof_fence = proof["through_seq"]
            # Only this acknowledged runner observation may intervene before the seal,
            # and only for already-complete capture at its immediate predecessor.
            if proof["complete"] and witness_seq == proof_fence + 1:
                proof_fence = witness_seq
            if (seal["seal"]["through_seq"] != proof_fence
                    or seal["seq"] != proof_fence + 1
                    or admission_seal_for(sources, turn.number) != seal["seal"]):
                return incomplete
        return history_evidence(sources, turn=turn.number, source_id=proof["source_id"], complete=proof["complete"],
                                segment_sequences=proof["segment_sequences"])

    @staticmethod
    def _before_native_entry(turn: _Turn, records: list[dict], cleanup_failed: bool) -> bool:
        if (not turn.native_preflight or cleanup_failed or turn.user_record is None or turn.children
                or turn.pending or turn.history is not None or turn.reply or turn.token is not None
                or turn.native_context is not None or turn.native_capture_proof is not None):
            return False
        expected = [turn.user_record]
        if turn.stop:
            expected.append({"seq": turn.user_record["seq"] + 1, "turn": turn.number,
                             "type": "stop", "status": turn.stop})
        return [record for record in records if record["turn"] == turn.number] == expected

    def _drive(self, turn: _Turn, text: str) -> tuple[str, str | None]:
        meta = turn.meta
        runtime = self.lookup(meta["runtime"])
        if callable(getattr(runtime, "run", None)):
            return self._managed(turn, runtime)
        executable = shutil.which(runtime.executable) if runtime else None
        turn.native_preflight = True
        if not executable:
            return turn.stop or "failed", None if turn.stop else "runtime_not_installed"
        state = self.store.native_state(turn.conversation_id, meta["runtime"])
        records = self.store.records(turn.conversation_id)
        snapshot = None
        cli_plan = None
        if hasattr(runtime, "history_wire_format"):
            pair = (getattr(runtime, "provider", None), runtime.history_wire_format)
            if not all(isinstance(value, str) for value in pair) or pair not in NATIVE_HISTORY_PAIRS:
                raise NativeHistoryUnavailable()
            turn.native_pair = pair
        turn.native_cli = meta["runtime"] in ORDINARY_CLIS and turn.native_pair is None
        if turn.native_pair is not None:
            if not callable(getattr(runtime, "launch", None)):
                raise NativeHistoryUnavailable()
            # Preparation can establish missing source evidence. An incomplete
            # snapshot is never permission for the mandatory gateway to forward.
            snapshot = self.store.snapshot(
                turn.conversation_id, provider=turn.native_pair[0], runtime=meta["runtime"],
                wire_format=turn.native_pair[1], through_seq=records[-1]["seq"],
                through_turn=turn.number - 1)
            delegated = False
            history = snapshot.public_history
        elif turn.native_cli:
            try:
                original_runtime = meta.get("original_runtime", meta["runtime"])
                native = state["data"]
                if meta["runtime"] == "claude-code-local":
                    api_covered = () if native else self._cli_api_coverage(
                        turn, records[:-1], public_history(records[:-1]))
                    cli_plan = cli_history.plan_input(
                        records, native, api_covered=api_covered, original_runtime=original_runtime,
                        input_accepted_through_turn=state["input_accepted_through_turn"])
                else:
                    prior = records[:-1]
                    api_covered = self._cli_api_coverage(turn, prior, public_history(prior)) if any(
                        row["type"] == "user" and row.get("runtime", original_runtime) in ("openai-api", "anthropic-api")
                        for row in prior) else ()
                    cli_plan = cli_history.plan_codex_input(
                        records, native, api_covered=api_covered, original_runtime=original_runtime)
            except (KeyError, TypeError, ValueError) as error:
                raise NativeHistoryUnavailable() from error
            delegated = False
            history = []
        else:
            delegated = can_continue_native_session(records, state, meta["runtime"], turn.number,
                                                    meta.get("original_runtime", meta["runtime"]))
            history = [] if delegated else native_history(records, state, runtime=meta["runtime"], current_turn=turn.number)
        if history and not hasattr(runtime, "launch"):
            raise NativeHistoryUnavailable()
        # Preparation below can start owned services before a subprocess exists.
        turn.native_preflight = False
        # Preserve proven empty state before launch makes an untracked legacy state unknown.
        if state["through_turn"] == 0 and state["input_accepted_through_turn"] == 0:
            self.store.set_native(turn.conversation_id, state["data"], runtime=meta["runtime"], through_turn=0)
        if not turn.native_cli:
            turn.native_tool_start = lambda call_id: self.store.append(
                turn.conversation_id, turn.number, "native_tool_start", call_id=call_id)
        turn.token = self.sink.open(turn)
        if turn.native_cli:
            invocation_env = self._open_invocations(turn)
            services = InvocationServices(invocation_env=invocation_env)
        else:
            invocation_env = self._open_invocations(turn)
            services = self._native_services(turn, invocation_env)
        context = TurnContext(turn.conversation_id, turn.number, Path(self.cwd), self.store.root / "turns",
                              self.sink.address, turn.token, history=history,
                              history_through_turn=(state["through_turn"] or 0) if delegated else
                              max((r["turn"] for r in records if r["type"] == "end"), default=0),
                              input_accepted_through_turn=state["input_accepted_through_turn"],
                              native_services=services, snapshot=snapshot,
                              context_update=assistant_mode.context_update() if turn.native_cli else "",
                              native_input=cli_plan.input if cli_plan else None)
        turn.native_context, turn.native = context, dict(state["data"])
        if hasattr(runtime, "launch"):
            launch_with = runtime.launch(meta["model"], meta["effort"], dict(state["data"]), context)
        else:
            launch_with = Launch(runtime.argv(meta["model"], meta["effort"], dict(state["data"])))
        turn.launch_close = launch_with.close
        turn.files = launch_with.files
        drive = launch_with.drive
        if drive is not None and turn.native_pair is None:
            raise NativeHistoryUnavailable()
        argv = [*launch_with.command_prefix, executable, *launch_with.argv]
        env = {**os.environ, **launch_with.env}
        if drive is None:
            env.update(invocation_env)
            env.update({SINK_ENV: self.sink.address, TOKEN_ENV: turn.token})
        else:
            from ..domain_api.invocation_channel import ADDRESS_ENV, SCOPE_ENV, TOKEN_ENV as INVOCATION_TOKEN_ENV

            for key in (ADDRESS_ENV, SCOPE_ENV, INVOCATION_TOKEN_ENV, SINK_ENV, TOKEN_ENV):
                env.pop(key, None)
        env = procs.clean_env(env)
        launch = {"argv": argv, "launch_id": turn.launch_id, **{key: meta[key] for key in ("runtime", "model", "effort")}}
        if turn.native_pair is not None:
            provider, wire_format = turn.native_pair
            launch["native_pair"] = {"provider": provider, "wire_format": wire_format}
        if turn.native_cli:
            launch["native_cli"] = True
        stdin = launch_with.stdin if cli_plan else text
        if cli_plan and meta["runtime"] == cli_history.CODEX:
            if stdin is None and not cli_plan.input.history_instruction:
                stdin = text  # Plain current-question transport does not need adapter serialization.
            launch["codex_input"] = turn.codex_input = cli_history.prepared_codex_input(
                records, cli_plan, stdin, context.context_update)
        elif cli_plan:
            launch["native_input"] = turn.cli_input = cli_history.prepared_input(
                records, cli_plan, stdin, context.context_update)
        if turn.scoped_invocations:
            launch["invocation_scope"] = turn.invocation_scope
        with turn.guard:
            if turn.stop:
                return turn.stop, None
            if cli_plan and self.store.records(turn.conversation_id) != records:
                raise NativeHistoryUnavailable()
            proc = procs.spawn(argv, self.cwd, env)
            turn.proc = proc
            if drive is not None or turn.native_cli:
                turn.drive_cleanup = threading.Event()
            if turn.native_cli:
                turn.drive_cleanup_failed = True  # Until both pipes have reached EOF and the leader is reaped.
            child = procs.identity(proc.pid)
            if drive is not None and (child is None or child["pgid"] != proc.pid):
                raise RuntimeError("native controller process group identity unavailable")
            if child:
                launch["child"] = child
            self.store.append(turn.conversation_id, turn.number, "launch", **launch)
            turn.launch_acknowledged = True

        if drive is not None:
            return self._drive_native_process(turn, proc, drive, text)
        if turn.native_cli:
            return self._drive_ordinary_cli(turn, proc, runtime, context, stdin)

        stderr_tail: list[str] = []
        threads = [threading.Thread(target=_feed, args=(proc, text), daemon=True),
                   threading.Thread(target=_drain, args=(proc.stderr, stderr_tail), daemon=True)]
        for thread in threads:
            thread.start()
        finals: list[Final] = []
        try:
            for line in proc.stdout:
                for item in runtime.parse(line.rstrip("\r\n")):
                    if isinstance(item, Final):
                        finals.append(item)
                    elif isinstance(item, Native):
                        self._native_event(turn, context, item)
                    else:
                        self._event(turn, item)
            exit_code = proc.wait()
        except BaseException:
            procs.terminate(proc)
            raise
        finally:
            for thread in threads:
                thread.join()
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                stream.close()
            with turn.guard:
                turn.proc = None
        return _outcome(turn.stop, finals, exit_code,
                        lambda: runtime.exit_error(exit_code, "".join(stderr_tail)))

    def _drive_ordinary_cli(self, turn: _Turn, proc, runtime, context: TurnContext,
                            text: str) -> tuple[str, str | None]:
        # Only this driver reaps the leader. An exit notification lets us clean
        # its still-pinned process group even if a descendant retains a pipe.
        pipes = _OrdinaryCLIPipes(proc, text)
        finals = []
        error = None

        def pump(timeout_ms):
            nonlocal error
            for line in pipes.poll(timeout_ms):
                if error is not None:
                    continue
                try:
                    for item in runtime.parse(line):
                        if isinstance(item, Final):
                            finals.append(item)
                        elif isinstance(item, Native):
                            self._native_event(turn, context, item)
                        elif isinstance(item, NativeInputReceipt):
                            self._native_cli_receipt(turn, context, item)
                        elif isinstance(item, (NativeObservation, NativeObservationGap)):
                            self._native_cli_observation(turn, item)
                        else:
                            self._event(turn, item)
                except Exception as failure:
                    if isinstance(failure, NativeHistoryUnavailable):
                        turn.cli_input_refused = True
                    error = failure

        def drain():
            deadline = time.monotonic() + procs.TERM_WAIT_SECONDS
            while not pipes.eof:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                pump(min(50, max(1, int(remaining * 1000))))

        try:
            with _watch_unreaped_exit(proc) as exited:
                while not turn.stop and error is None and not exited():
                    pump(50)
        finally:
            with turn.guard:
                turn.drive_cleanup.set()
                _signal_driven_group(proc, signal.SIGTERM)
            try:
                pipes.close_input()
                drain()
            finally:
                # Signal before wait even when both streams reached EOF.
                signalled = _signal_driven_group(proc, signal.SIGKILL)
                try:
                    drain()
                finally:
                    turn.drive_cleanup_failed = True
                    try:
                        proc.wait(timeout=procs.TERM_WAIT_SECONDS)
                    except TimeoutExpired:
                        pass  # The outer cleanup still owns the process.
                    else:
                        turn.drive_cleanup_failed = not signalled or not pipes.eof
                        for stream in (proc.stdin, proc.stdout, proc.stderr):
                            stream.close()
                        with turn.guard:
                            turn.proc = None
        if error is not None:
            raise error
        if turn.drive_cleanup_failed:
            return turn.stop or "failed", None if turn.stop else "runtime_failed"
        stderr = pipes.stderr.decode("utf-8", errors="replace")
        outcome = _outcome(turn.stop, finals, proc.returncode, lambda: runtime.exit_error(proc.returncode, stderr))
        if (outcome[0] == "completed" and turn.cli_input and turn.cli_input["mode"] == "bootstrap"
                and not turn.cli_input_accepted):
            raise NativeHistoryUnavailable()
        if outcome[0] == "completed" and turn.codex_input is not None and pipes.input_written:
            turn.codex_transport = cli_history.codex_input_transport(
                turn.codex_input, turn.launch_id, turn.codex_thread)
        return outcome

    def _cli_api_coverage(self, turn: _Turn, records: list[dict], prior: list[dict]) -> set[int]:
        """Use existing provider-owned validation for a public-only API handoff."""
        from .api import wire
        from .api.transport import ProviderError

        covered = set()
        private = {r.get("source_turn", r["turn"]) for r in records if r["type"] == "private_segment"}
        for provider in ("anthropic", "openai"):
            candidates = {r["turn"] for r in records if r["type"] == "user"
                          and r.get("runtime") == f"{provider}-api"} - private
            if not candidates:
                continue
            state = self.store.continuation(turn.conversation_id, provider)
            if not isinstance(state, dict):
                continue
            available = {"text", "tool_use"} if provider == "anthropic" else {"message", "function_call"}
            try:
                validated = wire.validate_source(provider, prior, state)
                blocks = [block for response in state["responses"] for block in response["output"]]
                if (all(block["type"] in available and not block.get("citations") for block in blocks)
                        and not any(content.get("annotations") for block in blocks if block["type"] == "message"
                                    for content in block["content"])):
                    covered.update(candidates.intersection(validated["covered_turns"]))
            except (KeyError, TypeError, ValueError, ProviderError):
                continue
        return covered

    def _drive_native_process(self, turn: _Turn, proc, drive, text: str) -> tuple[str, str | None]:
        invalid_event = False

        def on_text(item: Text) -> None:
            nonlocal invalid_event
            if type(item) is not Text:
                invalid_event = True
                raise ValueError("native controller must emit Text")
            self._event(turn, item)

        eof, stop_reader = threading.Event(), threading.Event()
        stderr_fd = os.dup(proc.stderr.fileno())
        stderr = threading.Thread(target=_drain_controller_stderr, args=(stderr_fd, eof, stop_reader), daemon=True)
        try:
            stderr.start()
        except BaseException:
            os.close(stderr_fd)
            raise
        try:
            final = drive(proc, text, on_text, turn.cancel)
            if invalid_event or type(final) is not Final:
                raise ValueError("native controller did not return a valid Final")
        finally:
            reaped = self._reap_driven_child(turn, proc, eof)
            stderr.join(procs.TERM_WAIT_SECONDS)
            if not eof.is_set():
                stop_reader.set()
                stderr.join(0.2)
            turn.drive_cleanup_failed = not reaped or not eof.is_set() or stderr.is_alive()
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                stream.close()
            with turn.guard:
                if proc.returncode is not None:
                    turn.proc = None
        return _outcome(turn.stop, [final], 0, lambda: "runtime_failed")

    @staticmethod
    def _stop_driven_child(turn: _Turn, proc, cleanup: threading.Event) -> None:
        with turn.guard:
            if turn.proc is not proc or cleanup.is_set():
                return
            _signal_driven_group(proc, signal.SIGTERM)
        if not cleanup.wait(procs.TERM_WAIT_SECONDS):
            with turn.guard:
                if turn.proc is proc and not cleanup.is_set():
                    _signal_driven_group(proc, signal.SIGKILL)

    @staticmethod
    def _reap_driven_child(turn: _Turn, proc, eof: threading.Event | None = None) -> bool:
        with turn.guard:
            turn.drive_cleanup.set()
            _signal_driven_group(proc, signal.SIGTERM)
        if eof is not None:
            eof.wait(procs.TERM_WAIT_SECONDS)
        # A descendant can retain stderr after the leader exits. Signal the
        # group before reaping the leader, while its PID still pins the group ID.
        signalled = _signal_driven_group(proc, signal.SIGKILL)
        try:
            proc.wait(timeout=procs.TERM_WAIT_SECONDS)
        except TimeoutExpired:
            return False
        return signalled


    def _open_invocations(self, turn: _Turn, *, registry=None) -> dict[str, str]:
        """Open one private native channel; cancellation permanently closes admission."""
        from ..domain_api.invocation_channel import (ADDRESS_ENV, SCOPE_ENV, TOKEN_ENV as INVOCATION_TOKEN_ENV,
                                                     Authority, Server as InvocationServer)

        scope = turn.invocation_scope
        authority = Authority(scope=scope, ledger=_InvocationLedger(self.store, turn), registry=registry,
                              sink=turn.tool_event, on_child=lambda child: self._on_child(turn, child))
        token = secrets.token_hex(32)
        server = InvocationServer(authority, token)
        turn.invocation_server = server
        stop = (lambda: authority.request_stop(0)) if turn.scoped_invocations else authority.cancel_all
        turn.invocation_unregister = turn.cancel.register(stop)
        return {ADDRESS_ENV: server.address, INVOCATION_TOKEN_ENV: token,
                SCOPE_ENV: json.dumps(scope, separators=(",", ":"))}

    @staticmethod
    def _check_native_service(turn: _Turn, key) -> None:
        if turn.settled or (turn.driver_done if key is None else key is not turn.native_service_key):
            raise NativeHistoryUnavailable()

    @staticmethod
    def _check_native_pair(turn: _Turn, provider: str, wire_format: str) -> None:
        pair = (provider, wire_format)
        if turn.native_pair is not None:
            if pair != turn.native_pair:
                raise NativeHistoryUnavailable()
        elif pair in NATIVE_HISTORY_PAIRS:
            # Legacy callbacks cannot opt themselves into an authoritative path.
            raise NativeHistoryUnavailable()

    def _native_services(self, turn: _Turn, invocation_env: dict[str, str]) -> NativeServices:
        key = turn.native_service_key = object()
        return NativeServices(
            invocation_env=invocation_env,
            refresh_snapshot=lambda **fields: self._native_snapshot(turn, _service_key=key, _inspect=False, **fields),
            inspect_snapshot=lambda **fields: self._native_snapshot(turn, _service_key=key, _inspect=True, **fields),
            append_segment=lambda **fields: self._append_native_segment(turn, _service_key=key, **fields),
            import_public_history=lambda **fields: self._import_native_history(turn, key, **fields),
            attest_history=lambda **fields: self._attest_native_history(turn, key, **fields),
            finish_capture=lambda **fields: self._finish_native_capture(turn, key, **fields))

    def _import_native_history(self, turn: _Turn, key, *, target_turn: int, source_id: str,
                               entries: tuple, capture_sequences: tuple[int, ...], through_seq: int,
                               refines: tuple[int, ...] = ()) -> int:
        with turn.guard:
            self._check_native_service(turn, key)
            if type(target_turn) is not int or not 0 < target_turn < turn.number:
                raise NativeHistoryUnavailable()
            record = self.store.import_public_history(
                turn.conversation_id, target_turn=target_turn, source_id=source_id, entries=entries,
                capture_sequences=capture_sequences, through_seq=through_seq, refines=refines)
            return record["seq"]

    def _attest_native_history(self, turn: _Turn, key, *, target_turn: int, source_id: str,
                               complete: bool, segment_sequences: tuple[int, ...],
                               supersedes: int | None = None) -> int:
        with turn.guard:
            self._check_native_service(turn, key)
            if type(target_turn) is not int or not 0 < target_turn < turn.number:
                raise NativeHistoryUnavailable()
            evidence = history_evidence(self.store.records(turn.conversation_id), turn=target_turn,
                                        source_id=source_id, complete=complete, segment_sequences=segment_sequences)
            return self.store.attest_history(turn.conversation_id, target_turn, evidence,
                                             supersedes=supersedes)["seq"]

    def _finish_native_capture(self, turn: _Turn, key, *, source_id: str, complete: bool,
                               segment_sequences: tuple[int, ...], through_seq: int) -> None:
        with turn.guard:
            self._check_native_service(turn, key)
            records = self.store.records(turn.conversation_id)
            segments = {r["seq"] for r in records if r["type"] == "private_segment"
                        and r.get("source_turn", r["turn"]) == turn.number}
            sequences = tuple(segment_sequences)
            if (not isinstance(source_id, str) or not source_id or type(complete) is not bool
                    or type(through_seq) is not int or through_seq != records[-1]["seq"]
                    or any(type(seq) is not int or seq not in segments for seq in sequences)
                    or len(sequences) != len(set(sequences))):
                raise NativeHistoryUnavailable()
            turn.native_capture_proof = {"source_id": source_id, "complete": complete,
                                         "through_seq": through_seq, "segment_sequences": sequences}

    def _native_snapshot(self, turn: _Turn, *, provider: str, wire_format: str, _service_key=None, _inspect=False):
        """Freeze finalized history separately from the active exchange; infer no ack."""
        with turn.guard:
            self._check_native_service(turn, _service_key)
            self._check_native_pair(turn, provider, wire_format)
            if not _inspect and (turn.stop or turn.driver_done):
                raise NativeHistoryUnavailable()
            records = self.store.records(turn.conversation_id)
            return self.store.snapshot(turn.conversation_id, provider=provider, runtime=turn.meta["runtime"],
                                       wire_format=wire_format, through_seq=records[-1]["seq"],
                                       through_turn=turn.number - 1)

    def _append_native_segment(self, turn: _Turn, *, provider: str, wire_format: str, source_id: str,
                               compatible_runtimes, required_runtimes, response: dict, complete: bool,
                               source_turn: int | None = None, capture=None, _service_key=None) -> int:
        """Persist a trusted native capture while its owning driver is still active."""
        with turn.guard:
            self._check_native_service(turn, _service_key)
            self._check_native_pair(turn, provider, wire_format)
            if capture is not None:
                if not isinstance(capture, NativeCapture):
                    raise NativeHistoryUnavailable()
                declared = capture.declared_pair
                if declared is not None:
                    if declared != (provider, wire_format) or declared != turn.native_pair:
                        raise NativeHistoryUnavailable()
                elif turn.native_pair == ("openai", "openai-native-v1"):
                    raise NativeHistoryUnavailable()
            record = self.store.append_private_segment(
                turn.conversation_id, turn.number, runtime=turn.meta["runtime"], provider=provider,
                wire_format=wire_format, source_id=source_id, compatible_runtimes=compatible_runtimes,
                required_runtimes=required_runtimes, response=response, complete=complete, source_turn=source_turn,
                capture=capture)
            return record["seq"]

    def _managed(self, turn: _Turn, runtime) -> tuple[str, str | None]:
        meta = turn.meta
        turn.history = []
        with turn.guard:
            if turn.stop:
                return turn.stop, None
            self.store.append(turn.conversation_id, turn.number, "launch",
                              **{key: meta[key] for key in ("runtime", "model", "effort")})
        records = self.store.records(turn.conversation_id)
        wire_format = getattr(runtime, "history_wire_format", None)
        snapshot = self.store.snapshot(
            turn.conversation_id, provider=runtime.provider, runtime=meta["runtime"],
            wire_format=wire_format, through_seq=records[-1]["seq"], through_turn=turn.number - 1
        ) if wire_format is not None else None
        request = ManagedRequest(turn.conversation_id, turn.number, meta["runtime"], meta["model"],
                                 meta["effort"], build_context(records),
                                 self.store.continuation(turn.conversation_id, runtime.provider)
                                 if hasattr(runtime, "provider") else None, snapshot=snapshot)
        callbacks = ManagedCallbacks(
            lambda event: self._managed_callback(turn, lambda item: self._event(turn, item), event),
            lambda event: self._managed_callback(turn, turn.tool_event, event),
            lambda child: self._managed_callback(turn, lambda item: self._on_child(turn, item), child))
        final = runtime.run(request, callbacks, turn.cancel)
        if not isinstance(final, Final):
            raise ValueError("managed driver did not return Final")
        # Import only at managed execution, preserving the optional agent import boundary.
        from .api import OpenAIRuntime, AnthropicRuntime
        canonical = {OpenAIRuntime: ("openai-api", "openai"), AnthropicRuntime: ("anthropic-api", "anthropic")}
        selected = canonical.get(type(runtime))
        turn.managed_preflight = (selected is not None and selected == (runtime.name, runtime.provider)
                                  and meta["runtime"] == selected[0] and type(final) is Final
                                  and final.ok is False and final.error_code == "api_key_required")
        return _outcome(turn.stop, [final], 0, lambda: "runtime_failed")

    @staticmethod
    def _managed_callback(turn: _Turn, callback, item):
        # Count even ignored late/cancelled events and provider-private writes.
        with turn.guard:
            turn.managed_callback_count += 1
        return callback(item)

    def _preflight_evidence(self, turn: _Turn, ending: dict, cleanup_failed: bool):
        """Attest only a maintained API's callback-free local missing-key failure."""
        if (not turn.managed_preflight or turn.managed_callback_count != 0 or cleanup_failed or turn.stop
                or ending != _ending("failed", "api_key_required") or turn.user_record is None
                or turn.pending or turn.children or turn.history != [] or turn.reply
                or turn.invocation_server is not None or turn.native_context is not None
                or turn.native_capture_proof is not None):
            return None
        records = self.store.records(turn.conversation_id)
        user = turn.user_record
        selection = {key: turn.meta[key] for key in ("runtime", "model", "effort")}
        if user != {"seq": user["seq"], "turn": turn.number, "type": "user", "text": user["text"],
                    "next_actor": "agent", **selection}:
            return None
        launch = {"seq": user["seq"] + 1, "turn": turn.number, "type": "launch", **selection}
        current = [record for record in records if record["turn"] == turn.number]
        if current != [user, launch] or records[-2:] != [user, launch]:
            return None
        provisional = {"seq": launch["seq"] + 1, "turn": turn.number, "type": "end", **ending}
        return history_evidence([*records, provisional], turn=turn.number,
                                source_id="api-preflight:" + turn.launch_id,
                                complete=True, segment_sequences=())

    def _event(self, turn: _Turn, item) -> None:
        """Consume public runtime events synchronously, before the driver proceeds."""
        with turn.guard:
            if turn.settled or turn.driver_done:
                return
            # Results of already dispatched calls remain evidence during cancellation.
            if turn.stop and not (isinstance(item, (Continuation, Usage)) or
                                  isinstance(item, ToolResult) and item.call_id in turn.pending):
                return
            entry = None
            if turn.native_cli and not isinstance(item, (Text, Usage)):
                raise ValueError("ordinary CLI tool events must use the invocation channel")
            if isinstance(item, Text):
                if turn.native_cli:
                    if type(item.text) is not str:
                        raise ValueError("invalid ordinary CLI text")
                    self.store.append(turn.conversation_id, turn.number, "native_cli_text",
                                      launch_id=turn.launch_id, text=item.text)
                turn.events.put(("text", {"turn": turn.number, "text": item.text}))
                turn.reply.append(item.text)
            elif isinstance(item, AssistantMessage):
                entry = {"type": "assistant", "text": item.text}
            elif isinstance(item, ToolCall):
                if item.call_id in turn.pending or any(r.get("call_id") == item.call_id
                                                      for r in (turn.history or [])):
                    raise ValueError("duplicate tool call")
                entry = {"type": "tool_call", "call_id": item.call_id, "name": item.name,
                         "arguments": item.arguments}
                self.store.append(turn.conversation_id, turn.number, "tool_call",
                                  **{key: value for key, value in entry.items() if key != "type"})
                turn.pending.add(item.call_id)
            elif isinstance(item, ToolResult):
                if item.call_id not in turn.pending:
                    raise ValueError("unmatched tool result")
                entry = {"type": "tool_result", "call_id": item.call_id, "result": item.result,
                         "outcome": item.outcome}
                self.store.append(turn.conversation_id, turn.number, "tool_result",
                                  **{key: value for key, value in entry.items() if key != "type"})
                turn.pending.remove(item.call_id)
            elif isinstance(item, Usage):
                self.store.append(turn.conversation_id, turn.number, "usage", data=item.data)
            elif isinstance(item, Continuation):
                self.store.set_continuation(turn.conversation_id, item.provider, item.data)
            else:
                raise ValueError("unsupported runtime callback event")
            if entry is not None:
                if turn.history is None:
                    turn.history = []
                turn.history.append(public_entry(entry))

    def _native_event(self, turn: _Turn, context: TurnContext, item: Native) -> None:
        """Bind host attestations to this launch, without inferring finalized coverage."""
        with turn.guard:
            if turn.driver_done or turn.settled or turn.native_context is not context or turn.proc is None:
                return
            if any(key in turn.native and turn.native[key] != value for key, value in item.data.items()):
                raise NativeHistoryUnavailable()
            covered = item.history_covered_through_turn
            if turn.native_cli and (item.input_accepted or covered is not None):
                raise NativeHistoryUnavailable()
            if covered is not None and (type(covered) is not int or not 0 <= covered <= context.history_through_turn):
                raise NativeHistoryUnavailable()
            native = {**turn.native, **item.data}
            if (item.input_accepted or covered is not None) and not native:
                raise NativeHistoryUnavailable()
            self.store.set_native(turn.conversation_id, native, runtime=turn.meta["runtime"],
                                  through_turn=covered,
                                  input_accepted_through_turn=context.turn if item.input_accepted else None)
            turn.native = native
            if turn.codex_input is not None:
                turn.codex_thread = item.data.get("thread_id", turn.codex_thread)
            self._accept_cli_receipt(turn)

    def _native_cli_receipt(self, turn: _Turn, context: TurnContext, item: NativeInputReceipt) -> None:
        with turn.guard:
            planned = context.native_input
            if (turn.settled or turn.driver_done or turn.native_context is not context or not turn.launch_acknowledged
                    or turn.cli_input is None or planned is None or turn.cli_receipt is not None
                    or type(item.session_id) is not str or not item.session_id or type(item.message_id) is not str
                    or type(item.text) is not str
                    or item.message_id != planned.message_id or item.text != planned.text):
                raise NativeHistoryUnavailable()
            turn.cli_receipt = item
            self._accept_cli_receipt(turn)

    def _accept_cli_receipt(self, turn: _Turn) -> None:
        """Commit a matching echo only once the same launch has identified its native session."""
        item, session = turn.cli_receipt, turn.native.get("session_id")
        if item is None or session is None or turn.cli_input_accepted:
            return
        if session != item.session_id:
            raise NativeHistoryUnavailable()
        self.store.append(turn.conversation_id, turn.number, "native_cli_input_accepted",
                          launch_id=turn.launch_id, scope=turn.invocation_scope,
                          session_id=session, message_id=item.message_id, wire_digest=turn.cli_input["wire_digest"])
        turn.cli_input_accepted = True

    def _native_cli_observation(self, turn: _Turn, item: NativeObservation | NativeObservationGap) -> None:
        with turn.guard:
            fields = cli_history.observation_fields(item)
            if (turn.settled or turn.driver_done or not turn.launch_acknowledged or turn.cli_input is None
                    or (item.session_id is not None and item.session_id != turn.native.get("session_id"))
                    or item.message_id in turn.cli_observations):
                raise NativeHistoryUnavailable()
            kind = "native_cli_observation_gap" if isinstance(item, NativeObservationGap) else "native_cli_observation"
            self.store.append(turn.conversation_id, turn.number, kind, launch_id=turn.launch_id, **fields)
            if item.message_id is not None:
                turn.cli_observations.add(item.message_id)

    def _on_child(self, turn: _Turn, child: dict) -> None:
        """Durably own a still-blocked utility before its launch barrier releases."""
        with turn.guard:
            if turn.stop or turn.settled or turn.driver_done or child.get("call_id") not in turn.pending:
                raise RuntimeError("utility launch refused")
            identity = procs.identity(child["pid"])
            if identity is None or identity["pgid"] != child["pgid"] or identity["pid"] != identity["pgid"]:
                raise RuntimeError("utility identity unavailable")
            self.store.append(turn.conversation_id, turn.number, "child", call_id=child["call_id"], child=identity)
            turn.children.append(identity)
            if not procs.owned(identity):
                raise RuntimeError("utility identity changed")


def _feed(proc, text: str) -> None:
    try:
        proc.stdin.write(text)
        proc.stdin.close()
    except OSError:
        pass  # the runtime ended without reading its prompt; its exit decides the outcome


def _drain(stream, tail: list[str]) -> None:
    kept = 0
    for line in stream:
        tail.append(line)
        kept += len(line)
        while kept > STDERR_KEPT_CHARS and len(tail) > 1:
            kept -= len(tail.pop(0))


@contextmanager
def _watch_unreaped_exit(proc):
    """Observe process exit without releasing the leader's PID."""
    if hasattr(os, "waitid"):
        yield lambda: os.waitid(os.P_PID, proc.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is not None
        return
    # Darwin Python exposes kqueue but does not expose waitid.
    with closing(select.kqueue()) as watcher:
        event = select.kevent(proc.pid, filter=select.KQ_FILTER_PROC,
                              flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                              fflags=select.KQ_NOTE_EXIT)
        try:
            watcher.control([event], 0, 0)
        except ProcessLookupError:
            # The child exited before registration. It has not been reaped.
            yield lambda: True
        else:
            yield lambda: bool(watcher.control(None, 1, 0))


class _OrdinaryCLIPipes:
    """Nonblocking CLI stdin, JSON lines and a bounded stderr tail."""

    def __init__(self, proc, text: str):
        self.poller = select.poll()
        self.input = proc.stdin
        self.stdout_fd, self.stderr_fd = proc.stdout.fileno(), proc.stderr.fileno()
        self.output_fds = {self.stdout_fd, self.stderr_fd}
        self.prompt = memoryview(text.encode("utf-8"))
        self.input_written = False
        self.stdout = bytearray()
        self.stderr = bytearray()
        for fd in self.output_fds:
            os.set_blocking(fd, False)
            self.poller.register(fd, select.POLLIN)
        os.set_blocking(self.input.fileno(), False)
        self.poller.register(self.input.fileno(), select.POLLOUT)

    @property
    def eof(self):
        return not self.output_fds

    def close_input(self):
        if not self.input.closed:
            self.poller.unregister(self.input.fileno())
            self.input.close()

    def poll(self, timeout_ms):
        for fd, _ in self.poller.poll(timeout_ms):
            if fd not in self.output_fds:
                try:
                    self.prompt = self.prompt[os.write(fd, self.prompt):]
                except BrokenPipeError:
                    self.close_input()
                except BlockingIOError:
                    pass
                else:
                    if not self.prompt:
                        self.close_input()
                        self.input_written = True
                continue
            try:
                chunk = os.read(fd, 65536)
            except BlockingIOError:
                continue
            if not chunk:
                self.poller.unregister(fd)
                self.output_fds.remove(fd)
            if fd == self.stderr_fd:
                self.stderr.extend(chunk)
                del self.stderr[:max(0, len(self.stderr) - STDERR_KEPT_CHARS)]
            else:
                self.stdout.extend(chunk)
                lines = self.stdout.split(b"\n")
                self.stdout = lines.pop()
                if not chunk and self.stdout:
                    lines.append(self.stdout)
                    self.stdout = bytearray()
                for line in lines:
                    yield line.decode("utf-8", errors="replace").rstrip("\r")


def _signal_driven_group(proc, sig: signal.Signals) -> bool:
    if proc.returncode is not None:
        return False  # An already reaped leader no longer pins the group ID.
    try:
        os.killpg(proc.pid, sig)
    except ProcessLookupError:
        pass
    except PermissionError:
        if sys.platform == "darwin":
            # Darwin may return EPERM for a group containing only a zombie leader.
            try:
                os.getpgid(proc.pid)
            except ProcessLookupError:
                return True
            except OSError:
                pass
        return False
    except OSError:
        return False
    return True


def _drain_controller_stderr(fd: int, eof: threading.Event, stop: threading.Event) -> None:
    """Discard diagnostics and distinguish actual EOF from an abandoned pipe."""
    try:
        os.set_blocking(fd, False)
        reader = select.poll()
        reader.register(fd, select.POLLIN)
        while not stop.is_set():
            if reader.poll(50) and not stop.is_set():
                try:
                    chunk = os.read(fd, 65536)
                except BlockingIOError:
                    continue
                if not chunk:
                    eof.set()
                    return
    except OSError:
        return
    finally:
        os.close(fd)


def _uncertain_fields(records, turn, call_id):
    fields = {"call_id": call_id, "result": None, "outcome": "uncertain"}
    invocation = next((record.get("invocation") for record in reversed(records)
                       if record["turn"] == turn and record["type"] == "tool_call"
                       and record["call_id"] == call_id), None)
    if invocation is not None:
        fields["invocation"] = {**invocation, "phase": "result", "result": None, "outcome": "uncertain"}
    return fields


def recover(store: Store) -> None:
    """Close open turns with their saved stop intent or interruption; relaunch nothing."""
    for meta in store.all():
        records = store.records(meta["id"])
        pending = open_turn(records)
        if pending is None:
            continue
        procs.terminate_owned(pending["child"])
        for record in records:
            if record["turn"] == pending["turn"] and record["type"] == "child":
                procs.terminate_owned(record["child"])
        calls = {r["call_id"] for r in records if r["turn"] == pending["turn"] and r["type"] == "tool_call"}
        results = {r["call_id"] for r in records if r["turn"] == pending["turn"] and r["type"] == "tool_result"}
        for call_id in sorted(calls - results):
            store.append(meta["id"], pending["turn"], "tool_result",
                         **_uncertain_fields(records, pending["turn"], call_id))
        stop = next((r["status"] for r in reversed(records)
                     if r["turn"] == pending["turn"] and r["type"] == "stop"), "interrupted")
        ending = _ending(stop)
        if any(r["turn"] == pending["turn"] and r["type"] == "admission_seal" for r in records):
            ending["recovered"] = True
        store.append(meta["id"], pending["turn"], "end", **ending)
