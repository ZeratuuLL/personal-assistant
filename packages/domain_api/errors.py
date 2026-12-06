"""Error summaries and result shaping: what a finished command becomes for the assistant.

Audience: the dispatcher. This module reads what a command printed; it starts nothing.

**What the assistant gets.** One of::

    {"status": "ok", "data": ...}
    {"status": "error", "error": CODE, "message": LINE}
        plus "partial": ...   when the command also returned task data
        plus "uncertain": true and "note": UNCERTAIN_NOTE   when a write may have been sent

**Finding the code.** A command failed when its exit status is not zero. Its code is
looked for in the utility's own output, in this order:

1. a JSON object on standard output: ``error.code``, a text ``error``, ``code``, or a
   ``status`` the tool's table lists; then the codes at the definition's ``failure_paths``
   in that object (see below); then the same top-level fields of the last JSON object on
   standard error;
2. a line ``Error code: CODE`` in standard error, then in standard output text (the last
   such line; this is how the flight utility names its code);
3. a ``CODE:`` word in standard error, then in standard output text, that the tool's
   ``errors`` table lists, or that has the upper-case shape of a code (``PROFILE_BUSY``);
4. a code from the table standing as a word of its own in standard error.

**A result in parts.** Some tools answer in parts and report a failure inside each part
(the hotel result has one section per account, with ``sections[].failure.code``). The
definition's ``failure_paths`` says where. The rule for such a result:

- The command's exit status still decides. When it is zero, at least one part returned
  something: the call is ``ok`` and the whole result is ``data``, with each failed part's
  own ``failure`` left in place beside the parts that worked. Nothing is promoted.
- When it is not zero, the call failed as a whole and gets one error. The codes at the
  declared paths are read in the result's own order. The error is the first of them that
  the tool's table lists as a classified code, whichever part it came from; the parts and
  all their failures are kept in ``partial``, so a different failure in another part stays
  visible there. When none of the reported codes is classified (unlisted codes, or only
  catch-alls), the call is ``unknown_error`` as for any other unclassified failure.
- In ``data`` and in ``partial`` alike, each object that holds a code at a declared path
  (each section's ``failure``) is given the same treatment as a top-level error
  (``curated_failures``). A listed, classified code keeps its name and its ``message``
  becomes the table's line, because the utility's own sentence there may carry operator
  wording such as a command line. An unlisted code or a catch-all becomes
  ``unknown_error`` with ``UNKNOWN_MESSAGE``, so its internal name never leaves; the
  dispatcher files the original code, message and step in the private trace
  (``unclassified_failures``). The ``step``, a backend diagnostic label, is dropped in both
  cases. Every other field (the provider's ``choices``, the ``subject`` it concerns)
  stays exactly as it came. This is done by position, at the declared paths only; no text
  is searched.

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

**What never passes, and what always does.** Task content is data: the text of a message,
a page, an event, a search hit or a review is returned exactly as the provider gave it,
whatever it mentions, including commands and file paths. Nothing searches inside it.
The utilities' own diagnostics and execution hints are removed only where a utility puts
them:

- standard error is never returned at all; the dispatcher files it in the private trace;
- a prompt for a person that the command printed on standard output (a line carrying one
  of the definition's readiness markers for that stream) was pushed as a readiness event
  while the call ran, and is left out of the finished result (``without_readiness``);
- an error is reduced to its code and the table's line, so the utility's wording, its
  ``nextStep`` hint and its "Logs saved at" line never leave;
- in a JSON document, only the envelope (its top level) is touched: hint keys such as
  ``nextStep``, ``requiredInput`` and log or traceback keys are dropped there and inside a
  top-level ``error`` object and its ``details``; and the top-level ``next`` and ``retry``
  lists lose the entries that are command lines (the hotel layers print those). Every
  other key and every nested value passes untouched;
- in text output, only whole lines of three kinds are dropped: a labelled hint that is a
  command line (``Next: npm run ...``, ``Retry: ...``), a pointer to a local log
  (``Logs saved at /...``, ``Diagnostic: /...``), and traceback lines. From the text a
  failed command printed, the line that states its error code or repeats the error's
  message is dropped as well, so the message is said once.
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
# The utility envelope's lists of follow-up command lines (the hotel layers print them).
_COMMAND_LIST_KEYS = frozenset({"next", "retry"})
# A command line: how a utility's own hint starts.
_COMMAND_START = re.compile(r"\s*(?:\./)?(?:bin/[a-z][a-z0-9-]*(?:\s|$)|npm\s+run\s+\S|uv\s+run\s+\S)")
# In text output: a labelled hint that is a command line, a pointer to a local log, a traceback.
_HINT_LINE = re.compile(r"\s*(?:next(?: step)?|nextStep|retry|run(?: again)?)\s*:\s*(?:\./)?"
                        r"(?:bin/[a-z][a-z0-9-]*(?:\s|$)|npm\s+run\s+\S|uv\s+run\s+\S)", re.IGNORECASE)
_LOG_LINE = re.compile(r"(?:Logs saved at|Details saved at|Diagnostic:|Debug log:|Setup log:|Logs:|"
                       r"[A-Za-z]+(?: [a-z]+)? diagnostics:)\s*(?:/|~/)\S|^\s*Diagnostic log could not be (?:saved|written)\.")
_TRACEBACK_LINE = re.compile(r"Traceback \(most recent call last\):|\s+File \".*\", line \d+")


def is_catch_all(code: str | None, definition: Definition) -> bool:
    """Whether a failure is unclassified: no code, an unlisted code, or a generic catch-all."""
    return (code is None or code in CATCH_ALL_CODES or code not in definition.errors
            or definition.errors[code] == UNKNOWN_MESSAGE)


def message_for(code: str, definition: Definition) -> str:
    """The short line of a listed code."""
    if code == LOGIN_TIMEOUT_CODE:
        return LOGIN_TIMEOUT_MESSAGE
    return definition.errors[code]


def reported_codes(definition: Definition, output) -> list[str]:
    """The failure codes a JSON result reports at the definition's ``failure_paths``, in order."""
    found: list[str] = []

    def walk(node, names: list[str]) -> None:
        if isinstance(node, list):
            for item in node:
                walk(item, names)
        elif not names:
            if isinstance(node, str) and node:
                found.append(node)
        elif isinstance(node, dict) and names[0] in node:
            walk(node[names[0]], names[1:])

    if isinstance(output, dict):
        for path in definition.failure_paths:
            walk(output, path.split("."))
    return found


