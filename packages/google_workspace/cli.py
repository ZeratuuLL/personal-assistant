"""Ordinary profile-aware Google tool interface."""
import argparse
from datetime import datetime, timezone
import json
import re
import sys

from . import calendar_events as calendar
from . import gmail, invitations, operations, schema
from .profiles import validate_profile, validate_source
from .common import clean, limit_value, text_input
from .errors import GoogleError


def _selection(parser, *, profile=True):
    parser.add_argument('--source', required=True, choices=['google'])
    parser.add_argument('--profile', required=profile, help='Existing source-scoped alias, e.g. lifeng_wei')
    parser.add_argument('--json', action='store_true', help='Return normalized JSON instead of plain text')


def _pages(parser):
    parser.add_argument('--limit', type=int, default=20, help='Result limit, 1–100 (default 20)')
    parser.add_argument('--page-token', help='Continuation returned by the identical operation/filters')


def _dates(parser, *, required=False):
    parser.add_argument('--after', required=required, help='Inclusive start; RFC3339 offset timestamp or YYYY-MM-DD with --timezone')
    parser.add_argument('--before', required=required, help='Exclusive end; RFC3339 offset timestamp or YYYY-MM-DD with --timezone')
    parser.add_argument('--timezone', help='IANA timezone; required for date-only bounds')


