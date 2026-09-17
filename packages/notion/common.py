"""Small, sanitized contracts for the on-demand Notion client."""
import json
import re
import time
from uuid import UUID

ENDPOINT = 'https://mcp.notion.com/mcp'
MAX_SECRET = 128 * 1024
MAX_ARGUMENTS = 1024 * 1024
MAX_RESULT = 8 * 1024 * 1024


class NotionError(Exception):
    def __init__(self, code, message):
        self.code, self.message = code, message
        super().__init__(message)


class Deadline:
    def __init__(self, seconds=120):
        self.ends = time.monotonic() + seconds

    def remaining(self):
        value = self.ends - time.monotonic()
        if value <= 0:
            raise NotionError('TIMEOUT', 'Notion request timed out; no automatic retry was made.')
        return value

    def check(self):
        self.remaining()


def parse_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('duplicate key')
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=pairs,
                      parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite')))


def profile_name(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-z0-9_-]{1,32}', value):
        raise NotionError('INVALID_PROFILE', 'Use 1–32 lowercase letters, digits, underscores or hyphens for --profile.')
    return value


def workspace_alias(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-z0-9_-]{1,32}', value):
        raise NotionError('INVALID_WORKSPACE', 'Use a saved workspace alias (1–32 lowercase letters, digits, underscores or hyphens) for --workspace.')
    return value


def email(value):
    if not isinstance(value, str) or len(value) > 320 or not re.fullmatch(r'[^\s@]+@[^\s@]+', value, re.ASCII) or not value.isascii():
        raise NotionError('INVALID_EMAIL', 'Supply the expected Notion account email with --email.')
    if any(ord(c) < 33 or ord(c) == 127 for c in value):
        raise NotionError('INVALID_EMAIL', 'Supply a valid Notion account email.')
    return value.casefold()


def uuid(value):
    try:
        return str(UUID(value))
    except (ValueError, TypeError, AttributeError):
        raise NotionError('INVALID_ID', 'Supply the exact Notion workspace or person UUID.') from None


def login_required(profile, workspace=None):
    selected = f' --workspace {workspace}' if workspace else ''
    target = f', workspace {workspace}' if workspace else ''
    return NotionError('LOGIN_REQUIRED', f'Notion sign-in is required for profile {profile}{target}. Run ./bin/notion auth login --source notion --profile {profile}{selected} --email EXPECTED_EMAIL --workspace-id WORKSPACE_UUID, complete consent, then repeat this request. For an established connection, repeating the original tool command without --no-login opens consent automatically.')
