"""Stable rejection shapes and compact JSON, without echoing caller values."""
import json

UNSUPPORTED_MESSAGE = "This operation is not supported. Check the skill instructions for a supported operation."

_KEY_ORDER = ("status", "error", "parameter", "message")


def unsupported_operation() -> dict:
    return {"status": "rejected", "error": "unsupported_operation", "message": UNSUPPORTED_MESSAGE}


def invalid_parameter(name: str | None = None) -> dict:
    message = "Invalid parameter." if name is None else f"Invalid parameter: {name}."
    return {"status": "rejected", "error": "invalid_parameter", "parameter": name, "message": message}


def no_location(reason: str, message: str) -> dict:
    """The ``location`` tool's error. The answer belongs to one message, so it says that a repeat is useless."""
    return {"status": "error", "error": f"location_{reason}",
            "message": f"{message} Tell the person why and ask for a place. Do not call this tool again before the "
                       "next message: the answer would be the same."}


def is_rejection(result) -> bool:
    return isinstance(result, dict) and result.get("status") == "rejected"


def dumps(result: dict) -> str:
    """Serialize a result: compact, non-ASCII kept, the rejection keys in their fixed order."""
    ordered = {key: result[key] for key in _KEY_ORDER if key in result}
    ordered.update((key, value) for key, value in result.items() if key not in ordered)
    return json.dumps(ordered, ensure_ascii=False, separators=(",", ":"))
