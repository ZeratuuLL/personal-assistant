"""Bounded typed label, availability, and ordinary event creation operations."""
from copy import deepcopy
from datetime import datetime
import json
import re
from urllib.parse import urlsplit
from uuid import uuid4

from . import calendar_events as calendar
from .common import clean, day, email_address, instant, interval, invalid, page_items, text_input, utc, zone
from .errors import GoogleError


NOTIFICATION_MODES = {'all', 'externalOnly', 'none'}


def labels(session, *, raw=False):
    response = session.api.read(session.api.gmail.users().labels().list(userId='me'))
    values = page_items(response, 'labels', 10000)
    normalized = []
    for value in values:
        if not value.get('id') or not value.get('name'):
            raise GoogleError('INVALID_RESPONSE', 'Google returned an incomplete Gmail label.')
        normalized.append({'labelId': clean(value['id'], 256), 'name': clean(value['name'], 1000),
                           'type': clean(value.get('type', 'unknown'), 100)})
    return response if raw else {'operation': 'gmail.labels', 'labels': normalized,
                                'coverage': {'returned': len(normalized), 'complete': True}}


def validate_freebusy(options):
    calendars = options.get('calendar')
    if not isinstance(calendars, list) or not 1 <= len(calendars) <= 50:
        invalid('Specify --calendar one to 50 times for the calendars whose availability is needed.')
    ids = list(dict.fromkeys(text_input(value, '--calendar', limit=1024) for value in calendars))
    start, end = interval(options.get('after'), options.get('before'), options.get('timezone'), required=True, calendar=True)
    expansion = options.get('calendar_expansion_max', 50)
    if type(expansion) is not int or not 1 <= expansion <= 50:
        invalid('Calendar expansion must be between 1 and 50.')
    body = {'timeMin': utc(start), 'timeMax': utc(end), 'items': [{'id': value} for value in ids],
            'calendarExpansionMax': expansion, 'groupExpansionMax': 1}
    if options.get('timezone'):
        body['timeZone'] = options['timezone']
    if len(json.dumps(body).encode('utf-8')) > 256 * 1024:
        invalid('The free/busy body exceeds the 256 KiB request limit.')
    return body


def _provider_errors(value):
    if not isinstance(value, list) or len(value) > 100 or any(not isinstance(x, dict) for x in value):
        raise GoogleError('INVALID_RESPONSE', 'Google returned invalid free/busy errors.')
    return [{'domain': clean(x.get('domain', ''), 100), 'reason': clean(x.get('reason', 'unknown'), 200)} for x in value]


