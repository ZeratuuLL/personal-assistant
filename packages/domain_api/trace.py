"""The private trace store: what really went wrong in a tool call, kept for maintainers.

Audience: the dispatcher, which records a failure here and returns only a short error to
the assistant. A maintainer reads ``<call id>.json`` in the store folder. Standard library only.

- ``call_id_for(host_call_id=None)``: the identifier a call is traced under. It is the
  host's own when that is usable as a file name (``[A-Za-z0-9][A-Za-z0-9_-]{0,127}``),
  otherwise a new ``c-`` identifier assigned here; it is never a path.
- ``record(call_id, original_error, trace=None) -> bool``: store one redacted record when
  the call settles. ``original_error`` is an exception or text; ``trace`` is text or
  JSON-like data. It never raises for a storage problem; an identifier ``call_id_for``
  would not return raises ``ValueError``. A second record for a call replaces the first.
- ``lookup(call_id) -> dict | None``: the kept record, by identifier only.

Record: ``{"call_id", "settled_at", "expires_at", "error": {"type", "message"}, "trace"}``.

Redaction happens before writing: values under secret-named keys; ``Authorization`` and
``Cookie`` header values; ``Bearer``/``Basic`` credentials; ``name=value`` pairs with those
names; token-shaped strings; and codes, except a value that reads as an error code
(``LOGIN_REQUIRED``) or a short number (an exit status). It is best effort over free text.

Store: ``~/Library/Application Support/Personal Assistant/traces/`` (``PA_TRACE_HOME`` in
tests), folder 0700 and files 0600. A location inside a checkout or a system temporary
folder is refused and nothing is written. Records are removed 24 hours after the call
settled, whenever one is recorded or looked up (an operating default).
"""
import json
import os
import re
import secrets
import time
import traceback as traceback_module
from pathlib import Path

HOME_ENV = "PA_TRACE_HOME"
DEFAULT_HOME = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "traces"
RETENTION_SECONDS = 24 * 60 * 60
REDACTED = "[redacted]"

_CALL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}")
_TEMP_ROOTS = ("/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp", "/var/folders", "/private/var/folders")
_NAME = (r"pass(?:word|wd|code|phrase)?|pwd|[a-z_-]*secret|[a-z_-]*token|(?:set-)?cookie|(?:proxy-)?authorization|"
         r"api[_-]?key|credentials?|otp|pin|session(?:[_-]?id)?|sid")
_SECRET_KEY = re.compile(rf"(?:{_NAME})s?", re.IGNORECASE)
_CODE_KEY = re.compile(r"[a-z_-]*code|code[_-]?verifier", re.IGNORECASE)
_ERROR_CODE = re.compile(r"[A-Za-z][A-Za-z_]*|\d{1,3}")
_VALUE = r"""(\\?["']?\s*[:=]\s*)(?!\[redacted\])(\\?"[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;"'}\])]+)"""
_PASSES = (
    (re.compile(r"(?im)\b((?:proxy-)?authorization|(?:set-)?cookie)(\s*[:=]\s*)[^\r\n]*"), r"\1\2" + REDACTED),
    (re.compile(r"(?i)\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]+"), r"\1\2" + REDACTED),
    (re.compile(rf"(?i)(?<![A-Za-z0-9])(\\?[\"']?(?:{_NAME})){_VALUE}"), r"\1\2" + REDACTED),
    (re.compile(rf"(?i)(?<![A-Za-z0-9])(\\?[\"']?(?:[a-z_-]*code|code[_-]?verifier)){_VALUE}"),
     lambda m: m.group(0) if _ERROR_CODE.fullmatch(m.group(3).strip("\\\"'")) else m.group(1) + m.group(2) + REDACTED),
    (re.compile(r"(?i)\b(code|otp|passcode|pin)\b((?:\s+(?:is|was))?[\s:#-]{1,3})\d{4,8}\b"), r"\1\2" + REDACTED),
    (re.compile(r"\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*|\bxox[a-z]-[\w-]{8,}|\bya29\.[\w.-]{8,}"), REDACTED),
)


def is_call_id(value) -> bool:
    return isinstance(value, str) and _CALL_ID.fullmatch(value) is not None


def call_id_for(host_call_id=None) -> str:
    return host_call_id if is_call_id(host_call_id) else "c-" + secrets.token_hex(8)


def redact(value):
    """A JSON-ready copy of ``value`` with secrets replaced. Unknown objects become their text."""
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, dict):
        return {str(key): REDACTED if _SECRET_KEY.fullmatch(str(key)) or (
            _CODE_KEY.fullmatch(str(key)) and not _ERROR_CODE.fullmatch(str(item))) else redact(item)
            for key, item in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [redact(item) for item in value]
    text = value.decode("utf-8", errors="replace") if isinstance(value, bytes) else str(value)
    for pattern, replacement in _PASSES:
        text = pattern.sub(replacement, text)
    return text


def home() -> Path:
    return Path(os.environ.get(HOME_ENV) or DEFAULT_HOME)


def refused_location(folder: Path) -> str | None:
    """Why ``folder`` may not hold traces: ``checkout``, ``temp``, or ``None`` when it may."""
    resolved = Path(os.path.realpath(folder))
    temp_roots = {os.path.realpath(root) for root in (*_TEMP_ROOTS, os.environ.get("TMPDIR")) if root}
    for parent in (resolved, *resolved.parents):
        if str(parent) in temp_roots:
            return "temp"
        if (parent / ".git").exists():
            return "checkout"
    return None


def _read(path: Path, now: float) -> dict | None:
    """The record in ``path``; an expired or unreadable one is removed and ``None`` is returned."""
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
        if now < document["expires_at"]:
            return document
    except (OSError, ValueError, TypeError, KeyError):
        pass
    path.unlink(missing_ok=True)
    return None


def record(call_id, original_error, trace=None, now: float | None = None) -> bool:
    """Store the redacted record of a settled call; ``True`` when it was stored."""
    if not is_call_id(call_id):
        raise ValueError("not a call identifier")           # the value is never echoed
    now = time.time() if now is None else now
    error = {"type": None, "message": "" if original_error is None else str(original_error)}
    if isinstance(original_error, BaseException):
        error["type"] = type(original_error).__name__
        trace = "".join(traceback_module.format_exception(original_error)) if trace is None else trace
    document = {"call_id": call_id, "settled_at": now, "expires_at": now + RETENTION_SECONDS,
                "error": redact(error), "trace": redact(trace)}
    folder = home()
    try:
        if refused_location(folder):
            return False
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(folder, 0o700)
        for path in folder.glob("*.json"):
            _read(path, now)                                # drops records whose 24 hours have passed
        descriptor = os.open(folder / f"{call_id}.json", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            json.dump(document, stream, ensure_ascii=False, indent=2)
        return True
    except (OSError, TypeError, ValueError):
        return False


def lookup(call_id, now: float | None = None) -> dict | None:
    """The kept record of ``call_id``, or ``None``. Raises ``ValueError`` for anything but an identifier."""
    if not is_call_id(call_id):
        raise ValueError("not a call identifier")
    path = home() / f"{call_id}.json"
    return _read(path, time.time() if now is None else now) if path.is_file() else None
