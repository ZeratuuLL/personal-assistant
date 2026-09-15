"""Interface regressions using real generated SDK requests, without live Google access."""
from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
import io
import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httplib2
from googleapiclient.discovery import build

from packages.google_workspace import cli, compat, operations, schema
from packages.google_workspace.errors import GoogleError


START = '2026-09-14T09:00:00-07:00'
END = '2026-09-14T10:00:00-07:00'
SELECTION = ['--source', 'google', '--profile', 'synthetic']


class FixtureHttp:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def request(self, uri, method='GET', body=None, headers=None, **kwargs):
        self.calls.append({'uri': uri, 'method': method, 'body': body, 'headers': dict(headers or {})})
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return httplib2.Response({'status': '200', 'content-type': 'application/json'}), json.dumps(response).encode()


class FixtureApi:
    def __init__(self, responses):
        self.http = FixtureHttp(responses)
        self.gmail = build('gmail', 'v1', http=self.http, static_discovery=True, cache_discovery=False)
        self.calendar = build('calendar', 'v3', http=self.http, static_discovery=True, cache_discovery=False)
        self.writes = []

    def read(self, request):
        return request.execute(http=self.http, num_retries=0)

    def write(self, request, *, operation):
        self.writes.append(operation)
        return request.execute(http=self.http, num_retries=0)


def session(responses):
    return SimpleNamespace(source='google', profile='synthetic', account='owner@example.com', api=FixtureApi(responses))


def create_options(**kwargs):
    return {'calendar': 'primary', 'title': 'Design discussion', 'start': START, 'end': END,
            'timezone': 'America/Los_Angeles', 'send_updates': 'all', 'event_id': 'abcde12345',
            'attendee': ['guest@example.com'], **kwargs}


def busy_response(calendars):
    return {'timeMin': '2026-09-14T16:00:00Z', 'timeMax': '2026-09-14T17:00:00Z', 'calendars': calendars}


