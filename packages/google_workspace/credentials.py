"""Explicit secure OS storage for bounded Google refresh material only."""
from __future__ import annotations

from dataclasses import dataclass, field
import json
import os
import re
import sys

from .errors import GoogleError
from .profiles import validate_profile
from .transport import Deadline, MAX_OAUTH_RESPONSE, _valid_secret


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
    """One private helper per operation; injection is for synthetic tests only."""
    def __init__(self, *, backend=None, runner=None):
        if backend is not None and runner is not None:
            raise ValueError("Select one private test injection.")
        if backend is not None:
            from ._keychain_helper import perform
            self._runner = lambda value, deadline: perform(value, backend=backend)
        elif runner is not None:
            self._runner = runner
        else:
            from ._keychain_process import run_helper
            self._runner = run_helper

    @staticmethod
    def _reference(profile, generation):
        validate_profile(profile)
        if not isinstance(generation, str) or not re.fullmatch(r"[0-9a-f]{32}", generation):
            raise GoogleError("STATE_ERROR", "The selected Google credential reference is malformed; preserve the profile state.")
        return f"personal-assistant.google.{profile}", generation

    def _call(self, operation, profile, generation, deadline, *, material=None):
        self._reference(profile, generation)
        deadline = deadline if deadline is not None else Deadline()
        value = {"version": 1, "operation": operation, "profile": profile, "generation": generation}
        if operation == "write":
            value["material"] = material
        reject_ambient()
        deadline.check()
        try:
            response = self._runner(value, deadline)
        except GoogleError:
            raise
        except Exception:
            raise _keychain_error() from None
        deadline.check()
        if (not isinstance(response, dict) or type(response.get("version")) is not int
                or response["version"] != 1):
            raise _keychain_error()
        status = response.get("status")
        expected = {"version", "status", "material"} if operation == "read" and status == "found" else {"version", "status"}
        if set(response) != expected or not isinstance(status, str) or status not in {
            "read": {"found", "missing", "invalid_material"}, "write": {"written"}, "delete": {"deleted", "missing"},
        }[operation]:
            raise _keychain_error()
        if operation == "read" and status == "found":
            try:
                material = refresh_material(response["material"])
                if set(response["material"]) != set(material):
                    raise ValueError
            except (GoogleError, TypeError, ValueError):
                raise _keychain_error() from None
            response = {**response, "material": material}
        return response

    def read(self, profile: str, generation: str, *, deadline: Deadline | None = None) -> CredentialSnapshot:
        response = self._call("read", profile, generation, deadline)
        if response["status"] == "missing":
            raise GoogleError("LOGIN_REQUIRED", "The selected secure Google credential is missing; run auth login for this profile.")
        if response["status"] == "invalid_material":
            raise GoogleError("LOGIN_REQUIRED", "Saved Google refresh material is malformed; run auth login for this profile.")
        return CredentialSnapshot(refresh_material(response["material"]))

    def write(self, profile: str, generation: str, values: dict, *, deadline: Deadline | None = None) -> None:
        self._call("write", profile, generation, deadline, material=refresh_material(values))

    def delete_candidate(self, profile: str, generation: str, *, deadline: Deadline | None = None) -> bool:
        # Only positively confirmed deletion/absence permits metadata removal.
        self._call("delete", profile, generation, deadline)
        return True
