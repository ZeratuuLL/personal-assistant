"""Drive one cancellable turn and durably record its public facts."""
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
from .context import (NativeHistoryUnavailable, grouped_turns, invocation_identity_origin,
                      owned_clocks, public_history, require_transfer)
from .runtimes.base import (RUNTIME_ERROR_CODES, AssistantMessage, Cancellation, Continuation, Final,
                            InvocationServices, Launch, ManagedCallbacks, ManagedRequest, Native,
                            NativeInputReceipt, NativeObservation, NativeObservationGap, Text, ToolCall, ToolResult,
                            TurnContext, Usage)
from .store import Store, open_turn

STDERR_KEPT_CHARS = 65536
SINK_ENV, TOKEN_ENV = "PA_EVENT_SINK", "PA_EVENT_TOKEN"
DRAIN_SECONDS = 5.0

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
        self.cancel = Cancellation()
        self.driver_done = self.settled = False
        self.managed = False
        self.pending = set()
        self.called = set()
        self.children = []
        self.meta = {}
        self.native = {}
        self.ordinary = False
        self.invocation_server = None
        self.launch_acknowledged = False
        self.launch_id = secrets.token_hex(16)
        self.reply = []
        self.done = threading.Event()
        self.token = None
        self.files = ()
        self.calls = set()
        self.calls_guard = threading.Lock()
        self.import_after = None
        self.input_finished = False
        self.output_gap = False

    def tool_event(self, event: dict) -> None:
        """Put one task-tool event on the stream: a call's start, its readiness sentence or its result."""
        kind, call_id = event["kind"], event["call_id"]
        data = {"turn": self.number, "call_id": call_id}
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

    def __init__(self, store: Store, turn: _Turn, scope):
        self.store, self.turn, self.scope = store, turn, scope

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
            if record["binding"] != {**self.scope, "host_call_id": call_id}:
                raise ValueError("invocation binding mismatch")
            if record["phase"] == "begin":
                if (turn.stop or prior is not None or call_id in turn.pending
                        or not turn.launch_acknowledged):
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
        if accepted:
            turn.cancel.cancel()
            self.sink.wake()
        turn.done.wait()
        if stop_error is not None:
            raise stop_error
        return accepted

    def _run(self, turn: _Turn, text: str, lock: threading.Lock) -> None:
        drained = True
        try:
            status, error_code = self._drive(turn, text)
        except Exception as error:
            status, error_code = "failed", ("session_unavailable" if isinstance(error, NativeHistoryUnavailable)
                                             else "runtime_failed")
        with turn.guard:
            turn.driver_done = True
        if turn.proc is not None:
            proc = turn.proc
            _signal_driven_group(proc, signal.SIGKILL)
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                stream.close()
            try:
                proc.wait(timeout=procs.TERM_WAIT_SECONDS)
            except TimeoutExpired:
                drained = False
        for child in turn.children:
            procs.terminate_owned(child)
        if turn.invocation_server is not None:
            drained = turn.invocation_server.close(timeout=DRAIN_SECONDS) and drained
        if turn.token is not None:
            sink_drained = self.sink.drain(turn.token, lambda: turn.stop is not None, certify=turn.ordinary)
            drained = drained and (sink_drained or not turn.ordinary)
        for path in turn.files:
            try:
                Path(path).unlink(missing_ok=True)
            except OSError:
                drained = False
        with turn.guard:
            if turn.stop:
                status, error_code = turn.stop, None
            elif status == "completed" and turn.import_after is not None and not (turn.input_finished and drained):
                status, error_code = "failed", "session_unavailable"
            turn.settled = True
            records = self.store.records(turn.conversation_id)
            complete = drained and not turn.pending and not turn.output_gap
            for call_id in sorted(turn.pending):
                self.store.append(turn.conversation_id, turn.number, "tool_result",
                                  **_uncertain_fields(records, turn.number, call_id))
            ending = _ending(status, error_code, "".join(turn.reply))
            if status == "completed" and turn.managed:
                ending["reply"] = "".join(r["text"] for r in records if r["turn"] == turn.number
                                           and r["type"] == "assistant")
            if not turn.launch_acknowledged or (error_code == "api_key_required" and not turn.reply and not turn.pending):
                ending["pre_launch"] = True
            if status == "completed" and complete and (turn.managed or turn.input_finished):
                ending["handoff"] = True
            if status == "completed" and turn.import_after is not None:
                ending["imported"] = {"session": turn.native[cli_history.SESSION_KEYS[turn.meta["runtime"]]],
                                      "after_turn": turn.import_after, "through_turn": turn.number - 1}
            end = self.store.append(turn.conversation_id, turn.number, "end", **ending)
        turn.settle_calls("lost" if status in ("completed", "failed") else "cancelled")
        usage = summarize(self.store.records(turn.conversation_id))
        with self._guard:
            del self._running[turn.conversation_id]
        lock.release()
        turn.done.set()
        if status != "interrupted":
            fields = {key: end[key] for key in ("seq", "turn", "next_actor", "error_code", "reason") if key in end}
            fields.update(usage=usage["turns"].get(turn.number), conversation_usage=usage["conversation"])
            turn.events.put((f"turn_{status}", fields))
        turn.events.put(None)

    def _drive(self, turn: _Turn, text: str) -> tuple[str, str | None]:
        meta = turn.meta
        name = meta["runtime"]
        runtime = self.lookup(name)
        records = self.store.records(turn.conversation_id)
        clock = assistant_mode.context_update()
        if callable(getattr(runtime, "run", None)):
            return self._managed(turn, runtime, records, clock)
        executable = shutil.which(runtime.executable) if runtime else None
        if not executable:
            return "failed", "runtime_not_installed"
        turn.native = dict(meta.get("native", {}))
        turn.ordinary = name in cli_history.SESSION_KEYS
        supplied, invocation_env = None, {}
        turn.token = self.sink.open(turn)
        if turn.ordinary:
            clocks = {update["turn"] for update in owned_clocks(records, meta.get("continuations", {}))}
            supplied, turn.import_after = cli_history.native_input(records, name, meta.get("original_runtime", name),
                                                                   turn.native, clocks)
            invocation_env = self._open_invocations(turn)
        context = TurnContext(turn.conversation_id, turn.number, Path(self.cwd), self.store.root / "turns",
                              self.sink.address, turn.token, context_update=clock, native_input=supplied,
                              native_services=InvocationServices(invocation_env=invocation_env) if turn.ordinary else None)
        launch_with = (runtime.launch(meta["model"], meta["effort"], dict(turn.native), context)
                       if hasattr(runtime, "launch") else Launch(runtime.argv(meta["model"], meta["effort"], turn.native)))
        turn.files = launch_with.files
        argv = [executable, *launch_with.argv]
        stdin = text if launch_with.stdin is None else launch_with.stdin
        if supplied and turn.import_after is not None and launch_with.stdin is None:
            raise NativeHistoryUnavailable()
        env = procs.clean_env({**os.environ, **launch_with.env, **invocation_env,
                               SINK_ENV: self.sink.address, TOKEN_ENV: turn.token})
        with turn.guard:
            if turn.stop:
                return turn.stop, None
            proc = procs.spawn(argv, self.cwd, env)
            turn.proc = proc
            launch = {key: meta[key] for key in ("runtime", "model", "effort")}
            child = procs.identity(proc.pid)
            if turn.ordinary and (child is None or child["pgid"] != proc.pid):
                raise RuntimeError("native child identity unavailable")
            if child:
                launch["child"] = child
            self.store.append(turn.conversation_id, turn.number, "launch", **launch, argv=argv,
                              launch_id=turn.launch_id, clock=clock)
            turn.launch_acknowledged = True
        return self._drive_ordinary_cli(turn, proc, runtime, context, stdin)

    def _drive_ordinary_cli(self, turn, proc, runtime, context, text):
        # The reader alone reaps the leader, after signalling its still-pinned group.
        pipes = _OrdinaryCLIPipes(proc, text)
        finals, messages = [], set()
        receipt = None
        thread_seen = False
        error = None

        def pump(timeout):
            nonlocal error, receipt, thread_seen
            for line in pipes.poll(timeout):
                if error is not None:
                    continue
                try:
                    for item in runtime.parse(line):
                        if isinstance(item, Final):
                            finals.append(item)
                        elif isinstance(item, Native):
                            if turn.ordinary and not cli_history.session_id_valid(item.data, turn.meta["runtime"]):
                                raise NativeHistoryUnavailable()
                            if any(key in turn.native and turn.native[key] != value for key, value in item.data.items()):
                                raise NativeHistoryUnavailable()
                            turn.native.update(item.data)
                            self.store.set_native(turn.conversation_id, turn.native)
                            thread_seen |= bool(item.data.get("thread_id"))
                        elif isinstance(item, NativeInputReceipt):
                            planned = context.native_input
                            if (receipt is not None or planned is None or item.text != planned.text
                                    or item.message_id != planned.message_id):
                                raise NativeHistoryUnavailable()
                            receipt = item
                        elif isinstance(item, (NativeObservation, NativeObservationGap)):
                            if ((item.session_id is not None and item.session_id != turn.native.get("session_id"))
                                    or item.message_id in messages):
                                raise NativeHistoryUnavailable()
                            if item.message_id is not None:
                                messages.add(item.message_id)
                            turn.output_gap |= isinstance(item, NativeObservationGap) or any(
                                block["type"] == "unsupported" for block in item.blocks)
                            kind = ("native_cli_observation_gap" if isinstance(item, NativeObservationGap)
                                    else "native_cli_observation")
                            self.store.append(turn.conversation_id, turn.number, kind, launch_id=turn.launch_id,
                                              session_id=item.session_id, message_id=item.message_id,
                                              kind=item.kind, blocks=item.blocks)
                        else:
                            self._event(turn, item)
                except Exception as failure:
                    error = failure

        def drain():
            deadline = time.monotonic() + procs.TERM_WAIT_SECONDS
            while not pipes.eof and (remaining := deadline - time.monotonic()) > 0:
                pump(min(50, max(1, int(remaining * 1000))))

        try:
            with _watch_unreaped_exit(proc) as exited:
                while not turn.stop and error is None and not exited():
                    pump(50)
        finally:
            own_group = turn.ordinary or turn.stop or error is not None
            if own_group:
                _signal_driven_group(proc, signal.SIGTERM)
            pipes.close_input()
            drain()
            signalled = True
            if own_group or not pipes.eof:
                signalled = _signal_driven_group(proc, signal.SIGKILL)
                drain()
            proc.wait(timeout=procs.TERM_WAIT_SECONDS)
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                stream.close()
            turn.proc = None
        if error is not None:
            raise error
        if not signalled or not pipes.eof:
            return "failed", "runtime_failed"
        if receipt is not None and receipt.session_id != turn.native.get("session_id"):
            raise NativeHistoryUnavailable()
        turn.input_finished = pipes.input_written and (receipt is not None or thread_seen)
        return _outcome(turn.stop, finals, proc.returncode,
                        lambda: runtime.exit_error(proc.returncode, pipes.stderr.decode("utf-8", errors="replace")))

    def _open_invocations(self, turn: _Turn) -> dict[str, str]:
        """Open one private native channel; cancellation permanently closes admission."""
        from ..domain_api.invocation_channel import (ADDRESS_ENV, SCOPE_ENV, TOKEN_ENV as INVOCATION_TOKEN_ENV,
                                                     Authority, Server as InvocationServer)

        scope = {"conversation_id": turn.conversation_id, "turn": turn.number, "launch_id": turn.launch_id}
        authority = Authority(scope=scope, ledger=_InvocationLedger(self.store, turn, scope),
                              sink=turn.tool_event, on_child=lambda child: self._on_child(turn, child))
        token = secrets.token_hex(32)
        server = InvocationServer(authority, token)
        turn.invocation_server = server
        turn.cancel.register(authority.request_stop)
        return {ADDRESS_ENV: server.address, INVOCATION_TOKEN_ENV: token, SCOPE_ENV: json.dumps(scope)}

    def _managed(self, turn, runtime, records, clock):
        meta = turn.meta
        updates = owned_clocks(records, meta.get("continuations", {}))
        clocks = {update["turn"] for update in updates}
        if getattr(runtime, "provider", None) in ("openai", "anthropic"):
            for rows in grouped_turns(records[:-1]).values():
                if rows[0].get("runtime", meta.get("original_runtime", meta["runtime"])) != meta["runtime"]:
                    require_transfer(rows, clocks)
        turn.managed = True
        with turn.guard:
            if turn.stop:
                return turn.stop, None
            self.store.append(turn.conversation_id, turn.number, "launch", clock=clock,
                              **{key: meta[key] for key in ("runtime", "model", "effort")})
            turn.launch_acknowledged = True
        updates.append({"turn": turn.number, "text": clock})
        request = ManagedRequest(turn.conversation_id, turn.number, meta["runtime"], meta["model"], meta["effort"],
                                 public_history(records), self.store.continuation(turn.conversation_id, runtime.provider)
                                 if hasattr(runtime, "provider") else None, context_updates=updates)
        callbacks = ManagedCallbacks(lambda item: self._event(turn, item), turn.tool_event,
                                     lambda child: self._on_child(turn, child))
        final = runtime.run(request, callbacks, turn.cancel)
        if not isinstance(final, Final):
            raise ValueError("managed driver did not return Final")
        return _outcome(turn.stop, [final], 0, lambda: "runtime_failed")

    def _event(self, turn: _Turn, item) -> None:
        """Consume public runtime events synchronously, before the driver proceeds."""
        with turn.guard:
            if turn.settled or turn.driver_done:
                return
            # Results of already dispatched calls remain evidence during cancellation.
            if turn.stop and not (isinstance(item, (Continuation, Usage)) or
                                  isinstance(item, ToolResult) and item.call_id in turn.pending):
                return
            if turn.ordinary and not isinstance(item, (Text, Usage)):
                raise ValueError("ordinary CLI tool events must use the invocation channel")
            if isinstance(item, Text):
                if turn.ordinary or turn.managed:
                    self.store.append(turn.conversation_id, turn.number, "assistant_fragment", text=item.text)
                turn.events.put(("text", {"turn": turn.number, "text": item.text}))
                turn.reply.append(item.text)
            elif isinstance(item, AssistantMessage):
                self.store.append(turn.conversation_id, turn.number, "assistant", text=item.text)
            elif isinstance(item, ToolCall):
                if item.call_id in turn.called:
                    raise ValueError("duplicate tool call")
                self.store.append(turn.conversation_id, turn.number, "tool_call", call_id=item.call_id,
                                  name=item.name, arguments=item.arguments)
                turn.pending.add(item.call_id)
                turn.called.add(item.call_id)
            elif isinstance(item, ToolResult):
                if item.call_id not in turn.pending:
                    raise ValueError("unmatched tool result")
                self.store.append(turn.conversation_id, turn.number, "tool_result", call_id=item.call_id,
                                  result=item.result, outcome=item.outcome)
                turn.pending.remove(item.call_id)
            elif isinstance(item, Usage):
                self.store.append(turn.conversation_id, turn.number, "usage", data=item.data)
            elif isinstance(item, Continuation):
                self.store.set_continuation(turn.conversation_id, item.provider, item.data)
            else:
                raise ValueError("unsupported runtime callback event")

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
        store.append(meta["id"], pending["turn"], "end", **_ending(stop))
