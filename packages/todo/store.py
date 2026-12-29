"""Private, bounded, branch-independent todo storage."""
from contextlib import contextmanager
from datetime import date, datetime
import json
import os
from pathlib import Path
import re
import uuid
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from packages.device_state import files
from .models import TodoError, acceptable_text, association_values

MAX_BYTES = 8 * 1024 * 1024
MAX_ITEMS = 10_000
UUID_PATTERN = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
INSTANT_PATTERN = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})")


def separate_root():
    """The to-do folder of a server that keeps its chats elsewhere, or None for the person's own list.

    The routes and every tool process ask here. ``PA_AGENT_HOME`` may also name the usual folder,
    ``DEFAULT_HOME`` in ``packages/agent/store.py``; the list is then the person's own.
    """
    chosen = os.environ.get("PA_AGENT_HOME")
    home = Path(chosen).expanduser().resolve() if chosen else None
    return home / "todo" if home and home != (files.device_root() / "agent").resolve() else None


def stored_text(value, limit, *, empty=False):
    return (isinstance(value, str) and len(value) <= limit and (empty or bool(value.strip()))
            and acceptable_text(value))


def present(path):
    """Whether ``path`` exists. Unlike ``os.path.lexists``, a failed check raises instead of meaning absent."""
    try:
        os.lstat(path)
    except FileNotFoundError:
        return False
    return True


def empty_document(store_id=None):
    return {"schema_version": 1, "store_id": store_id or str(uuid.uuid4()),
            "generation": 0, "next_ordinal": 1, "items": []}


def encode(document):
    return (json.dumps(document, ensure_ascii=False, sort_keys=True,
                       separators=(",", ":"), allow_nan=False) + "\n").encode()


def validate_document(value):
    if not isinstance(value, dict):
        raise TodoError("STORE_MALFORMED", "Todo store is not a JSON object.")
    version = value.get("schema_version")
    if version != 1:
        code = "SCHEMA_TOO_NEW" if isinstance(version, int) and version > 1 else "STORE_MALFORMED"
        raise TodoError(code, "Todo store uses an unsupported schema version; it was not modified.")
    if not isinstance(value.get("store_id"), str) or not isinstance(value.get("generation"), int):
        raise TodoError("STORE_MALFORMED", "Todo store metadata is malformed; it was not modified.")
    if not isinstance(value.get("next_ordinal"), int) or value["next_ordinal"] < 1:
        raise TodoError("STORE_MALFORMED", "Todo store task numbering is malformed; it was not modified.")
    items = value.get("items")
    if not isinstance(items, list) or len(items) > MAX_ITEMS:
        raise TodoError("STORE_MALFORMED", "Todo store items are malformed or exceed the supported limit.")
    ids, ordinals, requests = set(), set(), set()
    for item in items:
        try:
            if item.get("kind") not in {"task", "note"} or item.get("status") not in {"open", "completed", "deleted"}:
                raise ValueError()
            if not UUID_PATTERN.fullmatch(item.get("id", "")):
                raise ValueError()
            if not isinstance(item.get("ordinal"), int) or item["ordinal"] < 1:
                raise ValueError()
            if not isinstance(item.get("revision"), int) or item["revision"] < 1:
                raise ValueError()
            if not stored_text(item.get("text"), 500) or not stored_text(item.get("notes"), 4000, empty=True):
                raise ValueError()
            for field, label in (("people", "People"), ("locations", "Locations")):
                values = item.get(field)
                if not isinstance(values, list) or values != association_values(values, label):
                    raise ValueError()
            timezone_name = item.get("due_timezone")
            if timezone_name is not None:
                ZoneInfo(timezone_name)
            due_value = item.get("due")
            if due_value is not None:
                if not isinstance(due_value, str):
                    raise ValueError()
                if len(due_value) == 10:
                    date.fromisoformat(due_value)
                elif INSTANT_PATTERN.fullmatch(due_value):
                    parsed = datetime.fromisoformat(due_value.replace("Z", "+00:00"))
                    if timezone_name:
                        if parsed.astimezone(ZoneInfo(timezone_name)).utcoffset() != parsed.utcoffset():
                            raise ValueError()
                else:
                    raise ValueError()
            if item.get("due_text") is not None and not stored_text(item.get("due_text"), 500):
                raise ValueError()
            origin = item.get("origin")
            if not isinstance(origin, dict) or origin.get("kind") not in {"direct", "implicit"}:
                raise ValueError()
            if origin.get("quote") is not None and not stored_text(origin.get("quote"), 500, empty=True):
                raise ValueError()
            if origin.get("by") is not None and not stored_text(origin.get("by"), 100):
                raise ValueError()
            if item["kind"] == "note" and (item["status"] == "completed"
                    or origin.get("kind") != "direct"
                    or item.get("completed_at") is not None
                    or any(item.get(field) is not None for field in ("due", "due_timezone", "due_text"))):
                raise ValueError()
            for field in ("created_at", "updated_at"):
                datetime_value = item.get(field)
                if not isinstance(datetime_value, str) or not datetime_value.endswith("Z"):
                    raise ValueError()
                datetime.fromisoformat(datetime_value.replace("Z", "+00:00"))
            for field in ("completed_at", "deleted_at"):
                datetime_value = item.get(field)
                if datetime_value is not None and (not isinstance(datetime_value, str) or not datetime_value.endswith("Z")):
                    raise ValueError()
                if datetime_value is not None:
                    datetime.fromisoformat(datetime_value.replace("Z", "+00:00"))
        except (TodoError, ValueError, TypeError, AttributeError, ZoneInfoNotFoundError):
            raise TodoError("STORE_MALFORMED", "Todo store contains invalid task data.") from None
        if item["id"] in ids or item["ordinal"] in ordinals:
            raise TodoError("STORE_MALFORMED", "Todo store contains duplicate task identity data.")
        ids.add(item["id"]); ordinals.add(item["ordinal"])
        # Missing bindings are accepted on purpose: see "Design decisions" in README.md.
        bindings = item.get("add_requests", {})
        if not isinstance(bindings, dict) or any(
                not isinstance(k, str) or not isinstance(v, str) or not re_full_hash(v) or not valid_uuid(k)
                for k, v in bindings.items()):
            raise TodoError("STORE_MALFORMED", "Todo store contains invalid request bindings.")
        if requests.intersection(bindings):
            raise TodoError("STORE_MALFORMED", "Todo store contains duplicate request bindings.")
        requests.update(bindings)
    if ordinals and value["next_ordinal"] <= max(ordinals):
        raise TodoError("STORE_MALFORMED", "Todo store next task number would reuse an existing number.")
    return value


