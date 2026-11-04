"""Synthetic NWS fixtures: coverage, original message data and event timing.

No fixture is a live capture. Live provider checks are separate node evidence.
"""
from copy import deepcopy
from datetime import datetime, timezone
import json
import unittest
from unittest.mock import patch

import httpx

from packages.weather import models, nws, timewindow, transport

from helpers import NOW, SyntheticWeatherProvider, json_response, mock_client, query

UTC = timezone.utc
GET_JSON = transport.get_json


def feature(**overrides):
    """A fully invented CAP message and its supplied API link."""
    properties = {
        "id": "urn:oid:synthetic-1", "event": "Synthetic Flood Warning",
        "headline": "Synthetic alert headline", "description": "Original text.\n\n* A test paragraph.",
        "instruction": "Synthetic instructions.\nKeep this line.", "senderName": "NWS Synthetic Office",
        "severity": "Moderate", "urgency": "Expected", "certainty": "Likely",
        "status": "Actual", "messageType": "Update", "language": "en-US",
        "sent": "2026-11-04T00:00:00-05:00", "effective": "2026-11-04T00:00:00-05:00",
        "onset": "2026-11-04T00:30:00-05:00", "expires": "2026-11-06T01:00:00-05:00",
        "ends": "2026-11-06T00:00:00-05:00",
    }
    properties.update(overrides)
    return {"type": "Feature", "id": "https://api.weather.gov/alerts/synthetic-1",
            "geometry": None, "properties": properties}


def collection(*features, **overrides):
    return {"type": "FeatureCollection", "updated": "2026-11-04T05:32:11+00:00",
            "features": list(features), **overrides}


class AdapterTests(unittest.TestCase):
    def run_payload(self, payload, *, q=None, status=200, headers=None, as_of=NOW):
        requests = []

        def handler(request):
            requests.append(request)
            return json_response(payload, status=status, headers=headers)

        with mock_client(handler) as client, patch.object(
                nws.transport, "get_json",
                side_effect=lambda c, u, **kw: GET_JSON(c, u, now=lambda: as_of, **kw)):
            result = nws.fetch(client, q or query())
        self.assertEqual(1, len(requests))
        self.assertEqual("nws", result.provider)
        return result, requests[0]

    def item(self, properties=None, *, q=None, as_of=NOW, supplied_feature=None):
        result, _ = self.run_payload(collection(supplied_feature or feature(**(properties or {}))),
                                     q=q, as_of=as_of)
        self.assertTrue(result.usable, result)
        self.assertEqual("active", result.body["status"])
        return result.body["items"][0]


