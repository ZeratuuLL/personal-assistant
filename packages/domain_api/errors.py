"""Error summaries and result shaping: what a finished command becomes for the assistant.

Audience: the dispatcher. This module reads what a command printed; it starts nothing.

**What the assistant gets.** One of::

    {"status": "ok", "data": ...}
    {"status": "error", "error": CODE, "message": LINE}
        plus "partial": ...   when the command also returned task data
        plus "uncertain": true and "note": UNCERTAIN_NOTE   when a write may have been sent

**Finding the code.** A command failed when its exit status is not zero. Its code is
looked for in the utility's own output, in this order:

1. a JSON object on standard output, then one on standard error (the last one printed):
   ``error.code``, a text ``error``, ``code``, or a ``status`` the tool's table lists;
2. a line ``Error code: CODE`` in standard error, then in standard output text (the last
   such line; this is how the flight utility names its code);
3. a ``CODE:`` word in standard error, then in standard output text, that the tool's
   ``errors`` table lists, or that has the upper-case shape of a code (``PROFILE_BUSY``);
4. a code from the table standing as a word of its own in standard error.

**A classified detail.** A code keeps its name when the utility has established something
more specific. The utility then adds a line ``Error detail: DETAIL`` to standard error. When
the tool's table lists that detail under the code that was found, the result carries
``"detail": DETAIL`` and the detail's line as its message; the ``error`` is unchanged. A
detail the table does not list under that code is ignored.

**The rule.** A code the tool's ``errors`` table lists keeps its name and meaning. Its
message is the short line the table gives it; the utility's own wording is not passed on.
A listed ``LOGIN_TIMEOUT`` always carries the one shared sentence. Everything else is
unclassified and becomes ``unknown_error`` with ``UNKNOWN_MESSAGE``: no code at all, a
code the table does not list, one of the utilities' own catch-alls (``CATCH_ALL_CODES``),
or a code whose line in the table is ``UNKNOWN_MESSAGE`` itself (that is how a definition
lists a catch-all of its own). The code that was found is kept for the private trace only.

**What never passes.** ``clean`` removes from data and partial results anything that is
for a maintainer or names a command line: hint keys such as ``nextStep``, text that names
a ``bin/...`` or ``npm run ...`` command (Google's next step, the hotel ``next`` and
``retry`` lines), local file paths, log and diagnostic lines, and tracebacks. Standard
error is never returned; the dispatcher files it in the private trace.
"""
import json
import re

from .definition import Definition

UNKNOWN_CODE = "unknown_error"
UNKNOWN_MESSAGE = "The tool encountered an unknown type of error."
STOPPED_CODE = "cancelled"
STOPPED_MESSAGE = "The request was stopped before it finished."
UNCERTAIN_NOTE = "A change may already have been made. Check before trying again; nothing was retried."
LOGIN_TIMEOUT_CODE = "LOGIN_TIMEOUT"
LOGIN_TIMEOUT_MESSAGE = ("Human login is still needed. This attempt timed out after 10 minutes. "
                         "Make sure the person is available to sign in before calling this tool again.")
# The utilities' own catch-alls for an exception they did not classify.
CATCH_ALL_CODES = frozenset({"UNEXPECTED_RESPONSE", "GOOGLE_INTERNAL_ERROR", "NOTION_INTERNAL_ERROR"})

_CODE_SHAPE = re.compile(r"[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+")
_ERROR_CODE_LINE = re.compile(r"(?m)^[ \t]*Error code:[ \t]*([A-Za-z][A-Za-z0-9_]{1,63})[ \t]*\r?$")
_ERROR_DETAIL_LINE = re.compile(r"(?m)^[ \t]*Error detail:[ \t]*([A-Za-z][A-Za-z0-9_]{1,63})[ \t]*\r?$")
_LABELLED = re.compile(r"(?<![A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]{1,63}):")
_ERROR_KEYS = ("status", "error", "code", "message", "schema_version")
_HINT_KEYS = frozenset({"nextstep", "next_step", "requiredinput", "required_input", "traceback", "stack",
                        "stacktrace", "logpath", "log_path", "logfile", "log_file", "diagnostic",
                        "diagnostics", "debuglog", "debug_log"})
_COMMAND_LINE = re.compile(r"(?:^|[\s`'\"(=:])(?:\./)?bin/[a-z][a-z0-9-]*(?=$|[\s`'\")])|\bnpm\s+run\s+\S|\buv\s+run\s")
_LOCAL_PATH = re.compile(r"(?:^|[\s`'\"(=:])(?:/Users/|/private/|/var/folders/|/var/tmp/|/tmp/|/Library/|~/)\S")
_MAINTAINER_LINE = re.compile(
    r"Logs saved at|Details saved at|Diagnostic(?: log)?\b.*:|Debug log:|Setup log:|Setup diagnostics:|"
    r"Traceback \(most recent call last\)|^\s+File \".*\", line \d+|"
    r"^\s*(?:next ?step|nextStep|next|retry|run)s?:\s*$", re.IGNORECASE)


def is_catch_all(code: str | None, definition: Definition) -> bool:
    """Whether a failure is unclassified: no code, an unlisted code, or a generic catch-all."""
    return (code is None or code in CATCH_ALL_CODES or code not in definition.errors
            or definition.errors[code] == UNKNOWN_MESSAGE)