def parser():
    top = argparse.ArgumentParser(prog='./bin/google', description='Gmail reading and Calendar scheduling using explicit Google source/profile aliases.', allow_abbrev=False)
    from .compat import VERSION
    top.add_argument('--version', action='version', version=VERSION)
    groups = top.add_subparsers(dest='group', required=True)
    local_schema = groups.add_parser('schema', help='Inspect pinned Gmail/Calendar discovery locally without authentication')
    local_schema.add_argument('name', help='SERVICE.RESOURCE.METHOD or SERVICE.Schema')
    local_schema.add_argument('--resolve-refs', action='store_true')
    profiles = groups.add_parser('profile', help='Set up an account-bound profile; adopt is retired').add_subparsers(dest='action', required=True)
    for action in ('list', 'setup', 'adopt'):
        p = profiles.add_parser(action)
        _selection(p, profile=action != 'list')
        if action != 'list':
            p.add_argument('--account', required=True, help='Expected primary Google email address')
        if action == 'setup':
            p.add_argument('--client-json', help='Downloaded Desktop OAuth client JSON; existing client configuration may be reused')
    auth = groups.add_parser('auth', help='Inspect, verify, or renew a selected profile').add_subparsers(dest='action', required=True)
    for action in ('status', 'check', 'login'):
        p = auth.add_parser(action)
        _selection(p)
        if action == 'login':
            p.add_argument('--client-json')
    mail = groups.add_parser('gmail', help='Search/read mail without modifying the mailbox').add_subparsers(dest='action', required=True)
    p = mail.add_parser('labels'); _selection(p)
    p = mail.add_parser('search')
    _selection(p); _pages(p); _dates(p)
    p.add_argument('--keyword', help='Literal phrase, combined with other filters using AND')
    p.add_argument('--from', dest='from', help='Sender email address')
    p.add_argument('--to', help='Recipient email address')
    p.add_argument('--label', action='append', default=[], help='Gmail label ID; repeat for AND, e.g. INBOX and UNREAD')
    for action, flag in [('read', '--message'), ('thread', '--thread')]:
        p = mail.add_parser(action)
        _selection(p); p.add_argument(flag, required=True, help='ID returned by the tool')
    cal = groups.add_parser('calendar', help='Read events and manage invitations, replies, and organizer changes').add_subparsers(dest='action', required=True)
    p = cal.add_parser('calendars'); _selection(p); _pages(p)
    p = cal.add_parser('list'); _selection(p); _pages(p); _dates(p, required=True)
    p.add_argument('--calendar', required=True, help='Calendar ID or explicit primary')
    p.add_argument('--query', help='Google Calendar free-text query')
    p = cal.add_parser('get'); _selection(p)
    p.add_argument('--calendar', required=True); p.add_argument('--event', required=True)
    p = cal.add_parser('attendees', help='Show guest responses, notes and visible-list coverage'); _selection(p)
    p.add_argument('--calendar', required=True); p.add_argument('--event', required=True)
    for action in ('respond', 'cancel'):
        p = cal.add_parser(action, help='Reply as yourself' if action == 'respond' else 'Cancel an organizer event')
        _selection(p)
        p.add_argument('--calendar', required=True); p.add_argument('--event', required=True)
        p.add_argument('--etag', required=True, help='Latest observed etag, preserving its double quotes')
        p.add_argument('--scope', required=True, choices=['event', 'instance', 'series'])
        p.add_argument('--send-updates', required=True, choices=['all', 'externalOnly', 'none'])
        p.add_argument('--dry-run', action='store_true', help='Read and preview without changing the invitation')
        if action == 'respond':
            p.add_argument('--response', required=True, choices=['accepted', 'tentative', 'declined'])
            notes = p.add_mutually_exclusive_group()
            notes.add_argument('--comment', help='Reply note visible to other invitees, up to 1000 characters')
            notes.add_argument('--clear-comment', action='store_true')
    p = cal.add_parser('propose-time', help='Prepare a time proposal and Calendar link; does not send'); _selection(p)
    for flag in ('calendar', 'event', 'start', 'end', 'timezone'):
        p.add_argument('--' + flag, required=True)
    p.add_argument('--scope', required=True, choices=['event', 'instance'])
    p.add_argument('--comment', help='Text to include in the prepared proposal')
    p = cal.add_parser('freebusy', help='Read availability for explicit calendars'); _selection(p); _dates(p, required=True)
    p.add_argument('--calendar', required=True, action='append', help='Calendar ID; repeat for up to 50 calendars')
    p = cal.add_parser('create', help='Create an ordinary event or preview an invitation'); _selection(p)
    for flag in ('calendar', 'title', 'start', 'end'):
        p.add_argument('--' + flag, required=True)
    for flag in ('timezone', 'description', 'location', 'event-id'):
        p.add_argument('--' + flag)
    p.add_argument('--attendee', action='append', default=[], help='Attendee email; repeat up to 100 times')
    p.add_argument('--send-updates', required=True, choices=['all', 'externalOnly', 'none'])
    p.add_argument('--google-meet', action='store_true', help='Request a Google Meet conference')
    p.add_argument('--dry-run', action='store_true', help='Validate calendar access and preview without creating')
    p = cal.add_parser('edit'); _selection(p)
    p.add_argument('--calendar', required=True); p.add_argument('--event', required=True)
    p.add_argument('--etag', required=True, help='Latest observed etag, preserving its double quotes')
    p.add_argument('--scope', required=True, choices=['event', 'instance', 'series'])
    p.add_argument('--send-updates', required=True, choices=['all', 'externalOnly', 'none'])
    for flag in ('title', 'description', 'location', 'start', 'end', 'timezone'):
        p.add_argument('--' + flag)
    p.add_argument('--clear-description', action='store_true')
    p.add_argument('--clear-location', action='store_true')
    p.add_argument('--add-attendee', action='append', default=[])
    p.add_argument('--remove-attendee', action='append', default=[])
    p.add_argument('--dry-run', action='store_true', help='Read and validate a before/after preview without editing')
    return top


def _when(value):
    if not value:
        return '(unavailable)'
    if value.get('date'):
        return value['date'] + ' (all-day)'
    return value.get('dateTime', '') + (' [' + value['timeZone'] + ']' if value.get('timeZone') else '')


def _render_event(value, prefix=''):
    lines = [prefix + value['summary'], f"  Event: {value['eventId']}", f"  Etag: {value['etag']}",
             f"  Start: {_when(value['start'])}", f"  End: {_when(value['end'])}",
             f"  Status: {value['status']}; type: {value['eventType']}"]
    if value.get('location'):
        lines.append('  Location: ' + value['location'])
    if value.get('description'):
        lines.append('  Description: ' + value['description'])
    if value.get('organizer', {}).get('email'):
        lines.append('  Organizer: ' + value['organizer']['email'])
    if value.get('attendees'):
        lines.append('  Attendees: ' + ', '.join(a.get('email', '(unknown)') + ' (' + a.get('responseStatus', 'unknown') + ')' for a in value['attendees']))
    if value.get('attendeesOmitted'):
        lines.append('  Warning: Google omitted some attendees.')
    if value.get('recurringEventId'):
        lines.append('  Recurring instance; series: ' + value['recurringEventId'])
    elif value.get('recurrence'):
        lines.append('  Recurring series: ' + ', '.join(value['recurrence']))
    if value.get('start', {}) and value['start'].get('date'):
        lines.append('  All-day end date is exclusive.')
    if value.get('link'):
        lines.append('  Link: ' + value['link'])
    return lines


