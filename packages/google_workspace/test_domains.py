"""Regressions for user-visible filter, MIME, pagination and edit contracts."""
import base64
from copy import deepcopy
from datetime import datetime, timezone
from types import SimpleNamespace
import unittest

from packages.google_workspace import calendar_events as calendar
from packages.google_workspace import common, gmail
from packages.google_workspace.errors import GoogleError


def encoded(value, charset='utf-8'):
    return base64.urlsafe_b64encode(value.encode(charset)).decode().rstrip('=')


def message(mid='m1', stamp='1789401600000', payload=None):
    return {'id': mid, 'threadId': 't1', 'internalDate': stamp, 'snippet': 'A summary', 'labelIds': ['INBOX'],
            'payload': payload or {'mimeType': 'text/plain', 'headers': [
                {'name': 'Subject', 'value': '=?UTF-8?B?5Lya6K6u?='}, {'name': 'From', 'value': 'sender@example.com'},
                {'name': 'To', 'value': 'receiver@example.com'}], 'body': {'data': encoded('Hello, 世界'), 'size': 13}}}


def event():
    return {'id': 'e1', 'etag': '"v1"', 'summary': 'Planning', 'description': 'Keep me', 'location': 'Room A',
            'start': {'dateTime': '2026-09-14T09:00:00-07:00', 'timeZone': 'America/Los_Angeles'},
            'end': {'dateTime': '2026-09-14T10:00:00-07:00', 'timeZone': 'America/Los_Angeles'},
            'status': 'confirmed', 'eventType': 'default', 'organizer': {'email': 'owner@example.com', 'self': True},
            'attendees': [{'email': 'old@example.com', 'responseStatus': 'accepted', 'optional': True, 'comment': 'OK'},
                          {'email': 'remove@example.com', 'responseStatus': 'declined'}],
            'conferenceData': {'conferenceId': 'preserve'}, 'reminders': {'useDefault': True},
            'htmlLink': 'https://www.google.com/calendar/event?eid=synthetic'}


class Request:
    def __init__(self, method_id, values):
        self.methodId = method_id
        self.values = deepcopy(values)
        self.headers = {}


class GmailUsers:
    def messages(self): return GmailMessages()
    def threads(self): return GmailThreads()
    def labels(self): return GmailLabels()


class GmailMessages:
    def list(self, **values): return Request('gmail.users.messages.list', values)
    def get(self, **values): return Request('gmail.users.messages.get', values)


class GmailThreads:
    def get(self, **values): return Request('gmail.users.threads.get', values)


class GmailLabels:
    def list(self, **values): return Request('gmail.users.labels.list', values)


class Gmail:
    def users(self): return GmailUsers()


class CalendarCollection:
    def __init__(self, name): self.name = name
    def list(self, **values): return Request(f'calendar.{self.name}.list', values)
    def get(self, **values): return Request(f'calendar.{self.name}.get', values)
    def patch(self, **values): return Request('calendar.events.patch', values)
    def insert(self, **values): return Request('calendar.events.insert', values)
    def query(self, **values): return Request('calendar.freebusy.query', values)


class Calendar:
    def calendarList(self): return CalendarCollection('calendarList')
    def events(self): return CalendarCollection('events')
    def freebusy(self): return CalendarCollection('freebusy')


