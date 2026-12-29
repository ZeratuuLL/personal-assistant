"""App-owned API keys, separate from native runtime and task credentials.

Only the HTTP transport and ``transcribe`` should call ``ApiKey.reveal``. Never put that value in
events, saved context, logs, subprocess arguments or subprocess environments.
"""
from __future__ import annotations

import hashlib
import os
import sys
from typing import Literal

PROVIDERS = ("openai", "anthropic")
SERVICE = "personal-assistant.agent.api-key"
EnrollmentStatus = Literal["enrolled", "not enrolled"]


class CredentialError(Exception):
    code = "api_key_store_unavailable"
    message = "API key storage unavailable"

    def __init__(self) -> None:
        super().__init__(self.message)


class ApiKeyRequired(CredentialError):
    code = "api_key_required"
    message = "API key required"


class ApiKeyRejected(CredentialError):
    """Raise on a provider authentication refusal, without its response body."""

    code = "api_key_rejected"
    message = "API key rejected"


class InvalidProvider(CredentialError):
    code = "invalid_api_provider"
    message = "Unsupported API provider"


class InvalidApiKey(CredentialError):
    code = "invalid_api_key"
    message = "API key must be nonempty printable ASCII without spaces"


class ApiKey:
    """An intentionally non-serializable secret with a safe display value."""

    __slots__ = ("__value",)

    def __init__(self, value: str) -> None:
        _validate_key(value)
        self.__value = value

    def __repr__(self) -> str:
        return "ApiKey(<redacted>)"

    def __reduce__(self):
        raise TypeError("API keys cannot be serialized")

    def reveal(self) -> str:
        """Return the key solely for the provider HTTP authentication header."""
        return self.__value

    def private_binding(self, provider: str) -> str:
        """Bind private continuation to this exact credential, not an account.

        Stable across processes and restarts. Keep the opaque result out of
        model context, public events and logs, just like other private state.
        """
        validate_provider(provider)
        # Both provider IDs and validated keys exclude NUL, so the fields have
        # unambiguous boundaries. The domain/version separates this digest from
        # unrelated hashes of the same credential.
        digest = hashlib.sha256(b"personal-assistant.agent.api-key.continuation.v1\0")
        digest.update(provider.encode("ascii"))
        digest.update(b"\0")
        digest.update(self.__value.encode("ascii"))
        return "api-key-binding-v1:" + digest.hexdigest()


def validate_provider(provider: str) -> None:
    if not isinstance(provider, str) or provider not in PROVIDERS:
        raise InvalidProvider()


def _validate_key(value: str) -> None:
    if not isinstance(value, str) or not value or any(not 33 <= ord(c) <= 126 for c in value):
        raise InvalidApiKey()


def _secure_backend():
    # Backend constructors consume KEYRING_PROPERTY_* themselves. Reject these
    # selectors before importing/constructing anything, not just discovery.
    if any(name in {"PYTHON_KEYRING_BACKEND", "KEYRING_PATH", "KEYCHAIN_PATH"}
           or name.startswith("KEYRING_PROPERTY_") for name in os.environ):
        raise CredentialError()
    try:
        if sys.platform == "darwin":
            from keyring.backends.macOS import Keyring
        elif sys.platform == "win32":
            from keyring.backends.Windows import WinVaultKeyring as Keyring
        elif sys.platform.startswith("linux"):
            from keyring.backends.SecretService import Keyring
        else:
            raise RuntimeError
        backend = Keyring()
        if sys.platform == "darwin":
            backend.keychain = None
        return backend
    except Exception:
        pass
    # Raise outside the handler so a backend error cannot survive as context.
    raise CredentialError()


def _read_api_key(provider: str) -> str | None:
    validate_provider(provider)
    try:
        value = _secure_backend().get_password(SERVICE, provider)
    except Exception:
        pass
    else:
        if value is not None:
            _validate_key(value)
        return value
    raise CredentialError()


def get_api_key(provider: str) -> ApiKey:
    """Read anew for each turn; missing enrollment fails before HTTP starts."""
    value = _read_api_key(provider)
    if value is None:
        raise ApiKeyRequired()
    return ApiKey(value)


def credential_status(provider: str) -> EnrollmentStatus:
    """Enrollment presence only, not provider acceptance or background access."""
    return "not enrolled" if _read_api_key(provider) is None else "enrolled"


def credential_statuses() -> dict[str, EnrollmentStatus]:
    return {provider: credential_status(provider) for provider in PROVIDERS}


def _store_api_key(provider: str, value: str) -> EnrollmentStatus:
    """Private enrollment sink; the public entry point accepts no key argument."""
    validate_provider(provider)
    _validate_key(value)
    try:
        _secure_backend().set_password(SERVICE, provider, value)
    except Exception:
        pass
    else:
        return "enrolled"
    raise CredentialError()
