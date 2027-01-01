"""Server-owned conversation records: metadata and an append-only turn log.

Layout under the storage root (``PA_AGENT_HOME``, default the Mac application-data
folder): ``server.lock``, ``conversations/<id>/meta.json``,
``conversations/<id>/turns.jsonl``, for a chat with a title ``conversations/<id>/title.json`` and,
for the pictures sent with a message, ``conversations/<id>/pictures/<turn>-<n>.jpg``, n from 1 in
the order sent.
Directories are 0700 and files 0600. Each turn record is one complete JSON line
flushed before execution proceeds. Log readers and writers share an OS lock. An
incomplete crash tail is archived privately in the conversation's
incomplete-records/ directory before log repair; completed records and their
schema stay unchanged. A runtime's own session data
lives wherever that runtime keeps it and is never touched here. A conversation
exists for readers once its ``meta.json`` does; a new one gets its turn log first,
so a folder without ``meta.json`` is not a conversation and is never listed.

Deleting a conversation (``delete``) moves its whole folder to ``trash/<id>`` under the
same root, with the same permissions. Nothing here reads, restores or empties the trash,
and the runtime's own session data stays where it is.

A turn's records, in order: ``user`` (``text``, ``next_actor`` and, only when the message has
pictures, ``pictures`` as ``[{name, media_type}]``, never their bytes), ``launch`` when a
runtime was started, and ``end`` (``status``, ``next_actor``, the ``error_code`` and
``reason`` of a turn that did not complete, the ``reply`` of one that did). Reply
text is also saved as it arrives (``assistant_fragment``), each block of the model's thinking
as ``thinking`` when it ends (``text``, ``at``, ``after_calls``; see ``thinking``), and an older ``end`` may hold a
``history`` of ordered assistant segments and tools. ``tool_call`` and ``tool_result``
records append between the text pieces as calls start and end, so an unfinished turn keeps
them, each call with its arguments and its result with the full public answer. On the CLIs a
result holds null when the CLI did not print the tool's own answer or the answer is not kept
(``runner.ANSWER_NOT_KEPT``, and every skill's text), and a skill load is ``shown_only``: no model
reads it (``context.public_history``). API turns also append their usage,
and have a ``launch``, which holds their clock, even when a stop came before the runtime started.

``meta.json`` holds the conversation's runtime, its *current* model and effort
(``set_settings``), the runtime's own session state (``native``) and, once a turn
was dismissed, ``dismissed``: the numbers of turns the user chose to hide. What
each turn actually ran with is its ``user``/``launch`` record (``turns``), so changing the
current settings never rewrites history. Every metadata change rereads the file
and replaces it whole under one guard, so concurrent changes do not undo each other.

``title.json`` is ``{title, turn}``, with the last turn the title covers (see ``titles``). It is a file
of its own, so a title leaves the chat's other files as they are, and removing it removes only the title.
"""
import base64
import fcntl
import hashlib
import json
import os
import re
import threading
import uuid
from collections.abc import Sequence
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .assistant_mode import HOME_SETTING, SKILL_TEXT
from .model_catalog import family as stated_family
from .runtimes.base import Picture, shown_outcome

DEFAULT_HOME = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "agent"
PREVIEW_CHARS = 80
TOOL_LABELS = {"calendar": "Calendar", "flight": "Flight search", "gmail": "Gmail", "hotel": "Hotel search",
               "location": "Location", "map": "Maps", "monarch": "Monarch", "notion": "Notion", "slack": "Slack", SKILL_TEXT: "Skill", "todo": "To-do list", "weather": "Weather"}
# A word cut by the preview's end. Chinese and Japanese are written without spaces, so their
# characters are not part of one and the preview may end between any two of them.
_CUT_WORD = re.compile(r"(?:[^\W\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]|['\u2019-])+$")
# A turn that ended this way can be dismissed; a completed or running one cannot.
DISMISSIBLE = ("failed", "cancelled", "interrupted")

_ID = re.compile(r"[0-9a-f]{32}")
_PICTURE_NAME = re.compile(r"[0-9]+-[0-9]+\.jpg")


class Missing(KeyError):
    """There is no such conversation or picture: a wrong id or name, or a deleted conversation."""


def shorten(text: str, limit: int = PREVIEW_CHARS) -> str:
    """``text`` on one line, ending in "…" at a word boundary when it is longer than ``limit``."""
    line = " ".join(text.split())
    if len(line) <= limit:
        return line
    cut, word = limit, _CUT_WORD.search(line[:limit])
    # A word longer than half the preview, such as a web address, is cut rather than dropped.
    if word and word.start() > limit // 2 and _CUT_WORD.match(line[limit]):
        cut = word.start()
    return line[:cut].rstrip(" ,;:\uff0c\u3001\uff1b\uff1a") + "\u2026"


