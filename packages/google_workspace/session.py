"""Account-bound Google sessions and public profile actions."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
import time
from typing import Callable, TypeVar

from .bridge import GwsBridge
from .errors import GoogleError
from .profiles import Binding, Candidate, ProfileStore, normalize_account, validate_profile, validate_source
from .transport import ApiClient, Deadline, OAuthClient, REQUESTED_SCOPES


T = TypeVar("T")


@dataclass
class Session:
    source: str
    profile: str
    account: str
    api: ApiClient
    _token: str = field(repr=False)
    _config_dir: Path
    _deadline: Deadline


@dataclass(frozen=True)
class SessionDependencies:
    store: ProfileStore
    bridge: GwsBridge
    oauth_factory: Callable[[Deadline], OAuthClient]
    api_factory: Callable[[str, Deadline], ApiClient]


def _dependencies(
    *,
    root: Path | None = None,
    legacy_root: Path | None = None,
    store: ProfileStore | None = None,
    bridge: GwsBridge | None = None,
    oauth_factory: Callable[[Deadline], OAuthClient] | None = None,
    api_factory: Callable[[str, Deadline], ApiClient] | None = None,
) -> SessionDependencies:
    return SessionDependencies(
        store=store or ProfileStore(root, legacy_root=legacy_root),
        bridge=bridge or GwsBridge(),
        oauth_factory=oauth_factory or (lambda deadline: OAuthClient(deadline=deadline)),
        api_factory=api_factory or (lambda token, deadline: ApiClient(token, deadline=deadline)),
    )


def _close(value) -> None:
    close = getattr(value, "close", None)
    if callable(close):
        close()


def _verify_config(
    components: SessionDependencies,
    binding: Binding,
    config_dir: Path,
    *,
    deadline: Deadline | None = None,
) -> Session:
    deadline = deadline or Deadline()
    if not components.store.has_saved_credentials(config_dir):
        raise GoogleError("LOGIN_REQUIRED", "No encrypted Google login is saved for this profile; run auth login for it.")
    snapshot = components.bridge.export_credentials(config_dir)
    oauth = components.oauth_factory(deadline)
    try:
        grant = oauth.refresh(snapshot.values)
    finally:
        _close(oauth)
    api = components.api_factory(grant.access_token, deadline)
    try:
        payload = api.request("GET", "/gmail/v1/users/me/profile")
        account = payload.get("emailAddress") if isinstance(payload, dict) else None
        try:
            account = normalize_account(account)
        except GoogleError:
            raise GoogleError("INVALID_RESPONSE", "Gmail returned no usable primary account identity; retry after checking Gmail access.") from None
        if not binding.matches(account):
            raise GoogleError(
                "ACCOUNT_MISMATCH",
                "The selected credential store belongs to a different Google account; no operation was performed.",
            )
        return Session(binding.source, binding.profile, account, api, grant.access_token, Path(config_dir), deadline)
    except Exception:
        _close(api)
        raise


def with_session(
    source: str,
    profile: str,
    callback: Callable[[Session], T],
    *,
    root: Path | None = None,
    legacy_root: Path | None = None,
    store: ProfileStore | None = None,
    bridge: GwsBridge | None = None,
    oauth_factory: Callable[[Deadline], OAuthClient] | None = None,
    api_factory: Callable[[str, Deadline], ApiClient] | None = None,
) -> T:
    validate_source(source)
    validate_profile(profile)
    if not callable(callback):
        raise GoogleError("INVALID_REQUEST", "A Google session callback is required.")
    components = _dependencies(
        root=root,
        legacy_root=legacy_root,
        store=store,
        bridge=bridge,
        oauth_factory=oauth_factory,
        api_factory=api_factory,
    )
    with components.store.locked():
        components.bridge.reject_ambient()
        binding = components.store.require(profile)
        session = _verify_config(components, binding, components.store.selected_config(binding))
        try:
            return callback(session)
        finally:
            _close(session.api)


def _status(store: ProfileStore, binding: Binding) -> dict:
    if binding.state == "pending":
        return {
            "source": binding.source,
            "profile": binding.profile,
            "status": "pending",
            "saved_credentials": False,
            "live_verified": False,
        }
    try:
        config = store.selected_config(binding)
        saved = store.has_saved_credentials(config)
    except GoogleError as error:
        if error.code != "LOGIN_REQUIRED":
            raise
        saved = False
    return {
        "source": binding.source,
        "profile": binding.profile,
        "status": "saved" if saved else "login_required",
        "saved_credentials": saved,
        "live_verified": False,
        "store": binding.mode,
    }


def _candidate_with_client(
    store: ProfileStore,
    binding: Binding,
    profile: str,
    client_json: str | Path | None,
) -> Candidate:
    candidate = store.create_candidate(profile)
    source = Path(client_json) if client_json is not None else store.reusable_client(binding)
    if source is None:
        store.cleanup_candidate(profile, candidate)
        raise GoogleError(
            "GOOGLE_CLIENT_REQUIRED",
            "Provide a Google OAuth Desktop client JSON file with --client-json and retry.",
        )
    try:
        store.install_client(candidate, source)
    except Exception:
        store.cleanup_candidate(profile, candidate)
        raise
    return candidate


def _login_candidate(
    components: SessionDependencies,
    binding: Binding,
    profile: str,
    client_json: str | Path | None,
) -> tuple[Binding, str, dict]:
    candidate = _candidate_with_client(components.store, binding, profile, client_json)
    try:
        started = time.monotonic()
        consent = components.bridge.login(candidate.path, REQUESTED_SCOPES)
        remaining = 300 - (time.monotonic() - started)
        if remaining <= 0:
            raise GoogleError("LOGIN_TIMEOUT", "Google login was not completed within five minutes; retry auth login when ready.")
        session = _verify_config(components, binding, candidate.path, deadline=Deadline(min(120, remaining)))
        try:
            promoted = components.store.promote(profile, candidate, session.account)
            return promoted, session.account, consent
        finally:
            _close(session.api)
    except Exception:
        components.store.cleanup_candidate(profile, candidate)
        raise


def profile_action(
    action: str,
    *,
    source: str,
    profile: str | None = None,
    account: str | None = None,
    client_json: str | Path | None = None,
    root: Path | None = None,
    legacy_root: Path | None = None,
    store: ProfileStore | None = None,
    bridge: GwsBridge | None = None,
    oauth_factory: Callable[[Deadline], OAuthClient] | None = None,
    api_factory: Callable[[str, Deadline], ApiClient] | None = None,
) -> dict:
    validate_source(source)
    if action not in {"list", "setup", "adopt", "status", "check", "login"}:
        raise GoogleError("INVALID_ACTION", "Use one of: list, setup, adopt, status, check, or login.")
    if action == "list":
        if profile is not None or account is not None or client_json is not None:
            raise GoogleError("INVALID_REQUEST", "Profile list accepts only --source google.")
    else:
        if profile is None:
            raise GoogleError("PROFILE_REQUIRED", "This Google operation requires an explicit --profile.")
        validate_profile(profile)
    if action in {"setup", "adopt"} and account is None:
        raise GoogleError("ACCOUNT_REQUIRED", "New Google profile setup and adoption require --account EMAIL.")
    if action not in {"setup", "adopt"} and account is not None:
        raise GoogleError("INVALID_REQUEST", "--account is accepted only by profile setup or adopt.")
    if action not in {"setup", "login"} and client_json is not None:
        raise GoogleError("INVALID_REQUEST", "--client-json is accepted only by setup or auth login.")

    components = _dependencies(
        root=root,
        legacy_root=legacy_root,
        store=store,
        bridge=bridge,
        oauth_factory=oauth_factory,
        api_factory=api_factory,
    )
    with components.store.locked():
        if action == "list":
            return {
                "source": source,
                "profile": None,
                "status": "complete",
                "profiles": [_status(components.store, item) for item in components.store.list_bindings()],
            }
        if action == "status":
            return _status(components.store, components.store.require(profile, established=False))

        components.bridge.reject_ambient()
        if action == "check":
            binding = components.store.require(profile)
            session = _verify_config(components, binding, components.store.selected_config(binding))
            try:
                return {
                    "source": source,
                    "profile": profile,
                    "status": "verified",
                    "saved_credentials": True,
                    "live_verified": True,
                    "account": session.account,
                }
            finally:
                _close(session.api)

        if action == "adopt":
            normalized = normalize_account(account)
            for other in components.store.list_bindings():
                if other.profile != profile and other.state == "established" and other.mode == "legacy":
                    raise GoogleError(
                        "LEGACY_ALREADY_ADOPTED",
                        "The legacy Google credential store is already assigned to another profile alias.",
                    )
            existing = components.store.read(profile)
            if existing is None:
                binding = components.store.reserve(profile, normalized)
            else:
                if not existing.matches(normalized):
                    raise GoogleError(
                        "PROFILE_ACCOUNT_MISMATCH",
                        "That profile is already reserved for a different Google account; choose another profile alias.",
                    )
                binding = existing
            if binding.state == "established" and binding.mode != "legacy":
                raise GoogleError("PROFILE_ALREADY_ESTABLISHED", "That profile already uses an isolated Google login.")
            session = _verify_config(components, binding, components.store.legacy_config())
            try:
                adopted = components.store.adopt_legacy(profile, normalized, session.account)
                return {
                    "source": source,
                    "profile": profile,
                    "status": "established",
                    "store": adopted.mode,
                    "account": session.account,
                    "live_verified": True,
                }
            finally:
                _close(session.api)

        if action == "setup":
            binding = components.store.reserve(profile, normalize_account(account))
            if binding.state == "established":
                try:
                    session = _verify_config(components, binding, components.store.selected_config(binding))
                except GoogleError as error:
                    if error.code not in {"LOGIN_REQUIRED", "SCOPE_REQUIRED"}:
                        raise
                else:
                    try:
                        return {
                            "source": source,
                            "profile": profile,
                            "status": "verified",
                            "store": binding.mode,
                            "account": session.account,
                            "live_verified": True,
                        }
                    finally:
                        _close(session.api)
            promoted, actual, _ = _login_candidate(components, binding, profile, client_json)
            return {
                "source": source,
                "profile": profile,
                "status": "established",
                "store": promoted.mode,
                "account": actual,
                "live_verified": True,
            }

        binding = components.store.require(profile, established=False)
        promoted, actual, _ = _login_candidate(components, binding, profile, client_json)
        return {
            "source": source,
            "profile": profile,
            "status": "established",
            "store": promoted.mode,
            "account": actual,
            "live_verified": True,
        }


def run_raw(
    source: str,
    profile: str,
    args: list[str],
    *,
    root: Path | None = None,
    legacy_root: Path | None = None,
    store: ProfileStore | None = None,
    bridge: GwsBridge | None = None,
    oauth_factory: Callable[[Deadline], OAuthClient] | None = None,
    api_factory: Callable[[str, Deadline], ApiClient] | None = None,
) -> int:
    return with_session(
        source,
        profile,
        lambda session: (bridge or GwsBridge()).run_raw(
            session._config_dir,
            args,
            session._token,
            timeout=min(120, session._deadline.remaining()),
        ),
        root=root,
        legacy_root=legacy_root,
        store=store,
        bridge=bridge,
        oauth_factory=oauth_factory,
        api_factory=api_factory,
    )


def run_public(args: list[str], *, bridge: GwsBridge | None = None) -> int:
    return (bridge or GwsBridge()).run_public(args)