def _render_message(value, prefix=''):
    lines = [prefix + value['subject'], '  From: ' + value['from'], '  To: ' + value['to'],
             '  Received: ' + value['receivedAt'], '  Message: ' + value['messageId'] + '; thread: ' + value['threadId']]
    if 'body' in value:
        lines.extend(['', value['body']])
    elif value.get('snippet'):
        lines.append('  ' + value['snippet'])
    for item in value.get('attachments', []):
        lines.append('  Attachment (not downloaded): ' + item['filename'])
    lines.extend('  Warning: ' + w for w in value.get('warnings', []))
    return lines


def render(result):
    lines = ['Google | profile: ' + str(result.get('profile') or '(profiles)') +
             (' | account: ' + str(result['account']) if result.get('account') else '')]
    if result.get('fetchedAt'):
        lines.append('Fetched: ' + result['fetchedAt'])
    op = result.get('operation', '')
    if op == 'gmail.labels':
        for value in result['labels']:
            lines.append(f"{value['name']} | ID: {value['labelId']} | {value['type']}")
    elif op == 'calendar.freebusy':
        lines.append(f"Availability: {result['after']} to {result['before']} [{result['timezone']}]")
        for value in result['calendars']:
            lines.append(value['calendarId'] + ': ' + ('unknown availability' if value['errors'] else 'checked'))
            for busy in value['busy']:
                lines.append('  Busy: ' + busy['start'] + ' to ' + busy['end'])
            if not value['busy'] and not value['errors']:
                lines.append('  No busy intervals in the requested range.')
            for error in value['errors']:
                lines.append('  Error: ' + error['reason'])
    elif op.startswith('gmail.'):
        if 'filters' in result:
            f = result['filters']
            lines.append('Search: ' + (f['query'] or '(all messages)'))
            if f.get('labels'):
                lines.append('Labels (AND): ' + ', '.join(f['labels']))
            if f.get('after') or f.get('before'):
                lines.append(f"Date interval: {f.get('after') or 'unbounded'} to {f.get('before') or 'unbounded'} (end exclusive)")
        values = result.get('messages', [result['message']] if 'message' in result else [])
        for i, value in enumerate(values, 1):
            lines.extend(_render_message(value, f'{i}. '))
    elif op.startswith('calendar.'):
        if result.get('calendarId'):
            lines.append('Calendar: ' + result['calendarId'])
        if result.get('filters'):
            f = result['filters']; lines.append(f"Calendar: {f['calendarId']} | overlap: {f['after']} to {f['before']}")
        if op in {'calendar.edit', 'calendar.respond', 'calendar.cancel'}:
            confirmed = {'calendar.edit': 'Event edit confirmed.', 'calendar.respond': 'Your invitation response is confirmed.',
                         'calendar.cancel': 'Event cancellation confirmed.'}[op]
            lines.append(('Preview only; no event changed.' if result['dryRun'] else confirmed) +
                         ' Scope: ' + result['scope'] + '; sendUpdates: ' + result['sendUpdates'])
            lines.append('Fields: ' + ', '.join(result['changedFields']))
            lines.append('sendUpdates requests Google notification behavior; delivery is not verified.')
        if op == 'calendar.create':
            lines.append(('Preview only; no event created.' if result['dryRun'] else 'Event creation confirmed.') +
                         ' sendUpdates: ' + result['sendUpdates'])
            meet = result.get('googleMeet', {})
            lines.append('Google Meet: ' + meet.get('status', 'not_requested') + (' | ' + meet['link'] if meet.get('link') else ''))
            if meet.get('requestId'):
                lines.append('Meet request ID: ' + meet['requestId'])
        if result.get('dryRun') and op in {'calendar.edit', 'calendar.respond', 'calendar.cancel'}:
            lines.extend(_render_event(result['before'], 'Before: ')); lines.extend(_render_event(result['after'], 'After: '))
        elif 'event' in result:
            lines.extend(_render_event(result['event']))
        for i, value in enumerate(result.get('events', []), 1):
            lines.extend(_render_event(value, f'{i}. '))
        for i, value in enumerate(result.get('calendars', []), 1):
            lines.append(f"{i}. {value['summary']} | ID: {value['calendarId']} | {value['timezone']} | {value['accessRole']}")
        if op == 'calendar.attendees':
            value = result['event']
            lines.append('Visible response counts: ' + ', '.join(f'{k}: {v}' for k, v in result['responseCounts'].items()))
            own = result['ownResponse']
            lines.append('Your response: ' + (own.get('responseStatus', 'unknown') if own else 'not identified on this calendar copy'))
            lines.append('Guest permissions: modify=' + str(value['guestsCanModify']) +
                         '; invite others=' + str(value['guestsCanInviteOthers']) + '; see others=' + str(value['guestsCanSeeOtherGuests']))
            for person in value['attendees']:
                details = [key for key in ('self', 'organizer', 'optional', 'resource') if person.get(key)]
                if 'additionalGuests' in person:
                    details.append('additional guests: ' + str(person['additionalGuests']))
                if person.get('asyncOperation'):
                    details.append('provider operation: ' + person['asyncOperation'])
                if details:
                    lines.append('  ' + person.get('email', '(unknown)') + ': ' + ', '.join(details))
                if person.get('comment'):
                    lines.append('  ' + person.get('email', '(unknown)') + ' response note (visible to invitees): ' + person['comment'])
        if op == 'calendar.propose-time':
            lines.append('Proposal prepared, NOT SENT. Native proposal submission is not available through this API.')
            lines.append('Proposed start: ' + _when(result['proposed']['start']))
            lines.append('Proposed end: ' + _when(result['proposed']['end']))
            lines.extend(['Draft: ' + result['draft'], result['nextAction']])
    else:
        # Profile/auth results contain only the infrastructure's public metadata.
        for key, value in result.items():
            if key not in {'source', 'profile', 'account', 'fetchedAt', 'operation'}:
                lines.append(key + ': ' + (json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else str(value)))
    coverage = result.get('coverage')
    if coverage:
        lines.append(f"Returned: {coverage['returned']} | Coverage: {'complete' if coverage['complete'] else 'partial'}")
        if coverage.get('context'):
            lines.append(coverage['context'])
        if coverage.get('nextPageToken'):
            lines.append('Continue with identical filters and --page-token ' + coverage['nextPageToken'])
    lines.extend('Warning: ' + x for x in result.get('warnings', []))
    return '\n'.join(lines)