class AncillarySdkTests(unittest.TestCase):
    def test_labels_real_sdk_request_and_normalized_text(self):
        selected = session([{'labels': [{'id': 'Label_123', 'name': 'Travel', 'type': 'user'}]}])
        result = cli._execute(selected, {'group': 'gmail', 'action': 'labels'})
        self.assertIn('Travel | ID: Label_123', cli.render(result))
        call = selected.api.http.calls[0]
        self.assertEqual(call['method'], 'GET')
        self.assertEqual(urlsplit(call['uri']).path, '/gmail/v1/users/me/labels')
        self.assertTrue(result['coverage']['complete'])

    def test_freebusy_real_sdk_logical_read_and_partial_coverage(self):
        selected = session([busy_response({'primary': {'busy': []}, 'denied@example.com': {'errors': [{'domain': 'global', 'reason': 'notFound'}]}})])
        result = operations.freebusy(selected, {'calendar': ['primary', 'denied@example.com', 'missing@example.com'], 'after': START, 'before': END})
        call = selected.api.http.calls[0]
        self.assertEqual(call['method'], 'POST')
        self.assertEqual(urlsplit(call['uri']).path, '/calendar/v3/freeBusy')
        self.assertEqual(json.loads(call['body'])['items'][0], {'id': 'primary'})
        self.assertEqual(selected.api.writes, [])
        self.assertFalse(result['coverage']['complete'])
        self.assertEqual(result['coverage']['checked'], 1)
        self.assertEqual(result['calendars'][1]['availability'], 'unknown')
        rendered = cli.render(result)
        self.assertIn('denied@example.com: unknown availability', rendered)
        self.assertIn('notFound', rendered)

    def test_missing_busy_is_unknown_not_free(self):
        selected = session([busy_response({'primary': {}})])
        result = operations.freebusy(selected, {'calendar': ['primary'], 'after': START, 'before': END})
        self.assertFalse(result['coverage']['complete'])
        self.assertEqual(result['calendars'][0]['errors'][0]['reason'], 'busy_intervals_not_returned')
        self.assertNotIn('No busy intervals', cli.render(result))

    def test_wrong_or_missing_interval_cannot_claim_coverage(self):
        for values in ({}, {'timeMin': '2026-09-14T16:30:00Z', 'timeMax': '2026-09-14T17:00:00Z'}):
            selected = session([{**values, 'calendars': {'primary': {'busy': []}}}])
            with self.subTest(values=values), self.assertRaises(GoogleError) as result:
                operations.freebusy(selected, {'calendar': ['primary'], 'after': START, 'before': END})
            self.assertEqual(result.exception.code, 'INVALID_RESPONSE')

    def test_create_sdk_body_meet_and_deliberate_notifications(self):
        options = create_options(google_meet=True)
        body = operations.validate_create(options)
        response = {**deepcopy(body), 'etag': '"etag"', 'hangoutLink': 'https://meet.google.com/aaa-bbbb-ccc'}
        response['conferenceData']['createRequest']['status'] = {'statusCode': 'success'}
        selected = session([response])
        with patch.object(operations.calendar, 'calendar_info', return_value={'accessRole': 'owner'}):
            result = operations.create(selected, options, body=body)
        call = selected.api.http.calls[0]
        self.assertEqual(selected.api.writes, ['calendar.events.insert'])
        self.assertEqual(call['method'], 'POST')
        self.assertEqual(urlsplit(call['uri']).path, '/calendar/v3/calendars/primary/events')
        self.assertEqual(parse_qs(urlsplit(call['uri']).query)['sendUpdates'], ['all'])
        self.assertEqual(parse_qs(urlsplit(call['uri']).query)['conferenceDataVersion'], ['1'])
        self.assertEqual(json.loads(call['body']), body)
        self.assertEqual(result['googleMeet']['link'], 'https://meet.google.com/aaa-bbbb-ccc')
        self.assertIn('Event creation confirmed.', cli.render(result))

    def test_dry_run_and_denied_access_never_insert(self):
        selected = session([])
        with patch.object(operations.calendar, 'calendar_info', return_value={'accessRole': 'owner'}):
            result = operations.create(selected, create_options(dry_run=True, google_meet=True))
        self.assertTrue(result['dryRun'])
        self.assertIn('requestId', result['request']['conferenceData']['createRequest'])
        self.assertIn('Preview only; no event created.', cli.render(result))
        self.assertEqual(selected.api.writes, [])
        with patch.object(operations.calendar, 'calendar_info', return_value={'accessRole': 'reader'}), self.assertRaises(GoogleError) as raised:
            operations.create(selected, create_options())
        self.assertEqual(raised.exception.code, 'ACCESS_DENIED')
        self.assertEqual(selected.api.writes, [])

    def test_uncertain_creation_single_insert_single_get_stable_identity(self):
        options = create_options()
        body = operations.validate_create(options)
        observed = {**body, 'etag': '"created"'}
        for failure in (GoogleError('WRITE_OUTCOME_UNKNOWN', 'Ambiguous write.'), {'id': body['id']}):
            selected = session([failure, observed])
            with self.subTest(failure=failure), patch.object(operations.calendar, 'calendar_info', return_value={'accessRole': 'writer'}), self.assertRaises(GoogleError) as raised:
                operations.create(selected, options, body=body)
            self.assertEqual(raised.exception.code, 'WRITE_OUTCOME_UNKNOWN')
            self.assertEqual(raised.exception.details['eventId'], body['id'])
            self.assertEqual(raised.exception.details['reconciliation']['status'], 'intended_values_observed')
            self.assertEqual(selected.api.writes, ['calendar.events.insert'])
            self.assertEqual([x['method'] for x in selected.api.http.calls], ['POST', 'GET'])
            self.assertTrue(urlsplit(selected.api.http.calls[1]['uri']).path.endswith('/' + body['id']))

    def test_definite_rejection_never_reconciles_or_retries(self):
        selected = session([GoogleError('ACCESS_DENIED', 'Denied.')])
        with patch.object(operations.calendar, 'calendar_info', return_value={'accessRole': 'owner'}), self.assertRaises(GoogleError) as raised:
            operations.create(selected, create_options())
        self.assertEqual(raised.exception.code, 'ACCESS_DENIED')
        self.assertEqual(len(selected.api.http.calls), 1)


