"""Invitation inspection, own-account replies and organizer cancellation."""
from copy import deepcopy

from . import calendar_events as calendar
from .common import clean, email_address, instant, invalid, text_input, zone
from .errors import GoogleError


RESPONSES = ('accepted', 'tentative', 'declined', 'needsAction')


def _comment(options):
    value = options.get('comment')
    if value is not None and options.get('clear_comment'):
        invalid('Choose --comment or --clear-comment, not both.')
    if value is not None and (not isinstance(value, str) or len(value) > 1000 or clean(value, 1000) != value):
        invalid('--comment must be plain text of at most 1000 characters.')


def validate_respond(options):
    calendar.validate_target(options)
    if options.get('response') not in {'accepted', 'tentative', 'declined'}:
        invalid('Choose --response accepted, tentative, or declined.')
    _comment(options)


def validate_proposal(options):
    calendar.validate_target(options, mutation=False)
    if options['scope'] == 'series':
        invalid('Propose a time for one event or exact occurrence; series proposals are not supported.')
    text_input(options.get('timezone'), '--timezone', limit=100)
    zone(options['timezone'])
    if instant(options.get('start'), options['timezone']) >= instant(options.get('end'), options['timezone']):
        invalid('The proposed end must be after its start.')
    _comment(options)


def _load(session, options, *, mutation=True):
    info = calendar.calendar_info(session, options['calendar'])
    raw = session.executor.read(session.calendar.events().get(calendarId=options['calendar'], eventId=options['event']))
    if not isinstance(info, dict) or not isinstance(raw, dict) or raw.get('id') != options['event']:
        raise GoogleError('INVALID_RESPONSE', 'Google returned incomplete or mismatched calendar/event data.')
    value = calendar.normalize_event(raw)
    calendar.normalize_calendar(info)
    if mutation and raw.get('etag') != options['etag']:
        raise GoogleError('CONFLICT', 'The event changed. Read it again and reassess the intended action.')
    if mutation and info.get('accessRole') not in {'writer', 'owner'}:
        raise GoogleError('ACCESS_DENIED', 'The selected calendar does not provide confirmed write access.')
    if value['status'] == 'cancelled' or value['eventType'] != 'default':
        raise GoogleError('UNSUPPORTED_EVENT', 'Choose an active ordinary event; cancelled or special events are not supported.')
    if value['privateCopy']:
        raise GoogleError('UNSUPPORTED_EVENT', 'This private event copy cannot propagate invitation changes. Use the original invitation.')
    calendar.check_scope(raw, options['scope'])
    return raw, info


def _self_attendee(raw, info, account):
    # A self flag belongs to this calendar copy, not necessarily the API caller.
    if info.get('primary') is not True or str(info.get('id', '')).lower() != account.lower():
        raise GoogleError('PRIMARY_CALENDAR_REQUIRED', 'Use the verified profile\'s primary calendar copy to reply or propose a time. Shared/delegated calendar replies are not supported.')
    if raw.get('organizer', {}).get('self') is True:
        raise GoogleError('ORGANIZER_ACTION_REQUIRED', 'You organize this event. Use edit to reschedule it or cancel to cancel it; RSVP is for an invitation you received.')
    people = raw.get('attendees', [])
    own = [a for a in people if a.get('self') is True]
    if not own:
        raise GoogleError('NOT_PARTICIPANT', 'Google did not identify your participant entry. Open the invitation on your primary calendar.')
    emails = [a['email'].lower() for a in people if isinstance(a.get('email'), str)]
    if len(own) != 1 or len(emails) != len(set(emails)) or own[0].get('resource') is True:
        raise GoogleError('AMBIGUOUS_PARTICIPANT', 'The event does not identify one unambiguous personal participant. Open it in Google Calendar.')
    if own[0].get('organizer') is True:
        raise GoogleError('ORGANIZER_ACTION_REQUIRED', 'Your participant entry is the organizer. Use edit or cancel instead of replying to yourself.')
    try:
        email_address(own[0].get('email'))
    except GoogleError:
        raise GoogleError('INVALID_RESPONSE', 'Google returned no usable address for your participant entry.') from None
    return own[0]