def message_for(code: str, definition: Definition) -> str:
    """The short line of a listed code."""
    if code == LOGIN_TIMEOUT_CODE:
        return LOGIN_TIMEOUT_MESSAGE
    return definition.errors[code]


def detect_code(definition: Definition, output, stderr: str) -> str | None:
    """The error code a failed command reported, or ``None`` when it reported none."""
    known = set(definition.errors) | CATCH_ALL_CODES
    for document in (output, last_json_object(stderr)):
        code = _code_in(document, known)
        if code:
            return code
    texts = [stderr, output if isinstance(output, str) else ""]
    for text in texts:
        named = _ERROR_CODE_LINE.findall(text)
        if named:
            return named[-1]
    for text in texts:
        labelled = _LABELLED.findall(text)
        for accept in (known.__contains__, _CODE_SHAPE.fullmatch):
            code = next((word for word in labelled if accept(word)), None)
            if code:
                return code
    return next((word for word in re.findall(r"[A-Za-z][A-Za-z0-9_]+", stderr) if word in known), None)


def detect_detail(definition: Definition, code: str | None, stderr: str) -> str | None:
    """The detail the command reported for ``code``, when the tool's table lists it under that code."""
    listed = definition.error_details.get(code, {}) if code else {}
    named = _ERROR_DETAIL_LINE.findall(stderr or "")
    return named[-1] if named and named[-1] in listed else None


def error_summary(code: str | None, definition: Definition, *, partial=None, uncertain: bool = False,
                  detail: str | None = None) -> dict:
    """The error object for a failed call. ``code`` is what ``detect_code`` found."""
    if is_catch_all(code, definition):
        result = {"status": "error", "error": UNKNOWN_CODE, "message": UNKNOWN_MESSAGE}
    elif detail is not None and detail in definition.error_details.get(code, {}):
        result = {"status": "error", "error": code, "detail": detail,
                  "message": definition.error_details[code][detail]}
    else:
        result = {"status": "error", "error": code, "message": message_for(code, definition)}
    return _finish(result, partial, uncertain)


def stopped_summary(*, partial=None, uncertain: bool = False) -> dict:
    """The error object for a call that was stopped on request."""
    return _finish({"status": "error", "error": STOPPED_CODE, "message": STOPPED_MESSAGE}, partial, uncertain)


def partial_of(output, code: str | None, definition: Definition):
    """The task data a failed command still returned, cleaned; ``None`` when there is none.

    A JSON object that only describes the error is not data. The error's own line and the
    code are removed from text, so the message is said once.
    """
    if isinstance(output, dict):
        output = {key: value for key, value in output.items() if key not in _ERROR_KEYS}
    cleaned = clean(output)
    if isinstance(cleaned, str):
        drop = [text for text in (code and f"{code}:", code and definition.errors.get(code), LOGIN_TIMEOUT_MESSAGE)
                if text]
        cleaned = "\n".join(line for line in cleaned.split("\n")
                            if not any(text in line for text in drop) and not _ERROR_CODE_LINE.match(line)).strip("\n")
    return None if cleaned in (None, "", {}, []) else cleaned


def clean(value):
    """Task data without maintainer hints, command lines, local paths, logs or tracebacks."""
    if isinstance(value, str):
        return "\n".join(line for line in value.split("\n") if not _unsafe(line))
    if isinstance(value, dict):
        cleaned = {}
        for key, item in value.items():
            if isinstance(key, str) and key.lower() in _HINT_KEYS:
                continue
            item = _clean_member(item)
            if item is not _DROP:
                cleaned[key] = item
        return cleaned
    if isinstance(value, list):
        return [item for item in (_clean_member(item) for item in value) if item is not _DROP]
    return value


def last_json_object(text: str):
    """The last JSON object printed in ``text`` (alone, or after other lines), or ``None``."""
    if not isinstance(text, str):
        return None
    lines = text.split("\n")
    for index in range(len(lines) - 1, -1, -1):
        if lines[index].startswith("{"):
            try:
                document = json.loads("\n".join(lines[index:]))
            except ValueError:
                continue
            return document if isinstance(document, dict) else None
    return None


_DROP = object()


def _clean_member(item):
    """A member of an object or array, cleaned; ``_DROP`` when nothing of it may pass."""
    if isinstance(item, str):
        if "\n" in item:
            return clean(item)
        return _DROP if _unsafe(item) else item
    if isinstance(item, (dict, list)):
        cleaned = clean(item)
        return _DROP if item and not cleaned else cleaned
    return item


def _unsafe(line: str) -> bool:
    return bool(_COMMAND_LINE.search(line) or _LOCAL_PATH.search(line) or _MAINTAINER_LINE.search(line))


def _code_in(document, known: set) -> str | None:
    if not isinstance(document, dict):
        return None
    error = document.get("error")
    candidates = [error.get("code") if isinstance(error, dict) else error, document.get("code")]
    for candidate in candidates:
        if isinstance(candidate, str) and (candidate in known or _CODE_SHAPE.fullmatch(candidate)
                                           or re.fullmatch(r"[a-z][a-z0-9]*(?:_[a-z0-9]+)+", candidate)):
            return candidate
    status = document.get("status")
    return status if isinstance(status, str) and status in known else None


def _finish(result: dict, partial, uncertain: bool) -> dict:
    if partial is not None:
        result["partial"] = partial
    if uncertain:
        result["uncertain"] = True
        result["note"] = UNCERTAIN_NOTE
    return result
