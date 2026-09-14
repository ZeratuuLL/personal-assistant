"""Calendar reads and narrowly scoped, conditional event edits."""
from copy import deepcopy
import re
import secrets
from urllib.parse import quote, urlsplit

from .common import clean, cursor, day, email_address, instant, interval, invalid, limit_value, next_cursor, page_items, text_input, utc, zone
from .errors import GoogleError


def event_path(calendar_id, event_id=None):
    text_input(calendar_id, '--calendar', limit=1024)
    result = '/calendar/v3/calendars/' + quote(calendar_id, safe='') + '/events'
    if event_id is not None:
        text_input(event_id, '--event', limit=1024)
        result += '/' + quote(event_id, safe='')
    return result


def safe_link(value):
    if not isinstance(value, str) or len(value) > 8000 or any(ord(c) < 33 for c in value):
        return None
    try:
        u = urlsplit(value)
        if u.scheme == 'https' and u.hostname in {'calendar.google.com', 'www.google.com'} and not u.username and not u.password:
            return value
    except ValueError:
        pass
    return None


def calendar_info(session, calendar_id):
    text_input(calendar_id, '--calendar', limit=1024)
    return session.executor.read(session.calendar.calendarList().get(calendarId=calendar_id))


def normalize_calendar(value):
    if not isinstance(value, dict) or not isinstance(value.get('id'), str):
        raise GoogleError('INVALID_RESPONSE', 'Google returned an incomplete calendar.')
    return {'calendarId': clean(value['id'], 1024), 'summary': clean(value.get('summaryOverride') or value.get('summary', '')),
            'timezone': clean(value.get('timeZone', '')), 'accessRole': clean(value.get('accessRole', 'unknown')),
            'primary': value.get('primary') is True}


def _event_time(value):
    if value is None:
        return None
    if not isinstance(value, dict):
        raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid event time.')
    result = {k: clean(value[k], 150) for k in ('date', 'dateTime', 'timeZone') if value.get(k) is not None}
    if not result or bool(result.get('date')) == bool(result.get('dateTime')):
        raise GoogleError('INVALID_RESPONSE', 'Google returned an incomplete event time.')
    return result


def normalize_event(value):
    if not isinstance(value, dict) or not isinstance(value.get('id'), str) or not value['id']:
        raise GoogleError('INVALID_RESPONSE', 'Google returned an incomplete event.')
    attendees = value.get('attendees', [])
    if not isinstance(attendees, list) or len(attendees) > 3000 or any(not isinstance(a, dict) for a in attendees):
        raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid attendee list.')
    people = []
    for a in attendees:
        if any(k in a and not isinstance(a[k], str) for k in ('email', 'displayName', 'responseStatus')) or any(k in a and type(a[k]) is not bool for k in ('optional', 'self', 'organizer')):
            raise GoogleError('INVALID_RESPONSE', 'Google returned invalid attendee fields.')
        people.append({k: (clean(a[k], 1000) if isinstance(a[k], str) else a[k]) for k in
                       ('email', 'displayName', 'responseStatus', 'optional', 'self', 'organizer') if k in a})
    organizer = value.get('organizer', {})
    if not isinstance(organizer, dict) or any(k in organizer and not isinstance(organizer[k], str) for k in ('email', 'displayName')) or ('self' in organizer and type(organizer['self']) is not bool):
        raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid organizer.')
    recurrence = value.get('recurrence', [])
    if not isinstance(recurrence, list) or len(recurrence) > 100 or any(not isinstance(x, str) or len(x) > 2000 for x in recurrence):
        raise GoogleError('INVALID_RESPONSE', 'Google returned invalid recurrence data.')
    return {'eventId': clean(value['id'], 1024), 'etag': clean(value.get('etag', ''), 1000),
            'summary': clean(value.get('summary', '(no title)')), 'description': clean(value.get('description', ''), 20000),
            'location': clean(value.get('location', ''), 4000), 'status': clean(value.get('status', 'confirmed')),
            'eventType': clean(value.get('eventType', 'default')), 'start': _event_time(value.get('start')),
            'end': _event_time(value.get('end')), 'organizer': {k: clean(organizer[k], 1000) if isinstance(organizer[k], str) else organizer[k]
                                                          for k in ('email', 'displayName', 'self') if k in organizer},
            'attendees': people, 'attendeesOmitted': value.get('attendeesOmitted', False),
            'recurringEventId': clean(value.get('recurringEventId', ''), 1024) or None,
            'originalStartTime': _event_time(value.get('originalStartTime')),
            'recurrence': [clean(x, 2000) for x in recurrence], 'link': safe_link(value.get('htmlLink')),
            'updated': clean(value.get('updated', ''), 100)}


