"""The events of a task tool call: what the executor pushes to a host's sink while it runs.

A sink is any callable taking one event (or ``None``). It is called in order from the
thread that waits on the call; a sink that raises is ignored. An event is a JSON object::

    {"version": 1, "call_id": ID, "sequence": N, "time": UTC, "kind": KIND, ...}

- ``progress``: ``stage`` is ``started``, ``output`` (with ``stream``) or ``stopping`` (with
  ``reason`` ``cancelled``). It never carries the command's text.
- ``readiness``: a person must act now; ``message`` is the definition's sentence, display only.
- ``result``: always last; ``status`` is ``completed`` or ``cancelled``, with ``exit_code``.

``call_id`` is the host's identifier for the call, or one assigned here.
"""
import datetime
import json
import uuid

VERSION = 1
KINDS = ("progress", "readiness", "result")


def new_call_id() -> str:
    return "c-" + uuid.uuid4().hex


def is_call_id(value) -> bool:
    return isinstance(value, str) and 0 < len(value) <= 200


class Emitter:
    """Builds the events of one call in order and hands each to the sink."""

    def __init__(self, call_id: str, sink=None):
        self.call_id, self._sink, self._sequence = call_id, sink, 0

    def emit(self, kind: str, **fields) -> dict:
        self._sequence += 1
        event = {"version": VERSION, "call_id": self.call_id, "sequence": self._sequence,
                 "time": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds"),
                 "kind": kind, **fields}
        if self._sink is not None:
            try:
                self._sink(event)
            except Exception:  # a broken sink never changes what the task does
                pass
        return event


def check(event) -> dict:
    """Return ``event`` when it has the envelope of this format; raise ``ValueError`` otherwise."""
    if not (isinstance(event, dict) and event.get("version") == VERSION and is_call_id(event.get("call_id"))
            and isinstance(event.get("sequence"), int) and event.get("kind") in KINDS):
        raise ValueError("not a task tool event")
    return event


def dumps(event: dict) -> str:
    """One event as one line of JSON, without the line break."""
    return json.dumps(check(event), ensure_ascii=False, separators=(",", ":"))