def valid_uuid(value):
    if not isinstance(value, str):
        return False
    try:
        parsed = uuid.UUID(value)
    except (ValueError, AttributeError):
        return False
    return str(parsed) == value


def re_full_hash(value):
    return len(value) == 64 and all(char in "0123456789abcdef" for char in value)


class Store:
    def __init__(self, root=None, *, id_factory=None):
        separate = separate_root() if root is None else None
        try:
            if separate:  # test data, so a checkout's ignored folder is allowed
                self.root = self.boundary = separate
            else:
                self.root = files.outside_checkout(files.device_root() / "todo" if root is None else root)
                self.boundary = files.device_root() if root is None else self.root
        except files.StateError as error:
            raise TodoError("STORAGE_ERROR", str(error)) from None
        self.path = self.root / "todos.json"
        self.backup = self.root / "todos.json.bak"
        self.lock_path = self.root / "todo.lock"
        self.id_factory = id_factory or (lambda: str(uuid.uuid4()))

    def _prepare(self):
        files.private_directory(self.root, boundary=self.boundary)

    def _read_unlocked(self):
        try:
            if not present(self.path):
                if present(self.backup):
                    raise TodoError("STORE_MALFORMED", "Todo store is missing but its backup remains; preserve the backup.")
                return empty_document(self.id_factory())
            raw = files.read_private(self.path, MAX_BYTES)
            def unique(pairs):
                result = {}
                for key, item in pairs:
                    if key in result:
                        raise ValueError("duplicate key")
                    result[key] = item
                return result
            value = json.loads(raw, object_pairs_hook=unique,
                               parse_constant=lambda _: (_ for _ in ()).throw(ValueError("non-finite number")))
        except files.StateError as error:
            raise TodoError("STORE_MALFORMED", str(error)) from None
        except OSError:
            raise TodoError("STORAGE_ERROR", "Todo store could not be read.") from None
        except (ValueError, UnicodeError):
            raise TodoError("STORE_MALFORMED", f"Todo store at {self.path} is malformed; preserve it and its backup.") from None
        return validate_document(value)

    @contextmanager
    def locked_document(self):
        try:
            self._prepare()
            with files.locked(self.lock_path):
                yield self._read_unlocked()
        except files.BusyStateError:
            raise TodoError("BUSY", "Todo store is busy in another process; retry after it finishes.") from None
        except files.StateError as error:
            raise TodoError("STORAGE_ERROR", str(error)) from None

    def read(self):
        with self.locked_document() as document:
            return document

    def commit_locked(self, previous, document):
        previous_generation = previous if isinstance(previous, int) else previous.get("generation")
        if document.get("generation") != previous_generation + 1:
            raise TodoError("CONFLICT", "Todo store generation changed; read it again before writing.")
        if len(document.get("items", [])) > MAX_ITEMS:
            raise TodoError("STORE_FULL", "Todo store reached its 10,000 item limit.")
        validate_document(document)
        data = encode(document)
        if len(data) > MAX_BYTES:
            raise TodoError("STORE_FULL", "Todo store reached its 8 MiB limit.")
        try:
            if present(self.path):
                current = files.read_private(self.path, MAX_BYTES)
                files.atomic_write(self.backup, current)
        except (OSError, files.StateError) as error:
            raise TodoError("STORAGE_ERROR", "Could not preserve the previous todo snapshot; no task change was attempted.") from error
        try:
            files.atomic_write(self.path, data)
            return {"durability": "confirmed"}
        except (OSError, files.StateError):
            try:
                observed = self._read_unlocked()
            except TodoError:
                raise TodoError("WRITE_OUTCOME_UNKNOWN", "Todo write outcome is unknown; inspect the list before retrying.", write_outcome="unknown") from None
            if observed.get("store_id") == document.get("store_id") and observed.get("generation") == document.get("generation"):
                return {"durability": "unverified"}
            raise TodoError("STORAGE_ERROR", "Todo write was not applied.") from None

    def mutate(self, operation):
        with self.locked_document() as current:
            previous_generation = current["generation"]
            result, changed = operation(current)
            if not changed:
                result["durability"] = "not_applicable"
                return result
            next_document = result.pop("_document")
            next_document["generation"] = previous_generation + 1
            durability = self.commit_locked(previous_generation, next_document)
            result.update(durability)
            result["generation"] = next_document["generation"]
            return result
