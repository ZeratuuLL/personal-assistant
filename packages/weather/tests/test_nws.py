"""Synthetic NWS fixtures: coverage, original message data and event timing.

No fixture is a live capture. Live provider checks are separate node evidence.
"""
from copy import deepcopy
import json
import unittest
from unittest.mock import patch

from packages.weather import models, nws, transport

from helpers import NOW, json_response, mock_client, query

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
            result = nws.alerts(client, q or query())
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


class FailureTests(AdapterTests):
    def test_exact_verified_out_of_bounds_problem_only(self):
        problem = {"type": "https://api.weather.gov/problems/InvalidParameter", "detail": "Point is out of bounds"}
        for media in ("application/problem+json", "Application/Problem+JSON; charset=utf-8"):
            with self.subTest(media=media):
                result, _ = self.run_payload(problem, status=400, headers={"content-type": media})
                self.assertFalse(result.usable)
                self.assertEqual("out_of_coverage", result.reason)
                self.assertIsNone(result.body)


if __name__ == "__main__":
    unittest.main()