def calendars(session, options):
    maximum = limit_value(options.get('limit', 20))
    context = {'operation': 'calendar.calendars', 'source': session.source, 'profile': session.profile,
               'account': session.account, 'limit': maximum}
    token = cursor(options.get('page_token'), context)
    values, pages = [], 0
    while len(values) < maximum and pages < 10:
        requested = maximum - len(values)
        params = {'maxResults': requested}
        if token:
            params['pageToken'] = token
        response = session.executor.read(session.calendar.calendarList().list(**params))
        values.extend(normalize_calendar(x) for x in page_items(response, 'items', requested))
        pages += 1
        next_token = response.get('nextPageToken')
        if next_token and next_token == token:
            raise GoogleError('INVALID_RESPONSE', 'Calendar pagination did not advance.')
        token = next_token
        if not token:
            break
    return {'operation': 'calendar.calendars', 'calendars': values,
            'coverage': {'returned': len(values), 'pages': pages, 'complete': not bool(token), 'nextPageToken': next_cursor(token, context)}}


def validate_list(options):
    event_path(options.get('calendar'))
    start, end = interval(options.get('after'), options.get('before'), options.get('timezone'), required=True, calendar=True)
    limit_value(options.get('limit', 20))
    if options.get('query') is not None:
        text_input(options['query'], '--query', limit=1000)
    return {'calendarId': options['calendar'], 'after': utc(start), 'before': utc(end),
            'timezone': options.get('timezone'), 'query': options.get('query')}


def list_events(session, options):
    filters = validate_list(options)
    maximum = limit_value(options.get('limit', 20))
    context = {'operation': 'calendar.list', 'source': session.source, 'profile': session.profile,
               'account': session.account, 'filters': filters, 'limit': maximum}
    token = cursor(options.get('page_token'), context)
    values, pages, returned_zone, role = [], 0, None, None
    while len(values) < maximum and pages < 10:
        requested = maximum - len(values)
        params = {'maxResults': requested, 'timeMin': filters['after'], 'timeMax': filters['before'],
                  'singleEvents': True, 'orderBy': 'startTime'}
        if filters['query'] is not None:
            params['q'] = filters['query']
        if filters['timezone']:
            params['timeZone'] = filters['timezone']
        if token:
            params['pageToken'] = token
        response = session.executor.read(session.calendar.events().list(calendarId=filters['calendarId'], **params))
        values.extend(normalize_event(x) for x in page_items(response, 'items', requested))
        returned_zone, role = response.get('timeZone'), response.get('accessRole')
        pages += 1
        next_token = response.get('nextPageToken')
        if next_token and next_token == token:
            raise GoogleError('INVALID_RESPONSE', 'Calendar pagination did not advance.')
        token = next_token
        if not token:
            break
    return {'operation': 'calendar.list', 'filters': filters, 'timezone': returned_zone, 'accessRole': role,
            'events': values, 'coverage': {'returned': len(values), 'pages': pages, 'complete': not bool(token),
                                        'nextPageToken': next_cursor(token, context), 'interval': 'Event overlap; end boundary exclusive.'}}


