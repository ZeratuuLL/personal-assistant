"""The private trace store: what really went wrong in a tool call, kept for maintainers.

Audience: the dispatcher, which records a failure here and returns only a short error to
the assistant; and maintainers, who read one record with ``bin/pa-trace CALL_ID``.
Standard library only.

**Interface for the dispatcher**::

    from packages.domain_api import trace

    call_id = trace.call_id_for(host_call_id)      # once per call, before anything runs
    ...
    except Exception as error:                     # the tool's generic catch-all
        trace.record(call_id, error, traceback.format_exc())
        return unknown_error                       # no path, trace or identifier text

- ``call_id_for(host_call_id=None)`` returns the identifier a call is traced under: the
  host's own call identifier when the transport gave one and it is usable as an
  identifier (``[A-Za-z0-9][A-Za-z0-9_-]{0,127}``), otherwise a new one assigned here
  (``c-`` and 16 hex digits). The same identifier goes on the call's events.
- ``record(call_id, original_error, trace=None) -> bool`` stores one record when the call
  settles and reports whether it was stored. ``original_error`` is an exception or text;
  ``trace`` is text or JSON-like data (a traceback, captured stderr, the steps taken). An
  exception given without ``trace`` contributes its own traceback. A second record for the
  same identifier replaces the first. Storing never raises for a storage problem, so a
  failing store cannot change the call's outcome; an identifier that ``call_id_for`` would
  not return is a programming error and raises ``ValueError``.
- ``lookup(call_id) -> dict | None`` returns the kept record. It takes an identifier only:
  anything that is not one (a path, a file name with a suffix, ``..``) raises
  ``ValueError`` and no file is opened.

**Record.** ``{"call_id", "settled_at", "expires_at", "error": {"type", "message"},
"trace"}``, times in UTC.

**Redaction.** Everything is redacted before it is written; the original is never on disk.

- A value whose key names a secret (password, passcode, secret, token, cookie,
  authorization, API key, credential, OTP, PIN, session) is replaced whole.
- In text: ``Authorization``, ``Proxy-Authorization``, ``Cookie`` and ``Set-Cookie`` header
  values; ``Bearer`` and ``Basic`` credentials; ``name=value`` and ``"name": "value"`` pairs
  with those names (including query strings); token-shaped strings (JWTs and common
  provider token prefixes); and a number of four to eight digits that follows a word such
  as "code".
- A ``code`` value is replaced unless it reads as an error code (a word such as
  ``LOGIN_REQUIRED`` or ``invalid_grant``) or a short number (an exit or HTTP status), so
  error codes stay readable and sign-in or verification codes do not.

Redaction is best effort over unknown text. Callers still must not pass a secret they
hold as a secret.

**Where.** ``~/Library/Application Support/Personal Assistant/traces/<call id>.json``, or
under the folder named by ``PA_TRACE_HOME`` (tests). The folder is 0700 and files 0600. A
store location inside a source checkout or a system temporary folder is refused: nothing
is written there and ``record`` returns ``False``.

**Retention.** A record is kept ``RETENTION_SECONDS`` (24 hours) after the call settled.
This is an operating default. Expired records are removed whenever one is recorded or
looked up.
"""
import datetime
import json
import os
import re
import secrets
import traceback as traceback_module
from pathlib import Path

HOME_ENV = "PA_TRACE_HOME"
DEFAULT_HOME = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "traces"
RETENTION_SECONDS = 24 * 60 * 60
REDACTED = "[redacted]"

_CALL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}")
_DIR_MODE = 0o700
_FILE_MODE = 0o600
_SUFFIX = ".json"
_TEMP_ROOTS = ("/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp", "/var/folders", "/private/var/folders")

# ------------------------------------------------------------------------ identifiers


def is_call_id(value) -> bool:
    return isinstance(value, str) and _CALL_ID.fullmatch(value) is not None


def call_id_for(host_call_id=None) -> str:
    """The identifier a call is traced under: the host's own when usable, else a new one."""
    return host_call_id if is_call_id(host_call_id) else "c-" + secrets.token_hex(8)


def _require_call_id(call_id) -> str:
    if not is_call_id(call_id):
        raise ValueError("not a call identifier")           # the value is never echoed
    return call_id