class API:
    def __init__(self, handler):
        self.handler, self.calls = handler, []

    def _legacy(self, request):
        values = deepcopy(request.values)
        method_id = request.methodId
        if method_id == 'gmail.users.messages.list':
            path, method = '/gmail/v1/users/me/messages', 'GET'
            values.pop('userId')
        elif method_id == 'gmail.users.messages.get':
            path, method = '/gmail/v1/users/me/messages/' + values.pop('id'), 'GET'
            values.pop('userId')
        elif method_id == 'gmail.users.threads.get':
            path, method = '/gmail/v1/users/me/threads/' + values.pop('id'), 'GET'
            values.pop('userId')
        elif method_id == 'gmail.users.labels.list':
            path, method = '/gmail/v1/users/me/labels', 'GET'
            values.pop('userId')
        elif method_id == 'calendar.calendarList.list':
            path, method = '/calendar/v3/users/me/calendarList', 'GET'
        elif method_id == 'calendar.calendarList.get':
            path, method = '/calendar/v3/users/me/calendarList/' + values.pop('calendarId'), 'GET'
        elif method_id == 'calendar.events.list':
            path, method = calendar.event_path(values.pop('calendarId')), 'GET'
        elif method_id == 'calendar.events.get':
            path, method = calendar.event_path(values.pop('calendarId'), values.pop('eventId')), 'GET'
        elif method_id == 'calendar.events.patch':
            path, method = calendar.event_path(values.pop('calendarId'), values.pop('eventId')), 'PATCH'
        elif method_id == 'calendar.events.insert':
            path, method = calendar.event_path(values.pop('calendarId')), 'POST'
        elif method_id == 'calendar.freebusy.query':
            path, method = '/calendar/v3/freeBusy', 'POST'
        else:
            raise AssertionError(method_id)
        kwargs = {'params': values}
        if method == 'PATCH':
            kwargs = {'params': {'sendUpdates': values.pop('sendUpdates')},
                      'json_body': values.pop('body'), 'headers': deepcopy(request.headers)}
        elif method == 'POST':
            kwargs = {'params': {key: value for key, value in values.items() if key != 'body'},
                      'json_body': values.get('body')}
        return method, path, kwargs

    def read(self, request):
        method, path, kwargs = self._legacy(request)
        self.calls.append((method, path, deepcopy(kwargs)))
        return self.handler(method, path, kwargs)

    def write(self, request, *, operation):
        self.assert_operation = operation
        method, path, kwargs = self._legacy(request)
        self.calls.append((method, path, deepcopy(kwargs)))
        return self.handler(method, path, kwargs)


def session(handler, account='receiver@example.com', profile='sample'):
    api = API(handler)
    return SimpleNamespace(source='google', profile=profile, account=account, api=api,
                           executor=api, gmail=Gmail(), calendar=Calendar())


def edit_options(**kwargs):
    return {'calendar': 'primary', 'event': 'e1', 'etag': '"v1"', 'scope': 'event', 'send_updates': 'none',
            'title': 'Updated planning', **kwargs}


def edit_session(raw=None, *, outcome='success'):
    saved = deepcopy(raw or event())
    def handler(method, path, kwargs):
        if 'calendarList/' in path:
            return {'id': 'owner@example.com', 'accessRole': 'owner', 'timeZone': 'America/Los_Angeles'}
        if method == 'PATCH':
            if outcome == 'conflict':
                raise GoogleError('CONFLICT', 'Changed elsewhere.')
            if outcome == 'unknown_unchanged':
                raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'Connection interrupted.')
            saved.update(calendar._apply_preview(saved, kwargs['json_body']))
            saved['etag'] = '"v2"'
            if outcome == 'unknown_applied':
                raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'Response lost.')
            if outcome == 'malformed':
                return {'id': 'wrong', 'etag': '"v2"'}
            if outcome == 'missing_etag':
                result = deepcopy(saved)
                del result['etag']
                return result
            return deepcopy(saved)
        return deepcopy(saved)
    return session(handler)


class DateTests(unittest.TestCase):
    def test_day_boundaries_span_dst_independently(self):
        start, end = common.interval('2026-03-08', '2026-03-09', 'America/Los_Angeles')
        self.assertEqual(end.timestamp() - start.timestamp(), 23 * 3600)
        self.assertEqual(common.utc(start), '2026-03-08T08:00:00Z')
        start, end = common.interval('2026-11-01', '2026-11-02', 'America/Los_Angeles')
        self.assertEqual(end.timestamp() - start.timestamp(), 25 * 3600)

    def test_invalid_dates_offsets_and_zones_fail(self):
        for a, b, tz in [('2026-02-30', '2026-03-01', 'UTC'), ('2026-09-01', '2026-10-01', None),
                         ('2026-09-01T09:00:00', None, None), ('2026-09-01T09:00:00-00:00', None, None),
                         ('2026-09-01T09:00:00+00:99', None, None), ('2026-09-01T09:00:00+24:00', None, None),
                         ('2026-09-02', '2026-09-01', 'UTC'), ('2026-09-01', '2026-09-02', 'Invalid/Zone'),
                         ('2026-09-01T09:00:00-08:00', None, 'America/Los_Angeles')]:
            with self.subTest(a=a, tz=tz), self.assertRaises(GoogleError):
                common.interval(a, b, tz)

    def test_skipped_local_date_and_calendar_fraction(self):
        with self.assertRaises(GoogleError):
            common.boundary('2011-12-30', 'Pacific/Apia')
        with self.assertRaises(GoogleError):
            common.interval('2026-09-14T09:00:00.123Z', '2026-09-15T09:00:00Z', calendar=True)

    def test_cursor_binds_account_profile_and_filters(self):
        context = {'account': 'a@example.com', 'profile': 'a', 'filters': ['x']}
        token = common.next_cursor('provider-token', context)
        self.assertEqual(common.cursor(token, context), 'provider-token')
        for changed in [{**context, 'account': 'b@example.com'}, {**context, 'profile': 'b'}, {**context, 'filters': ['y']}]:
            with self.assertRaises(GoogleError):
                common.cursor(token, changed)


