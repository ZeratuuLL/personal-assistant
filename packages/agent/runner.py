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

**A turn's events.** Everything a turn tells a listener is one ordered log held in
memory (``_Turn.log``): ``turn_started``, ``text``, the tool events below and the
final event. Event ``n`` is the ``n``-th entry, counting from 1. ``_Turn.follow(after)``
gives the events after ``n = after`` and then each new one as it is published, until
the turn has ended and the log is read out. Any number of listeners may follow, from
any position, at any time: a listener that went away loses nothing and repeats
nothing, because following only reads. The log of a conversation's latest turn is
kept until its next turn starts.

**Tool events.** ``EventSink`` is one loopback listener for the whole server. Each
turn gets a random token; the token and the listener's address go to the runtime
(``TurnContext``, and ``PA_EVENT_SINK`` / ``PA_EVENT_TOKEN`` in its environment). A
tool server started for the turn connects, writes ``{"sink": 1, "token": TOKEN}``
and then one task-tool event per line (the format of ``packages/domain_api/events.py``,
version 1). The token ties the connection to its turn; each event's ``call_id`` ties
it to one tool call. They are published on the turn's log as:

- ``tool_progress`` ``{turn, call_id, sequence, time, stage}``: ``started``, ``output``
  (with ``stream``) or ``stopping`` (with ``reason``). Of several ``output`` events in a
  row for one call only the first is published;
- ``tool_readiness`` ``{turn, call_id, sequence, time, message}``: a person must act now.
  It stands until that call's ``tool_result``. It is for display only;
- ``tool_result`` ``{turn, call_id, sequence, time, status}``: the call is over. A
  connection that closes with a call still open ends that call here as ``lost``.

**The end of a turn.** When a runtime ends by itself, its tool servers end with it,
and what they wrote just before may still be on its way to the sink. So the turn
first waits (``EventSink.drain``) until every connection of its tool servers has
been read to its end, at most ``DRAIN_SECONDS``, and only then retires its token,
saves its ``end`` record and publishes the final event. A tool result written at
or just after the runtime's exit is therefore on the log before the final event
and can be read again like any other event, provided the tool server closes its
connection within that time. The wait is bounded, not a guarantee: when it runs
out, or the turn is stopped meanwhile, events still on their way are dropped.

The outcome is decided once, after that wait. A stop request accepted before
then, the wait included, is the outcome: the turn ends as cancelled (or
interrupted) and never as completed. A request that comes later is not accepted
(``cancel`` returns False). A turn that was stopped does not wait at all.

