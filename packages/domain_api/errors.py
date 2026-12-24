"""Error summaries and result shaping: what a finished command becomes for the assistant.

The assistant gets ``{"status": "ok", "data": ...}`` or ``{"status": "error", "error": CODE,
"message": LINE}``, the latter with ``detail`` for a classified detail, ``partial`` for task
data that came with the failure, and ``uncertain`` plus ``note`` when a write may have been sent.

- **Code.** A command failed when its exit status is not zero. Its code is read from its
  JSON on standard output (``error.code``, ``error``, ``code``, a listed ``status``, then
  the definition's ``failure_paths``), from the last JSON object on standard error, from a
  line ``Error code: CODE``, from a ``CODE:`` word, and last from a listed code standing alone
  in standard error.
- **Rule.** A code the tool's ``errors`` table lists uses its public alias (or its name) and the table's
  line; ``LOGIN_TIMEOUT`` gets the definition's own line, or the shared sentence when it has none. Anything else (no code, an unlisted
  code, a catch-all) is ``unknown_error``; the original stays in the private trace.
- **Detail.** ``Error detail: NAME`` on standard error, when listed under the code, sets
  ``detail`` and that detail's line.
- **A result in parts** (``failure_paths``). Exit zero: the result is data, each part's
  failure left in place. Otherwise the call's error is the first classified code in the
  result's order. Either way each failure object is curated by position: the table's line
  as ``message``, ``unknown_error`` for an unclassified code, no ``step``; other fields stay.
- **Content.** Task content is never searched or changed. Only the utility's own hints go:
  standard error is never returned; hint keys (``nextStep``...) and command-line entries of
  ``next``/``retry`` at the top level of a JSON result; in text, labelled command hints, log
  pointers and traceback lines; and lines carrying a standard-output readiness marker.
"""
import json
import re

from .definition import Definition

UNKNOWN_CODE = "unknown_error"
UNKNOWN_MESSAGE = "The tool encountered an unknown type of error."
STOPPED_CODE = "cancelled"
STOPPED_MESSAGE = "The request was stopped before it finished."
NOT_STARTED_CODE = "not_started"
NOT_STARTED_MESSAGE = "The request did not start."
UNCERTAIN_NOTE = "A change may already have been made. Check before trying again; nothing was retried."
LOGIN_TIMEOUT_CODE = "LOGIN_TIMEOUT"
LOGIN_TIMEOUT_MESSAGE = ("Human login is still needed. This attempt timed out after 10 minutes. "
                         "Make sure the person is available to sign in before calling this tool again.")
CATCH_ALL_CODES = frozenset({"UNEXPECTED_RESPONSE", "GOOGLE_INTERNAL_ERROR", "NOTION_INTERNAL_ERROR"})

_CODE_SHAPE = re.compile(r"[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+")
_FIELD_CODE = re.compile(_CODE_SHAPE.pattern + r"|[a-z][a-z0-9]*(?:_[a-z0-9]+)+")
_ERROR_CODE_LINE = re.compile(r"(?m)^[ \t]*Error code:[ \t]*([A-Za-z][A-Za-z0-9_]{1,63})[ \t]*\r?$")
_ERROR_DETAIL_LINE = re.compile(r"(?m)^[ \t]*Error detail:[ \t]*([A-Za-z][A-Za-z0-9_]{1,63})[ \t]*\r?$")
_LABELLED = re.compile(r"(?<![A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]{1,63}):")
_ERROR_KEYS = ("status", "error", "code", "message", "schema_version")
_HINT_KEYS = frozenset({"nextstep", "next_step", "requiredinput", "required_input", "traceback", "stack",
                        "stacktrace", "logpath", "log_path", "logfile", "log_file", "diagnostic",
                        "diagnostics", "debuglog", "debug_log"})
_COMMAND = r"(?:\./)?(?:bin/[a-z][a-z0-9-]*(?:\s|$)|npm\s+run\s+\S|uv\s+run\s+\S)"
_COMMAND_START = re.compile(r"\s*" + _COMMAND)
_BACKEND_LINE = re.compile(
    r"\s*(?:next(?: step)?|nextStep|retry|run(?: again)?)\s*:\s*" + _COMMAND
    + r"|.*(?:Logs saved at|Details saved at|Diagnostic:|Setup log:|Logs:|[A-Za-z]+(?: [a-z]+)? diagnostics:)\s*(?:/|~/)\S"
    + r"|\s*Diagnostic log could not be (?:saved|written)\.|Traceback \(most recent call last\):|\s+File \".*\", line \d+",
    re.IGNORECASE)