def curated_failures(output, definition: Definition):
    """A JSON result whose per-part failures carry the tool's own line and no diagnostic.

    For each object that holds a text code at one of the definition's ``failure_paths``:
    a listed, classified code stays and ``message`` is set to the table's line for it; an
    unlisted code or a catch-all is replaced by ``UNKNOWN_CODE`` with ``UNKNOWN_MESSAGE``;
    ``step`` is removed. Nothing else changes, and the given result is not modified; the
    same object is returned when there is nothing to do.
    """
    if not isinstance(output, dict) or not definition.failure_paths:
        return output

    def walk(node, names: list[str]):
        if isinstance(node, list):
            return [walk(item, names) for item in node]
        if not isinstance(node, dict):
            return node
        if len(names) == 1:
            code = node.get(names[0])
            if not isinstance(code, str) or not code:
                return node
            if is_catch_all(code, definition):
                code, line = UNKNOWN_CODE, UNKNOWN_MESSAGE
            else:
                line = message_for(code, definition)
            return {**{key: value for key, value in node.items() if key != "step"}, names[0]: code, "message": line}
        if names[0] not in node:
            return node
        return {**node, names[0]: walk(node[names[0]], names[1:])}

    for path in definition.failure_paths:
        output = walk(output, path.split("."))
    return output


