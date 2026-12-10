"""Small, sanitized contracts for the on-demand Notion client."""
import json
import re
import time
from uuid import UUID

ENDPOINT = 'https://mcp.notion.com/mcp'
MAX_SECRET = 128 * 1024
MAX_ARGUMENTS = 1024 * 1024
MAX_RESULT = 8 * 1024 * 1024
# One human consent window per command, from its first consent prompt. The
# window is added once to the command's working time (see Deadline.login_window).
LOGIN_WINDOW = 600
COMMAND_SECONDS = 420
NO_LOGIN_SECONDS = 120
LOGIN_TIMEOUT_MESSAGE = ('Human login is still needed. This attempt timed out after 10 minutes. '
                         'Make sure the person is available to sign in before calling this tool again.')
# Monotonic clock; equals the asyncio event loop's clock in production.
clock = time.monotonic


class NotionError(Exception):
    def __init__(self, code, message):
        self.code, self.message = code, message
        super().__init__(message)


class Deadline:
    def __init__(self, seconds=120):
        self.ends = clock() + seconds
        self.timer = None
        self.login_started = None

    def bind(self, timer):
        """Let extensions move the running command's asyncio timeout."""
        self.timer = timer

    def extend(self, seconds):
        self.ends += seconds
        if self.timer is not None:
            self.timer.reschedule(self.ends)

    def login_window(self, now):
        """Start the command's one consent window at its first prompt and return its start.

        A later prompt in the same command shares the window and does not extend it."""
        if self.login_started is None:
            self.login_started = now
            self.extend(LOGIN_WINDOW)
        return self.login_started

    def remaining(self):
        value = self.ends - clock()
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


# Use with fullmatch: 1–32 characters in nonempty [a-z0-9_-] parts joined by single dots.
PROFILE_RE = re.compile(r'(?=[a-z0-9_.-]{1,32}\Z)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*')


def profile_name(value):
    if not isinstance(value, str) or not PROFILE_RE.fullmatch(value):
        raise NotionError('INVALID_PROFILE', 'Use 1–32 lowercase letters, digits, underscores, hyphens or single dots between parts for --profile.')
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