def _validate(options):
    group, action = options['group'], options['action']
    validate_source(options.get('source'))
    if options.get('profile') is not None or not (group == 'profile' and action == 'list'):
        # Task commands and the read-only auth actions also accept the account address;
        # the session resolves it to its saved profile or reports PROFILE_NOT_FOUND.
        from .session import is_account_selector
        if not (group in {'gmail', 'calendar'} or (group == 'auth' and action in {'status', 'check'})) \
                or not is_account_selector(options.get('profile')):
            validate_profile(options.get('profile'))
    if group == 'gmail':
        if action == 'search':
            gmail.validate_search(options)
        elif action != 'labels':
            text_input(options['message' if action == 'read' else 'thread'], 'Message/thread ID', limit=256)
    elif group == 'calendar':
        if action == 'list':
            calendar.validate_list(options)
        elif action == 'edit':
            calendar.validate_edit(options)
        elif action == 'respond':
            invitations.validate_respond(options)
        elif action == 'cancel':
            calendar.validate_target(options)
        elif action == 'propose-time':
            invitations.validate_proposal(options)
        elif action == 'freebusy':
            operations.validate_freebusy(options)
        elif action == 'create':
            options['_create_body'] = operations.validate_create(options)
        elif action in {'get', 'attendees'}:
            calendar.event_path(options['calendar'], options['event'])
        else:
            limit_value(options['limit'])


