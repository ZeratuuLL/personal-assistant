"""Account-bound Google sessions and atomic secure credential promotion."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, TypeVar

from packages.device_state import files
from .credentials import CredentialStore, reject_ambient
from .errors import GoogleError
from .oauth import AccessGrant, OAuthClient
from .profiles import Binding, Candidate, CLIENT_FILE, MAX_CLIENT_BYTES, PROFILE_RE, ProfileStore, normalize_account, validate_profile, validate_source
from .transport import ApiClient, Deadline, _parse_json, validate_grants

T = TypeVar("T")


@dataclass
class Session:
    source: str
    profile: str
    account: str
    api: ApiClient = field(repr=False)

    @property
    def gmail(self):
        return self.api.gmail

    @property
    def calendar(self):
        return self.api.calendar

    @property
    def executor(self):
        return self.api


@dataclass(frozen=True)
class SessionDependencies:
    store: ProfileStore
    credentials: CredentialStore
    oauth_factory: Callable[[Deadline], OAuthClient]
    api_factory: Callable[[str, Deadline], ApiClient]


def _dependencies(*, root=None, legacy_root=None, store=None, credentials=None, oauth_factory=None, api_factory=None):
    return SessionDependencies(
        store=store if store is not None else ProfileStore(root, legacy_root=legacy_root),
        credentials=credentials if credentials is not None else CredentialStore(),
        oauth_factory=oauth_factory or (lambda deadline: OAuthClient(deadline=deadline)),
        api_factory=api_factory or (lambda token, deadline: ApiClient(token, deadline=deadline)),
    )


def _close(value):
    close = getattr(value, "close", None)
    if callable(close):
        close()


def _identity(components: SessionDependencies, binding: Binding, grant: AccessGrant, deadline: Deadline) -> Session:
    validate_grants(set(grant.scopes))
    api = components.api_factory(grant.access_token, deadline)
    try:
        payload = api.read(api.gmail.users().getProfile(userId="me"))
        try:
            account = normalize_account(payload.get("emailAddress") if isinstance(payload, dict) else None)
        except GoogleError:
            raise GoogleError("INVALID_RESPONSE", "Gmail returned no usable primary account identity; retry after checking Gmail access.") from None
        if not binding.matches(account):
            raise GoogleError("ACCOUNT_MISMATCH", "The selected credential belongs to a different Google account; no operation was performed.")
        return Session(binding.source, binding.profile, account, api)
    except Exception:
        _close(api)
        raise


@dataclass
class _CandidateCleanup:
    """Single in-memory owner makes retained-candidate cleanup idempotent."""
    attempted: bool = False
    finished: bool = False


def _cleanup(components, profile, candidate, deadline, *, secret_attempted=False, ownership=None):
    ownership = ownership if ownership is not None else _CandidateCleanup()
    if ownership.attempted:
        return ownership.finished
    ownership.attempted = True
    try:
        # No new helper or metadata removal after expiry. If selection is
        # unreadable, it might already identify this candidate: preserve it.
        deadline.check()
        selected = components.store.read(profile)
        if selected is not None and selected.generation == candidate.identifier:
            return False
        if secret_attempted:
            confirmed = components.credentials.delete_candidate(profile, candidate.identifier, deadline=deadline)
            # Defensive for injected stores too: only explicit confirmation
            # permits deleting the metadata for a possibly committed secret.
            if confirmed is not True:
                return False
        deadline.check()
        components.store.cleanup_candidate(profile, candidate)
        ownership.finished = True
        return True
    except (Exception, KeyboardInterrupt):
        # Preserve the operation's original error and leave identifiable
        # candidate metadata whenever cleanup cannot be positively confirmed.
        return False


def _promote(components, binding, candidate, grant, account, deadline):
    secret_attempted = False
    ownership = _CandidateCleanup()
    try:
        deadline.check()
        secret_attempted = True
        components.credentials.write(binding.profile, candidate.identifier, grant.material, deadline=deadline)
        deadline.check()
        promoted = components.store.promote(binding.profile, candidate, account)
        deadline.check()
        return promoted
    except (Exception, KeyboardInterrupt) as error:
        # Cancellation must return after the owned native call is stopped;
        # it must not launch another credential prompt for cleanup.
        cancelled = isinstance(error, KeyboardInterrupt) or (
            isinstance(error, GoogleError) and error.code == "KEYCHAIN_CANCELLED"
        )
        if not cancelled:
            _cleanup(components, binding.profile, candidate, deadline,
                     secret_attempted=secret_attempted, ownership=ownership)
        raise


def _verify(components: SessionDependencies, binding: Binding) -> Session:
    deadline = Deadline()
    components.store.selected_config(binding)  # Validate the complete selected private path.
    # Exactly one read of the selected generation under the device-wide lock.
    deadline.check()
    snapshot = components.credentials.read(binding.profile, binding.generation, deadline=deadline)
    deadline.check()
    oauth = components.oauth_factory(deadline)
    try:
        grant = oauth.refresh(snapshot.values)
    finally:
        _close(oauth)
    session = _identity(components, binding, grant, deadline)
    try:
        if (grant.material["refresh_token"] != snapshot.values["refresh_token"]
                or grant.material.get("rapt_token") != snapshot.values.get("rapt_token")):
            candidate = _candidate_with_client(components.store, binding, binding.profile, None)
            _promote(components, binding, candidate, grant, session.account, deadline)
        return session
    except Exception:
        _close(session.api)
        raise


#: Saved-login conditions that the profile's own identity-bound login can repair.
RECOVERABLE = frozenset({"LOGIN_REQUIRED", "REAUTHORIZATION_REQUIRED", "SCOPE_REQUIRED"})


def is_account_selector(value) -> bool:
    """An email address given in place of a profile alias."""
    return isinstance(value, str) and "@" in value and not PROFILE_RE.fullmatch(value)


def _select(store: ProfileStore, selector: str) -> Binding:
    """The saved binding a profile alias or account address names, established or not.

    An address is matched against each saved binding's salted account digest. One that
    matches no saved profile is the ordinary missing-profile error: nothing is enrolled,
    and no other profile is used in its place.
    """
    if not is_account_selector(selector):
        return store.require(validate_profile(selector), established=False)
    try:
        account = normalize_account(selector)
    except GoogleError:
        raise GoogleError("PROFILE_NOT_FOUND", "The selected Google profile is not set up.") from None
    matches = [binding for binding in store.list_bindings() if binding.matches(account)]
    if not matches:
        raise GoogleError("PROFILE_NOT_FOUND", "The selected Google profile is not set up.")
    if len(matches) > 1:
        raise GoogleError("PROFILE_REQUIRED", "More than one saved Google profile uses this account; select one by its profile name.")
    return matches[0]


def _validate_selector(selector) -> None:
    if not is_account_selector(selector):
        validate_profile(selector)


def with_session(source: str, profile: str, callback: Callable[[Session], T], *, recover: bool = False, root=None,
                 legacy_root=None, store=None, credentials=None, oauth_factory=None, api_factory=None) -> T:
    """Run ``callback`` with a verified session for a saved profile (alias or account address).

    With ``recover``, a saved login that needs renewal is renewed once, before the callback
    runs, through the profile's identity-bound login and its consent window. Any other
    failure, a login that does not complete (including ``LOGIN_TIMEOUT``) or a missing
    profile ends the call without starting the task; the task never runs twice.
    """
    validate_source(source)
    _validate_selector(profile)
    if not callable(callback):
        raise GoogleError("INVALID_REQUEST", "A Google session callback is required.")
    reject_ambient()
    components = _dependencies(root=root, legacy_root=legacy_root, store=store, credentials=credentials,
                               oauth_factory=oauth_factory, api_factory=api_factory)
    with components.store.locked():
        binding = _select(components.store, profile)
        try:
            session = _verify(components, components.store.require(binding.profile))
        except GoogleError as error:
            if not recover or error.code not in RECOVERABLE:
                raise
            _login(components, components.store.require(binding.profile, established=False), None)
            session = _verify(components, components.store.require(binding.profile))
        try:
            return callback(session)
        finally:
            _close(session.api)


def _status(binding: Binding) -> dict:
    return {
        "source": binding.source, "profile": binding.profile,
        "status": "pending" if binding.state == "pending" else ("reauthorization_required" if binding.version == 1 else "saved_reference"),
        "saved_reference": binding.state == "established",
        "live_status": "not_checked", "live_verified": None,
        "store": binding.mode, "version": binding.version,
    }


def _candidate_with_client(store: ProfileStore, binding: Binding, profile: str, client_json) -> Candidate:
    candidate = store.create_candidate(profile)
    try:
        source = Path(client_json) if client_json is not None else store.reusable_client(binding)
        if source is None:
            raise GoogleError("GOOGLE_CLIENT_REQUIRED", "Provide a Google OAuth Desktop client JSON file with --client-json and retry.")
        store.install_client(candidate, source)
        return candidate
    except Exception:
        store.cleanup_candidate(profile, candidate)
        raise


def _login(components, binding, client_json):
    candidate = _candidate_with_client(components.store, binding, binding.profile, client_json)
    oauth = None
    promotion_owned = False
    deadline = Deadline()
    try:
        oauth = components.oauth_factory(deadline)
        try:
            config = _parse_json(files.read_private(candidate.path / CLIENT_FILE, limit=MAX_CLIENT_BYTES))
        except (files.StateError, OSError, ValueError, UnicodeError, RecursionError):
            raise GoogleError("GOOGLE_CLIENT_REQUIRED", "The selected Desktop client configuration is unavailable; provide --client-json and retry.") from None
        grant = oauth.login(config)
        # OAuthClient starts this independent budget after a matching callback.
        deadline = oauth.deadline
        session = _identity(components, binding, grant, deadline)
        try:
            promotion_owned = True  # Promotion alone owns all post-write cleanup.
            promoted = _promote(components, binding, candidate, grant, session.account, deadline)
            return promoted, session.account
        finally:
            _close(session.api)
    except (Exception, KeyboardInterrupt):
        if not promotion_owned:
            _cleanup(components, binding.profile, candidate, deadline)
        raise
    finally:
        _close(oauth)


def profile_action(action: str, *, source: str, profile: str | None = None, account: str | None = None,
                   client_json: str | Path | None = None, root=None, legacy_root=None, store=None,
                   credentials=None, oauth_factory=None, api_factory=None) -> dict:
    validate_source(source)
    if action == "adopt":
        # Retired before opening storage or reserving/changing any alias.
        raise GoogleError("REAUTHORIZATION_REQUIRED", "Legacy credential adoption is retired. Run auth login --source google --profile NAME for an existing profile, or profile setup --source google --profile NAME --account EMAIL for a new one. Existing gws files are preserved.")
    if action not in {"list", "setup", "status", "check", "login"}:
        raise GoogleError("INVALID_ACTION", "Use one of: list, setup, status, check, or login.")
    if action == "list":
        if profile is not None or account is not None or client_json is not None:
            raise GoogleError("INVALID_REQUEST", "Profile list accepts only --source google.")
    else:
        if profile is None:
            raise GoogleError("PROFILE_REQUIRED", "This Google operation requires an explicit --profile.")
        if action in {"status", "check"}:
            _validate_selector(profile)  # read-only actions also accept the account address
        else:
            validate_profile(profile)
    if action == "setup" and account is None:
        raise GoogleError("ACCOUNT_REQUIRED", "New Google profile setup requires --account EMAIL.")
    if action != "setup" and account is not None:
        raise GoogleError("INVALID_REQUEST", "--account is accepted only by profile setup.")
    if action not in {"setup", "login"} and client_json is not None:
        raise GoogleError("INVALID_REQUEST", "--client-json is accepted only by setup or auth login.")
    if action not in {"list", "status"}:
        reject_ambient()
    components = _dependencies(root=root, legacy_root=legacy_root, store=store, credentials=credentials,
                               oauth_factory=oauth_factory, api_factory=api_factory)
    with components.store.locked():
        if action == "list":
            return {"source": source, "profile": None, "status": "complete",
                    "profiles": [_status(item) for item in components.store.list_bindings()]}
        if action == "status":
            return _status(_select(components.store, profile))
        if action == "check":
            # Connection check only: it never starts a login, whatever it finds.
            profile = _select(components.store, profile).profile
            session = _verify(components, components.store.require(profile))
            try:
                return {"source": source, "profile": profile, "status": "verified", "saved_reference": True,
                        "live_status": "verified", "live_verified": True, "account": session.account}
            finally:
                _close(session.api)
        if action == "setup":
            binding = components.store.reserve(profile, normalize_account(account))
            if binding.state == "established":
                # Setup does not implicitly migrate established legacy credentials.
                if binding.version == 1:
                    components.store.require(profile)
                try:
                    session = _verify(components, binding)
                except GoogleError as error:
                    if error.code not in {"LOGIN_REQUIRED", "SCOPE_REQUIRED"}:
                        raise
                else:
                    try:
                        return {"source": source, "profile": profile, "status": "verified", "store": binding.mode,
                                "account": session.account, "live_status": "verified", "live_verified": True}
                    finally:
                        _close(session.api)
        else:
            binding = components.store.require(profile, established=False)
        promoted, actual = _login(components, binding, client_json)
        return {"source": source, "profile": profile, "status": "established", "store": promoted.mode,
                "account": actual, "saved_reference": True, "live_status": "verified", "live_verified": True}