def attendees(session, options):
    result = calendar.get(session, options['calendar'], options['event'])
    value = result['event']
    people = value['attendees']
    counts = {k: 0 for k in (*RESPONSES, 'unknown')}
    for person in people:
        status = person.get('responseStatus')
        counts[status if status in RESPONSES else 'unknown'] += 1
    reasons = []
    if value['attendeesOmitted']:
        reasons.append('Google omitted some attendees.')
    if not value['guestsCanSeeOtherGuests'] and value['organizer'].get('self') is not True:
        reasons.append('The organizer restricts guest-list visibility.')
    if value['status'] == 'cancelled':
        reasons.append('Cancelled event details may be incomplete.')
    own = None
    info = result['calendar']
    if info['primary'] and info['calendarId'].lower() == session.account.lower():
        matches = [a for a in people if a.get('self') is True and not a.get('resource')]
        if len(matches) == 1:
            own = matches[0]
    return {**result, 'operation': 'calendar.attendees', 'responseCounts': counts,
            'ownResponse': own, 'coverage': {'returned': len(people), 'complete': not reasons,
            'context': 'Counts refer to visible attendee entries, not headcount or confirmed attendance.'},
            'warnings': reasons}


def _reply_matches(raw, intended):
    if raw.get('status') == 'cancelled':
        return False
    people = raw.get('attendees', [])
    if not isinstance(people, list) or any(not isinstance(a, dict) for a in people):
        return False
    own = [a for a in people if a.get('self') is True]
    matching = [a for a in people if str(a.get('email', '')).lower() == intended['email'].lower()]
    return (len(own) == len(matching) == 1 and own[0] is matching[0]
            and not own[0].get('resource') and own[0].get('responseStatus') == intended['responseStatus']
            and own[0].get('comment', '') == intended.get('comment', ''))


def _mutate(session, options, raw, patch, *, action, matches, preview, warnings):
    result = {'operation': 'calendar.' + action, 'calendarId': options['calendar'],
              'scope': options['scope'], 'sendUpdates': options['send_updates'],
              'dryRun': bool(options.get('dry_run')), 'warnings': warnings,
              'changedFields': ['attendees.responseStatus'] if action == 'respond' else ['status']}
    if action == 'respond' and (options.get('comment') is not None or options.get('clear_comment')):
        result['changedFields'].append('attendees.comment')
    if options.get('dry_run'):
        return {**result, 'before': calendar.normalize_event(raw), 'after': calendar.normalize_event(preview)}
    try:
        request = session.calendar.events().patch(calendarId=options['calendar'], eventId=options['event'],
                                                  sendUpdates=options['send_updates'], body=patch)
        request.headers['If-Match'] = options['etag']
        response = session.executor.write(request, operation='calendar.events.patch')
        try:
            if (not isinstance(response, dict) or response.get('id') != options['event'] or not matches(response)
                    or (action == 'respond' and not response.get('etag'))):
                raise ValueError('unconfirmed values')
            confirmed = calendar.normalize_event(response)
        except (GoogleError, TypeError, ValueError, AttributeError, KeyError):
            raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'Google did not confirm the requested invitation change.') from None
    except GoogleError as error:
        if error.code != 'WRITE_OUTCOME_UNKNOWN':
            raise
        reconciliation = {'status': 'unavailable'}
        try:
            observed = session.executor.read(session.calendar.events().get(calendarId=options['calendar'], eventId=options['event']))
            if not isinstance(observed, dict) or observed.get('id') != options['event']:
                raise ValueError('mismatched event')
            reconciliation = {'status': 'intended_values_observed' if matches(observed) else
                              'unchanged' if observed.get('etag') == raw.get('etag') else 'different_values_observed',
                              'event': calendar.normalize_event(observed)}
        except (GoogleError, TypeError, ValueError, AttributeError, KeyError):
            pass
        raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'One invitation change was attempted. Reconciliation cannot prove which request changed it or whether notifications were sent. Inspect the event before any retry.',
                          {'calendarId': options['calendar'], 'eventId': options['event'], 'action': action,
                           'reconciliation': reconciliation}) from None
    return {**result, 'event': confirmed}


