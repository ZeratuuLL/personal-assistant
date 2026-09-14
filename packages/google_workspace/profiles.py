"""Device-local Google profile bindings and immutable credential generations."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field
import base64
import hashlib
import os
from pathlib import Path
import re
import secrets
import shutil

from packages.device_state import files

from .errors import GoogleError


SOURCE = "google"
PROFILE_RE = re.compile(r"^[a-z0-9_-]{1,32}$")
MANIFEST_VERSION = 1
CLIENT_FILE = "client_secret.json"
MAX_CLIENT_BYTES = 128 * 1024
MAX_ENCRYPTED_CREDENTIAL_BYTES = 1024 * 1024


def validate_source(source: str) -> str:
    if source != SOURCE:
        raise GoogleError("INVALID_SOURCE", "Google Workspace operations require --source google.")
    return source


def validate_profile(profile: str) -> str:
    if not isinstance(profile, str) or not PROFILE_RE.fullmatch(profile):
        raise GoogleError(
            "INVALID_PROFILE",
            "Profile must contain 1–32 lowercase letters, digits, underscores, or hyphens.",
        )
    return profile


def normalize_account(account: str) -> str:
    if not isinstance(account, str) or len(account) > 320 or account != account.strip():
        raise GoogleError("INVALID_ACCOUNT", "Account must be a valid email address.")
    if not account.isascii() or any(char.isspace() or ord(char) < 33 for char in account):
        raise GoogleError("INVALID_ACCOUNT", "Account must be a valid email address.")
    local, separator, domain = account.rpartition("@")
    if (
        not separator
        or not local
        or not domain
        or account.count("@") != 1
        or not re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?", domain)
    ):
        raise GoogleError("INVALID_ACCOUNT", "Account must be a valid email address.")
    return account.casefold()


def _digest(account: str, salt: str) -> str:
    return hashlib.sha256((salt + "\0" + normalize_account(account)).encode("utf-8")).hexdigest()


def _new_identity(account: str) -> dict[str, str]:
    salt = base64.urlsafe_b64encode(secrets.token_bytes(24)).decode("ascii").rstrip("=")
    return {"salt": salt, "digest": _digest(account, salt)}


def _state_error() -> GoogleError:
    return GoogleError(
        "STATE_ERROR",
        "Google profile state is unsafe or malformed; preserve it and repair its ownership, permissions, or contents.",
    )


def _private_dir(path: Path) -> None:
    info = files.owned(path, directory=True)
    if os.name != "nt" and info.st_mode & 0o077:
        raise files.StateError("Unsafe private directory permissions.")


def _outside_checkout(path: Path) -> Path:
    """Reject both lexical checkout paths and resolved symlink targets."""
    path = Path(path)
    if not path.is_absolute():
        raise files.StateError("Device storage must use an absolute path.")
    home = Path.home().resolve()
    absolute = path.absolute()
    for parent in (absolute, *absolute.parents):
        if parent.resolve() == home:
            break
        if os.path.lexists(parent / ".git"):
            raise files.StateError("Device storage cannot be inside a Git checkout.")
    files.outside_checkout(path)
    return path


def _private_chain(path: Path, boundary: Path) -> None:
    path, boundary = Path(path), Path(boundary)
    if not path.is_relative_to(boundary):
        raise files.StateError("Invalid private storage path.")
    current = boundary
    _private_dir(current)
    for part in path.relative_to(boundary).parts:
        current /= part
        _private_dir(current)


@dataclass(frozen=True)
class Binding:
    source: str
    profile: str
    state: str
    mode: str | None
    generation: str | None
    expected: dict[str, str] = field(repr=False)

    def matches(self, account: str) -> bool:
        return secrets.compare_digest(self.expected["digest"], _digest(account, self.expected["salt"]))


@dataclass(frozen=True)
class Candidate:
    identifier: str
    path: Path


class ProfileStore:
    """Owns public binding metadata; gws continues to own credential contents."""

    def __init__(self, root: Path | None = None, *, legacy_root: Path | None = None):
        try:
            default_root = root is None
            self.root = _outside_checkout(Path(root) if root is not None else files.device_root() / "google-workspace")
            self._boundary = files.device_root() if default_root else self.root
            self.legacy_root = _outside_checkout(Path(legacy_root) if legacy_root is not None else Path.home() / ".config" / "gws")
            files.private_directory(self.root, boundary=self._boundary)
            files.private_directory(self.root / ".locks", boundary=self.root)
            files.private_directory(self.root / "profiles" / SOURCE, boundary=self.root)
        except (files.StateError, OSError):
            raise _state_error() from None

    @contextmanager
    def locked(self):
        try:
            self._check_dir(self.root / ".locks")
            with files.locked(self.root / ".locks" / "google.lock"):
                yield
        except files.BusyStateError:
            raise GoogleError("BUSY", "Another Google operation is using the shared device credentials; retry shortly.") from None
        except (files.StateError, OSError):
            raise _state_error() from None

    def _profile_dir(self, profile: str) -> Path:
        return self.root / "profiles" / SOURCE / validate_profile(profile)

    def _check_dir(self, path: Path) -> None:
        _outside_checkout(self.root)
        _private_chain(path, self._boundary)

    def _manifest_path(self, profile: str) -> Path:
        return self._profile_dir(profile) / "profile.json"

    def _ensure_profile_dirs(self, profile: str) -> Path:
        directory = self._profile_dir(profile)
        try:
            self._check_dir(self.root / "profiles" / SOURCE)
            files.private_directory(directory, boundary=self.root)
            files.private_directory(directory / "candidates", boundary=self.root)
            files.private_directory(directory / "generations", boundary=self.root)
        except (files.StateError, OSError):
            raise _state_error() from None
        return directory

    @staticmethod
    def _parse(profile: str, value: object) -> Binding:
        if not isinstance(value, dict) or set(value) != {
            "version", "source", "profile", "state", "mode", "generation", "expected"
        }:
            raise _state_error()
        expected = value["expected"]
        valid_expected = (
            isinstance(expected, dict)
            and set(expected) == {"salt", "digest"}
            and isinstance(expected["salt"], str)
            and 16 <= len(expected["salt"]) <= 128
            and isinstance(expected["digest"], str)
            and re.fullmatch(r"[0-9a-f]{64}", expected["digest"])
        )
        generation = value["generation"]
        valid_generation = generation is None or (
            isinstance(generation, str) and re.fullmatch(r"[0-9a-f]{32}", generation)
        )
        if not (
            type(value["version"]) is int
            and value["version"] == MANIFEST_VERSION
            and value["source"] == SOURCE
            and value["profile"] == profile
            and isinstance(value["state"], str)
            and value["state"] in {"pending", "established"}
            and (value["mode"] is None or isinstance(value["mode"], str))
            and value["mode"] in {None, "isolated", "legacy"}
            and valid_generation
            and valid_expected
        ):
            raise _state_error()
        if value["state"] == "pending" and (value["mode"] is not None or generation is not None):
            raise _state_error()
        if value["state"] == "established" and value["mode"] is None:
            raise _state_error()
        if value["mode"] == "isolated" and generation is None:
            raise _state_error()
        if value["mode"] == "legacy" and generation is not None:
            raise _state_error()
        return Binding(SOURCE, profile, value["state"], value["mode"], generation, dict(expected))

    def read(self, profile: str) -> Binding | None:
        profile = validate_profile(profile)
        directory = self._profile_dir(profile)
        path = self._manifest_path(profile)
        if os.path.lexists(directory):
            try:
                self._check_dir(directory)
            except (files.StateError, OSError):
                raise _state_error() from None
        if not os.path.lexists(path):
            return None
        try:
            return self._parse(profile, files.read_json(path))
        except (files.StateError, OSError):
            raise _state_error() from None

    def require(self, profile: str, *, established: bool = True) -> Binding:
        binding = self.read(profile)
        if binding is None:
            raise GoogleError("PROFILE_NOT_FOUND", "The selected Google profile is not set up.")
        if established and binding.state != "established":
            raise GoogleError("LOGIN_REQUIRED", "This Google profile has no verified saved login; run auth login for it.")
        return binding

    def list_bindings(self) -> list[Binding]:
        parent = self.root / "profiles" / SOURCE
        try:
            self._check_dir(parent)
            names = []
            for entry in parent.iterdir():
                if PROFILE_RE.fullmatch(entry.name):
                    _private_dir(entry)
                    names.append(entry.name)
            names.sort()
        except (files.StateError, OSError):
            raise _state_error() from None
        return [binding for name in names if (binding := self.read(name)) is not None]

    def reserve(self, profile: str, account: str) -> Binding:
        profile = validate_profile(profile)
        account = normalize_account(account)
        current = self.read(profile)
        if current is not None:
            if not current.matches(account):
                raise GoogleError(
                    "PROFILE_ACCOUNT_MISMATCH",
                    "That profile is already reserved for a different Google account; choose another profile alias.",
                )
            return current
        directory = self._ensure_profile_dirs(profile)
        value = {
            "version": MANIFEST_VERSION,
            "source": SOURCE,
            "profile": profile,
            "state": "pending",
            "mode": None,
            "generation": None,
            "expected": _new_identity(account),
        }
        try:
            files.write_json(directory / "profile.json", value)
        except (files.StateError, OSError):
            raise _state_error() from None
        return self._parse(profile, value)

    def selected_config(self, binding: Binding) -> Path:
        if binding.state != "established":
            raise GoogleError("LOGIN_REQUIRED", "This Google profile has no verified saved login; run auth login for it.")
        if binding.mode == "legacy":
            return self.legacy_config()
        path = self._profile_dir(binding.profile) / "generations" / str(binding.generation)
        try:
            self._check_dir(path)
        except (files.StateError, OSError):
            raise _state_error() from None
        return path

    def legacy_config(self) -> Path:
        if not os.path.lexists(self.legacy_root):
            raise GoogleError(
                "LOGIN_REQUIRED",
                "The fixed legacy Google credential store is unavailable; sign in to an isolated profile instead.",
            )
        try:
            _outside_checkout(self.legacy_root)
            _private_dir(self.legacy_root)
        except (files.StateError, OSError):
            raise _state_error() from None
        return self.legacy_root

    def create_candidate(self, profile: str) -> Candidate:
        self.require(profile, established=False)
        directory = self._ensure_profile_dirs(profile) / "candidates"
        identifier = secrets.token_hex(16)
        path = directory / identifier
        try:
            files.private_directory(path, boundary=self.root)
        except (files.StateError, OSError):
            raise _state_error() from None
        return Candidate(identifier, path)

    def cleanup_candidate(self, profile: str, candidate: Candidate) -> None:
        expected = self._profile_dir(profile) / "candidates" / candidate.identifier
        if candidate.path != expected or not re.fullmatch(r"[0-9a-f]{32}", candidate.identifier):
            raise _state_error()
        try:
            if os.path.lexists(expected):
                self._check_dir(expected)
                shutil.rmtree(expected)
        except (files.StateError, OSError):
            raise _state_error() from None

    def promote(self, profile: str, candidate: Candidate, actual_account: str) -> Binding:
        binding = self.require(profile, established=False)
        if not binding.matches(actual_account):
            raise GoogleError(
                "ACCOUNT_MISMATCH",
                "Google returned a different account than this profile expects; choose the expected account and retry.",
            )
        expected = self._profile_dir(profile) / "candidates" / candidate.identifier
        destination = self._profile_dir(profile) / "generations" / candidate.identifier
        if candidate.path != expected or not re.fullmatch(r"[0-9a-f]{32}", candidate.identifier):
            raise _state_error()
        try:
            self._check_dir(expected)
            self._check_dir(destination.parent)
            if not self.has_saved_credentials(expected):
                raise GoogleError(
                    "LOGIN_REQUIRED",
                    "The candidate Google login did not save usable encrypted credentials; run auth login again.",
                )
            if os.path.lexists(destination):
                raise _state_error()
            os.replace(expected, destination)
            files.sync_directory(destination.parent)
            value = {
                "version": MANIFEST_VERSION,
                "source": SOURCE,
                "profile": profile,
                "state": "established",
                "mode": "isolated",
                "generation": candidate.identifier,
                "expected": binding.expected,
            }
            files.write_json(self._manifest_path(profile), value)
            return self._parse(profile, value)
        except GoogleError:
            raise
        except (files.StateError, OSError):
            raise _state_error() from None

    def adopt_legacy(self, profile: str, account: str, actual_account: str) -> Binding:
        for other in self.list_bindings():
            if other.profile != profile and other.state == "established" and other.mode == "legacy":
                raise GoogleError(
                    "LEGACY_ALREADY_ADOPTED",
                    "The legacy Google credential store is already assigned to another profile alias.",
                )
        binding = self.reserve(profile, account)
        if not binding.matches(actual_account):
            raise GoogleError(
                "ACCOUNT_MISMATCH",
                "The legacy Google login belongs to a different account and was not adopted.",
            )
        if binding.state == "established":
            if binding.mode == "legacy":
                return binding
            raise GoogleError("PROFILE_ALREADY_ESTABLISHED", "That profile already uses an isolated Google login.")
        value = {
            "version": MANIFEST_VERSION,
            "source": SOURCE,
            "profile": profile,
            "state": "established",
            "mode": "legacy",
            "generation": None,
            "expected": binding.expected,
        }
        try:
            files.write_json(self._manifest_path(profile), value)
        except (files.StateError, OSError):
            raise _state_error() from None
        return self._parse(profile, value)

    @staticmethod
    def has_saved_credentials(config: Path) -> bool:
        encrypted = Path(config) / "credentials.enc"
        if not os.path.lexists(encrypted):
            return False
        try:
            info = files.owned(encrypted)
            if (
                not 0 < info.st_size <= MAX_ENCRYPTED_CREDENTIAL_BYTES
                or (os.name != "nt" and info.st_mode & 0o077)
            ):
                raise files.StateError("Unsafe encrypted credential metadata.")
            return True
        except (files.StateError, OSError):
            raise _state_error() from None

    def install_client(self, candidate: Candidate, source: Path) -> None:
        source = Path(source)
        try:
            raw = files.read_private(source, limit=MAX_CLIENT_BYTES, require_private=False)
            import json

            value = json.loads(raw)
            installed = value.get("installed") if isinstance(value, dict) and set(value) == {"installed"} else None
            allowed = {
                "client_id",
                "project_id",
                "auth_uri",
                "token_uri",
                "auth_provider_x509_cert_url",
                "client_secret",
                "redirect_uris",
            }
            def client_text(key: str, limit: int = 4096) -> str | None:
                item = installed.get(key) if isinstance(installed, dict) else None
                if not isinstance(item, str) or not item or len(item) > limit or not item.isascii():
                    return None
                if any(char.isspace() or ord(char) < 33 or ord(char) == 127 for char in item):
                    return None
                return item

            if (
                not isinstance(installed, dict)
                or set(installed) - allowed
                or client_text("client_id") is None
                or client_text("client_secret") is None
                or client_text("project_id") is None
                or installed.get("auth_uri") != "https://accounts.google.com/o/oauth2/auth"
                or installed.get("token_uri") != "https://oauth2.googleapis.com/token"
                or any(key in installed for key in ("refresh_token", "access_token"))
            ):
                raise ValueError
            # Canonicalize the downloaded Desktop client document so only the
            # configuration fields gws needs, never account credentials or
            # caller-selected endpoints, enter a profile generation.
            canonical = {
                "installed": {
                    "client_id": installed["client_id"],
                    "project_id": installed["project_id"],
                    "auth_uri": "https://accounts.google.com/o/oauth2/auth",
                    "token_uri": "https://oauth2.googleapis.com/token",
                    "auth_provider_x509_cert_url": "https://www.googleapis.com/oauth2/v1/certs",
                    "client_secret": installed["client_secret"],
                    "redirect_uris": ["http://localhost"],
                }
            }
            files.atomic_write(candidate.path / CLIENT_FILE, (json.dumps(canonical, indent=2) + "\n").encode())
        except (files.StateError, OSError, ValueError, UnicodeError):
            raise GoogleError(
                "GOOGLE_CLIENT_REQUIRED",
                "Provide a valid Google OAuth Desktop client JSON file and retry.",
            ) from None

    def reusable_client(self, binding: Binding | None = None) -> Path | None:
        locations = []
        if binding is not None and binding.state == "established":
            locations.append(self.selected_config(binding) / CLIENT_FILE)
        if os.path.lexists(self.legacy_root):
            self.legacy_config()
        locations.append(self.legacy_root / CLIENT_FILE)
        for path in locations:
            if os.path.lexists(path):
                return path
        return None