def freebusy(session, options, *, raw=False):
    body = validate_freebusy(options)
    response = session.api.read(session.api.calendar.freebusy().query(body=body))
    try:
        if instant(response.get('timeMin')) > instant(body['timeMin']) or instant(response.get('timeMax')) < instant(body['timeMax']):
            raise ValueError()
    except (GoogleError, TypeError, ValueError, AttributeError):
        raise GoogleError('INVALID_RESPONSE', 'Google did not confirm free/busy coverage for the complete requested interval.') from None
    calendars, groups = response.get('calendars'), response.get('groups', {})
    if not isinstance(calendars, dict) or len(calendars) > 50 or not isinstance(groups, dict) or len(groups) > 50:
        raise GoogleError('INVALID_RESPONSE', 'Google returned incomplete free/busy coverage.')
    values = []
    # Each requested identity is accounted for. Missing or failed calendars are
    # unknown, even when another requested calendar has no busy intervals.
    for item in body['items']:
        identifier = item['id']
        value = calendars.get(identifier)
        errors = []
        if identifier in groups:
            group = groups[identifier]
            if not isinstance(group, dict):
                raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid free/busy group.')
            errors.extend(_provider_errors(group.get('errors', [])))
            errors.append({'reason': 'group_not_supported', 'domain': 'local'})
        if value is None:
            errors.append({'reason': 'calendar_not_returned', 'domain': 'local'})
            value = {}
        if not isinstance(value, dict):
            raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid free/busy calendar.')
        errors.extend(_provider_errors(value.get('errors', [])))
        if 'busy' not in value and not errors:
            errors.append({'reason': 'busy_intervals_not_returned', 'domain': 'local'})
        busy = value.get('busy', [])
        if not isinstance(busy, list) or len(busy) > 10000:
            raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid free/busy interval list.')
        periods = []
        for period in busy:
            try:
                if not isinstance(period, dict) or instant(period.get('start')) >= instant(period.get('end')):
                    raise ValueError()
            except (GoogleError, TypeError, ValueError):
                raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid busy interval.') from None
            periods.append({'start': clean(period['start'], 100), 'end': clean(period['end'], 100)})
        values.append({'calendarId': clean(identifier, 1024), 'availability': 'unknown' if errors else 'checked',
                       'busy': periods, 'errors': errors})
    if raw:
        return response
    checked = sum(not value['errors'] for value in values)
    return {'operation': 'calendar.freebusy', 'after': body['timeMin'], 'before': body['timeMax'],
            'timezone': body.get('timeZone', 'UTC'), 'calendars': values,
            'coverage': {'returned': len(values), 'requested': len(values), 'checked': checked,
                         'complete': checked == len(values),
                         'context': 'Availability is unknown for any calendar with errors; busy intervals do not include event details.'}}


def event_id(value=None):
    value = uuid4().hex if value is None else value
    if not isinstance(value, str) or not re.fullmatch(r'[0-9a-v]{5,1024}', value):
        invalid('--event-id must contain 5–1024 lowercase base32hex characters (a–v and 0–9).')
    return value


def _description(value):
    if not isinstance(value, str) or len(value) > 20000 or clean(value, 20000) != value:
        invalid('Description contains unsupported control characters or exceeds 20000 characters.')
    return value


def _times(start, end):
    for value in (start, end):
        if not isinstance(value, dict) or set(value) - {'date', 'dateTime', 'timeZone'}:
            invalid('Event times accept only date or dateTime and optional timeZone.')
        if len(set(value) & {'date', 'dateTime'}) != 1:
            invalid('Each event endpoint must contain exactly one of date or dateTime.')
        for field, item in value.items():
            text_input(item, 'Event ' + field, limit=150)
    if start.get('date') and end.get('date'):
        if start.get('timeZone') or end.get('timeZone'):
            invalid('All-day events use dates without timeZone.')
        if day(start['date']) >= day(end['date']):
            invalid('The all-day end date must be after the start and is exclusive.')
    elif start.get('dateTime') and end.get('dateTime'):
        if instant(start['dateTime'], start.get('timeZone')) >= instant(end['dateTime'], end.get('timeZone')):
            invalid('The event end must be after its start.')
    else:
        invalid('Use matching date or dateTime endpoints for the event.')


