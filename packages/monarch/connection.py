"""The one saved connection: its Keychain record and its renewal without a browser."""
from contextlib import contextmanager
import json
import time

from filelock import FileLock, Timeout
import httpx
from mcp.shared.auth import OAuthToken

from packages.device_state import files
from .common import SCOPE, TOKEN_URL, USER_AGENT, MonarchError, not_connected, refused, sign_in_again

SERVICE, ACCOUNT = 'personal-assistant.monarch', 'connection'
FIELDS = {'client_id', 'resource', 'access_token', 'refresh_token', 'expires_at'}
RENEW_BEFORE_SECONDS = 300
LOCK_SECONDS = 90  # Longer than one renewal can take.


def record_from(body, *, client_id, resource, refresh_token=None):
    """Turn a token answer into the saved record, or refuse any scope but ours."""
    try:
        token = OAuthToken.model_validate_json(body)
    except ValueError:
        raise MonarchError('INVALID_RESPONSE', 'Monarch sent an unreadable sign-in answer. Nothing was saved; run bin/monarch login.') from None
    # RFC 6749: an answer without a scope grants exactly the requested one.
    if token.scope is not None and token.scope.split() != [SCOPE]:
        raise MonarchError('SCOPE_REFUSED', f'Monarch granted something other than {SCOPE} alone. The key was not saved or used.')
    return {'client_id': client_id, 'resource': resource, 'access_token': token.access_token,
            # A renewal answer without a new refresh token leaves the old one in force.
            'refresh_token': token.refresh_token or refresh_token,
            'expires_at': time.time() + (token.expires_in or 0)}


def renewal_client(**options):
    return httpx.Client(timeout=20, follow_redirects=False, trust_env=False, headers={'User-Agent': USER_AGENT}, **options)


def post_renewal(data):
    with renewal_client() as http:
        return http.post(TOKEN_URL, data=data)


class Connection:
    def __init__(self, keyring=None, root=None, post=post_renewal):
        if keyring is None:
            from keyring.backends.macOS import Keyring
            keyring = Keyring()
        self.keyring, self.post = keyring, post
        self.root = root or files.device_root() / 'monarch'

    def read(self):
        """The record as saved. Waits for a renewal: replacing a Keychain item briefly removes it."""
        with self.locked():
            return self._read()

    def _read(self):
        try:
            raw = self.keyring.get_password(SERVICE, ACCOUNT)
        except Exception:
            raise MonarchError('KEYCHAIN_ERROR', 'The Keychain could not be read. Unlock it and try again.') from None
        if raw is None:
            raise not_connected()
        try:
            record = json.loads(raw)
            if set(record) != FIELDS:
                raise ValueError
        except (ValueError, TypeError):
            raise MonarchError('CREDENTIAL_ERROR', 'The saved Monarch sign-in is unreadable. Run bin/monarch login.') from None
        return record

    def _write(self, record):
        try:
            self.keyring.set_password(SERVICE, ACCOUNT, json.dumps(record))
        except Exception:
            raise MonarchError('KEYCHAIN_ERROR', 'The Keychain could not save the new Monarch sign-in. Unlock it, then run bin/monarch login.') from None

    @contextmanager
    def locked(self):
        """One process at a time replaces the record; the lock file holds no data."""
        files.private_directory(self.root)
        try:
            with FileLock(self.root / 'connection.lock', timeout=LOCK_SECONDS, mode=0o600):
                yield
        except Timeout:
            raise MonarchError('BUSY', 'Another command is still renewing the Monarch connection. Try again shortly.') from None

    def save(self, record):
        with self.locked():
            self._write(record)

    def current(self, *, renew=False):
        """Return a usable record, renewing when due. Never opens a browser.

        Reading and renewing share one lock, so a command that waited sees the new key
        instead of spending the same refresh token again."""
        with self.locked():
            record = self._read()
            return self._renew(record) if renew or due(record) else record

    def _renew(self, record):
        if not record['refresh_token']:
            raise MonarchError('LOGIN_REQUIRED', 'Monarch gave no way to renew this sign-in. When it has ended, run bin/monarch login and sign in again.')
        data = {'grant_type': 'refresh_token', 'refresh_token': record['refresh_token'], 'client_id': record['client_id']}
        if record['resource']:
            data['resource'] = record['resource']
        try:
            response = self.post(data)
        except httpx.TransportError:
            raise MonarchError('CONNECTION_ERROR', 'Monarch could not be reached to renew the connection, or did not answer. Try again.') from None
        if response.status_code != 200:
            raise renewal_error(response)
        renewed = record_from(response.content, client_id=record['client_id'], resource=record['resource'],
                              refresh_token=record['refresh_token'])
        self._write(renewed)
        return renewed


def due(record):
    # A key that nothing can renew is used until it ends.
    margin = RENEW_BEFORE_SECONDS if record['refresh_token'] else 0
    return record['expires_at'] - time.time() <= margin


def renewal_error(response):
    try:
        reason = response.json().get('error')
    except (ValueError, AttributeError):
        reason = None
    if reason == 'invalid_grant':
        return sign_in_again()
    return token_error(response)


def token_error(response):
    if response.status_code == 429 or response.status_code >= 500:
        return MonarchError('UNAVAILABLE', f'Monarch could not issue a key now (HTTP {response.status_code}). Try again later.')
    return refused()