def home() -> Path:
    chosen = os.environ.get(HOME_SETTING)
    return Path(chosen).expanduser().absolute() if chosen else DEFAULT_HOME


def _private_dir(path: Path) -> None:
    missing = [p for p in (path, *path.parents) if not p.exists()]
    for p in reversed(missing):
        p.mkdir(mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)


def _write_private(path: Path, data: str | bytes) -> None:
    pending = path.with_name(path.name + ".tmp")
    fd = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(data.encode("utf-8") if isinstance(data, str) else data)
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(pending, 0o600)
    os.replace(pending, path)


class Store:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.conversations = self.root / "conversations"
        self.trash = self.root / "trash"
        self.lock_path = self.root / "server.lock"
        _private_dir(self.root)
        _private_dir(self.conversations)
        self._guard = threading.Lock()

    def _dir(self, conversation_id: str) -> Path:
        if not isinstance(conversation_id, str) or not _ID.fullmatch(conversation_id):
            raise Missing(conversation_id)
        return self.conversations / conversation_id

    def create(self, runtime: str, model: str, effort: str, *,
               model_family: str | None = None, model_identity: str | None = None) -> dict:
        meta = {"id": uuid.uuid4().hex, "runtime": runtime, "model": model, "effort": effort,
                "created_at": datetime.now(timezone.utc).isoformat(timespec="microseconds"), "native": {}}
        if model_identity is not None:
            meta.update(model_family=model_family, model_identity=model_identity)
        folder = self._dir(meta["id"])
        with self._guard:
            _private_dir(folder)
            # ``meta.json`` is what makes a conversation visible (``all``, ``meta``), and it appears
            # in one rename, so it is written last: whoever sees it finds the turn log as well.
            os.close(os.open(folder / "turns.jsonl", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600))
            _write_private(folder / "meta.json", json.dumps(meta))
        return meta

    def meta(self, conversation_id: str) -> dict:
        """Saved metadata; ``Missing`` when there is no such conversation."""
        try:
            return json.loads((self._dir(conversation_id) / "meta.json").read_text(encoding="utf-8"))
        except FileNotFoundError:
            raise Missing(conversation_id) from None

    def all(self) -> list[dict]:
        found = []
        for entry in self.conversations.iterdir():
            try:
                found.append(self.meta(entry.name))
            except Missing:  # not a conversation, or deleted while listing
                pass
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

    def continuation(self, conversation_id: str, provider: str) -> object:
        """Opaque state for only this provider; never public model context."""
        return self.meta(conversation_id).get("continuations", {}).get(provider)

    def set_continuation(self, conversation_id: str, provider: str, data: object) -> None:
        def change(meta: dict) -> None:
            meta.setdefault("continuations", {})[provider] = data
        self._change(conversation_id, change)

    def set_settings(self, conversation_id: str, model: str, effort: str, *,
                     model_family: str | None = None, model_identity: str | None = None) -> dict:
        """Save next-turn settings without rewriting earlier turns."""
        def change(meta: dict) -> None:
            family, identity = meta.get("model_family"), meta.get("model_identity")
            if family is None and identity is not None:
                family = stated_family(identity)  # saved before this model's family was known
            if family is not None and model_family is not None and model_family != family:
                raise ValueError("model_family_fixed")
            if identity is None:
                # Earlier metadata records the selection but lacks historical alias resolution.
                if model != meta["model"]:
                    raise ValueError("model_family_unknown")
            else:
                if model_identity is None or (model_identity != identity and
                                              (family is None or model_family != family)):
                    raise ValueError("model_family_unknown")
                meta.update(model_identity=model_identity, model_family=family)
            meta.update(model=model, effort=effort)
        return self._change(conversation_id, change)

    def dismiss(self, conversation_id: str, turn: int) -> dict:
        """Mark a turn as dismissed; its records stay. Returns the metadata."""
        def change(meta: dict) -> None:
            if turn not in meta.setdefault("dismissed", []):
                meta["dismissed"].append(turn)
        return self._change(conversation_id, change)

    def title(self, conversation_id: str) -> dict | None:
        """The saved ``{title, turn}``; None without one."""
        try:
            return json.loads((self._dir(conversation_id) / "title.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def set_title(self, conversation_id: str, title: str, turn: int) -> None:
        """Save a title that covers ``turn``, unless one for that or a later turn is saved; ``Missing``
        when the conversation was deleted meanwhile."""
        with self._guard:
            self.meta(conversation_id)
            saved = self.title(conversation_id)
            if saved is None or saved["turn"] < turn:
                _write_private(self._dir(conversation_id) / "title.json", json.dumps({"title": title, "turn": turn}))

    def delete(self, conversation_id: str) -> None:
        """Move an idle conversation's folder to the trash; ``Missing`` when there is none."""
        with self._guard:
            self.meta(conversation_id)
            _private_dir(self.trash)
            os.rename(self._dir(conversation_id), self.trash / conversation_id)

    def save_pictures(self, conversation_id: str, turn: int, pictures: Sequence[bytes]) -> list[dict]:
        """Write a message's JPEG files and return the ``pictures`` entries for its ``user`` record."""
        folder = self._dir(conversation_id) / "pictures"
        _private_dir(folder)
        entries = []
        for number, data in enumerate(pictures, 1):
            name = f"{turn}-{number}.jpg"
            _write_private(folder / name, data)
            entries.append({"name": name, "media_type": "image/jpeg"})
        return entries

    def picture_path(self, conversation_id: str, name: str) -> Path:
        """A saved picture's file; ``Missing`` when there is none by that name."""
        path = self._dir(conversation_id) / "pictures" / name
        if not _PICTURE_NAME.fullmatch(name) or not path.is_file():
            raise Missing(name)
        return path

    def pictures(self, conversation_id: str, record: dict) -> list[Picture]:
        """The pictures of a ``user`` record as a backend receives them; empty when it has none."""
        return [{"path": str(self.picture_path(conversation_id, entry["name"])), "media_type": entry["media_type"]}
                for entry in record.get("pictures", ())]

    def preview(self, conversation_id: str) -> str:
        """The start of the first committed user message on one line; empty before any message.

        A first message of pictures alone is "Picture" or "N pictures".
        """
        records = self.records(conversation_id)
        if not records:
            return ""
        count = len(records[0].get("pictures", ()))
        return shorten(records[0]["text"]) or ("" if not count else "Picture" if count == 1 else f"{count} pictures")

    @contextmanager
    def _log(self, conversation_id: str):
        """One read/repair/append boundary, shared by threads and Store processes.

        Lock the existing log inode and never replace it. A killed writer releases
        the OS lock; the next reader can then preserve and repair its final tail.
        """
        try:
            log = (self._dir(conversation_id) / "turns.jsonl").open("r+b")
        except FileNotFoundError:
            raise Missing(conversation_id) from None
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
        """Append one durable record with the next sequence number."""
        if type_ == "end" and fields.get("status") != "completed" and "reply" in fields:
            raise ValueError("unsuccessful turns cannot save a reply")
        if type_ == "user" and (identity := self.meta(conversation_id).get("model_identity")):
            # What a name such as "opus" stands for now. The chat's own metadata changes later.
            fields["model_identity"] = identity
        with self._log(conversation_id) as (log, saved):
            return self._append_log(log, saved, turn, type_, **fields)

    def _append_log(self, log, saved: list[dict], turn: int, type_: str, **fields) -> dict:
        """Append while the caller holds the existing complete-record boundary."""
        sequence = saved[-1]["seq"] + 1 if saved else 1
        record = {"seq": sequence, "turn": turn, "type": type_, **fields}
        line = (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8", "backslashreplace")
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
    ``pictures`` holds the names of its pictures, only when it has some.
    An assistant message exists only for a completed turn.
    """
    result = []
    for record in records:
        if record["type"] == "user":
            result.append({"turn": record["turn"], "role": "user", "text": record["text"], "status": "running"})
            if record.get("pictures"):
                result[-1]["pictures"] = [picture["name"] for picture in record["pictures"]]
        elif record["type"] == "end":  # ends the turn of the last user message
            result[-1].update({key: record[key] for key in ("status", "error_code", "reason") if key in record})
            if record["status"] == "completed":
                result.append({"turn": record["turn"], "role": "assistant", "text": record["reply"]})
    return result


def turns(records: list[dict], dismissed=(), *, default_runtime: str | None = None) -> list[dict]:
    """One ``{turn, model, effort, model_identity, dismissed}`` per turn, in order.

    Settings come from the accepted user record and are refined by launch.
    Legacy records without runtime can use original_runtime from metadata as
    default_runtime; never substitute the newly selected backend after a switch.
    ``model_identity`` is the exact model: the user record's or, in a turn saved before it was kept
    there, the one its CLI was launched with. It is null when the turn recorded only a plain name.
    """
    result: dict[int, dict] = {}
    for record in records:
        if record["type"] == "user":
            result[record["turn"]] = {"turn": record["turn"], "model": record.get("model"),
                                      "effort": record.get("effort"), "model_identity": record.get("model_identity"),
                                      "dismissed": record["turn"] in dismissed}
            runtime = record.get("runtime", default_runtime)
            if runtime is not None:
                result[record["turn"]]["runtime"] = runtime
        elif record["type"] == "launch":
            result[record["turn"]].update({key: record[key] for key in ("model", "effort") if key in record})
            if "runtime" in record:
                result[record["turn"]]["runtime"] = record["runtime"]
            argv, found = record.get("argv", ()), result[record["turn"]]
            if found["model_identity"] is None and "--model" in argv:
                launched = argv[argv.index("--model") + 1]
                found["model_identity"] = launched if launched != found["model"] else None
    return list(result.values())


def utf16_length(text: str) -> int:
    """Length as JavaScript and Swift's ``utf16`` count it."""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def tool_label(name: str) -> str:
    return TOOL_LABELS.get(name, "Unknown tool")


def shown_call(name: str, arguments) -> dict:
    """A call's ``tool`` and, for a skill load, ``skill``: which one, or "" when it names none of ours."""
    shown = {"tool": tool_label(name)}
    if name == SKILL_TEXT:
        from ..domain_api.generate import SKILLS
        asked = arguments.get("name") if isinstance(arguments, dict) else None
        shown["skill"] = asked if isinstance(asked, str) and asked in SKILLS else ""
    return shown


def call_outcome(name: str, result) -> str:
    """The outcome shown for a call by its full result, which for a loaded skill is its text."""
    return "completed" if name == SKILL_TEXT and isinstance(result, str) else shown_outcome(result)


def calls(records: list[dict]) -> dict[int, list[dict]]:
    """Per turn, its tool calls in order as ``{tool, outcome, at}``, a skill load also with ``skill``.

    ``outcome`` is None while a call's turn runs and ``uncertain`` when the turn ended without one.
    ``at`` is how many UTF-16 code units of the turn's reply came before the call.
    """
    ended = {record["turn"] for record in records if record["type"] == "end"}
    api = {record["turn"] for record in records if str(record.get("runtime")).endswith("-api")}
    said: dict[int, int] = {}
    found: dict[int, dict[str, dict]] = {}
    names: dict[tuple[int, str], str] = {}
    for record in records:
        turn, kind = record["turn"], record["type"]
        if kind == ("assistant" if turn in api else "assistant_fragment"):
            said[turn] = said.get(turn, 0) + utf16_length(record["text"])
        elif kind == "tool_call":
            names[turn, record["call_id"]] = record["name"]
            found.setdefault(turn, {})[record["call_id"]] = {
                **shown_call(record["name"], record["arguments"]), "outcome": "uncertain" if turn in ended else None,
                "at": said.get(turn, 0)}
        elif kind == "tool_result" and record["call_id"] in found.get(turn, {}):
            found[turn][record["call_id"]]["outcome"] = (
                call_outcome(names[turn, record["call_id"]], record["result"]) if turn in api
                else record.get("outcome") or "uncertain")
    return {turn: list(by_id.values()) for turn, by_id in found.items()}


def thinking(records: list[dict]) -> dict[int, list[dict]]:
    """Per turn, its blocks of thinking in order as ``{text, at, after}``: ``at`` as in ``calls``, and
    ``after`` is how many of the turn's ``calls`` came before the block."""
    names: dict[int, list[str]] = {}
    for record in records:
        if record["type"] == "tool_call":
            names.setdefault(record["turn"], []).append(record["name"])
    found: dict[int, list[dict]] = {}
    recorded: dict[int, int] = {}
    for record in records:
        turn = record["turn"]
        if record["type"] == "tool_call":
            recorded[turn] = recorded.get(turn, 0) + 1
        elif record["type"] == "thinking":
            after = (record["after_calls"] if "after_calls" in record
                     else _after_with_loads(names.get(turn, []), recorded.get(turn, 0), record["after"]))
            found.setdefault(turn, []).append({"text": record["text"], "at": record["at"], "after": after})
    return found


def _after_with_loads(names: list[str], recorded: int, after: int) -> int:
    """The place of a block saved while skill loads were not counted, among all calls of its turn.

    It came after the ``recorded`` calls saved before it and after the first ``after`` calls that are not
    loads; the rest of its response was saved later. A load of that same response right before the block
    cannot be told from one right after it, and is taken to follow.
    """
    others = [place for place, name in enumerate(names, 1) if name != SKILL_TEXT]
    if not after:
        return recorded
    return max(recorded, others[after - 1] if after <= len(others) else len(names) + after - len(others))


def status(records: list[dict], turn: int) -> str | None:
    """How a turn ended, ``running`` while it has no ``end`` record, None when there is no such turn."""
    found = None
    for record in records:
        if record["turn"] == turn:
            found = record["status"] if record["type"] == "end" else found or "running"
    return found