def _recurrence(lines, body):
    if not isinstance(lines, list) or not 1 <= len(lines) <= 100:
        invalid('Recurrence must be a list of one to 100 RRULE/RDATE/EXDATE lines.')
    if sum(isinstance(line, str) and line.startswith('RRULE:') for line in lines) > 1:
        invalid('Use at most one RRULE per event.')
    for line in lines:
        text_input(line, 'Recurrence line', limit=2000)
        if not re.fullmatch(r'(?:RRULE:[A-Z0-9=;,+-]+|(?:RDATE|EXDATE)(?:;TZID=[A-Za-z0-9_+./-]+|;VALUE=DATE)?:[0-9TZ,]+)', line):
            invalid('Use bounded RRULE, RDATE, or EXDATE recurrence lines; DTSTART/DTEND are separate event fields.')
        if line.startswith('RRULE:'):
            parts = line[6:].split(';')
            fields = {}
            for part in parts:
                key, separator, value = part.partition('=')
                if not separator or not value or key in fields:
                    invalid('Recurrence rules require unique key=value fields.')
                fields[key] = value
            if fields.get('FREQ') not in {'SECONDLY', 'MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'} or set(fields) - {'FREQ', 'UNTIL', 'COUNT', 'INTERVAL', 'BYSECOND', 'BYMINUTE', 'BYHOUR', 'BYDAY', 'BYMONTHDAY', 'BYYEARDAY', 'BYWEEKNO', 'BYMONTH', 'BYSETPOS', 'WKST'}:
                invalid('Recurrence uses an unsupported or invalid RRULE field.')
            if 'UNTIL' in fields and 'COUNT' in fields:
                invalid('Recurrence cannot combine COUNT and UNTIL.')
            for key in ('COUNT', 'INTERVAL'):
                if key in fields and (not fields[key].isdigit() or not 1 <= int(fields[key]) <= 1000000):
                    invalid('Recurrence COUNT and INTERVAL must be positive bounded integers.')
            for key, bounds in {'BYSECOND': (0, 60), 'BYMINUTE': (0, 59), 'BYHOUR': (0, 23), 'BYMONTHDAY': (-31, 31), 'BYYEARDAY': (-366, 366), 'BYWEEKNO': (-53, 53), 'BYMONTH': (1, 12), 'BYSETPOS': (-366, 366)}.items():
                if key in fields:
                    for part in fields[key].split(','):
                        if not re.fullmatch(r'[+-]?\d{1,3}', part) or not bounds[0] <= int(part) <= bounds[1] or (bounds[0] < 0 and int(part) == 0):
                            invalid('Recurrence contains an out-of-range numeric field.')
            if 'BYDAY' in fields and any(not re.fullmatch(r'(?:[+-]?[1-9][0-9]?)?(?:MO|TU|WE|TH|FR|SA|SU)', item) or (len(item) > 2 and not 1 <= abs(int(item[:-2])) <= 53) for item in fields['BYDAY'].split(',')):
                invalid('Recurrence BYDAY contains an invalid weekday or ordinal.')
            if fields.get('WKST', 'MO') not in {'MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'}:
                invalid('Recurrence WKST must be a weekday.')
            if 'UNTIL' in fields:
                _recurrence_date(fields['UNTIL'], all_day=bool(body['start'].get('date')), utc_required=bool(body['start'].get('dateTime')))
        else:
            prefix, values = line.split(':', 1)
            selected_zone = prefix.split(';TZID=', 1)[1] if ';TZID=' in prefix else None
            if selected_zone:
                zone(selected_zone)
            all_day = ';VALUE=DATE' in prefix
            if all_day != bool(body['start'].get('date')):
                invalid('Recurrence dates must match the event date/dateTime type.')
            for value in values.split(','):
                _recurrence_date(value, all_day=all_day, utc_required=not selected_zone and not all_day)
    if body['start'].get('dateTime') and not all(x.get('timeZone') for x in (body['start'], body['end'])):
        invalid('Recurring timed events require an IANA timeZone on both endpoints.')


def _recurrence_date(value, *, all_day, utc_required):
    pattern = r'\d{8}' if all_day else (r'\d{8}T\d{6}Z' if utc_required else r'\d{8}T\d{6}')
    if not re.fullmatch(pattern, value):
        invalid('Recurrence dates require YYYYMMDD or a complete YYYYMMDDTHHMMSS time with the appropriate timezone.')
    try:
        datetime.strptime(value, '%Y%m%d' if all_day else '%Y%m%dT%H%M%S' + ('Z' if utc_required else ''))
    except ValueError:
        invalid('Recurrence contains a date or time that does not exist.')