# -------------------------------------------------------------------------- redaction

_SECRET_NAME = (r"pass(?:word|wd|code|phrase)?|pwd|secret|client[_-]?secret|[a-z_-]*token|cookie|set-cookie|"
                r"authorization|proxy-authorization|api[_-]?key|credentials?|otp|pin|session(?:[_-]?id)?|sid|"
                r"assertion|signature")
_SECRET_KEY = re.compile(rf"(?:{_SECRET_NAME})s?", re.IGNORECASE)
_CODE_KEY = re.compile(r"(?:[a-z_-]*code|code[_-]?verifier)", re.IGNORECASE)
_ERROR_CODE_VALUE = re.compile(r"[A-Za-z][A-Za-z_]*|\d{1,3}")

_HEADER = re.compile(r"(?im)\b((?:proxy-)?authorization|(?:set-)?cookie)(\s*[:=]\s*)([^\r\n]*)")
_SCHEME = re.compile(r"(?i)\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]+")
_PAIR = re.compile(rf"(?i)(?<![A-Za-z0-9])(\\?[\"']?)({_SECRET_NAME})(\\?[\"']?\s*[:=]\s*)(?!\[redacted\])(\\?\"[^\"\r\n]*\"|'[^'\r\n]*'|[^\s&,;\"'}}\])]+)")
_CODE_PAIR = re.compile(r"(?i)(?<![A-Za-z0-9])(\\?[\"']?)([a-z_-]*code|code[_-]?verifier)(\\?[\"']?\s*[:=]\s*)"
                        r"(?!\[redacted\])(\\?\"[^\"\r\n]*\"|'[^'\r\n]*'|[^\s&,;\"'}\])]+)")
_SPOKEN_CODE = re.compile(r"(?i)\b(code|otp|passcode|pin)\b((?:\s+(?:is|was))?[\s:#-]{1,3})(\d{4,8})\b")
_TOKEN_SHAPES = re.compile(
    r"\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*"      # a JWT
    r"|\bxox[a-z]-[A-Za-z0-9-]{8,}"                                   # Slack
    r"|\bya29\.[A-Za-z0-9._-]{8,}|\b1//[A-Za-z0-9_-]{16,}"            # Google access and refresh
    r"|\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{16,}"
    r"|\bsecret_[A-Za-z0-9]{16,}|\bntn_[A-Za-z0-9]{16,}")              # Notion


def _strip_quotes(value: str) -> str:
    return value.strip("\\\"'")


def _code_pair(match: re.Match) -> str:
    if _ERROR_CODE_VALUE.fullmatch(_strip_quotes(match.group(4))):
        return match.group(0)
    return f"{match.group(1)}{match.group(2)}{match.group(3)}{REDACTED}"


def redact_text(text: str) -> str:
    """``text`` with header values, credentials, secret pairs, tokens and codes replaced."""
    text = _HEADER.sub(lambda match: f"{match.group(1)}{match.group(2)}{REDACTED}", text)
    text = _SCHEME.sub(lambda match: f"{match.group(1)}{match.group(2)}{REDACTED}", text)
    text = _PAIR.sub(lambda match: f"{match.group(1)}{match.group(2)}{match.group(3)}{REDACTED}", text)
    text = _CODE_PAIR.sub(_code_pair, text)
    text = _SPOKEN_CODE.sub(lambda match: f"{match.group(1)}{match.group(2)}{REDACTED}", text)
    return _TOKEN_SHAPES.sub(REDACTED, text)


def redact(value, _depth: int = 0):
    """A JSON-ready copy of ``value`` with secrets replaced. Unknown objects become their text."""
    if _depth > 40:
        return REDACTED
    if isinstance(value, str):
        return redact_text(value)
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, bytes):
        return redact_text(value.decode("utf-8", errors="replace"))
    if isinstance(value, dict):
        cleaned = {}
        for key, item in value.items():
            name = key if isinstance(key, str) else str(key)
            if _SECRET_KEY.fullmatch(name):
                cleaned[redact_text(name)] = REDACTED
            elif _CODE_KEY.fullmatch(name) and not (
                    isinstance(item, (str, int)) and not isinstance(item, bool)
                    and _ERROR_CODE_VALUE.fullmatch(str(item))):
                cleaned[redact_text(name)] = REDACTED
            else:
                cleaned[redact_text(name)] = redact(item, _depth + 1)
        return cleaned
    if isinstance(value, (list, tuple, set, frozenset)):
        return [redact(item, _depth + 1) for item in value]
    return redact_text(str(value))


