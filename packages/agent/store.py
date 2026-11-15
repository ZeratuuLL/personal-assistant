"""Server-owned conversation records: metadata and an append-only turn log.

Layout under the storage root (``PA_AGENT_HOME``, default the Mac application-data
folder): ``server.lock``, ``conversations/<id>/meta.json`` and
``conversations/<id>/turns.jsonl``. Directories are 0700 and files 0600. Each turn
record is one JSON line written in a single append. A runtime's own session data
lives wherever that runtime keeps it and is never touched here.

A turn's records, in order: ``user`` (``text``, ``next_actor``), ``launch`` when a
runtime was started, and ``end`` (``status``, ``next_actor``, the ``error_code`` and
``reason`` of a turn that did not complete, the ``reply`` of one that did). Reply
text is saved nowhere else, so a turn without a completed ``end`` has no reply.
"""
import json
import os
import re
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

HOME_SETTING = "PA_AGENT_HOME"
DEFAULT_HOME = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "agent"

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
        self._next_seq: dict[str, int] = {}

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
            _write_private(folder / "meta.json", json.dumps(meta))
            os.close(os.open(folder / "turns.jsonl", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600))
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

    def set_native(self, conversation_id: str, native: dict) -> None:
        with self._guard:
            meta = self.meta(conversation_id)
            meta["native"] = native
            _write_private(self._dir(conversation_id) / "meta.json", json.dumps(meta))

    def records(self, conversation_id: str) -> list[dict]:
        path = self._dir(conversation_id) / "turns.jsonl"
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except FileNotFoundError:
            raise KeyError(conversation_id) from None
        return [json.loads(line) for line in lines if line]

    def append(self, conversation_id: str, turn: int, type_: str, **fields) -> dict:
        """Append one record with the next sequence number and return it."""
        with self._guard:
            if conversation_id not in self._next_seq:
                saved = self.records(conversation_id)
                self._next_seq[conversation_id] = saved[-1]["seq"] + 1 if saved else 1
            record = {"seq": self._next_seq[conversation_id], "turn": turn, "type": type_, **fields}
            line = (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8")
            fd = os.open(self._dir(conversation_id) / "turns.jsonl", os.O_WRONLY | os.O_APPEND)
            try:
                os.write(fd, line)
            finally:
                os.close(fd)
            self._next_seq[conversation_id] += 1
            return record


def open_turn(records: list[dict]) -> dict | None:
    """``{turn, child}`` for a last turn that has no ``end`` record, else None."""
    if not records or records[-1]["type"] == "end":
        return None
    turn = records[-1]["turn"]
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
