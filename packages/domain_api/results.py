"""The two rejection results of the task tools, and their serializer.

Audience: the validator, the dispatcher and anything that returns a result to a host.

A request that fails validation gets exactly one of these objects and nothing is started:

- unsupported operation: the tool is not registered, or the request names no operation
  this tool has. It takes precedence over every field fault;
- invalid parameter: the operation is known and one field is wrong. The object names that
  one field and never carries the value that was supplied. When no safe name exists (an
  unknown field whose name is not an ordinary identifier) the parameter is ``null``.
"""
import json

UNSUPPORTED_MESSAGE = "This operation is not supported. Check the skill instructions for a supported operation."

_KEY_ORDER = ("status", "error", "parameter", "message")


def unsupported_operation() -> dict:
    return {"status": "rejected", "error": "unsupported_operation", "message": UNSUPPORTED_MESSAGE}


def invalid_parameter(name: str | None = None) -> dict:
    message = "Invalid parameter." if name is None else f"Invalid parameter: {name}."
    return {"status": "rejected", "error": "invalid_parameter", "parameter": name, "message": message}


def is_rejection(result) -> bool:
    return isinstance(result, dict) and result.get("status") == "rejected"


def dumps(result: dict) -> str:
    """Serialize a result: compact, non-ASCII kept, the rejection keys in their fixed order."""
    ordered = {key: result[key] for key in _KEY_ORDER if key in result}
    ordered.update((key, value) for key, value in result.items() if key not in ordered)
    return json.dumps(ordered, ensure_ascii=False, separators=(",", ":"))
