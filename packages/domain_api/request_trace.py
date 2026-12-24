"""Value-free request trace: one private JSON-lines file per tool call.

The Python side of ``request-trace.ts``, for the dispatcher's own records. Each record
says where a call is (``admission``, ``sign-in``, ``search``, ``read``, ``cleanup``,
``result``) using closed fields, slugs and one integer duration only; anything else is
dropped and replaced by one ``invalid-record`` point.
Writing never raises into the caller. The files are plain JSON lines, read directly.

- ``record(**fields)``: append one record. ``call`` names the call; by default it is
  ``PA_TRACE_ID`` or, for a direct run, a new ``c-`` identifier.
- ``prune()``: remove call files older than seven days (the dispatcher, at each start).

Files: ``<application folder>/runs/trace/<call id>.jsonl`` (folder 0700, files 0600),
beside the private trace store, so ``PA_TRACE_HOME`` isolates tests here too.
"""
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path

from . import trace as trace_store

STAGES = frozenset({"admission", "sign-in", "search", "read", "cleanup", "result"})
PHASES = frozenset({"start", "end", "point"})
OUTCOMES = frozenset({"completed", "failed", "timeout", "cancelled", "partial", "skipped", "refused"})
RECORD_BYTES = 512
CALL_RECORDS = 2000
RETENTION_SECONDS = 7 * 24 * 60 * 60
_SLUG = re.compile(r"[a-z][a-z0-9.-]{0,63}")
_KEYS = frozenset({"source", "operation", "stage", "step", "phase", "outcome", "error", "cause", "dur"})
_lock = threading.Lock()
_calls: dict[str, dict] = {}    # per call: sequence, written, start, truncated


def directory() -> Path:
    return trace_store.home().parent / "runs" / "trace"


def _slug(value) -> bool:
    return type(value) is str and _SLUG.fullmatch(value) is not None


def _count(value) -> bool:
    return type(value) is int and value >= 0


def _checked(fields: dict) -> dict | None:
    """The contract's fields in order, or ``None`` when anything is outside it."""
    if set(fields) - _KEYS or not all(_slug(fields.get(key)) for key in ("source", "operation", "step")):
        return None
    if fields.get("stage") not in STAGES or fields.get("phase") not in PHASES:
        return None
    outcome = fields.get("outcome")
    if outcome is not None and outcome not in OUTCOMES:
        return None
    if any(fields.get(key) is not None and not _slug(fields[key]) for key in ("error", "cause")):
        return None
    if fields.get("dur") is not None and not _count(fields["dur"]):
        return None
    return {key: fields[key] for key in ("source", "operation", "stage", "step", "phase", "outcome", "error", "cause")
            if fields.get(key) is not None}


def _call_id(call) -> str:
    if trace_store.is_call_id(call):
        return call
    given = os.environ.get("PA_TRACE_ID")
    if not trace_store.is_call_id(given):
        given = os.environ["PA_TRACE_ID"] = "c-" + secrets.token_hex(8)
    return given


def record(*, call=None, **fields) -> None:
    """Append one record to the call's file. Never raises, never waits on another writer."""
    try:
        call_id = _call_id(call)
        now = time.time()
        with _lock:
            state = _calls.setdefault(call_id, {"sequence": 0, "written": 0, "start": now, "truncated": False})
            if state["truncated"]:
                return
            def line(checked, dur=None):
                value = {"t": int(now * 1000), "call": call_id, "seq": state["sequence"] + 1, "pid": os.getpid(),
                         **checked, "ms": int((now - state["start"]) * 1000)}
                if dur is not None:
                    value["dur"] = dur
                text = json.dumps(value, separators=(",", ":"))
                return text if len(text.encode("utf-8")) <= RECORD_BYTES else None

            checked = _checked(fields)
            text = None if checked is None else line(checked, fields.get("dur"))
            if text is None:
                text = line({"source": fields["source"] if _slug(fields.get("source")) else "unknown",
                             "operation": fields["operation"] if _slug(fields.get("operation")) else "unknown",
                             "stage": fields["stage"] if fields.get("stage") in STAGES else "result",
                             "step": "invalid-record", "phase": "point"})
            if state["written"] >= CALL_RECORDS:
                state["truncated"] = True
                text = line({"source": "trace", "operation": "trace", "stage": "result", "step": "truncated",
                             "phase": "point"})
            folder = directory()
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            descriptor = os.open(folder / f"{call_id}.jsonl", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            try:
                os.write(descriptor, (text + "\n").encode("utf-8"))
            finally:
                os.close(descriptor)
            state["sequence"] += 1
            state["written"] += 1
    except Exception:
        pass


def prune(now: float | None = None) -> None:
    """Remove call files older than the retention period. Never raises."""
    try:
        cutoff = (time.time() if now is None else now) - RETENTION_SECONDS
        for path in directory().glob("*.jsonl"):
            try:
                if path.stat().st_mtime < cutoff:
                    path.unlink()
            except OSError:
                pass
    except Exception:
        pass