class CoverageTests(AdapterTests):
    def test_country_by_empty_and_nonempty_matrix_has_exact_bodies(self):
        for country in ("US", None, "GB"):
            for has_items in (False, True):
                with self.subTest(country=country, has_items=has_items):
                    result, _ = self.run_payload(collection(*([feature()] if has_items else [])),
                                                 q=query(country=country))
                    self.assertTrue(result.usable)
                    body = result.body
                    expected = "active" if has_items else "none_active" if country == "US" else "none_reported"
                    self.assertEqual(expected, body["status"])
                    self.assertEqual({"authority": "official" if has_items or country == "US" else "none",
                                      "provider": "nws", "basis": "country_and_point" if country == "US" else None},
                                     body["coverage"])
                    self.assertEqual({"provider": "nws", "product": "alerts-active",
                                      "retrieved_at": "2026-11-04T05:40:12Z",
                                      "issued_at": "2026-11-04T05:32:11+00:00"}, body["source"])
                    self.assertEqual("2026-11-04T05:40:12Z", body["as_of"])
                    self.assertIsNone(body["reason"])
                    self.assertEqual(1 if has_items else 0, len(body["items"]))
                    self.assertEqual(nws.ATTRIBUTION, body["attribution"])
                    section = models.section_from_body("alerts", body, [models.Attempt("nws", "selected", 1)])
                    self.assertEqual(models.ALERTS_SECTION_KEYS, tuple(section))
                    json.dumps(section, allow_nan=False)

    def test_all_authority_countries_require_successful_point_evidence(self):
        for country in ("US", "PR", "VI", "GU", "AS", "MP"):
            with self.subTest(country=country):
                result, _ = self.run_payload(collection(), q=query(country=country))
                self.assertEqual("none_active", result.body["status"])
                self.assertEqual("country_and_point", result.body["coverage"]["basis"])
                failure, _ = self.run_payload({"error": "bad"}, q=query(country=country), status=500)
                self.assertFalse(failure.usable)
                self.assertIsNone(failure.body)

    def test_unknown_and_outside_country_empty_are_never_official_absence(self):
        for country in (None, "CA", "VG", "PW", "GB", "NZ"):
            with self.subTest(country=country):
                result, _ = self.run_payload(collection(), q=query(country=country))
                self.assertEqual("none_reported", result.body["status"])
                self.assertEqual({"authority": "none", "provider": "nws", "basis": None}, result.body["coverage"])

    def test_query_parameters_precision_and_application_headers(self):
        q = query(latitude=42.375149, longitude=-71.105649, units="imperial")
        result, request = self.run_payload(collection(), q=q)
        self.assertTrue(result.usable)
        self.assertEqual("https://api.weather.gov/alerts/active", str(request.url).split("?")[0])
        self.assertEqual({"point": "42.3751,-71.1056", "status": "actual", "message_type": "alert,update"},
                         dict(request.url.params))
        self.assertEqual("application/geo+json", request.headers["accept"])
        self.assertEqual(transport.USER_AGENT, request.headers["user-agent"])
        self.assertIn("personal-assistant-weather", request.headers["user-agent"])
        self.assertNotIn("@", request.headers["user-agent"])

    def test_past_date_is_no_request_and_does_not_emit_coordinator_status(self):
        with mock_client(lambda r: self.fail("past dates must make no request")) as client:
            result = nws.fetch(client, query(date="2026-11-03"))
        self.assertFalse(result.usable)
        self.assertEqual("past_date", result.reason)
        self.assertIsNone(result.body)

    def test_today_and_future_fetch_the_same_current_messages(self):
        for date in ("today", "tomorrow", "2026-11-19"):
            with self.subTest(date=date):
                result, request = self.run_payload(collection(feature()), q=query(date=date))
                self.assertEqual(NOW, timewindow.instant_from_iso(result.body["as_of"]))
                self.assertEqual({"point", "status", "message_type"}, set(request.url.params))
                self.assertTrue(result.body["items"][0]["in_effect_now"])
                self.assertEqual(date != "2026-11-19", result.body["items"][0]["overlaps_requested_day"])

    def test_alias_and_remaining_attempt_budget(self):
        self.assertIs(nws.fetch, nws.alerts)
        with mock_client(lambda r: json_response(collection())) as client:
            client.timeout = httpx.Timeout(0.75)
            with patch.object(nws.transport, "get_json", wraps=GET_JSON) as get:
                result = nws.alerts(client, query())
        self.assertTrue(result.usable)
        self.assertEqual(0.75, get.call_args.kwargs["budget_seconds"])


class FieldTests(AdapterTests):
    def test_original_official_fields_ids_attribution_and_inert_links(self):
        raw = feature()
        raw["id"] = "https://untrusted.invalid/display-only?x=1"
        raw["properties"]["references"] = [{"@id": "https://untrusted.invalid/old"}]
        raw["properties"]["affectedZones"] = ["https://untrusted.invalid/zone"]
        saved = deepcopy(raw)
        item = self.item(supplied_feature=raw)
        self.assertEqual(models.ALERT_ITEM_KEYS, tuple(item))
        for key, raw_key in {"id": "id", "event": "event", "headline": "headline", "description": "description",
                             "instruction": "instruction", "issuer": "senderName", "severity": "severity",
                             "urgency": "urgency", "certainty": "certainty", "message_type": "messageType",
                             "language": "language"}.items():
            self.assertEqual(raw["properties"][raw_key], item[key])
        self.assertEqual(raw["id"], item["link"])
        self.assertEqual({}, item["unavailable_fields"])
        self.assertEqual(saved, raw)

    def test_absent_null_and_invalid_fields_have_individual_reasons(self):
        raw = feature()
        del raw["properties"]["senderName"]
        raw["properties"].update(severity=None, urgency=12, certainty=False, headline=[],
                                 instruction="", onset="not-a-date", sent="2026-11-04T00:00:00")
        item = self.item(supplied_feature=raw)
        self.assertEqual({"issuer": "provider_field_absent", "severity": "provider_null",
                          "urgency": "invalid_value", "certainty": "invalid_value", "headline": "invalid_value",
                          "onset": "invalid_value", "sent": "invalid_value"}, item["unavailable_fields"])
        for key in item["unavailable_fields"]:
            self.assertIsNone(item[key])
        self.assertEqual("", item["instruction"])
        self.assertEqual("Synthetic Flood Warning", item["event"])

    def test_no_invented_issuer_severity_link_or_time(self):
        raw = {"type": "Feature", "properties": {"id": "urn:oid:synthetic", "event": "A warning"}}
        item = self.item(supplied_feature=raw)
        for key in ("issuer", "severity", "link", *models.ALERT_TIME_KEYS):
            self.assertIsNone(item[key])
            self.assertEqual("provider_field_absent", item["unavailable_fields"][key])
        self.assertIsNone(item["in_effect_now"])
        self.assertIsNone(item["overlaps_requested_day"])

    def test_only_supplied_link_alternatives_are_used(self):
        for link_field in ("@id", "web"):
            with self.subTest(link_field=link_field):
                raw = feature()
                del raw["id"]
                raw["properties"][link_field] = "https://example.invalid/supplied"
                self.assertEqual("https://example.invalid/supplied", self.item(supplied_feature=raw)["link"])
        for bad in (None, 2, {}, []):
            with self.subTest(bad=bad):
                raw = feature()
                raw["id"] = bad
                item = self.item(supplied_feature=raw)
                self.assertIsNone(item["link"])
                self.assertEqual("provider_null" if bad is None else "invalid_value", item["unavailable_fields"]["link"])

    def test_source_issue_time_is_never_guessed_from_messages(self):
        for updated in (None, "bad", "2026-11-04T05:00:00", 42):
            with self.subTest(updated=updated):
                result, _ = self.run_payload(collection(feature(), updated=updated))
                self.assertTrue(result.usable)
                self.assertIsNone(result.body["source"]["issued_at"])

    def test_invalid_timestamp_types_become_null_with_reasons(self):
        for key in models.ALERT_TIME_KEYS:
            for value in (True, 1793760000, [], {}, "2026-99-99T00:00:00Z"):
                with self.subTest(key=key, value=value):
                    item = self.item({key: value})
                    self.assertIsNone(item[key])
                    self.assertEqual("invalid_value", item["unavailable_fields"][key])