def freebusy(session, options):
    selected = options.get('calendar') or []
    if isinstance(selected, str):
        selected = [selected]
    if not isinstance(selected, list) or not 1 <= len(selected) <= 50:
        invalid('Select between 1 and 50 calendars for a free/busy query.')
    calendars = []
    for calendar_id in selected:
        text_input(calendar_id, '--calendar', limit=1024)
        if calendar_id not in calendars:
            calendars.append(calendar_id)
    start, end = interval(options.get('after'), options.get('before'), options.get('timezone'), required=True, calendar=True)
    body = {'timeMin': utc(start), 'timeMax': utc(end), 'items': [{'id': value} for value in calendars]}
    if options.get('timezone'):
        body['timeZone'] = options['timezone']
    response = session.executor.read(session.calendar.freebusy().query(body=body))
    if not isinstance(response, dict) or not isinstance(response.get('calendars'), dict):
        raise GoogleError('INVALID_RESPONSE', 'Google returned malformed free/busy data.')
    returned, error_count = [], 0
    for calendar_id in calendars:
        value = response['calendars'].get(calendar_id)
        if value is None:
            returned.append({'calendarId': calendar_id, 'busy': [],
                             'errors': [{'reason': 'missing_from_response'}]})
            error_count += 1
            continue
        if not isinstance(value, dict) or not isinstance(value.get('busy', []), list) or not isinstance(value.get('errors', []), list):
            raise GoogleError('INVALID_RESPONSE', 'Google returned malformed free/busy calendar data.')
        busy = []
        for item in value.get('busy', []):
            if not isinstance(item, dict) or not isinstance(item.get('start'), str) or not isinstance(item.get('end'), str):
                raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid busy interval.')
            if instant(item['start']) >= instant(item['end']):
                raise GoogleError('INVALID_RESPONSE', 'Google returned an invalid busy interval.')
            busy.append({'start': clean(item['start'], 150), 'end': clean(item['end'], 150)})
        errors = []
        for item in value.get('errors', []):
            if not isinstance(item, dict):
                raise GoogleError('INVALID_RESPONSE', 'Google returned malformed free/busy errors.')
            errors.append({key: clean(item[key], 200) for key in ('domain', 'reason') if isinstance(item.get(key), str)})
        error_count += len(errors)
        returned.append({'calendarId': calendar_id, 'busy': busy, 'errors': errors})
    return {'operation': 'calendar.freebusy',
            'filters': {'after': body['timeMin'], 'before': body['timeMax'], 'timezone': options.get('timezone')},
            'calendars': returned,
            'coverage': {'requested': len(calendars), 'returned': len(returned),
                         'errors': error_count, 'complete': error_count == 0}}


def get(session, calendar_id, event_id):
    event_path(calendar_id, event_id)
    raw = session.executor.read(session.calendar.events().get(calendarId=calendar_id, eventId=event_id))
    value = normalize_event(raw)
    if value['eventId'] != event_id:
        raise GoogleError('INVALID_RESPONSE', 'Google returned a different event than requested.')
    info = normalize_calendar(calendar_info(session, calendar_id))
    return {'operation': 'calendar.get', 'calendarId': calendar_id, 'calendar': info, 'event': value}


def _create_body(options):
    calendar_id = text_input(options.get('calendar'), '--calendar', limit=1024)
    title = text_input(options.get('title'), '--title', limit=1000)
    if options.get('send_updates') not in {'all', 'externalOnly', 'none'}:
        invalid('Choose --send-updates all, externalOnly, or none explicitly.')
    start, end = options.get('start'), options.get('end')
    if not isinstance(start, str) or not isinstance(end, str):
        invalid('Event creation requires both --start and --end.')
    if len(start) == 10 and len(end) == 10:
        if options.get('timezone'):
            invalid('All-day events take dates without --timezone.')
        if day(start) >= day(end):
            invalid('The all-day end date must be after the start and is exclusive.')
        event_start, event_end = {'date': start}, {'date': end}
    else:
        left, right = instant(start, options.get('timezone')), instant(end, options.get('timezone'))
        if left >= right:
            invalid('The event end must be after its start.')
        event_start, event_end = {'dateTime': start}, {'dateTime': end}
        if options.get('timezone'):
            event_start['timeZone'] = event_end['timeZone'] = options['timezone']
    event_id = options.get('event_id')
    if event_id is None:
        event_id = secrets.token_hex(16)
    if not isinstance(event_id, str) or not re.fullmatch(r'[a-v0-9]{5,1024}', event_id):
        invalid('--event-id must use 5–1024 lowercase base32hex characters (a-v and 0-9).')
    body = {'id': event_id, 'summary': title, 'start': event_start, 'end': event_end}
    for flag, maximum in (('description', 20000), ('location', 4000)):
        value = options.get(flag)
        if value is not None:
            if not isinstance(value, str) or len(value) > maximum or clean(value, maximum) != value:
                invalid(f'--{flag} contains unsupported control characters or is too long.')
            body[flag] = value
    attendees = options.get('attendee') or []
    if not isinstance(attendees, list) or len(attendees) > 100:
        invalid('Use at most 100 attendees.')
    addresses = list(dict.fromkeys(email_address(value) for value in attendees))
    if addresses:
        body['attendees'] = [{'email': value} for value in addresses]
    if options.get('google_meet'):
        body['conferenceData'] = {'createRequest': {'requestId': secrets.token_hex(16),
                                                    'conferenceSolutionKey': {'type': 'hangoutsMeet'}}}
    return calendar_id, event_id, body


