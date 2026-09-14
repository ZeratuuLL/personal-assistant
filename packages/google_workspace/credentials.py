"""Explicit secure OS storage for bounded Google refresh material only."""
from __future__ import annotations

from dataclasses import dataclass, field
import json
import os
import re
import sys

from .errors import GoogleError
from .profiles import validate_profile
from .transport import MAX_OAUTH_RESPONSE, _valid_secret


AMBIENT_SELECTORS = frozenset({
    "GOOGLE_APPLICATION_CREDENTIALS", "CLOUDSDK_AUTH_ACCESS_TOKEN", "CLOUDSDK_CORE_ACCOUNT",
    "CLOUDSDK_CONFIG", "GOOGLE_API_KEY", "GOOGLE_OAUTH_ACCESS_TOKEN", "GOOGLE_ACCESS_TOKEN",
    "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "PYTHON_KEYRING_BACKEND", "KEYRING_PATH",
    "GOOGLE_SDK_PYTHON_LOGGING_SCOPE", "OAUTHLIB_INSECURE_TRANSPORT", "OAUTHLIB_RELAX_TOKEN_SCOPE",
    "OAUTHLIB_DEBUG", "GOOGLE_AUTH_TOKEN_ENDPOINT", "GOOGLE_AUTH_EMULATOR_HOST", "KEYCHAIN_PATH",
})


def reject_ambient(environ=None) -> None:
    environ = os.environ if environ is None else environ
    rejected = sorted(name for name in environ if (
        name in AMBIENT_SELECTORS or name.startswith("GOOGLE_WORKSPACE_CLI_") or "KEYRING_PROPERTY_" in name
    ))
    if rejected:
        raise GoogleError(
            "AMBIENT_AUTH_OVERRIDE",
            "Remove Google token, account, client, keyring, or auth logging environment overrides and retry with an explicit profile.",
            {"variables": rejected},
        )


def _keychain_error() -> GoogleError:
    return GoogleError(
        "KEYCHAIN_ERROR",
        "Secure OS credential storage is unavailable or locked. Unlock macOS Keychain, Windows Credential Locker, or Linux Secret Service and retry; no plaintext fallback is used.",
    )


def secure_backend(platform: str | None = None):
    """Never consult keyring's configurable discovery/chainer mechanism."""
    reject_ambient()
    try:
        platform = sys.platform if platform is None else platform
        if platform == "darwin":
            from keyring.backends.macOS import Keyring
        elif platform == "win32":
            from keyring.backends.Windows import WinVaultKeyring as Keyring
        elif platform.startswith("linux"):
            from keyring.backends.SecretService import Keyring
        else:
            raise _keychain_error()
        backend = Keyring()
        if platform == "darwin":
            backend.keychain = None
        return backend
    except Exception:
        raise _keychain_error() from None


@dataclass(frozen=True)
class CredentialSnapshot:
    values: dict = field(repr=False)


def refresh_material(value: object) -> dict:
    """Validate and whitelist; access tokens, expiry and identity never persist."""
    if not isinstance(value, dict):
        raise GoogleError("LOGIN_REQUIRED", "Saved Google refresh material is malformed; run auth login for this profile.")
    scopes = value.get("scopes")
    if (not isinstance(scopes, (list, tuple)) or not 0 < len(scopes) <= 256
            or any(not isinstance(s, str) or not s or len(s) > 4096 or not s.isascii()
                   or any(c.isspace() or ord(c) < 33 or ord(c) == 127 for c in s) for s in scopes)):
        raise GoogleError("LOGIN_REQUIRED", "Saved Google scope metadata is malformed; run auth login for this profile.")
    result = {
        "refresh_token": _valid_secret(value.get("refresh_token"), "refresh token", 16384),
        "client_id": _valid_secret(value.get("client_id"), "client ID"),
        "client_secret": _valid_secret(value.get("client_secret"), "client secret"),
        "scopes": sorted(set(scopes)),
    }
    if value.get("rapt_token") is not None:
        result["rapt_token"] = _valid_secret(value["rapt_token"], "reauth token", 16384)
    if len(json.dumps(result).encode()) > MAX_OAUTH_RESPONSE:
        raise GoogleError("LOGIN_REQUIRED", "Saved Google refresh material exceeds the supported size; run auth login for this profile.")
    return result


class CredentialStore:
    """Backend injection is for synthetic tests; production selects an OS backend."""
    def __init__(self, *, backend=None):
        self._backend = backend

    @property
    def backend(self):
        if self._backend is None:
            self._backend = secure_backend()
        return self._backend

    @staticmethod
    def _reference(profile, generation):
        validate_profile(profile)
        if not isinstance(generation, str) or not re.fullmatch(r"[0-9a-f]{32}", generation):
            raise GoogleError("STATE_ERROR", "The selected Google credential reference is malformed; preserve the profile state.")
        return f"personal-assistant.google.{profile}", generation

    def read(self, profile: str, generation: str) -> CredentialSnapshot:
        reference = self._reference(profile, generation)
        try:
            raw = self.backend.get_password(*reference)
        except Exception:
            raise _keychain_error() from None
        if raw is None:
            raise GoogleError("LOGIN_REQUIRED", "The selected secure Google credential is missing; run auth login for this profile.")
        try:
            if not isinstance(raw, str) or len(raw.encode()) > MAX_OAUTH_RESPONSE:
                raise ValueError
            value = json.loads(raw)
        except (ValueError, UnicodeError, RecursionError):
            raise GoogleError("LOGIN_REQUIRED", "Saved Google refresh material is malformed; run auth login for this profile.") from None
        return CredentialSnapshot(refresh_material(value))

    def write(self, profile: str, generation: str, values: dict) -> None:
        reference = self._reference(profile, generation)
        payload = json.dumps(refresh_material(values), separators=(",", ":"))
        try:
            self.backend.set_password(*reference, payload)
        except Exception:
            raise _keychain_error() from None

    def delete_candidate(self, profile: str, generation: str) -> None:
        reference = self._reference(profile, generation)
        try:
            self.backend.delete_password(*reference)
        except Exception:
            # Best-effort deletion of only the operation's unselected generation.
            # A failed secure-store write may not have created it at all.
            pass