class GmailTests(unittest.TestCase):
    def test_literal_combined_query_and_labels(self):
        result = gmail.validate_search({'after': '2026-09-01', 'before': '2026-09-14', 'timezone': 'America/Los_Angeles',
                                        'from': 'Sender@Example.com', 'to': 'receiver@example.com', 'keyword': 'flight reservation',
                                        'label': ['UNREAD', 'INBOX', 'INBOX']})
        self.assertIn('from:sender@example.com to:receiver@example.com "flight reservation"', result['query'])
        self.assertEqual(result['after'], '2026-09-01T07:00:00Z')
        self.assertEqual(result['labels'], ['INBOX', 'UNREAD'])
        self.assertNotIn('2026/', result['query'])
        for bad in [{'from': 'sender@example.com OR to:anyone'}, {'keyword': '" OR in:spam'}, {'label': ['INBOX OR UNREAD']}]:
            with self.assertRaises(GoogleError):
                gmail.validate_search(bad)

    def test_local_half_open_filter_and_internal_pagination(self):
        options = {'after': '2026-09-14T00:00:00Z', 'before': '2026-09-15T00:00:00Z', 'limit': 2}
        start = int(datetime(2026, 9, 14, tzinfo=timezone.utc).timestamp() * 1000)
        def handler(method, path, kwargs):
            if path.endswith('/messages'):
                token = kwargs['params'].get('pageToken')
                return {'messages': [{'id': 'm2'}, {'id': 'm3'}]} if token else {'messages': [{'id': 'm0'}, {'id': 'm1'}], 'nextPageToken': 'next'}
            mid = path.rsplit('/', 1)[-1]
            return message(mid, str({'m0': start - 1, 'm1': start, 'm2': start + 86400000 - 1, 'm3': start + 86400000}[mid]))
        # Second page honors the remaining requested result count. A boundary
        # exclusion can require a third page even though a provider page was full.
        def valid_handler(method, path, kwargs):
            if path.endswith('/messages') and kwargs['params'].get('pageToken'):
                return {'messages': [{'id': 'm2'}], 'nextPageToken': 'last'}
            return handler(method, path, kwargs)
        s = session(valid_handler)
        result = gmail.search(s, options)
        self.assertEqual([x['messageId'] for x in result['messages']], ['m1', 'm2'])
        self.assertFalse(result['coverage']['complete'])
        self.assertEqual(result['coverage']['pages'], 2)
        token = result['coverage']['nextPageToken']
        with self.assertRaises(GoogleError):
            gmail.search(session(valid_handler, account='other@example.com'), {**options, 'page_token': token})
        self.assertEqual([x for x in s.api.calls if x[1].endswith('/messages')][1][2]['params']['maxResults'], 1)

    def test_exact_exclusive_end_and_empty_results(self):
        stamp = int(datetime(2026, 9, 15, tzinfo=timezone.utc).timestamp() * 1000)
        s = session(lambda method, path, kw: {'messages': [{'id': 'm1'}]} if path.endswith('/messages') else message(stamp=str(stamp)))
        result = gmail.search(s, {'before': '2026-09-15T00:00:00Z'})
        self.assertEqual(result['messages'], [])
        self.assertTrue(result['coverage']['complete'])

    def test_nested_mime_plain_preference_headers_and_attachment(self):
        payload = {'mimeType': 'multipart/mixed', 'headers': message()['payload']['headers'], 'parts': [
            {'mimeType': 'multipart/alternative', 'parts': [
                {'mimeType': 'text/html', 'body': {'data': encoded('<p>HTML copy</p>')}},
                {'mimeType': 'text/plain', 'headers': [{'name': 'Content-Type', 'value': 'text/plain; charset=iso-8859-1'}],
                 'body': {'data': encoded('café', 'iso-8859-1')}}]},
            {'mimeType': 'message/rfc822', 'filename': 'forward.eml', 'parts': [
                {'mimeType': 'text/plain', 'body': {'data': encoded('Do not include attached message as body')}}], 'body': {'size': 100}}]}
        result = gmail.normalize_message(message(payload=payload), full=True)
        self.assertEqual(result['subject'], '会议')
        self.assertEqual(result['body'], 'café')
        self.assertEqual(result['attachments'][0]['filename'], 'forward.eml')
        self.assertFalse(result['warnings'])

    def test_html_only_removes_script_and_decodes_entities(self):
        p = {'mimeType': 'text/html', 'body': {'data': encoded('<head><style>bad</style></head><p>Hello &amp; 世界</p><script>evil()</script>')}}
        result = gmail.normalize_message(message(payload=p), full=True)
        self.assertEqual(result['body'], 'Hello & 世界')

    def test_bad_or_external_body_and_truncation_are_disclosed(self):
        for body in [{'data': '!not-base64!'}, {'attachmentId': 'large', 'size': 999}, {'data': encoded('x' * 41000)}]:
            value = gmail.normalize_message(message(payload={'mimeType': 'text/plain', 'body': body}), full=True)
            self.assertTrue(value['warnings'])
            self.assertLessEqual(len(value['body']), gmail.MAX_BODY)

    def test_malformed_hidden_html_reports_incomplete_body(self):
        for html in ['<p>Visible introduction</p><script>foo</div><p>hidden tail</p>',
                     '<p>Visible introduction</p><template><head></template></head><p>hidden tail</p>']:
            result = gmail.normalize_message(message(payload={'mimeType': 'text/html', 'body': {'data': encoded(html)}}), full=True)
            self.assertIn('Visible introduction', result['body'])
            self.assertTrue(any('incomplete' in x for x in result['warnings']))

    def test_thread_chronology_and_identifier_checks(self):
        s = session(lambda *a: {'id': 't1', 'messages': [message('m2', '2000'), message('m1', '1000')]})
        result = gmail.thread(s, 't1')
        self.assertEqual([x['messageId'] for x in result['messages']], ['m1', 'm2'])
        self.assertIn('outside', result['coverage']['context'])
        with self.assertRaises(GoogleError):
            gmail.read(session(lambda *a: message('another')), 'm1')

    def test_labels_are_normalized_without_mail_write(self):
        s = session(lambda *a: {'labels': [
            {'id': 'INBOX', 'name': 'Inbox', 'type': 'system', 'messagesTotal': 4, 'threadsUnread': 1},
        ]})
        result = gmail.labels(s)
        self.assertEqual(result['labels'][0]['labelId'], 'INBOX')
        self.assertEqual(result['labels'][0]['threadsUnread'], 1)
        self.assertTrue(result['coverage']['complete'])
        self.assertEqual([call[0] for call in s.api.calls], ['GET'])

    def test_no_mail_write_and_no_terminal_controls(self):
        s = session(lambda *a: message())
        gmail.read(s, 'm1')
        self.assertTrue(all(c[0] == 'GET' for c in s.api.calls))
        self.assertNotIn('\x1b', common.clean('hello\x1b[31m'))