def create(session, options):
    calendar_id, event_id, body = _create_body(options)
    info = calendar_info(session, calendar_id)
    if not isinstance(info, dict) or info.get('accessRole') not in {'writer', 'owner'}:
        raise GoogleError('ACCESS_DENIED', 'This calendar does not provide confirmed write access to event details.')
    preview = {**deepcopy(body), 'status': 'confirmed', 'eventType': 'default'}
    if options.get('dry_run'):
        return {'operation': 'calendar.create', 'dryRun': True, 'calendarId': calendar_id,
                'eventId': event_id, 'sendUpdates': options['send_updates'], 'event': normalize_event(preview)}
    kwargs = {'calendarId': calendar_id, 'sendUpdates': options['send_updates'], 'body': body}
    if options.get('google_meet'):
        kwargs['conferenceDataVersion'] = 1
    try:
        request = session.calendar.events().insert(**kwargs)
        response = session.executor.write(request, operation='calendar.events.insert')
        try:
            intended = {key: value for key, value in body.items() if key != 'conferenceData'}
            if (not isinstance(response, dict) or response.get('id') != event_id or not response.get('etag')
                    or not _intended(response, intended)):
                raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'The creation response did not confirm the requested event values.')
            result = normalize_event(response)
        except (GoogleError, TypeError, ValueError, AttributeError, KeyError):
            raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'Google returned an incomplete event creation response.') from None
    except GoogleError as error:
        if error.code != 'WRITE_OUTCOME_UNKNOWN':
            raise
        reconciliation = {'status': 'unavailable'}
        try:
            observed = session.executor.read(session.calendar.events().get(calendarId=calendar_id, eventId=event_id))
            if not isinstance(observed, dict) or observed.get('id') != event_id:
                raise GoogleError('INVALID_RESPONSE', 'Unexpected reconciliation event.')
            intended = {key: value for key, value in body.items() if key != 'conferenceData'}
            reconciliation = {'status': 'intended_values_observed' if _intended(observed, intended)
                              else 'different_values_observed', 'event': normalize_event(observed)}
        except (GoogleError, TypeError, ValueError, AttributeError, KeyError):
            pass
        raise GoogleError(
            'WRITE_OUTCOME_UNKNOWN',
            'The event creation was attempted once. Reconciliation cannot prove whether invitations were sent. Review the stable event ID before any retry.',
            {'calendarId': calendar_id, 'eventId': event_id, 'reconciliation': reconciliation},
        ) from None
    return {'operation': 'calendar.create', 'dryRun': False, 'calendarId': calendar_id,
            'eventId': event_id, 'sendUpdates': options['send_updates'], 'event': result}