def is_catch_all(code: str | None, definition: Definition) -> bool:
    """Whether a failure is unclassified: no code, an unlisted code, or a generic catch-all."""
    return (code is None or code in CATCH_ALL_CODES or code not in definition.errors
            or definition.errors[code] == UNKNOWN_MESSAGE)


def message_for(code: str, definition: Definition) -> str:
    if code == LOGIN_TIMEOUT_CODE:
        # Hotel and airline sites have their own sign-in time; Google, Slack and Notion consent keep the shared line.
        return definition.errors.get(code) or LOGIN_TIMEOUT_MESSAGE
    return definition.errors[code]


def public_code_for(code: str, definition: Definition) -> str:
    """Project a classified backend code only at a public error boundary."""
    return code if code == LOGIN_TIMEOUT_CODE else definition.public_error_codes.get(code, code)


def _failures(output, definition: Definition, change=None):
    """Visit each object holding a text code at a declared failure path.

    Returns each object with its code, and the result with ``change(object, key)`` put in their place.
    """
    found: list[tuple] = []

    def walk(node, names: list[str]):
        if isinstance(node, list):
            return [walk(item, names) for item in node]
        if not isinstance(node, dict) or names[0] not in node:
            return node
        if len(names) > 1:
            return {**node, names[0]: walk(node[names[0]], names[1:])}
        if not isinstance(node[names[0]], str) or not node[names[0]]:
            return node
        found.append((node, node[names[0]]))
        return change(node, names[0]) if change else node

    for path in definition.failure_paths if isinstance(output, dict) else ():
        output = walk(output, path.split("."))
    return found, output


def reported_codes(definition: Definition, output) -> list[str]:
    """The failure codes a JSON result reports at the definition's ``failure_paths``, in order."""
    return [code for _, code in _failures(output, definition)[0]]


def unclassified_failures(output, definition: Definition) -> list[dict]:
    """For the private trace: the original code, message and step of each failure ``curated_failures`` hides."""
    return [{"code": code, **{key: node[key] for key in ("message", "step") if key in node}}
            for node, code in _failures(output, definition)[0] if is_catch_all(code, definition)]


def curated_failures(output, definition: Definition):
    """The result with each per-part failure carrying the table's line, or ``unknown_error``, and no ``step``."""
    def change(node: dict, key: str) -> dict:
        code = node[key]
        if is_catch_all(code, definition):
            code, line = UNKNOWN_CODE, UNKNOWN_MESSAGE
        else:
            code, line = public_code_for(code, definition), message_for(code, definition)
        return {**{name: value for name, value in node.items() if name != "step"}, key: code, "message": line}

    return _failures(output, definition, change)[1]


def detect_code(definition: Definition, output, stderr: str) -> str | None:
    """The error code a failed command reported, or ``None`` when it reported none."""
    known = set(definition.errors) | CATCH_ALL_CODES
    reported = reported_codes(definition, output)
    in_parts = next((found for found in reported if not is_catch_all(found, definition)), reported[0] if reported else None)
    code = _code_in(output, known) or in_parts or _code_in(last_json_object(stderr), known)
    if code:
        return code
    texts = [stderr, output if isinstance(output, str) else ""]
    for text in texts:
        if named := _ERROR_CODE_LINE.findall(text):
            return named[-1]
    for text in texts:
        labelled = _LABELLED.findall(text)
        for accept in (known.__contains__, _CODE_SHAPE.fullmatch):
            if code := next((word for word in labelled if accept(word)), None):
                return code
    return next((word for word in re.findall(r"[A-Za-z][A-Za-z0-9_]+", stderr) if word in known), None)


def detect_detail(definition: Definition, code: str | None, stderr: str) -> str | None:
    """The detail the command reported for ``code``, when the tool's table lists it under that code."""
    named = _ERROR_DETAIL_LINE.findall(stderr or "")
    return named[-1] if named and named[-1] in definition.error_details.get(code, {}) else None


