"""Validation and canonical forms for the local todo store."""
from datetime import date, datetime, time, timedelta, timezone
import hashlib
import json
import re
import unicodedata
import uuid
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


class TodoError(Exception):
    def __init__(self, code, message, *, write_outcome="not_applied", detail=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.write_outcome = write_outcome
        self.detail = detail  # a cause the tool definition words for the assistant


def invalid(message, detail=None):
    raise TodoError("INVALID_INPUT", message, detail=detail)


def utc_now():
    return datetime.now(timezone.utc)


def utc_iso(value):
    return value.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def acceptable_text(value):
    if not isinstance(value, str):
        return False
    if value.isprintable():
        return True
    return not any(
        unicodedata.category(char).startswith("C") or unicodedata.category(char) in {"Zl", "Zp"}
        for char in value
    )


def plain_text(value, name, limit, *, empty=False):
    if not isinstance(value, str) or (not empty and not value.strip()) or len(value) > limit:
        invalid(f"{name} must be {'plain text' if empty else 'nonempty plain text'} of at most {limit} characters.")
    if not acceptable_text(value):
        invalid(f"{name} cannot contain control characters.", "TEXT_CHARACTERS")
    return value.strip() if not empty else value


def title(value):
    return plain_text(value, "Task text", 500)


def notes(value):
    return plain_text(value, "Notes", 4000, empty=True)


def quote(value):
    if value is None:
        return None
    return plain_text(value, "Origin quote", 500, empty=True)


def tag(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-z0-9_-]{1,32}", value.lower()):
        invalid("Tags use 1–32 lowercase letters, digits, underscores, or hyphens.")
    return value.lower()


def tags(values):
    if values is None:
        return []
    if not isinstance(values, (list, tuple)) or len(values) > 20:
        invalid("A task can have at most 20 tags.", "TOO_MANY_VALUES")
    result = sorted({tag(value) for value in values})
    if len(result) > 20:
        invalid("A task can have at most 20 tags.", "TOO_MANY_VALUES")
    return result


def association_key(value):
    return unicodedata.normalize("NFC", value).casefold()


def association_values(values, name):
    if values is None:
        return []
    if not isinstance(values, (list, tuple)) or len(values) > 20:
        invalid(f"{name} can contain at most 20 values.", "TOO_MANY_VALUES")
    result = {}
    for value in values:
        if not acceptable_text(value):
            invalid(f"{name} cannot contain control characters.", "TEXT_CHARACTERS")
        normalized = " ".join(unicodedata.normalize("NFC", value).split())
        normalized = plain_text(normalized, name, 100)
        result.setdefault(association_key(normalized), normalized)
    return [result[key] for key in sorted(result)]


def zone(value):
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > 100:
        invalid("Timezone must be an IANA name such as America/Los_Angeles.", "TIMEZONE_UNKNOWN")
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError):
        invalid("Timezone must be an IANA name such as America/Los_Angeles.", "TIMEZONE_UNKNOWN")
    return value


def due(value, zone_name=None):
    if value is None:
        return None
    if not isinstance(value, str):
        invalid("Due must be an ISO date or RFC3339 timestamp with an offset.", "DUE_INVALID")
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        try:
            date.fromisoformat(value)
        except ValueError:
            invalid("Due date does not exist.", "DUE_INVALID")
        return value
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:[0-5]\d)", value):
        invalid("Timed due values need RFC3339 seconds and an explicit offset.", "DUE_INVALID")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        invalid("Due timestamp is invalid.", "DUE_INVALID")
    if zone_name:
        selected = ZoneInfo(zone(zone_name))
        local = parsed.astimezone(selected)
        if local.utcoffset() != parsed.utcoffset():
            invalid("Due timestamp offset does not match the selected timezone at that instant.",
                    "DUE_OFFSET_MISMATCH")
    return value


def due_text(value):
    if value is None:
        return None
    return plain_text(value, "Due text", 500)


def request_uuid(value):
    if value is None:
        return None
    try:
        parsed = uuid.UUID(value)
    except (ValueError, TypeError, AttributeError):
        invalid("Request id must be a UUID.")
    return str(parsed)


def task_uuid(value):
    try:
        return str(uuid.UUID(str(value)))
    except (ValueError, TypeError, AttributeError):
        raise TodoError("NOT_FOUND", "Task reference was not found.") from None


def normalize_title(value):
    value = unicodedata.normalize("NFC", title(value)).casefold()
    value = " ".join(value.split())
    return re.sub(r"[.!?,;:]+$", "", value).rstrip()


def fingerprint(value):
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def canonical_add(*, text, note="", tag_values=(), people_values=(), location_values=(),
                  record_kind="task", due_value=None, timezone_name=None,
                  due_phrase=None, origin_kind="direct", origin_quote=None,
                  origin_by=None, allow_duplicate=False):
    if record_kind not in {"task", "note"}:
        invalid("Kind must be task or note.")
    timezone_name = zone(timezone_name)
    result = {
        "kind": record_kind,
        "text": title(text),
        "notes": notes(note),
        "tags": tags(tag_values),
        "people": association_values(people_values, "People"),
        "locations": association_values(location_values, "Locations"),
        "due": due(due_value, timezone_name),
        "due_timezone": timezone_name,
        "due_text": due_text(due_phrase),
        "origin": {
            "kind": origin_kind,
            "quote": quote(origin_quote),
            "by": plain_text(origin_by, "Origin label", 100) if origin_by is not None else None,
        },
        "allow_duplicate": bool(allow_duplicate),
    }
    if origin_kind not in {"direct", "implicit"}:
        invalid("Origin must be direct or implicit.")
    if record_kind == "note" and origin_kind != "direct":
        invalid("Notes require an explicit save request.")
    if record_kind == "note" and any(
            result[field] is not None for field in ("due", "due_timezone", "due_text")):
        invalid("Notes do not support due dates or due text.", "NOTE_TIMING")
    return result


def parse_ref(value):
    value = str(value)
    if value.startswith("#"):
        value = value[1:]
    if value.isdigit() and int(value) > 0:
        return "ordinal", int(value)
    return "id", task_uuid(value)


def due_point(item, query_zone=None, *, end_of_day=False):
    value = item.get("due")
    if not value:
        return None
    if len(value) != 10:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
    zone_name = item.get("due_timezone") or query_zone
    if not zone_name:
        return None
    selected = ZoneInfo(zone(zone_name))
    selected_date = date.fromisoformat(value)
    naive = datetime.combine(selected_date + (timedelta(days=1) if end_of_day else timedelta()), time())
    candidates = []
    for minute in range(24 * 60):
        current = naive + timedelta(minutes=minute)
        for fold in (0, 1):
            candidate = current.replace(tzinfo=selected, fold=fold)
            if candidate.astimezone(timezone.utc).astimezone(selected).replace(tzinfo=None) == current:
                candidates.append(candidate.astimezone(timezone.utc))
        if candidates:
            return min(candidates)
    return None