def unclassified_failures(output, definition: Definition) -> list[dict]:
    """What the result reported, as printed, wherever ``curated_failures`` hides the code.

    One entry per object at a declared failure path whose code is unlisted or a catch-all:
    its original ``code`` and, when present, its ``message`` and ``step``. This is for the
    private trace only.
    """
    found: list[dict] = []

    def walk(node, names: list[str]) -> None:
        if isinstance(node, list):
            for item in node:
                walk(item, names)
        elif not isinstance(node, dict):
            return
        elif len(names) == 1:
            code = node.get(names[0])
            if isinstance(code, str) and code and is_catch_all(code, definition):
                found.append({"code": code, **{key: node[key] for key in ("message", "step") if key in node}})
        elif names[0] in node:
            walk(node[names[0]], names[1:])

    if isinstance(output, dict):
        for path in definition.failure_paths:
            walk(output, path.split("."))
    return found


def detect_code(definition: Definition, output, stderr: str) -> str | None:
    """The error code a failed command reported, or ``None`` when it reported none."""
    known = set(definition.errors) | CATCH_ALL_CODES
    code = _code_in(output, known)
    if code:
        return code
    reported = reported_codes(definition, output)
    if reported:
        return next((found for found in reported if not is_catch_all(found, definition)), reported[0])
    code = _code_in(last_json_object(stderr), known)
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


def without_readiness(output, definition: Definition):
    """Text output without the lines that asked a person to act while the call was running.

    Those lines were delivered as readiness events at the time. In a finished call's result
    they would be an instruction that no longer applies, so they are part of neither
    ``data`` nor ``partial``. Only whole lines that carry one of the definition's own
    readiness markers declared for standard output are removed; every other line stays as
    it is. The same object is returned when nothing was removed.
    """
    markers = [item["marker"] for item in definition.readiness if "stdout" in item["streams"]]
    if not markers or not isinstance(output, str):
        return output
    lines = output.split("\n")
    kept = [line for line in lines if not any(marker in line for marker in markers)]
    return output if len(kept) == len(lines) else "\n".join(kept)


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
    """A command's standard output without the utility's own hints and diagnostics.

    Task content is never searched or altered: see "What never passes" in the module text
    for the few places that are.
    """
    if isinstance(value, str):
        return "\n".join(line for line in value.split("\n") if not _backend_line(line))
    if not isinstance(value, dict):
        return value
    cleaned = {}
    for key, item in value.items():
        name = key.lower() if isinstance(key, str) else ""
        if name in _HINT_KEYS:
            continue
        if name in _COMMAND_LIST_KEYS:
            item = _without_command_lines(item)
            if item is _DROP:
                continue
        elif name == "error" and isinstance(item, dict):
            item = _without_hint_keys(item)
            if isinstance(item.get("details"), dict):
                item = {**item, "details": _without_hint_keys(item["details"])}
        cleaned[key] = item
    return cleaned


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


def _without_hint_keys(document: dict) -> dict:
    return {key: item for key, item in document.items()
            if not (isinstance(key, str) and key.lower() in _HINT_KEYS)}


def _without_command_lines(item):
    """An envelope's ``next`` or ``retry`` value without its command lines; ``_DROP`` when none is left.

    Anything that is not a command line stays: a page cursor, a number, another object.
    """
    if isinstance(item, str):
        return _DROP if _COMMAND_START.match(item) else item
    if isinstance(item, list):
        kept = [entry for entry in item if not (isinstance(entry, str) and _COMMAND_START.match(entry))]
        return _DROP if item and not kept else kept
    return item


def _backend_line(line: str) -> bool:
    """Whether a line of text output is the utility's own hint, log pointer or traceback."""
    return bool(_HINT_LINE.match(line) or _LOG_LINE.search(line) or _TRACEBACK_LINE.match(line))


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
