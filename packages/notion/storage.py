"""Profile bindings and secure generations; no global MCP configuration."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import time

from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from packages.device_state import files
from .common import Deadline, MAX_SECRET, NotionError, email, login_required, parse_json, profile_name, uuid, workspace_alias


def reject_ambient():
    if any(name.startswith(('NOTION_', 'KEYRING_PROPERTY_')) or name in {'PYTHON_KEYRING_BACKEND', 'KEYRING_PATH', 'KEYCHAIN_PATH'} for name in os.environ):
        raise NotionError('AMBIENT_OVERRIDE', 'Remove Notion token/server/account or keyring environment overrides; use the explicit saved profile.')


def fingerprint(salt, *values):
    return hashlib.sha256(('\0'.join((salt, *values))).encode()).hexdigest()


def identity_matches(binding, identity):
    salt = binding['salt']
    return (secrets.compare_digest(binding['expected'], fingerprint(salt, email(identity['email']), uuid(identity['workspace_id'])))
            and secrets.compare_digest(binding['person'], fingerprint(salt, uuid(identity['user_id']))))


def valid_hex(value, length):
    return isinstance(value, str) and re.fullmatch('[0-9a-f]{' + str(length) + '}', value)


def validate_binding(value, profile):
    if (not isinstance(value, dict)
            or set(value) != {'version', 'source', 'profile', 'salt', 'expected', 'person', 'generation', 'pending'}
            or type(value['version']) is not int or value['version'] != 1
            or value['source'] != 'notion' or value['profile'] != profile):
        raise ValueError
    if not all(valid_hex(value[f], 32) for f in ('salt', 'generation')):
        raise ValueError
    if not all(valid_hex(value[f], 64) for f in ('expected', 'person')):
        raise ValueError
    if value['pending'] is not None and not valid_hex(value['pending'], 32):
        raise ValueError


class Profiles:
    def __init__(self, root=None):
        self.root = files.outside_checkout(Path(root) if root is not None else files.device_root() / 'notion')

    def path(self, profile):
        return self.root / 'profiles' / profile_name(profile) / 'profile.json'

    def check(self, path):
        files.outside_checkout(self.root)
        current = self.root
        for part in (None, *path.relative_to(self.root).parts):
            if part is not None:
                current /= part
            if os.path.lexists(current):
                info = files.owned(current, directory=True)
                if os.name != 'nt' and info.st_mode & 0o077:
                    raise files.StateError('Notion state directory must be owner-only; repair permissions and retry.')

    def read(self, profile):
        path = self.path(profile)
        self.check(path.parent)
        if not os.path.lexists(path):
            return None
        try:
            value = parse_json(files.read_private(path))
            if not isinstance(value, dict):
                raise ValueError
            if value.get('version') == 1:
                validate_binding(value, profile)
                return value
            if (set(value) != {'version', 'source', 'profile', 'account', 'workspaces'}
                    or type(value['version']) is not int or value['version'] != 2
                    or value['source'] != 'notion' or value['profile'] != profile):
                raise ValueError
            account = value['account']
            if (not isinstance(account, dict) or set(account) != {'salt', 'email'}
                    or not valid_hex(account['salt'], 32) or not valid_hex(account['email'], 64)):
                raise ValueError
            if not isinstance(value['workspaces'], dict) or not 1 <= len(value['workspaces']) <= 100:
                raise ValueError
            seen = set()
            for alias, entry in value['workspaces'].items():
                workspace_alias(alias)
                if (not isinstance(entry, dict) or set(entry) != {'id', 'name', 'binding'}
                        or uuid(entry['id']) != entry['id'] or entry['id'] in seen
                        or not isinstance(entry['name'], str) or len(entry['name']) > 1000):
                    raise ValueError
                seen.add(entry['id'])
                validate_binding(entry['binding'], profile)
        except (TypeError, ValueError, KeyError, NotionError, RecursionError):
            raise NotionError('STATE_ERROR', 'Notion profile metadata is malformed; preserve it and repair the profile.') from None
        return value

    def write(self, profile, value):
        path = self.path(profile)
        self.check(path.parent)
        files.write_json(path, value)

    @contextmanager
    def locked(self, profile, *, create=False):
        path = self.path(profile)
        if not create and self.read(profile) is None:
            raise login_required(profile)
        files.private_directory(path.parent, boundary=self.root)
        with files.locked(path.parent / '.lock'):
            yield

    def list(self):
        self.check(self.root / 'profiles')
        directory = self.root / 'profiles'
        if not directory.exists():
            return []
        return [name for entry in sorted(directory.iterdir())
                if re.fullmatch(r'[a-z0-9_-]{1,32}', name := entry.name) and self.read(name) is not None]

    def workspaces(self, profile):
        value = self.read(profile)
        if value is None:
            return []
        if value['version'] == 1:
            return [{'alias': 'default', 'id': None, 'name': None, 'legacy': True}]
        return [{'alias': alias, 'id': entry['id'], 'name': entry['name'], 'legacy': False}
                for alias, entry in sorted(value['workspaces'].items())]

    def select(self, profile, alias=None, *, login=False):
        entries = self.workspaces(profile)
        if alias is not None:
            workspace_alias(alias)
        elif len(entries) > 1:
            raise NotionError('WORKSPACE_REQUIRED', 'Select --workspace from: ' + ', '.join(e['alias'] for e in entries) + '.')
        else:
            alias = entries[0]['alias'] if entries else 'default'
        if not login and alias not in {entry['alias'] for entry in entries}:
            if not entries:
                raise login_required(profile, alias)
            raise NotionError('WORKSPACE_NOT_FOUND', f'No saved workspace {alias} for profile {profile}. Run workspace list, or auth login with --workspace {alias}, --email and --workspace-id to connect it.')
        return WorkspaceProfiles(self, profile, alias)


class WorkspaceProfiles:
    """Selected binding view; every mutation keeps the full profile envelope."""
    def __init__(self, profiles, profile, alias):
        self.profiles, self.profile, self.alias = profiles, profile, alias

    def read(self, profile):
        value = self.profiles.read(profile)
        if value is None:
            return None
        if value['version'] == 1:
            return value if self.alias == 'default' else None
        entry = value['workspaces'].get(self.alias)
        return entry['binding'] if entry else None

    def write(self, profile, binding):
        # Refresh journaling must be durable even before identity verification.
        value = self.profiles.read(profile)
        if value is not None and value['version'] == 1 and self.alias == 'default':
            self.profiles.write(profile, binding)
        elif value is not None and value['version'] == 2 and self.alias in value['workspaces']:
            value['workspaces'][self.alias]['binding'] = binding
            self.profiles.write(profile, value)
        else:
            raise NotionError('STATE_ERROR', 'The selected workspace disappeared; preserve profile state and retry.')

    def check_account(self, identity):
        value = self.profiles.read(self.profile)
        if value and value['version'] == 2:
            account = value['account']
            if not secrets.compare_digest(account['email'], fingerprint(account['salt'], email(identity['email']))):
                raise NotionError('ACCOUNT_MISMATCH', 'Notion returned a different account for this profile; no workspace was changed or content accessed.')

    def check_login(self, expected_email, expected_workspace):
        self.check_account({'email': expected_email})
        value = self.profiles.read(self.profile)
        if value and value['version'] == 2:
            entry = value['workspaces'].get(self.alias)
            if entry and entry['id'] != expected_workspace:
                raise NotionError('ACCOUNT_MISMATCH', 'This workspace alias is already bound to another workspace UUID. Use a new --workspace alias.')
            for alias, item in value['workspaces'].items():
                if alias != self.alias and item['id'] == expected_workspace:
                    raise NotionError('WORKSPACE_EXISTS', f'That workspace is already connected as {alias}. Use --workspace {alias}.')
            if entry is None and len(value['workspaces']) >= 100:
                raise NotionError('WORKSPACE_LIMIT', 'This profile has reached the 100 saved-workspace limit.')

    def promote(self, profile, binding, identity):
        self.check_account(identity)
        value = self.profiles.read(profile)
        if value is None or value['version'] == 1:
            if value is not None and (self.alias != 'default' or not identity_matches(value, identity)):
                raise NotionError('ACCOUNT_MISMATCH', 'Legacy profile identity must be verified before adding a workspace.')
            salt = secrets.token_hex(16)
            value = {'version': 2, 'source': 'notion', 'profile': profile,
                     'account': {'salt': salt, 'email': fingerprint(salt, email(identity['email']))},
                     'workspaces': {}}
        else:
            self.check_login(identity['email'], identity['workspace_id'])
            existing = self.read(profile)
            if existing and not identity_matches(existing, identity):
                raise NotionError('ACCOUNT_MISMATCH', 'The selected workspace person identity changed; no binding was replaced.')
        # The caller supplies its latest references, including any pending rotation
        # promoted in this same atomic publication. No old snapshot can win here.
        name = identity.get('workspace_name', '')
        if not isinstance(name, str) or len(name) > 1000:
            raise NotionError('IDENTITY_UNAVAILABLE', 'Notion returned an invalid workspace display name.')
        value['workspaces'][self.alias] = {'id': uuid(identity['workspace_id']), 'name': name, 'binding': binding}
        if value != self.profiles.read(profile):
            self.profiles.write(profile, value)


def material(value):
    """Validate the private secure-store record on both sides of IPC."""
    try:
        if not isinstance(value, dict) or set(value) != {'client', 'token', 'expires_at'}:
            raise ValueError
        client = OAuthClientInformationFull.model_validate(value['client'])
        token = OAuthToken.model_validate(value['token'])
        expires = value['expires_at']
        if expires is not None and (type(expires) not in (float, int) or not 0 < expires < 1e12):
            raise ValueError
        if not client.client_id or not token.access_token or str(token.token_type).lower() != 'bearer':
            raise ValueError
        # Reject arbitrary persisted callback destinations.
        from urllib.parse import urlsplit
        if not client.redirect_uris or len(client.redirect_uris) != 1:
            raise ValueError
        callback = urlsplit(str(client.redirect_uris[0]))
        if callback.scheme != 'http' or callback.hostname != '127.0.0.1' or not callback.port or callback.path != '/callback/notion' or callback.query or callback.fragment or callback.username:
            raise ValueError
        result = {'client': client.model_dump(mode='json', exclude_none=True),
                  'token': token.model_dump(mode='json', exclude_none=True), 'expires_at': expires}
        if len(json.dumps(result).encode()) > MAX_SECRET:
            raise ValueError
        return result
    except Exception:
        raise NotionError('CREDENTIAL_ERROR', 'Saved Notion credentials are invalid; reauthorize this profile.') from None


class Credentials:
    def __init__(self, runner=None):
        if runner is None:
            from ._keychain_process import run_helper
            runner = run_helper
        self.runner = runner

    def call(self, operation, profile, generation, deadline, value=None):
        reject_ambient()
        profile_name(profile)
        if not isinstance(generation, str) or not re.fullmatch('[0-9a-f]{32}', generation):
            raise NotionError('STATE_ERROR', 'Invalid Notion credential reference.')
        request = {'version': 1, 'operation': operation, 'profile': profile, 'generation': generation}
        if operation == 'write':
            request['material'] = material(value)
        response = self.runner(request, deadline)
        if not isinstance(response, dict) or response.get('version') != 1:
            raise NotionError('KEYCHAIN_ERROR', 'Secure storage failed; unlock the OS credential store and retry.')
        if operation == 'read' and response.get('status') == 'missing':
            raise login_required(profile)
        if operation == 'read' and response.get('status') == 'found':
            return material(response.get('material'))
        if operation == 'write' and response.get('status') == 'written':
            return
        raise NotionError('KEYCHAIN_ERROR', 'Secure storage failed; preserve profile state and unlock the OS credential store.')


class TokenStore:
    """SDK storage: login stages in memory; refresh journals durable candidates."""
    def __init__(self, profiles, credentials, profile, binding, deadline, *, login=False):
        self.profiles, self.credentials, self.profile = profiles, credentials, profile
        self.binding, self.deadline, self.login = binding, deadline, login
        self.value = None
        if not login:
            generation = binding['pending'] or binding['generation']
            self.value = credentials.call('read', profile, generation, deadline)

    @property
    def expires_at(self):
        return self.value.get('expires_at') if self.value else None

    async def get_tokens(self):
        return OAuthToken.model_validate(self.value['token']) if self.value and self.value.get('token') else None

    async def get_client_info(self):
        return OAuthClientInformationFull.model_validate(self.value['client']) if self.value and self.value.get('client') else None

    async def set_client_info(self, info):
        if not self.login:
            raise login_required(self.profile)
        self.value = {'client': info.model_dump(mode='json', exclude_none=True), 'token': None, 'expires_at': None}

    async def set_tokens(self, token):
        data = token.model_dump(mode='json', exclude_none=True)
        if self.value and self.value.get('token') and not data.get('refresh_token'):
            previous = self.value['token'].get('refresh_token')
            if previous:
                data['refresh_token'] = previous
                token.refresh_token = previous
        self.value = material({'client': self.value['client'], 'token': data,
                               'expires_at': time.time() + token.expires_in if token.expires_in is not None else None})
        if not self.login:
            generation = secrets.token_hex(16)
            self.credentials.call('write', self.profile, generation, self.deadline, self.value)
            self.binding = {**self.binding, 'pending': generation}
            self.profiles.write(self.profile, self.binding)

    def promote(self, identity):
        changed = False
        if self.login:
            generation = secrets.token_hex(16)
            self.credentials.call('write', self.profile, generation, self.deadline, self.value)
            salt = self.binding['salt'] if self.binding else secrets.token_hex(16)
            self.binding = {'version': 1, 'source': 'notion', 'profile': self.profile, 'salt': salt,
                            'expected': fingerprint(salt, email(identity['email']), uuid(identity['workspace_id'])),
                            'person': fingerprint(salt, uuid(identity['user_id'])), 'generation': generation, 'pending': None}
            changed = True
        elif self.binding['pending']:
            self.binding = {**self.binding, 'generation': self.binding['pending'], 'pending': None}
            changed = True
        if isinstance(self.profiles, WorkspaceProfiles):
            self.profiles.promote(self.profile, self.binding, identity)
        elif changed:
            self.profiles.write(self.profile, self.binding)
