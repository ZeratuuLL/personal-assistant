"""The event format of a task tool call: what the executor pushes to a host's sink.

Audience: the executor, which emits events, and the tool server and the repository app,
which forward and display them. This module starts nothing and reads no state.

A **sink** is any callable taking one event. The executor calls it from the thread that
waits on the call, one event at a time and in order. A sink that raises is ignored: a
broken display never changes what a task does. ``None`` is a valid sink.

An **event** is a JSON object. Every event carries the same envelope::

    {"version": 1,
     "call_id": "c-9f2c...",        the call this event belongs to
     "sequence": 1,                 1, 2, 3 ... within the call, without gaps
     "time": "2027-03-10T18:00:00.123+00:00",   when it was emitted, UTC
     "kind": "progress" | "readiness" | "result",
     ...the fields of that kind}

``call_id`` is the host's own identifier for the tool call when the transport gives one;
otherwise ``new_call_id`` assigns one. It is 1 to 200 characters of text. It is the same
value the call's result carries and the private trace is filed under.

The kinds and their fields:

``progress``
    ``stage`` is ``"started"`` (the command was launched), ``"output"`` (the command wrote
    something; ``stream`` is ``"stdout"`` or ``"stderr"``) or ``"stopping"`` (the call is
    being stopped; ``reason`` is ``"cancelled"``). A progress event never carries the
    command's text: output is task data and may be private.

``readiness``
    A person must act now, for example sign in. ``message`` is the sentence the tool's
    definition declares for the marker that appeared; the host shows it as given. It is
    display only: nothing is answered through the event path.

``result``
    The call is over; always the last event of a call. ``status`` is ``"completed"`` (the
    command ended by itself; ``exit_code`` is its status), ``"cancelled"`` (it was stopped
    on request; ``exit_code`` is its status) or ``"lost"`` (the executor's helper went away
    before reporting; ``exit_code`` is ``null``). The task's data is not in the event; it
    is the value the call returns.

One event serializes to one line with ``dumps`` and is read back with ``loads``. Readers
ignore fields they do not know and reject a ``version`` they do not know.
"""
import datetime
import json
import uuid

VERSION = 1
KINDS = ("progress", "readiness", "result")
STAGES = ("started", "output", "stopping")
STATUSES = ("completed", "cancelled", "lost")
MAX_CALL_ID_LENGTH = 200


def new_call_id() -> str:
    """An identifier for a call whose host supplied none."""
    return "c-" + uuid.uuid4().hex


def is_call_id(value) -> bool:
    return isinstance(value, str) and 0 < len(value) <= MAX_CALL_ID_LENGTH


class Emitter:
    """Builds the events of one call in order and hands each to the sink."""

    def __init__(self, call_id: str, sink=None):
        if not is_call_id(call_id):
            raise ValueError("a call identifier is 1 to 200 characters of text")
        self.call_id = call_id
        self._sink = sink
        self._sequence = 0

    def progress(self, stage: str, **fields) -> dict:
        return self._emit("progress", stage=stage, **fields)

    def readiness(self, message: str) -> dict:
        return self._emit("readiness", message=message)

    def result(self, status: str, exit_code: int | None) -> dict:
        return self._emit("result", status=status, exit_code=exit_code)

    def _emit(self, kind: str, **fields) -> dict:
        self._sequence += 1
        event = {"version": VERSION, "call_id": self.call_id, "sequence": self._sequence,
                 "time": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds"),
                 "kind": kind, **fields}
        check(event)
        if self._sink is not None:
            try:
                self._sink(event)
            except Exception:  # a broken sink never changes what the task does
                pass
        return event


def check(event) -> dict:
    """Return ``event`` when it fits the format; raise ``ValueError`` otherwise."""
    if not isinstance(event, dict):
        raise ValueError("an event is an object")
    if event.get("version") != VERSION:
        raise ValueError("unknown event version")
    if not is_call_id(event.get("call_id")):
        raise ValueError("an event carries its call identifier")
    sequence = event.get("sequence")
    if not isinstance(sequence, int) or isinstance(sequence, bool) or sequence < 1:
        raise ValueError("an event carries its sequence number")
    if not isinstance(event.get("time"), str):
        raise ValueError("an event carries its time")
    kind = event.get("kind")
    if kind == "progress":
        stage = event.get("stage")
        fits = (stage == "started"
                or stage == "output" and event.get("stream") in ("stdout", "stderr")
                or stage == "stopping" and event.get("reason") == "cancelled")
    elif kind == "readiness":
        fits = isinstance(event.get("message"), str) and bool(event["message"])
    elif kind == "result":
        code = event.get("exit_code")
        fits = (event.get("status") in STATUSES
                and (code is None or isinstance(code, int) and not isinstance(code, bool)))
    else:
        raise ValueError("unknown event kind")
    if not fits:
        raise ValueError(f"a {kind} event with missing or wrong fields")
    return event


def dumps(event: dict) -> str:
    """One event as one line of JSON, without the line break."""
    return json.dumps(check(event), ensure_ascii=False, separators=(",", ":"))


def loads(line: str) -> dict:
    """Read back one line written by ``dumps``; raise ``ValueError`` when it is not an event."""
    return check(json.loads(line))
