"""The classifier's two rejections, and their serializer.

Audience: ``classify`` and the modules that read its answer. These objects stay inside the
private engine: the task tools give an assistant their own rejections
(``packages.domain_api.results``).

A rejection is a plain ``dict``:

- ``unsupported_command()``: the words name no catalog command;
- ``invalid_parameter(name)``: the command is known and one declared parameter is wrong.
  ``name`` is ``None`` when the fault has no safe name. Values are never carried.
"""
import json

UNSUPPORTED_MESSAGE = "This command is not supported. Check the skill instructions for the right command."

_KEY_ORDER = ("status", "error", "parameter", "message")


def unsupported_command() -> dict:
    return {"status": "rejected", "error": "unsupported_command", "message": UNSUPPORTED_MESSAGE}


def invalid_parameter(name: str | None = None) -> dict:
    message = "Invalid parameter." if name is None else f"Invalid parameter: {name}."
    return {"status": "rejected", "error": "invalid_parameter", "parameter": name, "message": message}


def is_rejection(result) -> bool:
    return isinstance(result, dict) and result.get("status") == "rejected"


def dumps(result: dict) -> str:
    """Serialize one rejection: compact, non-ASCII kept, keys in a fixed order."""
    ordered = {key: result[key] for key in _KEY_ORDER if key in result}
    ordered.update((key, value) for key, value in result.items() if key not in ordered)
    return json.dumps(ordered, ensure_ascii=False, separators=(",", ":"))
