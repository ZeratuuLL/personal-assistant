"""Stable, redacted errors for the Google Workspace integration."""

from __future__ import annotations

import re


_CODE = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")


class GoogleError(Exception):
    """An actionable error whose public fields are safe to render."""

    def __init__(self, code: str, message: str, details: dict | None = None):
        if not isinstance(code, str) or not _CODE.fullmatch(code):
            raise ValueError("Google error codes must be uppercase identifiers.")
        if not isinstance(message, str) or not message or len(message) > 1000:
            raise ValueError("Google error messages must be short non-empty strings.")
        if any(ord(char) < 32 and char not in "\n\t" for char in message):
            raise ValueError("Google error messages cannot contain control characters.")
        if details is not None and not isinstance(details, dict):
            raise TypeError("Google error details must be a dictionary.")
        self.code = code
        self.message = message
        self.details = dict(details or {})
        super().__init__(message)