def validate_edit(options):
    event_path(options.get('calendar'), options.get('event'))
    etag = text_input(options.get('etag'), '--etag', limit=1000)
    if len(etag) < 3 or not etag.startswith('"') or not etag.endswith('"') or '"' in etag[1:-1]:
        invalid('--etag must be the quoted etag returned by calendar get; preserve its double quotes.')
    if options.get('scope') not in {'event', 'instance', 'series'}:
        invalid('Choose --scope event, instance, or series explicitly.')
    if options.get('send_updates') not in {'all', 'externalOnly', 'none'}:
        invalid('Choose --send-updates all, externalOnly, or none explicitly.')
    if (options.get('start') is None) != (options.get('end') is None):
        invalid('Time changes require both --start and --end.')
    if options.get('timezone') and options.get('start') is None:
        invalid('--timezone on an edit requires --start and --end.')
    patch = {}
    for flag, field, max_chars in [('title', 'summary', 1000), ('description', 'description', 20000), ('location', 'location', 4000)]:
        value = options.get(flag)
        if value is not None:
            if field == 'description':
                if not isinstance(value, str) or len(value) > max_chars or clean(value, max_chars) != value:
                    invalid('--description contains unsupported control characters or is too long.')
            else:
                text_input(value, '--' + flag, limit=max_chars)
            patch[field] = value
    for flag, field in [('clear_description', 'description'), ('clear_location', 'location')]:
        if options.get(flag):
            if field in patch:
                invalid(f'Do not set and clear {field} in the same edit.')
            patch[field] = ''
    if options.get('start') is not None:
        start, end = options['start'], options['end']
        if len(start) == 10 and len(end) == 10:
            if options.get('timezone'):
                invalid('All-day edits take dates without --timezone.')
            if day(start) >= day(end):
                invalid('The all-day end date must be after the start and is exclusive.')
            patch.update(start={'date': start, 'dateTime': None, 'timeZone': None},
                         end={'date': end, 'dateTime': None, 'timeZone': None})
        else:
            left, right = instant(start, options.get('timezone')), instant(end, options.get('timezone'))
            if left >= right:
                invalid('The event end must be after its start.')
            patch.update(start={'dateTime': start, 'date': None}, end={'dateTime': end, 'date': None})
            if options.get('timezone'):
                patch['start']['timeZone'] = patch['end']['timeZone'] = options['timezone']
    adds = [email_address(x) for x in options.get('add_attendee') or []]
    removes = [email_address(x) for x in options.get('remove_attendee') or []]
    if len(adds) + len(removes) > 100 or set(adds) & set(removes):
        invalid('Use at most 100 attendee changes, and do not add and remove the same address.')
    if not patch and not adds and not removes:
        invalid('Specify at least one event field or attendee to change.')
    return patch, list(dict.fromkeys(adds)), list(dict.fromkeys(removes))


def prepare_edit(raw, info, options):
    patch, adds, removes = validate_edit(options)
    if raw.get('id') != options['event']:
        raise GoogleError('INVALID_RESPONSE', 'Google returned a different event than requested.')
    if raw.get('etag') != options['etag']:
        raise GoogleError('CONFLICT', 'The event changed since it was read. Read it again and review the current values before editing.')
    if info.get('accessRole') not in {'writer', 'owner'}:
        raise GoogleError('ACCESS_DENIED', 'This calendar does not provide confirmed write access to event details.')
    if raw.get('status') == 'cancelled' or raw.get('eventType', 'default') != 'default':
        raise GoogleError('UNSUPPORTED_EVENT', 'Only existing, non-cancelled standard events can be edited.')
    master = bool(raw.get('recurrence'))
    instance = bool(raw.get('recurringEventId'))
    original = bool(raw.get('originalStartTime'))
    scope = options['scope']
    if ((scope == 'event' and (master or instance or original)) or
            (scope == 'instance' and (not instance or not original or master)) or
            (scope == 'series' and (not master or instance or original))):
        raise GoogleError('RECURRENCE_SCOPE', 'The recurrence scope does not match this event ID. Read the exact occurrence or parent series and select its scope explicitly.')
    if scope == 'series' and 'start' in patch:
        raise GoogleError('UNSUPPORTED_EVENT', 'Whole-series time changes are not supported. Edit one occurrence or use Google Calendar for the series change.')
    for field in ('start', 'end'):
        old = raw.get(field)
        if not isinstance(old, dict) or bool(old.get('date')) == bool(old.get('dateTime')):
            raise GoogleError('UNSUPPORTED_EVENT', 'The event does not expose a complete editable time interval.')
        if field in patch and patch[field].get('dateTime'):
            selected = patch[field].get('timeZone') or old.get('timeZone')
            instant(patch[field]['dateTime'], selected)
            if selected:
                patch[field]['timeZone'] = selected
    current_start, current_end = raw['start'], raw['end']
    if 'start' not in patch:
        if current_start.get('date') and current_end.get('date'):
            valid = day(current_start['date']) < day(current_end['date'])
        elif current_start.get('dateTime') and current_end.get('dateTime'):
            valid = instant(current_start['dateTime']) < instant(current_end['dateTime'])
        else:
            valid = False
        if not valid:
            raise GoogleError('UNSUPPORTED_EVENT', 'The current event interval is incomplete or invalid.')
    if adds or removes:
        if raw.get('attendeesOmitted') is True:
            raise GoogleError('INCOMPLETE_ATTENDEES', 'Google omitted attendees. The full list is required before changing membership.')
        organizer = raw.get('organizer', {}).get('email', '').lower()
        if organizer in removes:
            invalid('The organizer cannot be removed through attendee editing.')
        old = raw.get('attendees', [])
        if not isinstance(old, list) or any(not isinstance(a, dict) or not isinstance(a.get('email'), str) for a in old):
            raise GoogleError('INCOMPLETE_ATTENDEES', 'Google did not return a complete attendee list.')
        existing = {a['email'].lower() for a in old}
        missing = set(removes) - existing
        if missing:
            invalid('An address selected for removal is not an attendee of this event.')
        updated = [deepcopy(a) for a in old if a['email'].lower() not in removes]
        for address in adds:
            if address not in existing:
                updated.append({'email': address})
        patch['attendees'] = updated
    return patch