def _execute(session, options):
    group, action = options['group'], options['action']
    if group == 'gmail':
        if action == 'search':
            result = gmail.search(session, options)
        elif action == 'labels':
            result = operations.labels(session)
        elif action == 'read':
            result = gmail.read(session, options['message'])
        else:
            result = gmail.thread(session, options['thread'])
    else:
        if action == 'calendars':
            result = calendar.calendars(session, options)
        elif action == 'list':
            result = calendar.list_events(session, options)
        elif action == 'get':
            result = calendar.get(session, options['calendar'], options['event'])
        elif action == 'attendees':
            result = invitations.attendees(session, options)
        elif action == 'respond':
            result = invitations.respond(session, options)
        elif action == 'cancel':
            result = invitations.cancel(session, options)
        elif action == 'propose-time':
            result = invitations.propose_time(session, options)
        elif action == 'freebusy':
            result = operations.freebusy(session, options)
        elif action == 'create':
            result = operations.create(session, options, body=options.get('_create_body'))
        else:
            result = calendar.edit(session, options)
    return {'source': session.source, 'profile': session.profile, 'account': session.account,
            'fetchedAt': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'), **result}


def raw_main(argv, context):
    from .compat import run
    return run(argv, context)


def _error_result(error, selected):
    selected = selected or {}
    profile = selected.get('profile')
    # Invalid selectors must never reach terminal output or executable hints.
    profile = profile if isinstance(profile, str) and re.fullmatch(r'[a-z0-9_-]{1,32}', profile) else None
    details = dict(error.details or {})
    if profile and error.code == 'PROFILE_NOT_FOUND':
        details['nextStep'] = f'./bin/google profile setup --source google --profile {profile} --account PRIMARY_EMAIL'
        details['requiredInput'] = 'Replace PRIMARY_EMAIL with the expected primary Google email address for this profile.'
    elif profile and error.code in {'LOGIN_REQUIRED', 'REAUTHORIZATION_REQUIRED', 'SCOPE_REQUIRED', 'LOGIN_TIMEOUT', 'LOGIN_FAILED'}:
        details['nextStep'] = f'./bin/google auth login --source google --profile {profile}'
    return {'source': 'google', 'profile': profile,
            'error': {'code': error.code, 'message': error.message, **({'details': details} if details else {})}}


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    selected = None
    try:
        if argv and argv[0] == 'raw':
            selected = {}
            return raw_main(argv[1:], selected)
        selected = vars(parser().parse_args(argv))
        if selected['group'] == 'schema':
            print(json.dumps(schema.definition(selected['name'], resolve_refs=selected['resolve_refs']), ensure_ascii=False, indent=2))
            return 0
        _validate(selected)
        from .session import profile_action, with_session
        if selected['group'] in {'profile', 'auth'}:
            result = profile_action(selected['action'], source=selected['source'], profile=selected.get('profile'),
                                    account=selected.get('account'), client_json=selected.get('client_json'))
        else:
            # A task renews a registered profile's saved login once, before it starts.
            result = with_session(selected['source'], selected['profile'], lambda session: _execute(session, selected),
                                  recover=True)
        print(json.dumps(result, ensure_ascii=False, indent=2) if selected.get('json') else render(result))
        return 0
    except GoogleError as error:
        result = _error_result(error, selected)
        if selected and selected.get('json'):
            print(json.dumps(result, ensure_ascii=False, indent=2), file=sys.stderr)
        else:
            print(f"Google | profile: {result['profile'] or '(not selected)'} | {error.code}: {error.message}", file=sys.stderr)
            if result['error'].get('details'):
                print(json.dumps(result['error']['details'], ensure_ascii=False, indent=2), file=sys.stderr)
        return 2 if error.code in {'INVALID_INPUT', 'PROFILE_REQUIRED', 'INVALID_SOURCE', 'INVALID_PROFILE'} else 1
    except KeyboardInterrupt:
        print('Google operation interrupted. If a write was in progress, read the event before retrying.', file=sys.stderr)
        return 130
    except Exception:
        print('GOOGLE_INTERNAL_ERROR: The tool could not complete the operation. If a write was in progress, read the event before retrying. No raw response or credentials were logged.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
