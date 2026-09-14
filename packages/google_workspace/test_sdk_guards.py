"""Regression guards retained across the official SDK transport migration."""
import gzip
import unittest

import httpx

from packages.google_workspace.errors import GoogleError
from packages.google_workspace.transport import ApiClient, Deadline, MAX_API_RESPONSE


class Chunks(httpx.SyncByteStream):
    def __init__(self, values):
        self.values = values

    def __iter__(self):
        yield from self.values


class SdkGuardTests(unittest.TestCase):
    def perform(self, handler, *, write=False, deadline=None):
        with ApiClient('synthetic-token', transport=httpx.MockTransport(handler), deadline=deadline) as api:
            if write:
                request = api.calendar.events().patch(calendarId='primary', eventId='synthetic', body={'summary': 'Synthetic'})
                request.headers['If-Match'] = '"synthetic"'
                return api.write(request, operation='calendar.events.patch')
            return api.read(api.gmail.users().getProfile(userId='me'))

    def test_provider_errors_remain_actionable_and_redacted(self):
        for status, reason, code in [
            (401, '', 'TOKEN_REJECTED'),
            (403, 'insufficientPermissions', 'SCOPE_REQUIRED'),
            (403, 'accessNotConfigured', 'API_DISABLED'),
            (403, '', 'ACCESS_DENIED'),
            (404, '', 'NOT_FOUND'),
            (429, '', 'RATE_LIMITED'),
            (500, '', 'PROVIDER_ERROR'),
        ]:
            calls = []

            def handler(request):
                calls.append(request)
                return httpx.Response(status, json={'error': {'message': 'private-provider-body', 'errors': [{'reason': reason}]}}, request=request)

            with self.subTest(status=status, reason=reason), self.assertRaises(GoogleError) as caught:
                self.perform(handler)
            self.assertEqual(caught.exception.code, code)
            self.assertEqual(len(calls), 1)
            self.assertNotIn('private-provider-body', str(caught.exception))
            self.assertNotIn('synthetic-token', str(caught.exception))

    def test_redirects_are_never_followed(self):
        calls = []

        def handler(request):
            calls.append(request)
            return httpx.Response(302, headers={'location': 'https://untrusted.invalid/'}, request=request)

        with self.assertRaises(GoogleError) as caught:
            self.perform(handler)
        self.assertEqual(caught.exception.code, 'PROVIDER_ERROR')
        self.assertEqual(len(calls), 1)

    def test_decoded_and_streamed_responses_are_bounded_without_length_header(self):
        expanded = b' ' * (MAX_API_RESPONSE + 1)
        for compressed in (False, True):
            for write in (False, True):
                def handler(request):
                    payload = gzip.compress(expanded) if compressed else expanded
                    headers = {'content-type': 'application/json'}
                    if compressed:
                        headers['content-encoding'] = 'gzip'
                    return httpx.Response(200, headers=headers, stream=Chunks([payload]), request=request)

                with self.subTest(compressed=compressed, write=write), self.assertRaises(GoogleError) as caught:
                    self.perform(handler, write=write)
                self.assertEqual(caught.exception.code, 'WRITE_OUTCOME_UNKNOWN' if write else 'INVALID_RESPONSE')

    def test_nonfinite_json_never_becomes_a_success(self):
        for literal in (b'NaN', b'Infinity', b'-Infinity', b'1e999'):
            for write in (False, True):
                calls = []

                def handler(request):
                    calls.append(request)
                    return httpx.Response(200, content=b'{"nested":{"value":' + literal + b'}}', request=request)

                with self.subTest(literal=literal, write=write):
                    with self.assertRaises(GoogleError) as caught:
                        self.perform(handler, write=write)
                    self.assertEqual(caught.exception.code, 'WRITE_OUTCOME_UNKNOWN' if write else 'INVALID_RESPONSE')
                    self.assertEqual(len(calls), 1)

    def test_total_deadline_after_dispatch_preserves_write_uncertainty(self):
        for write in (False, True):
            now = [0.0]
            deadline = Deadline(1, clock=lambda: now[0])
            calls = []

            def handler(request):
                calls.append(request)
                now[0] = 2.0
                return httpx.Response(200, stream=Chunks([b'{}']), request=request)

            with self.subTest(write=write), self.assertRaises(GoogleError) as caught:
                self.perform(handler, write=write, deadline=deadline)
            self.assertEqual(caught.exception.code, 'WRITE_OUTCOME_UNKNOWN' if write else 'DEADLINE_EXCEEDED')
            self.assertEqual(len(calls), 1)

    def test_request_budget_is_shared_across_generated_resources(self):
        calls = []

        def handler(request):
            calls.append(request)
            return httpx.Response(200, json={}, request=request)

        with ApiClient('synthetic-token', transport=httpx.MockTransport(handler), deadline=Deadline(max_requests=1)) as api:
            api.read(api.gmail.users().getProfile(userId='me'))
            with self.assertRaises(GoogleError) as caught:
                api.read(api.calendar.calendarList().list())
        self.assertEqual(caught.exception.code, 'REQUEST_LIMIT')
        self.assertEqual(len(calls), 1)


if __name__ == '__main__':
    unittest.main()