class InterfaceTests(unittest.TestCase):
    def call(self, args):
        output, errors = io.StringIO(), io.StringIO()
        with redirect_stdout(output), redirect_stderr(errors):
            try:
                code = cli.main(args)
            except SystemExit as result:
                code = result.code
        return code, output.getvalue(), errors.getvalue()

    def test_invalid_typed_inputs_fail_before_session(self):
        cases = [
            ['calendar', 'freebusy', *SELECTION, '--calendar', 'primary', '--after', END, '--before', START],
            ['calendar', 'create', *SELECTION, '--calendar', 'primary', '--title', 'Test', '--start', START, '--end', END],
            ['calendar', 'create', *SELECTION, '--calendar', 'primary', '--title', 'Test', '--start', START, '--end', END, '--send-updates', 'none', '--attendee', 'not an email'],
            ['calendar', 'create', *SELECTION, '--calendar', 'primary', '--title', 'Test', '--start', '2026-09-14', '--end', '2026-09-15', '--timezone', 'UTC', '--send-updates', 'none'],
            ['gmail', 'labels', '--source', 'google', '--profile', '../another'],
        ]
        with patch('packages.google_workspace.session.with_session') as auth:
            for args in cases:
                with self.subTest(args=args):
                    self.assertNotEqual(self.call(args)[0], 0)
            auth.assert_not_called()

    def test_local_schema_help_version_never_authenticates(self):
        with patch('packages.google_workspace.session.with_session') as auth:
            for args in ([ '--version'], ['schema', '--help'], ['schema', 'calendar.events.insert', '--resolve-refs'], ['raw', 'schema', '--help'], ['raw', '--version'], ['raw', 'schema', 'gmail.MessagePart', '--resolve-refs']):
                with self.subTest(args=args):
                    code, output, error = self.call(args)
                    self.assertEqual(code, 0, error)
                    self.assertTrue(output)
            auth.assert_not_called()

    def test_all_pinned_methods_and_schemas_are_locally_addressable(self):
        from googleapiclient.discovery_cache import get_static_doc
        for service, version in [('gmail', 'v1'), ('calendar', 'v3')]:
            document = json.loads(get_static_doc(service, version))
            for name, value in document['schemas'].items():
                self.assertEqual(schema.definition(service + '.' + name), value)

            def inspect(value, path):
                for name, method in value.get('methods', {}).items():
                    self.assertEqual(schema.definition(path + '.' + name), method)
                for name, resource in value.get('resources', {}).items():
                    inspect(resource, path + '.' + name)
            inspect(document, service)
        recursive = schema.definition('gmail.MessagePart', resolve_refs=True)
        self.assertIn('x-reference-cycle', json.dumps(recursive))
        with self.assertRaises(GoogleError):
            schema._resolve({'$ref': 'A'}, {'A': {'one': {'$ref': 'B'}, 'two': {'$ref': 'B'}}, **{chr(66 + i): {'one': {'$ref': chr(67 + i)}, 'two': {'$ref': chr(67 + i)}} for i in range(18)}})

    def test_unsupported_and_malformed_legacy_inputs_never_authenticate(self):
        cases = [
            ['gmail', 'users', 'messages', 'list'], ['auth', 'export'], ['auth', 'logout'],
            ['calendar', 'events', 'insert', '--params', '{"calendarId":"primary"}', '--json', '{}'],
            ['calendar', 'events', 'insert', '--params', '{"calendarId":"primary","sendUpdates":"none"}', '--json', '{"summary":"x","eventType":"outOfOffice"}'],
            ['calendar', 'freebusy', 'query', '--json', '{"timeMin":NaN}'],
            ['calendar', 'freebusy', 'query', '--json', '{"timeMin":1e999}'],
            ['calendar', 'freebusy', 'query', '--json', '{"items":[],"items":[]}'],
            ['calendar', 'freebusy', 'query', '--json', '{"items":' + '[' * 20 + '[]' + ']' * 20 + '}'],
            ['gmail', 'users', 'labels', 'list', '--params', '{"userId":"other@example.com"}'],
        ]
        with patch('packages.google_workspace.session.with_session') as auth:
            for args in cases:
                with self.subTest(args=args):
                    code, _, error = self.call(['raw', *SELECTION, *args])
                    self.assertNotEqual(code, 0)
                    self.assertNotIn('INTERNAL_ERROR', error)
            auth.assert_not_called()

    def test_legacy_successful_responses_retain_raw_shape(self):
        options = create_options()
        body = operations.validate_create(options)
        cases = [
            (['gmail', 'users', 'labels', 'list', '--params', '{"userId":"me"}'], {'labels': [{'id': 'INBOX', 'name': 'INBOX', 'type': 'system'}]}),
            (['calendar', 'freebusy', 'query', '--json', json.dumps({'timeMin': START, 'timeMax': END, 'items': [{'id': 'primary'}]})], busy_response({'primary': {'busy': []}})),
            (['calendar', 'events', 'insert', '--params', '{"calendarId":"primary","sendUpdates":"all"}', '--json', json.dumps(body)], {**body, 'etag': '"ok"'}),
        ]
        for args, response in cases:
            selected = session([response])
            with self.subTest(args=args), patch('packages.google_workspace.session.with_session', side_effect=lambda source, profile, callback: callback(selected)) as auth, patch.object(operations.calendar, 'calendar_info', return_value={'accessRole': 'owner'}):
                code, output, error = self.call(['raw', *SELECTION, *args])
            self.assertEqual(code, 0, error)
            self.assertEqual(json.loads(output), response)
            self.assertEqual(auth.call_args.args[:2], ('google', 'synthetic'))

    def test_legacy_recurrence_and_meet_allowlist(self):
        body = operations.validate_create(create_options())
        body['recurrence'] = ['RRULE:FREQ=WEEKLY;COUNT=3;BYDAY=MO']
        body['conferenceData'] = {'createRequest': {'conferenceSolutionKey': {'type': 'hangoutsMeet'}}}
        value = operations.validate_create_body('primary', body, 'none')
        self.assertTrue(value['conferenceData']['createRequest']['requestId'])
        for key, bad in [('organizer', {'email': 'other@example.com'}), ('eventType', 'outOfOffice'), ('attendees', [{'email': 'guest@example.com', 'responseStatus': 'accepted'}]), ('recurrence', ['DTSTART:20260914T160000Z']), ('recurrence', ['RRULE:FREQ=WEEKLY;BYDAY=ZZ']), ('recurrence', ['RRULE:FREQ=MONTHLY;BYMONTHDAY=0']), ('recurrence', ['RDATE:20260230T160000Z']), ('start', {'dateTime': START, 'timeZone': False})]:
            with self.subTest(key=key), self.assertRaises(GoogleError):
                operations.validate_create_body('primary', {**body, key: bad}, 'none')

    def test_existing_mail_and_calendar_plain_text_survives(self):
        mail = {'operation': 'gmail.read', 'message': {'subject': 'Travel', 'from': 'sender@example.com', 'to': 'owner@example.com', 'receivedAt': START, 'messageId': 'msg', 'threadId': 'thread', 'body': 'Hello 日本語'}}
        self.assertIn('Hello 日本語', cli.render(mail))
        event = operations.calendar.normalize_event(operations.validate_create(create_options()))
        self.assertIn('Design discussion', cli.render({'operation': 'calendar.get', 'event': event}))


if __name__ == '__main__':
    unittest.main()
