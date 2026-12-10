"""Server-owned conversation records: metadata and an append-only turn log.

Layout under the storage root (``PA_AGENT_HOME``, default the Mac application-data
folder): ``server.lock``, ``conversations/<id>/meta.json`` and
``conversations/<id>/turns.jsonl``. Directories are 0700 and files 0600. Each turn
record is one complete JSON line flushed before execution proceeds. Log readers
and writers share an OS lock. An incomplete crash tail is archived privately in
the conversation's incomplete-records/ directory before log repair; completed
records and their schema stay unchanged. A runtime's own session data
lives wherever that runtime keeps it and is never touched here. A conversation
exists for readers once its ``meta.json`` does; a new one gets its turn log first,
so a folder without ``meta.json`` is not a conversation and is never listed.

A turn's records, in order: ``user`` (``text``, ``next_actor``), ``launch`` when a
runtime was started, and ``end`` (``status``, ``next_actor``, the ``error_code`` and
``reason`` of a turn that did not complete, the ``reply`` of one that did). Reply
text is saved only in a completed ``end``, whose optional ``history`` retains
ordered assistant segments and tools. Tool calls, full public results and usage
also append during execution, preserving evidence even if a turn never completes.

``meta.json`` holds the conversation's runtime, its *current* model and effort
(``set_settings``), the runtime's own session state (``native``) and, once a turn
was dismissed, ``dismissed``: the numbers of turns the user chose to hide. What
each turn actually ran with is its ``user``/``launch`` record (``turns``), so changing the
current settings never rewrites history. Every metadata change rereads the file
and replaces it whole under one guard, so concurrent changes do not undo each other.
"""
import base64
import fcntl
import hashlib
import json
import os
import re
import threading
import uuid
from contextlib import contextmanager
from .runtimes.base import NativeCapture, PublicEntry
from datetime import datetime, timezone
from pathlib import Path

HOME_SETTING = "PA_AGENT_HOME"
DEFAULT_HOME = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "agent"
PREVIEW_CHARS = 80
# A turn that ended this way can be dismissed; a completed or running one cannot.
DISMISSIBLE = ("failed", "cancelled", "interrupted")

_ID = re.compile(r"[0-9a-f]{32}")


def home() -> Path:
    chosen = os.environ.get(HOME_SETTING)
    return Path(chosen).expanduser().absolute() if chosen else DEFAULT_HOME


def _private_dir(path: Path) -> None:
    missing = [p for p in (path, *path.parents) if not p.exists()]
    for p in reversed(missing):
        p.mkdir(mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)


def _write_private(path: Path, text: str) -> None:
    pending = path.with_name(path.name + ".tmp")
    fd = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(text)
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(pending, 0o600)
    os.replace(pending, path)