def validate_create_body(calendar_id, body, send_updates):
    calendar.event_path(calendar_id)
    if not isinstance(send_updates, str) or send_updates not in NOTIFICATION_MODES:
        invalid('Choose --send-updates all, externalOnly, or none explicitly.')
    if not isinstance(body, dict) or set(body) - {'id', 'summary', 'description', 'location', 'start', 'end', 'attendees', 'recurrence', 'conferenceData', 'eventType', 'visibility', 'transparency'}:
        invalid('Creation accepts only normal-event title/details, times, attendees, recurrence, visibility, transparency, and Meet creation fields.')
    body = deepcopy(body)
    body['id'] = event_id(body.get('id'))
    text_input(body.get('summary'), 'Event title', limit=1000)
    if 'description' in body:
        _description(body['description'])
    if 'location' in body:
        text_input(body['location'], 'Location', limit=4000, empty=True)
    if body.get('eventType', 'default') != 'default':
        invalid('Creation supports only standard events (eventType default).')
    if not isinstance(body.get('visibility', 'default'), str) or body.get('visibility', 'default') not in {'default', 'public', 'private', 'confidential'}:
        invalid('Invalid event visibility.')
    if not isinstance(body.get('transparency', 'opaque'), str) or body.get('transparency', 'opaque') not in {'opaque', 'transparent'}:
        invalid('Invalid event transparency.')
    _times(body.get('start'), body.get('end'))
    attendees = body.get('attendees', [])
    if not isinstance(attendees, list) or len(attendees) > 100:
        invalid('Creation accepts at most 100 attendees.')
    seen = set()
    for attendee in attendees:
        if not isinstance(attendee, dict) or set(attendee) - {'email', 'displayName', 'optional'}:
            invalid('New attendees accept email, displayName, and optional only.')
        attendee['email'] = email_address(attendee.get('email'))
        if attendee['email'] in seen:
            invalid('List each attendee email only once.')
        seen.add(attendee['email'])
        if 'displayName' in attendee:
            text_input(attendee['displayName'], 'Attendee display name', limit=1000)
        if 'optional' in attendee and type(attendee['optional']) is not bool:
            invalid('Attendee optional must be true or false.')
    if 'recurrence' in body:
        _recurrence(body['recurrence'], body)
    if 'conferenceData' in body:
        conference = body['conferenceData']
        if not isinstance(conference, dict) or set(conference) != {'createRequest'}:
            invalid('conferenceData accepts only a Google Meet createRequest.')
        request = conference['createRequest']
        if not isinstance(request, dict) or set(request) - {'requestId', 'conferenceSolutionKey'}:
            invalid('Meet createRequest accepts requestId and conferenceSolutionKey only.')
        if request.get('conferenceSolutionKey', {'type': 'hangoutsMeet'}) != {'type': 'hangoutsMeet'}:
            invalid('Only a hangoutsMeet conferenceSolutionKey is supported.')
        request['conferenceSolutionKey'] = {'type': 'hangoutsMeet'}
        request['requestId'] = text_input(request.get('requestId', uuid4().hex), 'Meet request ID', limit=1024)
    if len(json.dumps(body).encode('utf-8')) > 256 * 1024:
        invalid('The event body exceeds the 256 KiB request limit.')
    return body


def validate_create(options):
    start, end = options.get('start'), options.get('end')
    if not isinstance(start, str) or not isinstance(end, str):
        invalid('Creation requires both --start and --end.')
    field = 'date' if len(start) == len(end) == 10 else 'dateTime'
    body = {'id': options.get('event_id'), 'summary': options.get('title'), 'start': {field: start}, 'end': {field: end}}
    if options.get('timezone'):
        zone(options['timezone'])
        body['start']['timeZone'] = body['end']['timeZone'] = options['timezone']
    for field in ('description', 'location'):
        if options.get(field) is not None:
            body[field] = options[field]
    if options.get('attendee'):
        body['attendees'] = [{'email': value} for value in options['attendee']]
    if options.get('google_meet'):
        body['conferenceData'] = {'createRequest': {}}
    return validate_create_body(options.get('calendar'), body, options.get('send_updates'))