Whatever the outcome, no started call is left without an end. A call whose result
did not arrive is ended on the log by the turn itself, before the final event: as
``lost`` when the turn ended by itself, as ``cancelled`` when it was stopped. After
that nothing a tool server sends is published. Events are never saved: they show a
running turn and decide nothing.
"""
import json
import os
import secrets
import shutil
import socket
import sys
import threading
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path

from . import procs
from .runtimes.base import RUNTIME_ERROR_CODES, Final, Launch, Native, Text, TurnContext
from .store import Store, open_turn

STDERR_KEPT_CHARS = 65536
SINK_ENV, TOKEN_ENV = "PA_EVENT_SINK", "PA_EVENT_TOKEN"
TOOL_EVENT_VERSION = 1
# How long a turn that ended by itself waits for its tool servers' last events before its end is saved.
DRAIN_SECONDS = 5.0
_PROGRESS_FIELDS = ("stage", "stream", "reason")

# The reason shown for a turn that did not complete: by error code for a failed turn, by status
# for an interrupted one. It is saved in the ``end`` record and sent with the final event.
REASONS = {
    "runtime_not_installed": "runtime not installed",
    "runtime_not_logged_in": "login required",
    "model_or_effort_rejected": "model or effort rejected",
    "effort_unsupported": "model or effort rejected",
    "runtime_failed": "runtime failed",
    "session_unavailable": "runtime session unavailable",
    "interrupted": "turn interrupted",
}


class Busy(Exception):
    """The conversation already has a turn in progress."""


class _Turn:
    def __init__(self, conversation_id: str, number: int):
        self.conversation_id = conversation_id
        self.number = number
        self.log: list[tuple[str, dict]] = []   # every event so far; event n is log[n - 1]
        self.changed = threading.Condition()    # guards the log, ``closed`` and ``calls``
        self.closed = False
        # A tool call that has started and has no result yet -> (the kind of its last published event, its sequence).
        self.calls: dict[str, tuple[str, int]] = {}
        self.sealed = False             # once the open calls are settled, no tool event is published
        self.guard = threading.Lock()   # orders stop requests against the spawn and against ``settled``
        self.stop: str | None = None    # "cancelled" or "interrupted" once requested
        self.settled = False            # the outcome is decided; a stop request no longer changes it
        self.proc = None
        self.token: str | None = None   # the turn's place at the event sink, while it has one
        self.files: tuple[Path, ...] = ()   # per-turn files to remove when the turn ends
        self.reply: list[str] = []      # text delivered so far; saved only if the turn completes
        self.done = threading.Event()

    def publish(self, name: str, data: dict) -> None:
        with self.changed:
            if not self.closed:
                self.log.append((name, data))
                self.changed.notify_all()

    def close(self) -> None:
        with self.changed:
            self.closed = True
            self.changed.notify_all()

    def follow(self, after: int = 0):
        """Yield ``(n, name, data)`` for each event after ``after``, waiting for new ones until the turn has ended."""
        position = max(0, after)
        while True:
            with self.changed:
                while len(self.log) <= position and not self.closed:
                    self.changed.wait()
                batch = self.log[position:]
            if not batch:
                return
            for name, data in batch:
                position += 1
                yield position, name, data

    def tool_event(self, event: dict) -> None:
        """Publish one task-tool event (already checked) as its stream kind."""
        call_id, kind = event["call_id"], event["kind"]
        data = {"turn": self.number, "call_id": call_id, "sequence": event["sequence"], "time": event["time"]}
        with self.changed:
            if self.sealed:
                return  # the turn has settled its calls; nothing later is shown
            if kind == "progress":
                if event["stage"] == "output" and self.calls.get(call_id, ("", 0))[0] == "output":
                    return  # still writing: said once
                self.calls[call_id] = (event["stage"], event["sequence"])
                data.update({key: event[key] for key in _PROGRESS_FIELDS if key in event})
            elif kind == "readiness":
                self.calls[call_id] = (kind, event["sequence"])
                data["message"] = event["message"]
            else:
                self.calls.pop(call_id, None)
                data["status"] = event["status"]
            self.publish(f"tool_{kind}", data)

    def settle_calls(self, status: str) -> None:
        """End every call that started and has no result, as ``status``, and publish no tool event after that.

        Run when the turn's outcome is decided, so no started call is left without an end:
        ``lost`` when the turn ended by itself and the call's result never arrived,
        ``cancelled`` when the turn was stopped.
        """
        now = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        with self.changed:
            for call_id, (_, sequence) in list(self.calls.items()):
                self.publish("tool_result", {"turn": self.number, "call_id": call_id, "sequence": sequence + 1,
                                             "time": now, "status": status})
            self.calls.clear()
            self.sealed = True


def _tool_event(line: str) -> dict | None:
    """One sink line as a task-tool event, or None when it is not one this version reads."""
    try:
        event = json.loads(line)
    except ValueError:
        return None
    if not isinstance(event, dict) or event.get("version") != TOOL_EVENT_VERSION:
        return None
    call_id, sequence, kind = event.get("call_id"), event.get("sequence"), event.get("kind")
    if not isinstance(call_id, str) or not 0 < len(call_id) <= 200 or type(sequence) is not int:
        return None
    if not isinstance(event.get("time"), str):
        return None
    if kind == "progress":
        fits = event.get("stage") in ("started", "output", "stopping") and all(
            isinstance(event[key], str) for key in _PROGRESS_FIELDS if key in event)
    elif kind == "readiness":
        fits = isinstance(event.get("message"), str) and bool(event["message"])
    else:
        fits = kind == "result" and event.get("status") in ("completed", "cancelled", "lost")
    return event if fits else None


class EventSink:
    """The server's loopback listener for task-tool events; see the module text."""

    def __init__(self):
        self._server = socket.create_server(("127.0.0.1", 0))
        self.address = f"127.0.0.1:{self._server.getsockname()[1]}"
        self._turns: dict[str, _Turn] = {}
        self._guard = threading.Lock()
        # Every accepted connection that has not ended yet: its token, or None until its first line is read.
        self._connections: dict[int, str | None] = {}
        self._changed = threading.Condition()
        self._marks: dict[str, bool] = {}       # a drain's own connection -> whether it has been read
        threading.Thread(target=self._accept, daemon=True).start()

    def open(self, turn: _Turn) -> str:
        token = secrets.token_hex(16)
        with self._guard:
            self._turns[token] = turn
        return token

    def retire(self, token: str | None) -> None:
        with self._guard:
            self._turns.pop(token, None)

    def drain(self, token: str | None, seconds: float = DRAIN_SECONDS, stopped=lambda: False) -> bool:
        """Wait until everything a turn's tool servers wrote has been published.

        False when time ran out first or ``stopped()`` became true (``wake`` makes it look
        again); the caller then settles whatever is still open itself. Called when a runtime
        has ended by itself. Its tool servers end with it and close their connections; what
        they wrote before that may still be on its way. Two steps, both waited on and
        neither polled:

        1. a mark: this method connects to the listener itself. Connections are accepted in
           the order they were made, so when the mark has been read, every connection a tool
           server made earlier has been accepted and is counted;
        2. the end of every counted connection that belongs to this turn or has not yet
           said which turn it belongs to. A connection ends when its last line was published.
        """
        if token is None:
            return True
        deadline = time.monotonic() + seconds
        mark = secrets.token_hex(8)
        with self._changed:
            self._marks[mark] = False

        def read_out() -> bool:
            return not any(owner is None or owner == token for owner in self._connections.values())

        try:
            host, _, port = self.address.rpartition(":")
            with socket.create_connection((host, int(port)), timeout=seconds) as connection:
                connection.sendall((json.dumps({"sink": 1, "mark": mark}) + "\n").encode("utf-8"))
                with self._changed:
                    self._changed.wait_for(lambda: self._marks[mark] or stopped(),
                                           max(0.0, deadline - time.monotonic()))
                    if not self._marks[mark] or stopped():
                        return False
        except OSError:
            return False
        finally:
            with self._changed:
                self._marks.pop(mark, None)
        with self._changed:
            self._changed.wait_for(lambda: read_out() or stopped(), max(0.0, deadline - time.monotonic()))
            return read_out() and not stopped()

    def wake(self) -> None:
        """Have every drain look again at whether its turn was stopped."""
        with self._changed:
            self._changed.notify_all()

    def close(self) -> None:
        self._server.close()

    def _current(self, token) -> _Turn | None:
        with self._guard:
            return self._turns.get(token) if isinstance(token, str) else None

    def _accept(self) -> None:
        while True:
            try:
                connection, _ = self._server.accept()
            except OSError:
                return  # closed
            with self._changed:  # counted here, in order, before anything of it is read
                self._connections[id(connection)] = None
            threading.Thread(target=self._serve, args=(connection,), daemon=True).start()

    def _serve(self, connection: socket.socket) -> None:
        try:
            self._read(connection)
        finally:
            with self._changed:
                self._connections.pop(id(connection), None)
                self._changed.notify_all()

    def _read(self, connection: socket.socket) -> None:
        open_calls: dict[str, int] = {}     # call -> its last sequence number
        turn, token = None, None
        try:
            with connection, connection.makefile("r", encoding="utf-8", errors="replace") as reader:
                try:
                    hello = json.loads(reader.readline())
                except ValueError:
                    return
                if not isinstance(hello, dict) or hello.get("sink") != 1:
                    return
                with self._changed:
                    mark = hello.get("mark")
                    if isinstance(mark, str) and mark in self._marks:
                        self._marks[mark] = True  # a drain's own connection; it carries no events
                        self._changed.notify_all()
                        return
                token = hello.get("token")
                turn = self._current(token)
                if turn is None:
                    return
                with self._changed:
                    self._connections[id(connection)] = token
                for line in reader:
                    event = _tool_event(line)
                    if event is None:
                        continue
                    if self._current(token) is not turn:
                        return  # the turn has ended; nothing later is shown
                    if event["kind"] == "result":
                        open_calls.pop(event["call_id"], None)
                    else:
                        open_calls[event["call_id"]] = event["sequence"]
                    turn.tool_event(event)
        except OSError:
            pass
        finally:
            # The tool server went away with calls still open: each is over as far as this turn can tell.
            # When the turn was stopped, that is why it went away, so the calls end as cancelled, the same
            # word the turn itself uses when it settles them; which of the two gets there first does not matter.
            if turn is not None and self._current(token) is turn:
                now = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
                status = "cancelled" if turn.stop else "lost"
                for call_id, sequence in open_calls.items():
                    turn.tool_event({"call_id": call_id, "sequence": sequence + 1, "time": now,
                                     "kind": "result", "status": status})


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