class Store:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.conversations = self.root / "conversations"
        self.lock_path = self.root / "server.lock"
        _private_dir(self.root)
        _private_dir(self.conversations)
        self._guard = threading.Lock()

    def _dir(self, conversation_id: str) -> Path:
        if not isinstance(conversation_id, str) or not _ID.fullmatch(conversation_id):
            raise KeyError(conversation_id)
        return self.conversations / conversation_id

    def create(self, runtime: str, model: str, effort: str) -> dict:
        meta = {"id": uuid.uuid4().hex, "runtime": runtime, "model": model, "effort": effort,
                "created_at": datetime.now(timezone.utc).isoformat(timespec="microseconds"), "native": {}}
        folder = self._dir(meta["id"])
        with self._guard:
            _private_dir(folder)
            # ``meta.json`` is what makes a conversation visible (``all``, ``meta``), and it appears
            # in one rename, so it is written last: whoever sees it finds the turn log as well.
            os.close(os.open(folder / "turns.jsonl", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600))
            _write_private(folder / "meta.json", json.dumps(meta))
        return meta

    def meta(self, conversation_id: str) -> dict:
        """Saved metadata; ``KeyError`` when there is no such conversation."""
        try:
            return json.loads((self._dir(conversation_id) / "meta.json").read_text(encoding="utf-8"))
        except FileNotFoundError:
            raise KeyError(conversation_id) from None

    def all(self) -> list[dict]:
        found = [self.meta(entry.name) for entry in self.conversations.iterdir()
                 if _ID.fullmatch(entry.name) and (entry / "meta.json").exists()]
        return sorted(found, key=lambda meta: (meta["created_at"], meta["id"]))

    def _change(self, conversation_id: str, change) -> dict:
        """Apply ``change(meta)`` to the saved metadata and replace the file atomically."""
        with self._guard:
            meta = self.meta(conversation_id)
            change(meta)
            _write_private(self._dir(conversation_id) / "meta.json", json.dumps(meta))
        return meta

    def native_state(self, conversation_id: str, runtime: str) -> dict:
        """Private state, proven history coverage and accepted input for one backend.

        None boundaries are unknown; zero is a known empty boundary. Launch,
        session identity and input acceptance never prove finalized coverage.
        """
        return _native_state(self.meta(conversation_id), runtime, self.records(conversation_id))

    def set_native(self, conversation_id: str, native: dict, *, runtime: str | None = None,
                   through_turn: int | None = None,
                   input_accepted_through_turn: int | None = None) -> None:
        """Save independent host attestations, never infer one from the other.

        through_turn means proven COMPLETE FINALIZED history, not input sent.
        The runner additionally binds acknowledgments to the active session and
        launch, rejects callbacks after driver completion, and bounds coverage
        to the supplied snapshot. The two-argument legacy form stays readable.
        """
        for boundary in (through_turn, input_accepted_through_turn):
            if boundary is not None and (type(boundary) is not int or boundary < 0):
                raise ValueError("invalid native history boundary")

        def change(meta: dict) -> None:
            if (runtime is None and "native_backends" not in meta
                    and through_turn is None and input_accepted_through_turn is None):
                meta["native"] = native
                return
            backend = runtime or meta["runtime"]
            states = meta.setdefault("native_backends", {})
            records = self.records(conversation_id)
            current = _native_state(meta, backend, records)
            if through_turn is not None:
                ended = {r["turn"] for r in records if r["type"] == "end"}
                if through_turn > max(ended, default=0) or any(
                        r["turn"] <= through_turn and r["turn"] not in ended for r in records):
                    raise ValueError("native history coverage requires finalized turns")
                previous = current["through_turn"]
                if previous is not None and through_turn < previous:
                    raise ValueError("native history coverage cannot move backwards")
            if input_accepted_through_turn is not None:
                active = open_turn(records)
                if (backend != meta["runtime"] or active is None
                        or input_accepted_through_turn != active["turn"]):
                    raise ValueError("input acknowledgment requires the active backend turn")
                previous = current["input_accepted_through_turn"]
                if previous is not None and input_accepted_through_turn < previous:
                    raise ValueError("input acceptance cannot move backwards")
            states[backend] = {
                "data": native,
                "through_turn": current["through_turn"] if through_turn is None else through_turn,
                "input_accepted_through_turn": (current["input_accepted_through_turn"]
                                               if input_accepted_through_turn is None
                                               else input_accepted_through_turn),
            }
            if backend == meta["runtime"]:
                meta["native"] = native
        self._change(conversation_id, change)

    def continuation(self, conversation_id: str, provider: str) -> object:
        """Opaque state for only this provider; never public model context."""
        return self.meta(conversation_id).get("continuations", {}).get(provider)

    def set_continuation(self, conversation_id: str, provider: str, data: object) -> None:
        def change(meta: dict) -> None:
            meta.setdefault("continuations", {})[provider] = data
        self._change(conversation_id, change)

    def append_private_segment(self, conversation_id: str, turn: int, *, provider: str,
                               runtime: str, wire_format: str, source_id: str,
                               compatible_runtimes, response: dict, complete: bool,
                               source_turn: int | None = None, required_runtimes=None,
                               capture: NativeCapture | None = None) -> dict:
        """Persist exact protocol capture before the owner releases an execution frame.

        turn is the current append turn; source_turn identifies an older turn
        when authoritative export establishes previously missing private material.
        No credentials, HTTP headers or auth progress belong in response blocks.
        """
        from .context import private_segment
        source_turn = turn if source_turn is None else source_turn
        if type(source_turn) is not int or not 0 < source_turn <= turn:
            raise ValueError("invalid private source turn")
        segment = private_segment(provider=provider, runtime=runtime, wire_format=wire_format,
                                  source_id=source_id, compatible_runtimes=compatible_runtimes,
                                  response=response, complete=complete, required_runtimes=required_runtimes)
        if capture is not None and not isinstance(capture, NativeCapture):
            raise ValueError("private capture must be a NativeCapture")
        fields = {} if capture is None else {"capture": capture.to_dict()}
        return self.append(conversation_id, turn, "private_segment", source_turn=source_turn,
                           segment=segment, **fields)

    def import_public_history(self, conversation_id: str, *, target_turn: int, source_id: str,
                              entries: tuple[PublicEntry, ...], capture_sequences: tuple[int, ...],
                              through_seq: int, refines: tuple[int, ...] = ()) -> dict:
        """Reconcile complete captured facts under the append lock, never execute.

        The import is evidence, not an attestation of completeness. A subsequent
        attestation must bind the effective projection and this source record.
        """
        from .context import admission_seal_for, history_import_fields, public_entry, public_history
        entries = list(entries)
        sequences, refinements = list(capture_sequences), list(refines)
        with self._log(conversation_id) as (log, saved):
            seal = admission_seal_for(saved, target_turn)
            if seal is not None and seal["scope"]["conversation_id"] != conversation_id:
                raise ValueError("admission seal belongs to another conversation")
            for record in saved:
                if record["type"] != "history_import" or record["target_turn"] != target_turn:
                    continue
                normalized = [public_entry(entry) for entry in entries]
                if (record["source_id"] == source_id and record["entries"] == normalized
                        and record["capture_sequences"] == sequences and record["refines"] == refinements
                        and all(entry.get("turn", target_turn) == target_turn for entry in entries)):
                    public_history(saved)
                    return record
                raise ValueError("conflicting public history import")
            fields = history_import_fields(saved, target_turn=target_turn, source_id=source_id,
                                           entries=entries, capture_sequences=sequences,
                                           through_seq=through_seq, refines=refinements)
            return self._append_log(log, saved, saved[-1]["turn"], "history_import", **fields)

    def attest_history(self, conversation_id: str, target_turn: int, evidence: dict, *,
                       supersedes: int | None = None) -> dict:
        """Save explicit capture/export evidence; never derive it from native state.

        A later authoritative export may establish legacy material. Supersession
        must name the prior evidence sequence explicitly; snapshots reject
        conflicting claims rather than selecting one by timestamp.
        """
        if type(target_turn) is not int or target_turn < 1:
            raise ValueError("invalid history source turn")
        if supersedes is not None and (type(supersedes) is not int or supersedes < 1):
            raise ValueError("invalid superseded evidence sequence")
        with self._log(conversation_id) as (log, saved):
            if not any(record["turn"] == target_turn and record["type"] == "end" for record in saved):
                raise ValueError("history attestation requires a finalized source turn")
            return self._append_log(log, saved, saved[-1]["turn"], "history_evidence",
                                    target_turn=target_turn, evidence=evidence, supersedes=supersedes)

    def snapshot(self, conversation_id: str, *, provider: str, runtime: str,
                 wire_format: str, through_seq: int | None = None, through_turn: int | None = None):
        """Freeze source records and private continuations without changing any ack.

        Metadata lock precedes log lock, as in native-state updates. Log repair
        retains its existing protected crash-fragment behavior.
        """
        from .context import build_history_snapshot
        with self._guard:
            with self._log(conversation_id) as (_, saved):
                return build_history_snapshot(saved, provider=provider, runtime=runtime,
                                              wire_format=wire_format, through_seq=through_seq,
                                              through_turn=through_turn,
                                              continuations=self.meta(conversation_id).get("continuations", {}))

    def set_settings(self, conversation_id: str, model: str, effort: str, *, runtime: str | None = None) -> dict:
        """Save next-turn settings without rewriting earlier turns."""
        def change(meta: dict) -> None:
            if runtime is not None and runtime != meta["runtime"]:
                old = meta["runtime"]
                meta.setdefault("original_runtime", old)
                state = _native_state(meta, old, self.records(conversation_id))
                meta.setdefault("native_backends", {}).setdefault(old, state)
                meta["runtime"] = runtime
                meta["native"] = meta["native_backends"].get(runtime, {}).get("data", {})
            meta.update(model=model, effort=effort)
        return self._change(conversation_id, change)

    def dismiss(self, conversation_id: str, turn: int) -> dict:
        """Mark a turn as dismissed; its records stay. Returns the metadata."""
        def change(meta: dict) -> None:
            if turn not in meta.setdefault("dismissed", []):
                meta["dismissed"].append(turn)
        return self._change(conversation_id, change)

    def preview(self, conversation_id: str) -> str:
        """The start of the first committed user message; empty before any message."""
        records = self.records(conversation_id)
        return records[0]["text"][:PREVIEW_CHARS] if records else ""

    @contextmanager
    def _log(self, conversation_id: str):
        """One read/repair/append boundary, shared by threads and Store processes.

        Lock the existing log inode and never replace it. A killed writer releases
        the OS lock; the next reader can then preserve and repair its final tail.
        """
        try:
            log = (self._dir(conversation_id) / "turns.jsonl").open("r+b")
        except FileNotFoundError:
            raise KeyError(conversation_id) from None
        with log:
            fcntl.flock(log.fileno(), fcntl.LOCK_EX)
            try:
                yield log, self._read_log(log)
            finally:
                fcntl.flock(log.fileno(), fcntl.LOCK_UN)

    def _read_log(self, log) -> list[dict]:
        raw = log.read()
        boundary = raw.rfind(b"\n") + 1
        # Corruption inside the committed prefix is not a crash-tail repair.
        records = [json.loads(line) for line in raw[:boundary].split(b"\n") if line]
        tail = raw[boundary:]
        if not tail:
            return records
        try:
            final = json.loads(tail)
        except (json.JSONDecodeError, UnicodeDecodeError):
            # Preserve every byte and its origin durably BEFORE shortening the
            # log. These private artifacts are never public history/model input.
            folder = Path(log.name).parent
            archive = folder / "incomplete-records"
            _private_dir(archive)
            evidence = {
                "version": 1,
                "source": "turns.jsonl",
                "offset": boundary,
                "source_size": len(raw),
                "prefix_sha256": hashlib.sha256(raw[:boundary]).hexdigest(),
                "fragment_sha256": hashlib.sha256(tail).hexdigest(),
                "fragment_base64": base64.b64encode(tail).decode("ascii"),
            }
            _write_private(archive / (uuid.uuid4().hex + ".json"), json.dumps(evidence))
            for directory in (archive, folder):
                fd = os.open(directory, os.O_RDONLY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
            os.ftruncate(log.fileno(), boundary)
            os.fsync(log.fileno())
        else:
            # Old complete JSON records without a final newline remain readable.
            # Preserve complete facts even if a writer died before its delimiter.
            log.seek(0, os.SEEK_END)
            if os.write(log.fileno(), b"\n") != 1:
                raise OSError("turn record delimiter write made no progress")
            os.fsync(log.fileno())
            records.append(final)
        return records

    def records(self, conversation_id: str) -> list[dict]:
        """Read complete records, repairing only an archived incomplete final tail."""
        with self._log(conversation_id) as (_, records):
            return records

    def append(self, conversation_id: str, turn: int, type_: str, **fields) -> dict:
        """Append one record with the next sequence number and return it."""
        if type_ == "assistant":
            raise ValueError("assistant text belongs only in a completed end record")
        if type_ == "end":
            if fields.get("status") != "completed" and ("reply" in fields or "history" in fields):
                raise ValueError("unsuccessful turns cannot save assistant history or reply")
            if "history" in fields:
                from .context import public_entry
                fields["history"] = [public_entry(item) for item in fields["history"]]
                if any(item["type"] not in ("assistant", "tool_call", "tool_result") for item in fields["history"]):
                    raise ValueError("end history contains only the assistant/tool exchange")
                text = "".join(item["text"] for item in fields["history"] if item["type"] == "assistant")
                if text != fields.get("reply"):
                    raise ValueError("completed history must preserve the exact reply text")
        with self._log(conversation_id) as (log, saved):
            if type_ == "end" and "history" in fields:
                from .context import public_entry
                saved_tools = [public_entry(r) for r in saved
                               if r["turn"] == turn and r["type"] in ("tool_call", "tool_result")]
                end_tools = [r for r in fields["history"] if r["type"] in ("tool_call", "tool_result")]
                if end_tools != saved_tools:
                    raise ValueError("completed history must preserve all recorded calls/results in order")
            return self._append_log(log, saved, turn, type_, **fields)

    def _append_log(self, log, saved: list[dict], turn: int, type_: str, **fields) -> dict:
        """Append while the caller holds the existing complete-record boundary."""
        sequence = saved[-1]["seq"] + 1 if saved else 1
        record = {"seq": sequence, "turn": turn, "type": type_, **fields}
        line = (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8")
        log.seek(0, os.SEEK_END)
        remaining = memoryview(line)
        while remaining:
            written = os.write(log.fileno(), remaining)
            if not written:
                raise OSError("turn record write made no progress")
            remaining = remaining[written:]
        os.fsync(log.fileno())
        return record


def open_turn(records: list[dict]) -> dict | None:
    """``{turn, child}`` for a last turn that has no ``end`` record, else None."""
    if not records:
        return None
    turn = records[-1]["turn"]
    if any(record["turn"] == turn and record["type"] == "end" for record in records):
        return None
    child = next((r.get("child") for r in records if r["turn"] == turn and r["type"] == "launch"), None)
    return {"turn": turn, "child": child}


def next_actor(records: list[dict]) -> str:
    """Who owns the next turn, as last saved; a new conversation starts with the user."""
    return next((record["next_actor"] for record in reversed(records) if "next_actor" in record), "user")


def messages(records: list[dict]) -> list[dict]:
    """Ordered user and assistant messages.

    A user message carries its turn's ``status`` (``running`` until the turn ends)
    and, when the turn did not complete, its saved ``error_code`` and ``reason``.
    An assistant message exists only for a completed turn.
    """
    result = []
    for record in records:
        if record["type"] == "user":
            result.append({"turn": record["turn"], "role": "user", "text": record["text"], "status": "running"})
        elif record["type"] == "end":  # ends the turn of the last user message
            result[-1].update({key: record[key] for key in ("status", "error_code", "reason") if key in record})
            if record["status"] == "completed":
                result.append({"turn": record["turn"], "role": "assistant", "text": record["reply"]})
    return result


def turns(records: list[dict], dismissed=(), *, default_runtime: str | None = None) -> list[dict]:
    """One ``{turn, model, effort, dismissed}`` per turn, in order.

    Settings come from the accepted user record and are refined by launch.
    Legacy records without runtime can use original_runtime from metadata as
    default_runtime; never substitute the newly selected backend after a switch.
    """
    result: dict[int, dict] = {}
    for record in records:
        if record["type"] == "user":
            result[record["turn"]] = {"turn": record["turn"], "model": record.get("model"),
                                      "effort": record.get("effort"), "dismissed": record["turn"] in dismissed}
            runtime = record.get("runtime", default_runtime)
            if runtime is not None:
                result[record["turn"]]["runtime"] = runtime
        elif record["type"] == "launch":
            result[record["turn"]].update({key: record[key] for key in ("model", "effort") if key in record})
            if "runtime" in record:
                result[record["turn"]]["runtime"] = record["runtime"]
    return list(result.values())


def status(records: list[dict], turn: int) -> str | None:
    """How a turn ended, ``running`` while it has no ``end`` record, None when there is no such turn."""
    found = None
    for record in records:
        if record["turn"] == turn:
            found = record["status"] if record["type"] == "end" else found or "running"
    return found


def _native_state(meta: dict, runtime: str, records: list[dict]) -> dict:
    state = meta.get("native_backends", {}).get(runtime)
    if state is not None:
        if "input_accepted_through_turn" in state:
            return state
        # Earlier cursors conflated launch/input with history; none is evidence.
        return {"data": state["data"], "through_turn": None, "input_accepted_through_turn": None}
    native = meta.get("native", {}) if runtime == meta["runtime"] else {}
    launched = any(r["type"] == "launch" and r.get("runtime", meta.get("original_runtime", meta["runtime"])) == runtime
                   for r in records)
    boundary = None if native or launched else 0
    return {"data": native, "through_turn": boundary, "input_accepted_through_turn": boundary}