# ------------------------------------------------------------------------------ store

def home() -> Path:
    override = os.environ.get(HOME_ENV)
    return Path(override) if override else DEFAULT_HOME


def refused_location(folder: Path) -> str | None:
    """Why ``folder`` may not hold traces: ``checkout``, ``temp``, or ``None`` when it may."""
    resolved = Path(os.path.realpath(folder))
    temp_roots = {os.path.realpath(root) for root in _TEMP_ROOTS}
    if os.environ.get("TMPDIR"):
        temp_roots.add(os.path.realpath(os.environ["TMPDIR"]))
    for parent in (resolved, *resolved.parents):
        if str(parent) in temp_roots:
            return "temp"
        if (parent / ".git").exists():
            return "checkout"
    return None


def _now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def _stamp(moment: datetime.datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse(stamp) -> datetime.datetime | None:
    try:
        return datetime.datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=datetime.timezone.utc)
    except (TypeError, ValueError):
        return None


def _read(path: Path) -> dict | None:
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return document if isinstance(document, dict) else None


def _expired(path: Path, now: datetime.datetime) -> bool:
    """Whether a record is past its retention. An unreadable record counts from its file time."""
    document = _read(path)
    expires = _parse(document.get("expires_at")) if document else None
    if expires is None:
        try:
            expires = datetime.datetime.fromtimestamp(path.stat().st_mtime, datetime.timezone.utc) \
                + datetime.timedelta(seconds=RETENTION_SECONDS)
        except OSError:
            return False
    return now >= expires


def prune(now: datetime.datetime | None = None) -> None:
    """Remove every record whose retention has ended. Other files in the folder are left alone."""
    now = now or _now()
    try:
        entries = list(home().iterdir())
    except OSError:
        return
    for path in entries:
        if path.suffix == _SUFFIX and is_call_id(path.stem) and path.is_file() and _expired(path, now):
            try:
                path.unlink()
            except OSError:
                pass


def record(call_id, original_error, trace=None, now: datetime.datetime | None = None) -> bool:
    """Store the redacted record of a settled call; ``True`` when it was stored.

    ``now`` is the settle time (tests); retention runs from it.
    """
    _require_call_id(call_id)
    now = now or _now()
    if isinstance(original_error, BaseException):
        error = {"type": type(original_error).__name__, "message": str(original_error)}
        if trace is None:
            trace = "".join(traceback_module.format_exception(original_error))
    else:
        error = {"type": None, "message": "" if original_error is None else str(original_error)}
    document = {"call_id": call_id, "settled_at": _stamp(now),
                "expires_at": _stamp(now + datetime.timedelta(seconds=RETENTION_SECONDS)),
                "error": redact(error), "trace": redact(trace)}
    folder = home()
    try:
        if refused_location(folder):
            return False
        folder.mkdir(mode=_DIR_MODE, parents=True, exist_ok=True)
        os.chmod(folder, _DIR_MODE)
        prune(now)
        final = folder / (call_id + _SUFFIX)
        pending = folder / f".{call_id}.{secrets.token_hex(4)}.pending"
        descriptor = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL, _FILE_MODE)
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                json.dump(document, stream, ensure_ascii=False, indent=2)
                stream.write("\n")
            os.replace(pending, final)
        except BaseException:
            try:
                os.unlink(pending)
            except OSError:
                pass
            raise
        return True
    except (OSError, TypeError, ValueError):
        return False


def lookup(call_id, now: datetime.datetime | None = None) -> dict | None:
    """The kept record of ``call_id``, or ``None``. Raises ``ValueError`` for anything but an identifier."""
    _require_call_id(call_id)
    prune(now)
    document = _read(home() / (call_id + _SUFFIX))
    return document if document and document.get("call_id") == call_id else None