def final_event(end: dict) -> dict:
    """What a turn's final event carries, from its ``end`` record."""
    return {key: end[key] for key in ("seq", "turn", "next_actor", "error_code", "reason") if key in end}


class Turns:
    def __init__(self, store: Store, cwd: str, lookup):
        self.store = store
        self.cwd = cwd
        self.lookup = lookup            # runtime name -> description or None
        self._guard = threading.Lock()
        # Per conversation: the turn lock, and an entry lock that orders turn starts against ``when_idle``.
        self._locks: dict[str, tuple[threading.Lock, threading.Lock]] = {}
        self._running: dict[str, _Turn] = {}
        self._latest: dict[str, _Turn] = {}     # each conversation's latest turn of this server, running or ended
        self.sink = EventSink()
        self.private_dir = store.root / "turns"  # per-turn files of the runtime descriptions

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

    def running(self, conversation_id: str) -> int | None:
        """The number of the conversation's turn in progress, or None."""
        with self._guard:
            turn = self._running.get(conversation_id)
        return turn.number if turn else None

    def find(self, conversation_id: str, number: int) -> _Turn | None:
        """The turn whose events can still be followed: the conversation's latest one of this server."""
        with self._guard:
            turn = self._latest.get(conversation_id)
        return turn if turn is not None and turn.number == number else None

    def start(self, conversation_id: str, text: str) -> _Turn:
        """Record the user message and run the turn; its events are read with ``follow``."""
        lock, entry = self._conversation_locks(conversation_id)
        with entry:  # the turn lock is only ever taken here, so ``when_idle`` can rely on its state
            acquired = lock.acquire(blocking=False)
        if not acquired:
            raise Busy(conversation_id)
        try:
            saved = self.store.records(conversation_id)
            turn = _Turn(conversation_id, saved[-1]["turn"] + 1 if saved else 1)
            user = self.store.append(conversation_id, turn.number, "user", text=text, next_actor="agent")
            with self._guard:
                self._running[conversation_id] = turn
                self._latest[conversation_id] = turn
        except BaseException:
            lock.release()
            raise
        turn.publish("turn_started", {"seq": user["seq"], "turn": turn.number})
        threading.Thread(target=self._run, args=(turn, text, lock), daemon=True).start()
        return turn

    def cancel(self, conversation_id: str) -> bool:
        """Cancel the running turn and return once its final record is written; False when none runs."""
        return self._stop(conversation_id, "cancelled")

    def shutdown(self) -> None:
        """Close every running turn as interrupted before the server exits."""
        with self._guard:
            running = list(self._running)
        for conversation_id in running:
            self._stop(conversation_id, "interrupted")
        self.sink.close()

    def _stop(self, conversation_id: str, status: str) -> bool:
        with self._guard:
            turn = self._running.get(conversation_id)
        if turn is None:
            return False
        with turn.guard:
            # A stop is accepted until the turn's outcome is decided, and an accepted stop is the outcome.
            accepted = not turn.settled
            if accepted and turn.stop is None:
                turn.stop = status
            proc = turn.proc
        if accepted:
            self.sink.wake()  # a turn waiting for its tool servers' last events stops waiting
            if proc is not None:
                procs.terminate(proc)
        turn.done.wait()
        return accepted

    def _run(self, turn: _Turn, text: str, lock: threading.Lock) -> None:
        try:
            status, error_code = self._drive(turn, text)
        except Exception:
            traceback.print_exc(file=sys.stderr)
            if turn.proc is not None:
                procs.terminate(turn.proc)
            status, error_code = turn.stop or "failed", None if turn.stop else "runtime_failed"
        if turn.stop is None:
            # The runtime ended by itself, so its tool servers are ending too. What they already wrote belongs
            # to this turn: publish it before the end. The wait is bounded, and a stop request ends it.
            self.sink.drain(turn.token, stopped=lambda: turn.stop is not None)
        with turn.guard:
            # Decided here, once. A stop accepted up to this point, also during the wait above, is the outcome:
            # an accepted cancellation is never followed by a completion. A later one is not accepted.
            if turn.stop:
                status, error_code = turn.stop, None
            turn.settled = True
        self.sink.retire(turn.token)  # what a tool server still sends is no longer part of this turn
        # No started call is left without an end: one whose result never arrived is over as lost, or as
        # cancelled when the turn was stopped. Nothing of the tool servers is published after this.
        turn.settle_calls("lost" if status in ("completed", "failed") else "cancelled")
        for path in turn.files:
            try:
                os.unlink(path)
            except OSError:
                pass
        end = self.store.append(turn.conversation_id, turn.number, "end",
                                **_ending(status, error_code, "".join(turn.reply)))
        # The turn is over once its end record is saved: free the conversation before the client
        # hears the outcome, so what it sends next (a turn, a settings change) is not refused as busy.
        with self._guard:
            del self._running[turn.conversation_id]
        lock.release()
        turn.done.set()
        if status != "interrupted":  # a stopping server sends no final event
            turn.publish(f"turn_{status}", final_event(end))
        turn.close()

    def _drive(self, turn: _Turn, text: str) -> tuple[str, str | None]:
        meta = self.store.meta(turn.conversation_id)
        runtime = self.lookup(meta["runtime"])
        executable = shutil.which(runtime.executable) if runtime else None
        if not executable:
            return turn.stop or "failed", None if turn.stop else "runtime_not_installed"
        turn.token = self.sink.open(turn)
        if hasattr(runtime, "launch"):
            context = TurnContext(conversation_id=turn.conversation_id, turn=turn.number, checkout=Path(self.cwd),
                                  private_dir=self.private_dir, sink_address=self.sink.address,
                                  sink_token=turn.token)
            launch_with = runtime.launch(meta["model"], meta["effort"], dict(meta["native"]), context)
        else:
            launch_with = Launch(runtime.argv(meta["model"], meta["effort"], dict(meta["native"])))
        turn.files = tuple(launch_with.files)
        argv = [executable, *launch_with.argv]
        env = {**procs.clean_env(os.environ), **launch_with.env,
               SINK_ENV: self.sink.address, TOKEN_ENV: turn.token}
        with turn.guard:
            if turn.stop:
                return turn.stop, None
            proc = procs.spawn(argv, self.cwd, env)
            turn.proc = proc
        launch = {"argv": argv, "model": meta["model"], "effort": meta["effort"]}
        child = procs.identity(proc.pid)
        if child:
            launch["child"] = child
        self.store.append(turn.conversation_id, turn.number, "launch", **launch)

        stderr_tail: list[str] = []
        threads = [threading.Thread(target=_feed, args=(proc, text), daemon=True),
                   threading.Thread(target=_drain, args=(proc.stderr, stderr_tail), daemon=True)]
        for thread in threads:
            thread.start()
        finals: list[Final] = []
        native = dict(meta["native"])
        for line in proc.stdout:
            for item in runtime.parse(line.rstrip("\r\n")):
                if isinstance(item, Final):
                    finals.append(item)
                elif isinstance(item, Native):
                    native.update(item.data)
                    self.store.set_native(turn.conversation_id, native)
                elif isinstance(item, Text) and not turn.stop:
                    turn.reply.append(item.text)
                    turn.publish("text", {"turn": turn.number, "text": item.text})
        exit_code = proc.wait()
        for thread in threads:
            thread.join()
        return _outcome(turn.stop, finals, exit_code,
                        lambda: runtime.exit_error(exit_code, "".join(stderr_tail)))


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


def recover(store: Store) -> None:
    """Close turns left open by an earlier server as interrupted; relaunch nothing."""
    for meta in store.all():
        pending = open_turn(store.records(meta["id"]))
        if pending is None:
            continue
        procs.terminate_owned(pending["child"])
        store.append(meta["id"], pending["turn"], "end", **_ending("interrupted"))
