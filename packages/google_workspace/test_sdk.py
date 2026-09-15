"""Synthetic wire-level regressions for the pinned generated Google SDK."""

import json
import unittest
from urllib.parse import parse_qs

import httpx
from googleapiclient.http import HttpRequest

from packages.google_workspace.errors import GoogleError
from packages.google_workspace.transport import ApiClient, Deadline, MAX_API_RESPONSE


TOKEN = "synthetic-access-token-never-sent-to-google"


def response(request, status=200, value=None, *, content=None, headers=None):
    if content is None:
        content = json.dumps({} if value is None else value).encode()
    return httpx.Response(
        status, content=content,
        headers={"content-type": "application/json", **(headers or {})},
        request=request,
    )


class SdkTransportTests(unittest.TestCase):
    def client(self, handler):
        return ApiClient(TOKEN, transport=httpx.MockTransport(handler))

    def test_static_resources_use_fixed_hosts_and_apply_frozen_token(self):
        seen = []

        def handler(request):
            seen.append(request)
            if request.url.host == "gmail.googleapis.com":
                return response(request, value={"emailAddress": "synthetic@example.com"})
            return response(request, value={"items": []})

        with self.client(handler) as api:
            profile = api.read(api.gmail.users().getProfile(userId="me"))
            calendars = api.read(api.calendar.calendarList().list(maxResults=1))
        self.assertEqual(profile["emailAddress"], "synthetic@example.com")
        self.assertEqual(calendars, {"items": []})
        self.assertEqual([request.url.host for request in seen], ["gmail.googleapis.com", "www.googleapis.com"])
        self.assertTrue(all(request.url.scheme == "https" for request in seen))
        self.assertTrue(all(request.headers["authorization"] == f"Bearer {TOKEN}" for request in seen))
        self.assertTrue(all("access_token" not in str(request.url) for request in seen))

    def test_long_generated_get_override_remains_a_logical_read(self):
        seen = []

        def handler(request):
            seen.append(request)
            return response(request, value={"messages": []})

        with self.client(handler) as api:
            value = api.read(api.gmail.users().messages().list(userId="me", q="x" * 3000))
        self.assertEqual(value, {"messages": []})
        self.assertEqual(len(seen), 1)
        request = seen[0]
        self.assertEqual(request.method, "POST")
        self.assertEqual(request.headers["x-http-method-override"], "GET")
        self.assertEqual(request.url.host, "gmail.googleapis.com")
        self.assertEqual(parse_qs(request.content.decode())["q"], ["x" * 3000])
        self.assertNotIn(TOKEN, request.content.decode())

    def test_conditional_patch_preserves_if_match_exactly(self):
        seen = []

        def handler(request):
            seen.append(request)
            return response(request, value={"id": "event-1", "etag": '"v2"'})

        with self.client(handler) as api:
            request = api.calendar.events().patch(
                calendarId="primary", eventId="event-1", sendUpdates="none",
                body={"summary": "Changed"},
            )
            request.headers["If-Match"] = '"v1"'
            value = api.write(request, operation="calendar.events.patch")
        self.assertEqual(value["etag"], '"v2"')
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0].method, "PATCH")
        self.assertEqual(seen[0].headers["if-match"], '"v1"')
        self.assertEqual(json.loads(seen[0].content), {"summary": "Changed"})

    def test_patch_conflict_and_definite_auth_failure_are_not_retried(self):
        for status, code in [(412, "CONFLICT"), (401, "TOKEN_REJECTED")]:
            calls = []

            def handler(request, selected=status):
                calls.append(request)
                return response(request, selected, {"error": {"message": "synthetic"}})

            with self.subTest(status=status), self.client(handler) as api:
                request = api.calendar.events().patch(
                    calendarId="primary", eventId="event-1", sendUpdates="none", body={"summary": "Changed"},
                )
                request.headers["If-Match"] = '"v1"'
                with self.assertRaises(GoogleError) as caught:
                    api.write(request, operation="calendar.events.patch")
                self.assertEqual(caught.exception.code, code)
                self.assertEqual(len(calls), 1)
                self.assertNotIn(TOKEN, str(caught.exception))

    def test_write_500_network_and_bad_success_are_uncertain_without_retry(self):
        cases = {
            "server": lambda request: response(request, 500, {"error": {"message": "synthetic"}}),
            "network": lambda request: (_ for _ in ()).throw(httpx.ConnectError("synthetic", request=request)),
            "malformed": lambda request: response(request, content=b"not-json"),
            "oversized": lambda request: response(
                request, content=b"{}", headers={"content-length": str(MAX_API_RESPONSE + 1)},
            ),
        }
        for name, result in cases.items():
            calls = []

            def handler(request, selected=result):
                calls.append(request)
                return selected(request)

            with self.subTest(name=name), self.client(handler) as api:
                request = api.calendar.events().insert(
                    calendarId="primary", sendUpdates="none",
                    body={"id": "stable-event-id", "summary": "Synthetic", "start": {"date": "2026-09-14"},
                          "end": {"date": "2026-09-15"}},
                )
                with self.assertRaises(GoogleError) as caught:
                    api.write(request, operation="calendar.events.insert")
                self.assertEqual(caught.exception.code, "WRITE_OUTCOME_UNKNOWN")
                self.assertEqual(len(calls), 1)

    def test_nonfinite_success_json_is_never_accepted(self):
        for literal in (b"NaN", b"Infinity", b"-Infinity", b"1e999"):
            for write in (False, True):
                calls = []

                def handler(request, value=literal):
                    calls.append(request)
                    return response(request, content=b'{"nested":{"value":' + value + b'}}')

                with self.subTest(literal=literal, write=write), self.client(handler) as api:
                    with self.assertRaises(GoogleError) as caught:
                        if write:
                            request = api.calendar.events().patch(
                                calendarId="primary", eventId="event-1", body={"summary": "Changed"},
                            )
                            request.headers["If-Match"] = '"v1"'
                            api.write(request, operation="calendar.events.patch")
                        else:
                            api.read(api.gmail.users().getProfile(userId="me"))
                    self.assertEqual(
                        caught.exception.code,
                        "WRITE_OUTCOME_UNKNOWN" if write else "INVALID_RESPONSE",
                    )
                    self.assertEqual(len(calls), 1)

    def test_freebusy_post_is_read_and_insert_is_explicit_write(self):
        seen = []

        def handler(request):
            seen.append(request)
            if request.url.path.endswith("/freeBusy"):
                return response(request, value={"calendars": {"primary": {"busy": []}}})
            return response(request, value={"id": "stable-event-id", "etag": '"v1"'})

        with self.client(handler) as api:
            busy = api.read(api.calendar.freebusy().query(body={
                "timeMin": "2026-09-14T00:00:00Z", "timeMax": "2026-09-15T00:00:00Z",
                "items": [{"id": "primary"}],
            }))
            created = api.write(api.calendar.events().insert(
                calendarId="primary", sendUpdates="none",
                body={"id": "stable-event-id", "summary": "Synthetic", "start": {"date": "2026-09-14"},
                      "end": {"date": "2026-09-15"}},
            ), operation="calendar.events.insert")
        self.assertIn("primary", busy["calendars"])
        self.assertEqual(created["id"], "stable-event-id")
        self.assertEqual([request.method for request in seen], ["POST", "POST"])
        self.assertTrue(all(request.url.host == "www.googleapis.com" for request in seen))

    def test_validation_precedes_bearer_and_rejects_arbitrary_dispatch(self):
        calls = []

        def handler(request):
            calls.append(request)
            return response(request)

        with self.client(handler) as api:
            request = HttpRequest(
                None, lambda _response, _content: {}, "https://evil.example/gmail/v1/users/me/profile",
                method="GET", methodId="gmail.users.getProfile",
            )
            with self.assertRaises(GoogleError) as caught:
                api.read(request)
            self.assertEqual(caught.exception.code, "INVALID_ENDPOINT")

            invalid_port = HttpRequest(
                None, lambda _response, _content: {},
                "https://gmail.googleapis.com:not-a-port/gmail/v1/users/me/profile",
                method="GET", methodId="gmail.users.getProfile",
            )
            with self.assertRaises(GoogleError) as caught:
                api.read(invalid_port)
            self.assertEqual(caught.exception.code, "INVALID_ENDPOINT")

            generated = api.gmail.users().getProfile(userId="me")
            generated.headers["Authorization"] = "Bearer caller-controlled"
            with self.assertRaises(GoogleError) as caught:
                api.read(generated)
            self.assertEqual(caught.exception.code, "INVALID_REQUEST")

            malformed = HttpRequest(
                None, lambda _response, _content: {},
                "https://www.googleapis.com/calendar/v3/calendars/primary/events/e1",
                method="PATCH", body="not-json", headers={"content-type": "application/json", "If-Match": '"v1"'},
                methodId="calendar.events.patch",
            )
            with self.assertRaises(GoogleError) as caught:
                api.write(malformed, operation="calendar.events.patch")
            self.assertEqual(caught.exception.code, "INVALID_REQUEST")
        self.assertEqual(calls, [])

    def test_operation_mismatch_and_missing_if_match_fail_before_dispatch(self):
        calls = []

        def handler(request):
            calls.append(request)
            return response(request)

        with self.client(handler) as api:
            insert = api.calendar.events().insert(calendarId="primary", sendUpdates="none", body={})
            with self.assertRaises(GoogleError):
                api.write(insert, operation="calendar.events.patch")
            patch = api.calendar.events().patch(calendarId="primary", eventId="e1", body={})
            with self.assertRaises(GoogleError):
                api.write(patch, operation="calendar.events.patch")
        self.assertEqual(calls, [])

    def test_response_deadline_and_request_budget_are_enforced(self):
        class Clock:
            value = 0.0
            def __call__(self): return self.value

        clock = Clock()
        def slow(request):
            clock.value = 2.0
            return response(request, value={"emailAddress": "synthetic@example.com"})

        with ApiClient(TOKEN, deadline=Deadline(1, clock=clock), transport=httpx.MockTransport(slow)) as api:
            with self.assertRaises(GoogleError) as caught:
                api.read(api.gmail.users().getProfile(userId="me"))
            self.assertEqual(caught.exception.code, "DEADLINE_EXCEEDED")

        clock.value = 0.0
        with ApiClient(
            TOKEN, deadline=Deadline(120, max_requests=1, clock=clock),
            transport=httpx.MockTransport(lambda request: response(request, value={})),
        ) as api:
            api.read(api.gmail.users().labels().list(userId="me"))
            with self.assertRaises(GoogleError) as caught:
                api.read(api.gmail.users().labels().list(userId="me"))
            self.assertEqual(caught.exception.code, "REQUEST_LIMIT")


if __name__ == "__main__":
    unittest.main()