class CalendarTests(unittest.TestCase):
    def test_calendar_list_uses_overlap_expansion_and_bound_cursor(self):
        def handler(method, path, kwargs):
            return {'items': [event()], 'nextPageToken': 'page2', 'accessRole': 'owner', 'timeZone': 'America/Los_Angeles'}
        s = session(handler)
        result = calendar.list_events(s, {'calendar': 'primary', 'after': '2026-09-14', 'before': '2026-09-15',
                                          'timezone': 'America/Los_Angeles', 'limit': 1})
        params = s.api.calls[0][2]['params']
        self.assertEqual(params['timeMin'], '2026-09-14T07:00:00Z')
        self.assertTrue(params['singleEvents'])
        self.assertEqual(params['orderBy'], 'startTime')
        self.assertFalse(result['coverage']['complete'])

    def test_edit_patch_preserves_unrelated_data_and_exact_etag(self):
        s = edit_session()
        result = calendar.edit(s, edit_options())
        writes = [x for x in s.api.calls if x[0] == 'PATCH']
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0][2]['json_body'], {'summary': 'Updated planning'})
        self.assertEqual(writes[0][2]['headers'], {'If-Match': '"v1"'})
        self.assertEqual(writes[0][2]['params'], {'sendUpdates': 'none'})
        self.assertEqual(result['event']['description'], 'Keep me')
        self.assertEqual(result['event']['etag'], '"v2"')

    def test_dry_run_has_no_write(self):
        s = edit_session()
        result = calendar.edit(s, edit_options(dry_run=True))
        self.assertTrue(result['dryRun'])
        self.assertEqual(result['before']['summary'], 'Planning')
        self.assertEqual(result['after']['summary'], 'Updated planning')
        self.assertFalse(any(x[0] != 'GET' for x in s.api.calls))

    def test_attendee_changes_preserve_response_objects(self):
        s = edit_session()
        calendar.edit(s, edit_options(add_attendee=['new@example.com', 'old@example.com'], remove_attendee=['remove@example.com']))
        body = next(x[2]['json_body'] for x in s.api.calls if x[0] == 'PATCH')
        self.assertEqual(body['attendees'][0], event()['attendees'][0])
        self.assertEqual(body['attendees'][1], {'email': 'new@example.com'})
        self.assertEqual(len(body['attendees']), 2)

    def test_omitted_attendees_and_organizer_removal_fail(self):
        raw = event(); raw['attendeesOmitted'] = True
        with self.assertRaises(GoogleError):
            calendar.edit(edit_session(raw), edit_options(add_attendee=['new@example.com']))
        with self.assertRaises(GoogleError):
            calendar.edit(edit_session(), edit_options(remove_attendee=['owner@example.com']))

    def test_all_day_conversion_clears_timed_fields(self):
        s = edit_session()
        result = calendar.edit(s, edit_options(start='2026-09-14', end='2026-09-16'))
        body = next(x[2]['json_body'] for x in s.api.calls if x[0] == 'PATCH')
        self.assertIsNone(body['start']['dateTime'])
        self.assertIsNone(body['start']['timeZone'])
        self.assertEqual(result['event']['start'], {'date': '2026-09-14'})
        raw = event(); raw['start'] = {'date': '2026-09-14'}; raw['end'] = {'date': '2026-09-15'}
        s = edit_session(raw)
        result = calendar.edit(s, edit_options(start='2026-09-14T09:00:00-07:00', end='2026-09-14T10:00:00-07:00', timezone='America/Los_Angeles'))
        self.assertNotIn('date', result['event']['start'])

    def test_invalid_time_zone_scope_and_empty_patch(self):
        cases = [edit_options(start='2026-09-14T10:00:00-07:00'),
                 edit_options(start='2026-09-14T10:00:00-07:00', end='2026-09-14T09:00:00-07:00'),
                 edit_options(start='2026-09-14T09:00:00-08:00', end='2026-09-14T10:00:00-08:00', timezone='America/Los_Angeles'),
                 edit_options(scope=None), edit_options(title=None), edit_options(send_updates=None)]
        for value in cases:
            with self.subTest(value=value), self.assertRaises(GoogleError):
                calendar.validate_edit(value)

    def test_recurrence_explicit_and_no_series_time_shift(self):
        raw = event(); raw['recurrence'] = ['RRULE:FREQ=WEEKLY']
        with self.assertRaises(GoogleError):
            calendar.edit(edit_session(raw), edit_options())
        s = edit_session(raw)
        calendar.edit(s, edit_options(scope='series'))
        self.assertEqual(sum(x[0] == 'PATCH' for x in s.api.calls), 1)
        with self.assertRaises(GoogleError):
            calendar.edit(edit_session(raw), edit_options(scope='series', start='2026-09-14', end='2026-09-15'))
        instance = event(); instance['recurringEventId'] = 'parent'; instance['originalStartTime'] = deepcopy(instance['start'])
        calendar.edit(edit_session(instance), edit_options(scope='instance'))
        with self.assertRaises(GoogleError):
            calendar.edit(edit_session(instance), edit_options(scope='series'))

    def test_stale_etag_no_patch_and_412_no_replay(self):
        for s in (edit_session({**event(), 'etag': '"new"'}), edit_session(outcome='conflict')):
            with self.assertRaises(GoogleError) as caught:
                calendar.edit(s, edit_options())
            self.assertEqual(caught.exception.code, 'CONFLICT')
            self.assertLessEqual(sum(x[0] == 'PATCH' for x in s.api.calls), 1)
        self.assertEqual(sum(x[0] == 'GET' for x in s.api.calls), 2)

    def test_uncertain_write_one_reconciliation_and_no_replay(self):
        for outcome, status in [('unknown_applied', 'intended_values_observed'), ('unknown_unchanged', 'unchanged'),
                                ('malformed', 'intended_values_observed'), ('missing_etag', 'intended_values_observed')]:
            s = edit_session(outcome=outcome)
            with self.subTest(outcome=outcome), self.assertRaises(GoogleError) as caught:
                calendar.edit(s, edit_options())
            self.assertEqual(caught.exception.code, 'WRITE_OUTCOME_UNKNOWN')
            self.assertEqual(caught.exception.details['reconciliation']['status'], status)
            self.assertEqual([x[0] for x in s.api.calls], ['GET', 'GET', 'PATCH', 'GET'])

    def test_special_cancelled_and_read_only_events_rejected(self):
        for field, value in [('status', 'cancelled'), ('eventType', 'outOfOffice')]:
            with self.assertRaises(GoogleError):
                calendar.edit(edit_session({**event(), field: value}), edit_options())
        with self.assertRaises(GoogleError):
            calendar.prepare_edit(event(), {'accessRole': 'reader'}, edit_options())

    def test_ids_encoded_and_bad_links_omitted(self):
        self.assertIn('shared%2Bcal%40example.com', calendar.event_path('shared+cal@example.com', 'event/with?chars'))
        self.assertTrue(calendar.event_path('primary', '../e').endswith('..%2Fe'))
        self.assertIsNone(calendar.safe_link('javascript:alert(1)'))
        self.assertIsNone(calendar.safe_link('https://evil.example/event'))

    def test_freebusy_preserves_per_calendar_errors(self):
        def handler(method, path, kwargs):
            self.assertEqual(path, '/calendar/v3/freeBusy')
            return {'calendars': {
                'primary': {'busy': [{'start': '2026-09-14T16:00:00Z', 'end': '2026-09-14T17:00:00Z'}]},
                'missing@example.com': {'errors': [{'domain': 'global', 'reason': 'notFound'}]},
            }}
        s = session(handler)
        result = calendar.freebusy(s, {'calendar': ['primary', 'missing@example.com'],
                                       'after': '2026-09-14', 'before': '2026-09-15',
                                       'timezone': 'America/Los_Angeles'})
        self.assertEqual(result['coverage'], {'requested': 2, 'returned': 2, 'errors': 1, 'complete': False})
        self.assertEqual(result['calendars'][1]['errors'][0]['reason'], 'notFound')
        self.assertEqual(s.api.calls[0][0], 'POST')

    def test_create_uses_stable_id_one_insert_and_reconciles_unknown_once(self):
        saved = None
        def handler(method, path, kwargs):
            nonlocal saved
            if 'calendarList/' in path:
                return {'id': 'owner@example.com', 'accessRole': 'owner', 'timeZone': 'America/Los_Angeles'}
            if method == 'POST':
                saved = {**deepcopy(kwargs['json_body']), 'etag': '"v1"', 'status': 'confirmed', 'eventType': 'default',
                         'organizer': {'email': 'owner@example.com'},
                         'htmlLink': 'https://www.google.com/calendar/event?eid=synthetic'}
                raise GoogleError('WRITE_OUTCOME_UNKNOWN', 'Synthetic response loss.')
            return deepcopy(saved)
        s = session(handler)
        options = {'calendar': 'primary', 'title': 'Created planning',
                   'start': '2026-09-14T09:00:00-07:00', 'end': '2026-09-14T10:00:00-07:00',
                   'timezone': 'America/Los_Angeles', 'attendee': ['guest@example.com'],
                   'send_updates': 'all', 'event_id': 'abcde12345'}
        with self.assertRaises(GoogleError) as caught:
            calendar.create(s, options)
        self.assertEqual(caught.exception.code, 'WRITE_OUTCOME_UNKNOWN')
        self.assertEqual(caught.exception.details['eventId'], 'abcde12345')
        self.assertEqual(caught.exception.details['reconciliation']['status'], 'intended_values_observed')
        self.assertEqual([call[0] for call in s.api.calls], ['GET', 'POST', 'GET'])

    def test_create_dry_run_validates_access_without_insert(self):
        s = session(lambda *a: {'id': 'owner@example.com', 'accessRole': 'owner'})
        result = calendar.create(s, {'calendar': 'primary', 'title': 'Private hold',
                                     'start': '2026-09-14', 'end': '2026-09-15',
                                     'send_updates': 'none', 'dry_run': True})
        self.assertTrue(result['dryRun'])
        self.assertRegex(result['eventId'], r'^[a-v0-9]{32}$')
        self.assertEqual([call[0] for call in s.api.calls], ['GET'])


if __name__ == '__main__':
    unittest.main()
