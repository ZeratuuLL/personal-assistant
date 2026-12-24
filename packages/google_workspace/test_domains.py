"""Date intervals, Gmail queries and message decoding, and calendar argument checks."""
import base64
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


def edit_options(**kwargs):
    return {'calendar': 'primary', 'event': 'e1', 'etag': '"v1"', 'scope': 'event', 'send_updates': 'none',
            'title': 'Updated planning', **kwargs}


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


class CalendarTests(unittest.TestCase):
    def test_invalid_time_zone_scope_and_empty_patch(self):
        cases = [edit_options(start='2026-09-14T10:00:00-07:00'),
                 edit_options(start='2026-09-14T10:00:00-07:00', end='2026-09-14T09:00:00-07:00'),
                 edit_options(start='2026-09-14T09:00:00-08:00', end='2026-09-14T10:00:00-08:00', timezone='America/Los_Angeles'),
                 edit_options(scope=None), edit_options(title=None), edit_options(send_updates=None)]
        for value in cases:
            with self.subTest(value=value), self.assertRaises(GoogleError):
                calendar.validate_edit(value)

    def test_ids_encoded_and_bad_links_omitted(self):
        self.assertIn('shared%2Bcal%40example.com', calendar.event_path('shared+cal@example.com', 'event/with?chars'))
        self.assertTrue(calendar.event_path('primary', '../e').endswith('..%2Fe'))
        self.assertIsNone(calendar.safe_link('javascript:alert(1)'))
        self.assertIsNone(calendar.safe_link('https://evil.example/event'))


if __name__ == '__main__':
    unittest.main()
