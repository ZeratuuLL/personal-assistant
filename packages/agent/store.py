"""Server-owned conversation records: metadata and an append-only turn log.

Layout under the storage root (``PA_AGENT_HOME``, default the Mac application-data
folder): ``server.lock``, ``conversations/<id>/meta.json`` and
``conversations/<id>/turns.jsonl``. Directories are 0700 and files 0600. Each turn
record is one JSON line written in a single append. A runtime's own session data
lives wherever that runtime keeps it and is never touched here. A conversation
exists for readers once its ``meta.json`` does; a new one gets its turn log first,
so a folder without ``meta.json`` is not a conversation and is never listed.

A turn's records, in order: ``user`` (``text``, ``next_actor``), ``launch`` when a
runtime was started, and ``end`` (``status``, ``next_actor``, the ``error_code`` and
``reason`` of a turn that did not complete, the ``reply`` of one that did). Reply
text is saved nowhere else, so a turn without a completed ``end`` has no reply.

``meta.json`` holds the conversation's runtime, its *current* model and effort
(``set_settings``), the runtime's own session state (``native``) and, once a turn
was dismissed, ``dismissed``: the numbers of turns the user chose to hide. What
each turn actually ran with is its ``launch`` record (``turns``), so changing the
current settings never rewrites history. Every metadata change rereads the file
and replaces it whole under one guard, so concurrent changes do not undo each other.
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

    def set_native(self, conversation_id: str, native: dict) -> None:
        self._change(conversation_id, lambda meta: meta.update(native=native))

    def set_settings(self, conversation_id: str, model: str, effort: str) -> dict:
        """Save the model and effort the next turn launches with; returns the metadata."""
        return self._change(conversation_id, lambda meta: meta.update(model=model, effort=effort))

    def dismiss(self, conversation_id: str, turn: int) -> dict:
        """Mark a turn as dismissed; its records stay. Returns the metadata."""
        def change(meta: dict) -> None:
            if turn not in meta.setdefault("dismissed", []):
                meta["dismissed"].append(turn)
        return self._change(conversation_id, change)

    def preview(self, conversation_id: str) -> str:
        """The start of the conversation's first user message; empty before any message."""
        try:
            with open(self._dir(conversation_id) / "turns.jsonl", encoding="utf-8") as log:
                first = log.readline()
        except FileNotFoundError:
            raise KeyError(conversation_id) from None
        return json.loads(first)["text"][:PREVIEW_CHARS] if first.strip() else ""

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


def turns(records: list[dict], dismissed=()) -> list[dict]:
    """One ``{turn, model, effort, dismissed}`` per turn, in order.

    Model and effort are the ones that turn's runtime was launched with, taken from
    its ``launch`` record and None for a turn that never launched; they are not the
    conversation's current settings.
    """
    result: dict[int, dict] = {}
    for record in records:
        if record["type"] == "user":
            result[record["turn"]] = {"turn": record["turn"], "model": None, "effort": None,
                                      "dismissed": record["turn"] in dismissed}
        elif record["type"] == "launch":
            result[record["turn"]].update(model=record.get("model"), effort=record.get("effort"))
    return list(result.values())


def status(records: list[dict], turn: int) -> str | None:
    """How a turn ended, ``running`` while it has no ``end`` record, None when there is no such turn."""
    found = None
    for record in records:
        if record["turn"] == turn:
            found = record["status"] if record["type"] == "end" else found or "running"
    return found