class TimingTests(AdapterTests):
    def test_onset_and_ends_override_message_effective_and_expires(self):
        item = self.item({"onset": "2026-11-05T12:00:00-05:00", "ends": "2026-11-05T13:00:00-05:00",
                          "expires": "2026-11-04T00:35:00-05:00"})
        self.assertFalse(item["in_effect_now"])
        self.assertTrue(item["overlaps_requested_day"])
        self.assertEqual("2026-11-04T00:35:00-05:00", item["expires"])
        self.assertEqual("2026-11-05T13:00:00-05:00", item["ends"])

    def test_missing_onset_and_ends_fall_back_to_effective_and_expires(self):
        item = self.item({"onset": None, "ends": None})
        self.assertTrue(item["in_effect_now"])
        self.assertTrue(item["overlaps_requested_day"])
        self.assertEqual({"onset": "provider_null", "ends": "provider_null"}, item["unavailable_fields"])
        self.assertIsNone(item["ends"])

    def test_sent_is_the_last_start_fallback(self):
        item = self.item({"onset": None, "effective": None})
        self.assertTrue(item["in_effect_now"])
        self.assertTrue(item["overlaps_requested_day"])
        self.assertIsNone(item["effective"])

    def test_unknown_and_contradictory_event_bounds_never_drop_an_item(self):
        cases = [({"onset": None, "effective": None, "sent": None}, False),
                 ({"ends": None, "expires": None}, False),
                 ({"onset": "2026-11-07T00:00:00Z"}, True),
                 ({"ends": "2026-11-03T00:00:00Z"}, True),
                 ({"ends": "not-a-date", "expires": None}, False)]
        for overrides, contradictory in cases:
            with self.subTest(overrides=overrides):
                item = self.item(overrides)
                self.assertIsNone(item["in_effect_now"])
                self.assertIsNone(item["overlaps_requested_day"])
                self.assertEqual("contradictory" if contradictory else None,
                                 item["unavailable_fields"].get("validity"))

    def test_half_open_event_and_requested_day_boundaries(self):
        for start, end, in_now, overlaps in (
                ("2026-11-04T05:40:12Z", "2026-11-05T05:00:00Z", True, False),
                ("2026-11-04T00:00:00Z", "2026-11-04T05:40:12Z", False, False),
                ("2026-11-06T05:00:00Z", "2026-11-06T06:00:00Z", False, False),
                ("2026-11-05T05:00:00Z", "2026-11-05T06:00:00Z", False, True)):
            with self.subTest(start=start, end=end):
                item = self.item({"onset": start, "ends": end})
                self.assertEqual((in_now, overlaps), (item["in_effect_now"], item["overlaps_requested_day"]))

    def test_dst_fold_uses_instants_and_retains_offsets(self):
        as_of = datetime(2026, 11, 1, 6, 15, tzinfo=UTC)
        q = query(date="today", now=as_of)
        item = self.item({"onset": "2026-11-01T01:45:00-04:00", "ends": "2026-11-01T01:30:00-05:00"},
                         q=q, as_of=as_of)
        self.assertTrue(item["in_effect_now"])
        self.assertTrue(item["overlaps_requested_day"])
        self.assertNotIn("validity", item["unavailable_fields"])
        self.assertEqual("2026-11-01T01:45:00-04:00", item["onset"])
        self.assertEqual("2026-11-01T01:30:00-05:00", item["ends"])


