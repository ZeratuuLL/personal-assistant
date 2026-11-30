"""Model-facing results: constructors and the single serializer.

Audience: every module that returns a result to a caller of ``run_cli``.

A result is a plain ``dict``. The three rejections are fixed objects whose serialization
is byte-exact; the other shapes carry a command's outcome:

- Completed: ``status``, ``exit_code``, ``output``, ``stderr`` only when the command wrote
  any, and ``job`` only when the result was reached through a job.
- Running: ``status``, ``job``, and the ``output`` and ``stderr`` produced so far.
- Cancelled: ``status``, ``job``, the ``output`` so far, and ``stderr`` when there is any.

``output`` is passed in by the caller: the command's standard output as a JSON value when
it is one JSON document, otherwise as text.
"""
import json

UNSUPPORTED_MESSAGE = "This command is not supported. Check the skill instructions for the right command."

_KEY_ORDER = {
    "rejected": ("status", "error", "parameter", "message"),
    "completed": ("status", "exit_code", "output", "stderr", "job"),
    "running": ("status", "job", "output", "stderr"),
    "cancelled": ("status", "job", "output", "stderr"),
}


def unsupported_command() -> dict:
    """REJ-U."""
    return {"status": "rejected", "error": "unsupported_command", "message": UNSUPPORTED_MESSAGE}


def invalid_parameter(name: str | None = None) -> dict:
    """REJ-P(name), or REJ-P(none) when ``name`` is ``None``."""
    message = "Invalid parameter." if name is None else f"Invalid parameter: {name}."
    return {"status": "rejected", "error": "invalid_parameter", "parameter": name, "message": message}


def completed(exit_code: int, output, stderr: str = "", job: str | None = None) -> dict:
    result = {"status": "completed", "exit_code": int(exit_code), "output": output}
    if stderr:
        result["stderr"] = stderr
    if job is not None:
        result["job"] = job
    return result


def running(job: str, output, stderr: str = "") -> dict:
    return {"status": "running", "job": job, "output": output, "stderr": stderr}


def cancelled(job: str, output, stderr: str = "") -> dict:
    result = {"status": "cancelled", "job": job, "output": output}
    if stderr:
        result["stderr"] = stderr
    return result


def is_rejection(result) -> bool:
    return isinstance(result, dict) and result.get("status") == "rejected"


def dumps(result: dict) -> str:
    """Serialize one result: compact, non-ASCII kept, keys in the standard's order.

    Keys the standard does not name keep their own order after the named ones.
    """
    order = _KEY_ORDER.get(result.get("status"), ())
    ordered = {key: result[key] for key in order if key in result}
    ordered.update((key, value) for key, value in result.items() if key not in ordered)
    return json.dumps(ordered, ensure_ascii=False, separators=(",", ":"))
