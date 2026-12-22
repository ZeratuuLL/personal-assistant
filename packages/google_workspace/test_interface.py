"""Requests built by the generated SDK and the results made from one Google reply."""
from copy import deepcopy
import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httplib2
from googleapiclient.discovery import build

from packages.google_workspace import cli, operations


START = '2026-09-14T09:00:00-07:00'
END = '2026-09-14T10:00:00-07:00'


class FixtureHttp:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def request(self, uri, method='GET', body=None, headers=None, **kwargs):
        self.calls.append({'uri': uri, 'method': method, 'body': body, 'headers': dict(headers or {})})
        response = self.responses.pop(0)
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


if __name__ == '__main__':
    unittest.main()