class FailureTests(AdapterTests):
    def test_exact_verified_out_of_bounds_problem_only(self):
        problem = {"type": "https://api.weather.gov/problems/InvalidParameter", "detail": "Point is out of bounds"}
        for media in ("application/problem+json", "Application/Problem+JSON; charset=utf-8"):
            with self.subTest(media=media):
                result, _ = self.run_payload(problem, status=400, headers={"content-type": media})
                self.assertFalse(result.usable)
                self.assertEqual("out_of_coverage", result.reason)
                self.assertIsNone(result.body)

    def test_generic_400_and_other_http_failures_never_become_empty(self):
        valid = {"type": "https://api.weather.gov/problems/InvalidParameter", "detail": "Point is out of bounds"}
        cases = [(400, valid, "application/json"), (400, {}, "application/problem+json"),
                 (400, {**valid, "type": "urn:noaa:nws:api:InvalidParameter"}, "application/problem+json"),
                 (400, {**valid, "detail": "bad point syntax"}, "application/problem+json"),
                 (400, {**valid, "detail": 4}, "application/problem+json"),
                 (400, {**valid, "type": None}, "application/problem+json"),
                 (400, [valid], "application/problem+json"), (401, valid, "application/problem+json"),
                 (403, {}, "application/json"), (404, {}, "application/json"), (500, {}, "application/json"),
                 (503, valid, "application/problem+json"), (302, {}, "application/json")]
        for status, payload, media in cases:
            with self.subTest(status=status, payload=payload, media=media):
                result, _ = self.run_payload(payload, status=status, headers={"content-type": media})
                self.assertFalse(result.usable)
                self.assertEqual("provider_error", result.reason)
                self.assertIsNone(result.body)

    def test_non_200_success_is_not_point_evidence(self):
        for status in (201, 202, 206):
            with self.subTest(status=status):
                result, _ = self.run_payload(collection(), status=status)
                self.assertFalse(result.usable)
                self.assertEqual("provider_error", result.reason)

    def test_transport_failures_and_rate_limits_are_typed_without_retry(self):
        result, _ = self.run_payload({}, status=429)
        self.assertEqual("rate_limited", result.reason)
        for error, reason in ((httpx.ReadTimeout, "provider_timeout"), (httpx.ConnectError, "provider_error")):
            calls = []

            def handler(request):
                calls.append(request)
                raise error("synthetic failure", request=request)

            with self.subTest(error=error), mock_client(handler) as client:
                result = nws.fetch(client, query())
            self.assertEqual(1, len(calls))
            self.assertFalse(result.usable)
            self.assertEqual(reason, result.reason)

    def test_bad_json_400_is_provider_error_not_coverage(self):
        for status, reason in ((200, "invalid_payload"), (400, "provider_error")):
            with self.subTest(status=status), mock_client(lambda r: httpx.Response(
                    status, content=b"not json", headers={"content-type": "application/problem+json"})) as client:
                result = nws.fetch(client, query())
            self.assertFalse(result.usable)
            self.assertEqual(reason, result.reason)
            self.assertIsNone(result.body)

    def test_malformed_collection_or_item_fails_without_discarding_to_none(self):
        malformed = [None, [], {}, {"features": []}, collection(features=None), collection(features={}),
                     collection(features=""), collection(None), collection([]), collection({}),
                     collection({"type": "Feature", "properties": None}),
                     collection({"type": "Other", "properties": {}}),
                     collection(feature(), {"type": "Feature", "properties": []})]
        for payload in malformed:
            with self.subTest(payload=payload):
                result, _ = self.run_payload(payload)
                self.assertFalse(result.usable)
                self.assertEqual("invalid_payload", result.reason)
                self.assertIsNone(result.body)

    def test_duplicate_and_related_messages_are_preserved_in_provider_order(self):
        first = feature()
        update = feature(headline="Different message with the same supplied ID", messageType="Update")
        update["properties"]["references"] = [{"identifier": first["properties"]["id"]}]
        result, _ = self.run_payload(collection(first, first, update))
        self.assertTrue(result.usable)
        self.assertEqual(3, len(result.body["items"]))
        self.assertEqual(result.body["items"][0], result.body["items"][1])
        self.assertEqual([first["properties"]["headline"], first["properties"]["headline"],
                          update["properties"]["headline"]], [i["headline"] for i in result.body["items"]])

    def test_alert_failure_does_not_modify_an_independent_weather_body(self):
        q = query()
        weather = SyntheticWeatherProvider().fetch(None, q)
        before = deepcopy(weather.body)
        alert, _ = self.run_payload({}, status=500, q=q)
        self.assertFalse(alert.usable)
        self.assertTrue(weather.usable)
        self.assertEqual(before, weather.body)


if __name__ == "__main__":
    unittest.main()
