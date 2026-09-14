"""Input, date, cursor, and output boundaries shared by the typed commands."""
import base64
from datetime import date, datetime, time, timedelta, timezone
import hashlib
import json
import re
import unicodedata
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .errors import GoogleError


def invalid(message):
    raise GoogleError('INVALID_INPUT', message)


def clean(value, limit=10000):
    if value is None:
        return ''
    if not isinstance(value, str):
        raise GoogleError('INVALID_RESPONSE', 'Google returned an unexpected text field.')
    return ''.join(c for c in value if c in '\n\t' or not unicodedata.category(c).startswith('C'))[:limit]


def text_input(value, name, *, limit=2048, empty=False):
    if not isinstance(value, str) or (not empty and not value) or len(value) > limit or any(
            unicodedata.category(c).startswith('C') for c in value):
        invalid(f'{name} must be plain text, at most {limit} characters.')
    return value


def email_address(value):
    text_input(value, 'Email address', limit=254)
    if not re.fullmatch(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?", value):
        invalid('Use a complete email address, without a display name or search operators.')
    return value.lower()


def zone(name):
    if not name:
        return None
    text_input(name, 'Timezone', limit=100)
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        invalid('Use an IANA timezone such as America/Los_Angeles or UTC.')


def day(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        invalid('All-day dates must be YYYY-MM-DD.')
    try:
        return date.fromisoformat(value)
    except ValueError:
        invalid('The date does not exist.')


def instant(value, tz=None):
    if not isinstance(value, str) or not re.fullmatch(
            r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})', value) or value.endswith('-00:00'):
        invalid('Timed values need RFC3339 seconds and an explicit offset, for example 2026-09-14T09:00:00-07:00.')
    if not value.endswith('Z') and (int(value[-5:-3]) > 23 or int(value[-2:]) > 59):
        invalid('The UTC offset must use hours 00–23 and minutes 00–59.')
    try:
        result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        invalid('The date, time, or UTC offset is invalid.')
    selected = zone(tz)
    if selected and result.astimezone(selected).utcoffset() != result.utcoffset():
        invalid('The timestamp offset does not match the selected timezone at that instant.')
    return result


def boundary(value, tz=None):
    if value is None:
        return None
    if len(value) != 10:
        return instant(value, tz)
    selected = zone(tz)
    if selected is None:
        invalid('Date-only search bounds require --timezone, for example America/Los_Angeles.')
    d = day(value)
    # A few zones historically skipped midnight (or an entire date). Select the
    # first real instant on that local date, not an invented offset.
    naive = datetime.combine(d, time())
    for minute in range(24 * 60):
        current = naive + timedelta(minutes=minute)
        matches = []
        for fold in (0, 1):
            candidate = current.replace(tzinfo=selected, fold=fold)
            if candidate.astimezone(timezone.utc).astimezone(selected).replace(tzinfo=None) == current:
                matches.append(candidate)
        if matches:
            return min(matches, key=lambda x: x.timestamp())
    invalid('This local date does not exist in the selected timezone; use explicit offset timestamps.')


def interval(after, before, tz=None, *, required=False, calendar=False):
    zone(tz)
    if required and (after is None or before is None):
        invalid('Specify both --after and --before for the Calendar interval.')
    start, end = boundary(after, tz), boundary(before, tz)
    if start and end and start >= end:
        invalid('--after must be earlier than --before; the end boundary is exclusive.')
    if calendar and any(x and x.microsecond for x in (start, end)):
        invalid('Calendar search bounds must use whole seconds; Google ignores milliseconds.')
    return start, end


def utc(value):
    return value.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z') if value else None


def context_hash(context):
    return hashlib.sha256(json.dumps(context, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def cursor(token, context):
    if token is None:
        return None
    try:
        if not isinstance(token, str) or len(token) > 18000 or not re.fullmatch(r'[A-Za-z0-9_-]+', token):
            raise ValueError()
        data = json.loads(base64.urlsafe_b64decode(token + '=' * (-len(token) % 4)))
        if data.get('version') != 1 or data.get('context') != context_hash(context):
            raise ValueError()
        value = data['page']
        if not isinstance(value, str) or not value or len(value) > 12000 or any(ord(c) < 32 for c in value):
            raise ValueError()
        return value
    except (ValueError, TypeError, KeyError, AttributeError):
        invalid('This continuation token does not match the operation, profile/account, or filters. Repeat the original request without it.')


def next_cursor(value, context):
    if value is None:
        return None
    if not isinstance(value, str) or not value or len(value) > 12000 or any(ord(c) < 32 for c in value):
        raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid continuation token.')
    raw = json.dumps({'version': 1, 'context': context_hash(context), 'page': value}, separators=(',', ':')).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip('=')


def limit_value(value):
    if type(value) is not int or not 1 <= value <= 100:
        invalid('--limit must be between 1 and 100.')
    return value


def page_items(response, key, maximum):
    if not isinstance(response, dict):
        raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid list response.')
    items = response.get(key, [])
    if not isinstance(items, list) or len(items) > maximum or any(not isinstance(x, dict) for x in items):
        raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid or oversized list page.')
    return items