def respond(session, options):
    validate_respond(options)
    raw, info = _load(session, options)
    own = _self_attendee(raw, info, session.account)
    intended = {'email': own['email'], 'responseStatus': options['response']}
    # Carry an existing note explicitly rather than depending on nested merge behavior.
    if 'comment' in own:
        intended['comment'] = own['comment']
    if options.get('comment') is not None:
        intended['comment'] = options['comment']
    elif options.get('clear_comment'):
        intended['comment'] = ''
    preview = deepcopy(raw)
    for person in preview['attendees']:
        if person.get('self') is True:
            person.update(intended)
    warnings = ['Response notes are visible to other invitees; they are not private messages.']
    if len(raw.get('attendees', [])) > 200 or raw.get('attendeesOmitted'):
        warnings.append('Google may restrict response propagation for events with more than 200 guests; a hidden roster leaves that limit unverified.')
    return _mutate(session, options, raw, {'attendeesOmitted': True, 'attendees': [intended]},
                   action='respond', matches=lambda value: _reply_matches(value, intended), preview=preview, warnings=warnings)


def cancel(session, options):
    calendar.validate_target(options)
    raw, _ = _load(session, options)
    if raw.get('organizer', {}).get('self') is not True:
        raise GoogleError('ORGANIZER_REQUIRED', 'Only the organizer copy can be cancelled. Use respond --response declined to decline your invitation.')
    return _mutate(session, options, raw, {'status': 'cancelled'}, action='cancel',
                   matches=lambda value: value.get('status') == 'cancelled',
                   preview={**raw, 'status': 'cancelled'}, warnings=[])


def propose_time(session, options):
    validate_proposal(options)
    raw, info = _load(session, options, mutation=False)
    _self_attendee(raw, info, session.account)
    value = calendar.normalize_event(raw)
    if not value['start'] or not value['end'] or value['start'].get('date') or value['end'].get('date'):
        raise GoogleError('UNSUPPORTED_EVENT', 'Google native time proposals require a timed event; all-day events are not supported.')
    if len(value['attendees']) > 200:
        raise GoogleError('UNSUPPORTED_EVENT', 'Google native time proposals do not support events with more than 200 guests.')
    hidden = value['attendeesOmitted'] or not value['guestsCanSeeOtherGuests']
    proposed = {'start': {'dateTime': options['start'], 'timeZone': options['timezone']},
                'end': {'dateTime': options['end'], 'timeZone': options['timezone']}}
    draft = (f"Could we move {value['summary']} to {options['start']}–{options['end']} "
             f"({options['timezone']})?")
    if options.get('comment'):
        draft += '\n' + options['comment']
    return {'operation': 'calendar.propose-time', 'calendarId': options['calendar'], 'scope': options['scope'],
            'event': value, 'proposed': proposed, 'draft': draft, 'sent': False,
            'nativeProposalSupported': False, 'nativeEligibility': 'unknown_guest_count' if hidden else 'eligible_by_visible_fields',
            'availabilityChecked': False,
            'nextAction': 'Open the event in Google Calendar, choose Propose a new time beside Maybe, enter the proposed times and message, then send when authorized.',
            'warnings': ['Prepared only: the API cannot submit or read native time proposals. No event or RSVP was changed.',
                         'Attendee availability has not been checked.'] +
                        (['The hidden guest list means native proposal eligibility is unverified.'] if hidden else [])}