def _meet(value, *, requested=False):
    data = value.get('conferenceData', {})
    request = data.get('createRequest', {}) if isinstance(data, dict) else {}
    status = request.get('status', {}).get('statusCode', 'unknown') if isinstance(request, dict) and isinstance(request.get('status', {}), dict) else 'unknown'
    link = value.get('hangoutLink')
    try:
        parsed = urlsplit(link) if isinstance(link, str) and len(link) <= 2000 and not any(ord(c) < 33 for c in link) else None
        if not parsed or parsed.scheme != 'https' or parsed.hostname != 'meet.google.com' or parsed.username or parsed.password:
            link = None
    except ValueError:
        link = None
    status = status if isinstance(status, str) and status in {'success', 'pending', 'failure'} else 'unknown'
    if not data and not link and not requested:
        status = 'not_requested'
    return {'status': clean(status, 100), 'link': link}


def _matches(response, body):
    expected = {key: value for key, value in body.items() if key != 'conferenceData'}
    return response.get('id') == body['id'] and calendar._intended(response, expected)


def create(session, options, *, body=None, raw=False):
    body = validate_create(options) if body is None else validate_create_body(options.get('calendar'), body, options.get('send_updates'))
    calendar_id, send_updates = options['calendar'], options['send_updates']
    info = calendar.calendar_info(session, calendar_id)
    if not isinstance(info, dict) or info.get('accessRole') not in {'writer', 'owner'}:
        raise GoogleError('ACCESS_DENIED', 'This calendar does not provide confirmed write access for event creation.')
    if options.get('dry_run'):
        return {'operation': 'calendar.create', 'dryRun': True, 'calendarId': calendar_id,
                'sendUpdates': send_updates, 'eventId': body['id'], 'event': calendar.normalize_event(body),
                'request': body, 'googleMeet': {'status': 'requested' if 'conferenceData' in body else 'not_requested', 'link': None,
                               'requestId': body.get('conferenceData', {}).get('createRequest', {}).get('requestId')}}
    params = {'calendarId': calendar_id, 'sendUpdates': send_updates, 'body': body}
    if 'conferenceData' in body:
        params['conferenceDataVersion'] = 1
    try:
        response = session.api.write(session.api.calendar.events().insert(**params), operation='calendar.events.insert')
        try:
            if not isinstance(response, dict) or not response.get('etag') or not _matches(response, body):
                raise ValueError()
            normalized = calendar.normalize_event(response)
        except (GoogleError, TypeError, ValueError, AttributeError, KeyError):
            raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'Google returned an incomplete creation response.') from None
    except GoogleError as error:
        if error.code != 'WRITE_OUTCOME_UNKNOWN':
            raise
        reconciliation = {'status': 'unavailable'}
        try:
            observed = session.api.read(session.api.calendar.events().get(calendarId=calendar_id, eventId=body['id']))
            if not isinstance(observed, dict) or observed.get('id') != body['id']:
                raise ValueError()
            reconciliation = {'status': 'intended_values_observed' if _matches(observed, body) else 'different_values_observed',
                              'event': calendar.normalize_event(observed), 'googleMeet': _meet(observed, requested='conferenceData' in body)}
        except (GoogleError, TypeError, ValueError, AttributeError, KeyError):
            pass
        raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'Creation was attempted once. Use this stable event ID to inspect the calendar before any retry; matching values do not prove this request created the event or sent invitations.',
                          {'calendarId': calendar_id, 'eventId': body['id'], 'sendUpdates': send_updates,
                           'reconciliation': reconciliation}) from None
    return response if raw else {'operation': 'calendar.create', 'dryRun': False, 'calendarId': calendar_id,
                                'sendUpdates': send_updates, 'eventId': body['id'], 'event': normalized,
                                'googleMeet': _meet(response, requested='conferenceData' in body)}