def error_summary(code: str | None, definition: Definition, *, partial=None, uncertain: bool = False,
                  detail: str | None = None) -> dict:
    """The error object for a failed call. ``code`` is what ``detect_code`` found."""
    if is_catch_all(code, definition):
        result = {"status": "error", "error": UNKNOWN_CODE, "message": UNKNOWN_MESSAGE}
    elif detail is not None and detail in definition.error_details.get(code, {}):
        result = {"status": "error", "error": public_code_for(code, definition),
                  "detail": detail, "message": definition.error_details[code][detail]}
    else:
        result = {"status": "error", "error": public_code_for(code, definition), "message": message_for(code, definition)}
    return _finish(result, partial, uncertain)


def stopped_summary(*, partial=None, uncertain: bool = False) -> dict:
    """The error object for a call that was stopped on request."""
    return _finish({"status": "error", "error": STOPPED_CODE, "message": STOPPED_MESSAGE}, partial, uncertain)


def not_started_summary() -> dict:
    """The canonical result only when execution is proven not to have started."""
    return {"status": "error", "error": NOT_STARTED_CODE, "message": NOT_STARTED_MESSAGE}


def without_readiness(output, definition: Definition):
    """Text output without the prompt lines that were pushed as readiness events while the call ran.

    Returns the same object when no line carried a standard-output readiness marker.
    """
    markers = [item["marker"] for item in definition.readiness if "stdout" in item["streams"]]
    if not markers or not isinstance(output, str):
        return output
    lines = output.split("\n")
    kept = [line for line in lines if not any(marker in line for marker in markers)]
    return output if len(kept) == len(lines) else "\n".join(kept)


def partial_of(output, code: str | None, definition: Definition):
    """The task data a failed command still returned, cleaned; ``None`` when there is none."""
    if isinstance(output, dict):
        output = {key: value for key, value in output.items() if key not in _ERROR_KEYS}
    cleaned = clean(output)
    if isinstance(cleaned, str):  # the error's own line is said once, in the message
        drop = [text for text in (code and f"{code}:", code and definition.errors.get(code), LOGIN_TIMEOUT_MESSAGE) if text]
        cleaned = "\n".join(line for line in cleaned.split("\n")
                            if not any(text in line for text in drop) and not _ERROR_CODE_LINE.match(line)).strip("\n")
    return None if cleaned in (None, "", {}, []) else cleaned


def clean(value):
    """A command's standard output without the utility's own hints and diagnostics (see the module text)."""
    if isinstance(value, str):
        return "\n".join(line for line in value.split("\n") if not _BACKEND_LINE.match(line))
    if not isinstance(value, dict):
        return value
    cleaned = {}
    for key, item in value.items():
        name = key.lower() if isinstance(key, str) else ""
        if name in _HINT_KEYS:
            continue
        if name in ("next", "retry"):  # the envelope's follow-up command lines; a cursor or a note stays
            if isinstance(item, str) and _COMMAND_START.match(item):
                continue
            if isinstance(item, list):
                kept = [entry for entry in item if not (isinstance(entry, str) and _COMMAND_START.match(entry))]
                if item and not kept:
                    continue
                item = kept
        elif name == "error" and isinstance(item, dict):
            item = _without_hint_keys(item)
            if isinstance(item.get("details"), dict):
                item = {**item, "details": _without_hint_keys(item["details"])}
        cleaned[key] = item
    return cleaned


def last_json_object(text: str):
    """The last JSON object printed in ``text`` (alone, or after other lines), or ``None``."""
    lines = text.split("\n") if isinstance(text, str) else []
    for index in range(len(lines) - 1, -1, -1):
        if lines[index].startswith("{"):
            try:
                document = json.loads("\n".join(lines[index:]))
            except ValueError:
                continue
            return document if isinstance(document, dict) else None
    return None


def _without_hint_keys(document: dict) -> dict:
    return {key: item for key, item in document.items() if not (isinstance(key, str) and key.lower() in _HINT_KEYS)}


def _code_in(document, known: set) -> str | None:
    if not isinstance(document, dict):
        return None
    error = document.get("error")
    for candidate in (error.get("code") if isinstance(error, dict) else error, document.get("code")):
        if isinstance(candidate, str) and (candidate in known or _FIELD_CODE.fullmatch(candidate)):
            return candidate
    status = document.get("status")
    return status if isinstance(status, str) and status in known else None


def _finish(result: dict, partial, uncertain: bool) -> dict:
    if partial is not None:
        result["partial"] = partial
    if uncertain:
        result.update(uncertain=True, note=UNCERTAIN_NOTE)
    return result