def _apply_preview(raw, patch):
    value = deepcopy(raw)
    for key, new in patch.items():
        if key in {'start', 'end'}:
            value[key] = {**value.get(key, {}), **new}
            value[key] = {k: v for k, v in value[key].items() if v is not None}
        else:
            value[key] = deepcopy(new)
    return value


def _intended(observed, patch):
    for field, value in patch.items():
        if field in {'start', 'end'}:
            for key, new in value.items():
                actual = observed.get(field, {}).get(key)
                if key == 'dateTime' and new is not None:
                    try:
                        if instant(actual) != instant(new):
                            return False
                    except GoogleError:
                        return False
                elif new != actual:
                    return False
        elif field == 'attendees':
            actual = observed.get('attendees', [])
            if not isinstance(actual, list) or any(not isinstance(a, dict) or not isinstance(a.get('email'), str) for a in actual):
                return False
            if sorted(a.get('email', '').lower() for a in actual) != sorted(a['email'].lower() for a in value):
                return False
        elif observed.get(field, '') != value:
            return False
    return True


def edit(session, options):
    validate_edit(options)
    info = calendar_info(session, options['calendar'])
    raw = session.executor.read(session.calendar.events().get(
        calendarId=options['calendar'], eventId=options['event'],
    ))
    if not isinstance(raw, dict) or not isinstance(info, dict):
        raise GoogleError('INVALID_RESPONSE', 'Google returned incomplete event or permission data.')
    patch = prepare_edit(raw, info, options)
    before = normalize_event(raw)
    if options.get('dry_run'):
        return {'operation': 'calendar.edit', 'dryRun': True, 'calendarId': options['calendar'],
                'scope': options['scope'], 'sendUpdates': options['send_updates'], 'before': before,
                'after': normalize_event(_apply_preview(raw, patch)), 'changedFields': sorted(patch)}
    try:
        request = session.calendar.events().patch(
            calendarId=options['calendar'], eventId=options['event'],
            sendUpdates=options['send_updates'], body=patch,
        )
        request.headers['If-Match'] = options['etag']
        response = session.executor.write(request, operation='calendar.events.patch')
        try:
            if not isinstance(response, dict) or response.get('id') != options['event'] or not response.get('etag') or not _intended(response, patch):
                raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'The edit response did not confirm the requested event values.')
            result = normalize_event(response)
        except (GoogleError, TypeError, ValueError, AttributeError, KeyError):
            raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'Google returned an incomplete edit response.') from None
    except GoogleError as error:
        if error.code != 'WRITE_OUTCOME_UNKNOWN':
            raise
        reconciliation = {'status': 'unavailable'}
        try:
            observed = session.executor.read(session.calendar.events().get(
                calendarId=options['calendar'], eventId=options['event'],
            ))
            if not isinstance(observed, dict) or observed.get('id') != options['event']:
                raise GoogleError('INVALID_RESPONSE', 'Unexpected reconciliation event.')
            reconciliation = {'status': 'intended_values_observed' if _intended(observed, patch) else
                              'unchanged' if observed.get('etag') == raw.get('etag') else 'different_values_observed',
                              'event': normalize_event(observed)}
        except (GoogleError, TypeError, ValueError, AttributeError, KeyError):
            pass
        raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'The edit was attempted once. Reconciliation cannot prove which request changed the event or whether notifications were sent. Review the event before any retry.',
                          {'calendarId': options['calendar'], 'eventId': options['event'], 'reconciliation': reconciliation}) from None
    return {'operation': 'calendar.edit', 'dryRun': False, 'calendarId': options['calendar'], 'scope': options['scope'],
            'sendUpdates': options['send_updates'], 'event': result, 'changedFields': sorted(patch)}
