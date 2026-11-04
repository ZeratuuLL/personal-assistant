"""Query validation, result types, availability, summaries, skeletons and the replacement provider."""
from datetime import datetime, timedelta, timezone
import json
import math
import unittest

from packages.weather import models, units
from packages.weather.models import Attempt, Availability, InvalidInput, ProviderResult, parse_query

from helpers import NOW, SyntheticWeatherProvider, closing_instants, contract_problems, query, synthetic_rows

UTC = timezone.utc


class QueryTests(unittest.TestCase):
    def test_valid_query_resolves_the_local_day_and_normalizes_country(self):
        q = parse_query(latitude=42, longitude=-71.1056, timezone="America/New_York", date="tomorrow",
                        units="imperial", country="us", deadline=3, now=NOW)
        self.assertEqual({"latitude": 42.0, "longitude": -71.1056, "timezone": "America/New_York",
                          "country": "US", "units": "imperial"}, q.request_block())
        self.assertEqual(("2026-11-05", "future", 24, 3.0), (q.day.local_date.isoformat(), q.day.relation,
                                                            q.day.expected_hours, q.deadline))
        self.assertIsNone(parse_query(latitude=0, longitude=0, timezone="UTC", date="today", now=NOW).country)

    def test_invalid_inputs_are_rejected_without_a_window(self):
        base = {"latitude": 42.0, "longitude": -71.0, "timezone": "America/New_York", "date": "today", "now": NOW}
        bad = [{"latitude": 90.5}, {"longitude": -180.5}, {"latitude": math.nan}, {"latitude": True},
               {"latitude": "42"}, {"timezone": "Mars/Phobos"}, {"timezone": ""}, {"units": "kelvin"},
               {"country": "USA"}, {"country": "1A"}, {"country": 7}, {"deadline": 0.5}, {"deadline": 15.5},
               {"deadline": math.nan}, {"date": "2026-11-5"}, {"date": "1939-12-31"}, {"date": "2026-11-20"}]
        for override in bad:
            with self.subTest(override=override), self.assertRaises(InvalidInput):
                parse_query(**{**base, **override})
        with self.assertRaises(ValueError):
            parse_query(**{**base, "now": datetime(2026, 11, 4)})

    def test_search_text_is_bounded(self):
        self.assertEqual(models.SearchQuery("Cambridge", "US"), models.parse_search(" Cambridge ", "us"))
        for text in ("A", "x" * 201, "bad\nquery", None, 2139):
            with self.subTest(text=text), self.assertRaises(InvalidInput):
                models.parse_search(text)


class ResultTypeTests(unittest.TestCase):
    def test_provider_result_invariants(self):
        ok = ProviderResult.success("open-meteo", {"status": "ok"})
        self.assertEqual((True, None), (ok.usable, ok.reason))
        failed = ProviderResult.failure("nws", "out_of_coverage", "400 out of bounds")
        self.assertEqual((False, "out_of_coverage", None, "400 out of bounds"),
                         (failed.usable, failed.reason, failed.body, failed.detail))
        for args in (("open-meteo", False, "mystery"), ("open-meteo", True, "provider_error", {}),
                     ("open-meteo", True, None, None), ("", False, "provider_error")):
            with self.subTest(args=args), self.assertRaises(ValueError):
                ProviderResult(*args)

    def test_attempts_always_render_the_same_keys(self):
        self.assertEqual({"provider": "open-meteo", "outcome": "selected", "elapsed_ms": 312, "reason": None},
                         Attempt("open-meteo", "selected", 312).as_dict())
        self.assertEqual({"provider": "visual-crossing", "outcome": "not_started", "elapsed_ms": None, "reason": None},
                         Attempt("visual-crossing", "not_started").as_dict())
        self.assertEqual("rate_limited", Attempt("open-meteo", "failed", 40, "rate_limited").reason)
        for args in (("x", "won"), ("x", "failed", 1), ("x", "failed", 1, "mystery"), ("x", "selected", 1, "provider_error")):
            with self.subTest(args=args), self.assertRaises(ValueError):
                Attempt(*args)

    def test_availability_separates_structural_absence_from_holes(self):
        availability = Availability()
        t = datetime(2026, 11, 5, 19, tzinfo=UTC)
        availability.structural("rain", "not_in_dataset")
        availability.hole("precipitation_probability", "not_applicable_past", t)
        self.assertFalse(availability.partial())
        availability.hole("visibility", "provider_horizon", t)
        self.assertTrue(availability.partial())
        availability.hole("rain", "not_in_dataset", t)  # already structural: stays all_rows
        self.assertEqual({"rain": {"not_in_dataset": "all_rows"}, "precipitation_probability": {"not_applicable_past": [t]},
                          "visibility": {"provider_horizon": [t]}}, availability.as_dict())
        with self.assertRaises(ValueError):
            availability.hole("visibility", "missing", t)
        with self.assertRaises(ValueError):
            availability.structural("visibility", "provider_null")


class RowTests(unittest.TestCase):
    def test_weather_row_has_every_key_in_order(self):
        t = datetime(2026, 11, 5, 14, tzinfo=UTC)
        row = models.weather_row(t, data_kind="forecast", temperature=14.78)
        self.assertEqual(list(models.WEATHER_ROW_KEYS), list(row))
        self.assertEqual((1793887200, None, None, 14.78, None, "unknown"),
                         (row["time_unix"], row["provider_kind"], row["interval"], row["temperature"], row["rain"],
                          row["condition"]["category"]))
        with self.assertRaises(ValueError):
            models.weather_row(t, data_kind="forecast", humidity=1)
        for kind in ("mixed", "modeled", "guess"):
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                models.weather_row(t, data_kind=kind)

    def test_air_quality_row_derives_its_category(self):
        t = datetime(2026, 11, 5, 14, tzinfo=UTC)
        row = models.air_quality_row(t, us_aqi=52, pm2_5=10.4)
        self.assertEqual(list(models.AIR_QUALITY_ROW_KEYS), list(row))
        self.assertEqual(("moderate", None), (row["category"], row["pm10"]))
        self.assertIsNone(models.air_quality_row(t)["category"])
        with self.assertRaises(ValueError):
            models.air_quality_row(t, european_aqi=20)


class SummaryTests(unittest.TestCase):
    def rows(self, q, instants, **overrides):
        return synthetic_rows(q.day, instants=instants, **overrides)

    def test_totals_exclude_the_opening_row_and_include_the_closing_hour(self):
        q = query(date="2026-11-05")
        instants = [q.day.start] + closing_instants(q.day)
        self.assertEqual(25, len(instants))
        rows = self.rows(q, instants, precipitation=0.0)
        rows[0]["precipitation"] = 5.0          # 00:00 row: interval ends at day.start, belongs to yesterday
        rows[-1]["precipitation"] = 3.0         # 24:00 row: interval (23:00, 24:00] is the last hour of the day
        total = models.accumulation_total(rows, "precipitation", q.day)
        self.assertEqual({"value": 3.0, "start": q.day.start, "end": q.day.end, "covers_full_local_day": True,
                          "basis": "sum_of_intervals", "missing_intervals": 0}, total)
        without_closing = models.accumulation_total(rows[:-1], "precipitation", q.day)
        self.assertEqual((0.0, q.day.end - timedelta(hours=1), False, 1),
                         (without_closing["value"], without_closing["end"], without_closing["covers_full_local_day"],
                          without_closing["missing_intervals"]))
        empty = models.accumulation_total([dict(r, precipitation=None) for r in rows], "precipitation", q.day)
        self.assertEqual({"value": None, "start": None, "end": None, "covers_full_local_day": False,
                          "basis": "sum_of_intervals", "missing_intervals": 24}, empty)

    def test_totals_on_dst_days_and_fractional_zones(self):
        for day, count in (("2026-03-08", 23), ("2026-11-01", 25)):
            q = query(date=day)
            rows = self.rows(q, closing_instants(q.day), precipitation=1.0)
            total = models.accumulation_total(rows, "precipitation", q.day)
            self.assertEqual((float(count), True, 0), (total["value"], total["covers_full_local_day"],
                                                       total["missing_intervals"]), day)
        q = query(date="2026-11-05", timezone="Asia/Kathmandu")
        rows = self.rows(q, closing_instants(q.day), precipitation=1.0)
        total = models.accumulation_total(rows, "precipitation", q.day)
        self.assertEqual(24, len(rows))
        self.assertEqual((24.0, q.day.start - timedelta(minutes=15), q.day.end - timedelta(minutes=15), False, 0),
                         (total["value"], total["start"], total["end"], total["covers_full_local_day"],
                          total["missing_intervals"]))

    def test_provider_daily_total_and_extremes(self):
        q = query(date="2026-11-05")
        self.assertEqual({"value": 2.5, "start": q.day.start, "end": q.day.end, "covers_full_local_day": True,
                          "basis": "provider_daily_value", "missing_intervals": None},
                         models.provider_daily_total(2.5, q.day))
        self.assertFalse(models.provider_daily_total(None, q.day)["covers_full_local_day"])
        rows = self.rows(q, closing_instants(q.day)[:3], temperature=5.0, probability=10)
        rows[1]["temperature"], rows[2]["precipitation_probability"] = -3.5, 80
        self.assertEqual({"temperature_min": -3.5, "temperature_max": 5.0, "precipitation_probability_max": 80},
                         models.extremes(rows))
        self.assertEqual({"temperature_min": None, "temperature_max": None, "precipitation_probability_max": None},
                         models.extremes([dict(r, temperature=None, precipitation_probability=None) for r in rows]))
        self.assertEqual({"us_aqi_max": None, "category_at_max": None}, models.air_quality_summary([]))

    def test_section_status_from_rows_and_availability(self):
        q = query(date="2026-11-05")
        rows = synthetic_rows(q.day)
        clean = Availability()
        clean.structural("rain", "not_in_dataset")
        self.assertEqual("ok", models.section_status(q.day.expected_hours, rows, clean))
        self.assertEqual("partial", models.section_status(q.day.expected_hours, rows[:-1], clean))
        holed = Availability()
        holed.hole("visibility", "provider_null", rows[0]["time"])
        self.assertEqual("partial", models.section_status(q.day.expected_hours, rows, holed))
        self.assertTrue(models.has_usable_rows(rows, "temperature"))
        self.assertFalse(models.has_usable_rows([dict(r, temperature=None) for r in rows], "temperature"))


class SkeletonTests(unittest.TestCase):
    def test_unavailable_bodies_keep_every_key(self):
        weather = models.unavailable_body("weather", "provider_timeout")
        self.assertEqual([k for k in models.WEATHER_SECTION_KEYS if k != "attempts"], list(weather))
        self.assertEqual(("unavailable", "provider_timeout", [], None, {}), (
            weather["status"], weather["reason"], weather["hourly"], weather["summary"], weather["field_availability"]))
        aq = models.unavailable_body("air_quality", "beyond_provider_horizon")
        self.assertEqual([k for k in models.AIR_QUALITY_SECTION_KEYS if k != "attempts"], list(aq))
        alerts = models.unavailable_body("alerts", "deadline_exceeded", as_of=NOW)
        self.assertEqual([k for k in models.ALERTS_SECTION_KEYS if k != "attempts"], list(alerts))
        self.assertEqual(("2026-11-04T05:40:12Z", {"authority": "none", "provider": None, "basis": None}, []),
                         (alerts["as_of"], alerts["coverage"], alerts["items"]))
        with self.assertRaises(ValueError):
            models.unavailable_body("alerts", "deadline_exceeded")
        with self.assertRaises(ValueError):
            models.unavailable_body("weather", "mystery")

    def test_sections_order_keys_and_insert_attempts(self):
        section = models.section_from_body("weather", models.unavailable_body("weather", "rate_limited"),
                                           [Attempt("open-meteo", "failed", 40, "rate_limited"),
                                            Attempt("visual-crossing", "pending_at_deadline", 3800)])
        self.assertEqual(list(models.WEATHER_SECTION_KEYS), list(section))
        self.assertEqual(["failed", "pending_at_deadline"], [a["outcome"] for a in section["attempts"]])
        body = models.alerts_body(status="none_active", as_of=NOW,
                                  coverage=models.coverage_block("official", "nws", "country_and_point"),
                                  source=models.alerts_source_block("nws", "alerts-active", retrieved_at=NOW,
                                                                   issued_at=datetime(2026, 11, 4, 5, 32, 11, tzinfo=UTC)),
                                  items=[], attribution="NWS")
        self.assertEqual(list(models.ALERTS_SECTION_KEYS),
                         list(models.section_from_body("alerts", body, [Attempt("nws", "selected", 111)])))
        self.assertEqual("2026-11-04T05:32:11+00:00", body["source"]["issued_at"])
        past = models.alerts_body(status="not_applicable", reason="past_date", as_of=NOW,
                                  coverage=models.coverage_block("none", None, "not_requested"), source=None,
                                  items=[], attribution=None)
        self.assertEqual(("not_applicable", "past_date"), (past["status"], past["reason"]))
        with self.assertRaises(ValueError):
            models.alerts_body(status="unavailable", as_of=NOW, coverage={}, source=None, items=[], attribution=None)
        with self.assertRaises(ValueError):
            models.coverage_block("official", "nws", "guess")

    def test_source_blocks(self):
        spatial = models.spatial_block("model_grid_cell", 42.372787, -71.09674, 12.0)
        source = models.source_block("open-meteo", "forecast", data_kind="forecast", retrieved_at=NOW, spatial=spatial)
        self.assertEqual({"provider": "open-meteo", "product": "forecast", "data_kind": "forecast",
                          "retrieved_at": "2026-11-04T05:40:12Z", "issued_at": None,
                          "issued_at_reason": "provider_does_not_report",
                          "spatial": {"basis": "model_grid_cell", "latitude": 42.372787, "longitude": -71.09674,
                                      "elevation_m": 12.0}}, source)
        issued = models.source_block("x", "y", data_kind="modeled", retrieved_at=NOW, spatial=spatial, issued_at=NOW)
        self.assertEqual(("2026-11-04T05:40:12Z", None), (issued["issued_at"], issued["issued_at_reason"]))
        with self.assertRaises(ValueError):
            models.source_block("x", "y", data_kind="guess", retrieved_at=NOW, spatial=spatial)
        with self.assertRaises(ValueError):
            models.spatial_block("somewhere", 0, 0)
        self.assertEqual({"precipitation": {"meaning": "liquid_equivalent_total", "interval": "provider_unspecified"},
                          "snowfall": {"meaning": "new_snow_depth", "interval": "provider_unspecified"},
                          "precipitation_probability": {"threshold": "measurable, unspecified",
                                                        "interval": "provider_unspecified", "basis": "provider_unspecified"},
                          "wind_gust": {"meaning": "maximum", "interval": "provider_unspecified"}},
                         models.semantics_block(interval="provider_unspecified", probability_threshold="measurable, unspecified",
                                                probability_basis="provider_unspecified"))

    def test_alert_items_carry_every_key_and_the_validity_flags(self):
        q = query(date="2026-11-05")
        as_of = datetime(2026, 11, 4, 12, 0, tzinfo=UTC)
        sent = datetime(2026, 11, 4, 1, 0, tzinfo=timezone(timedelta(hours=-7)))  # 08:00Z; onset 10:00Z
        item = models.alert_item(as_of=as_of, window=q.day, id="urn:oid:1", event="Flood Warning", headline="h",
                                 description="d", instruction=None, issuer="NWS Phoenix AZ", severity="Moderate",
                                 urgency="Expected", certainty="Likely", message_type="Update", language="en-US",
                                 link="https://api.weather.gov/alerts/1", sent=sent, effective=sent,
                                 onset=sent + timedelta(hours=2), expires=sent + timedelta(days=2), ends=None)
        self.assertEqual(list(models.ALERT_ITEM_KEYS), list(item))
        self.assertEqual(("2026-11-04T01:00:00-07:00", "2026-11-04T03:00:00-07:00", None, True, True, {}),
                         (item["sent"], item["onset"], item["ends"], item["in_effect_now"],
                          item["overlaps_requested_day"], item["unavailable_fields"]))
        vc_missing = {k: "provider_field_absent" for k in ("issuer", "severity", "urgency", "certainty",
                                                            "message_type", "sent", "effective", "expires", "instruction")}
        relayed = models.alert_item(as_of=as_of, window=q.day, unavailable_fields=vc_missing, id="x", event="e",
                                    headline="h", description="d", language="en", link=None, onset=sent, ends=None,
                                    **{k: None for k in ("instruction", "issuer", "severity", "urgency", "certainty",
                                                         "message_type", "sent", "effective", "expires")})
        self.assertEqual((None, None, vc_missing), (relayed["in_effect_now"], relayed["overlaps_requested_day"],
                                                    relayed["unavailable_fields"]))
        contradictory = models.alert_item(as_of=as_of, window=q.day, id="y", event="e", headline=None, description=None,
                                          instruction=None, issuer=None, severity=None, urgency=None, certainty=None,
                                          message_type=None, language=None, link=None, sent=sent, effective=None,
                                          onset=None, expires=sent - timedelta(hours=1), ends=None)
        self.assertEqual({"validity": "contradictory"}, contradictory["unavailable_fields"])
        self.assertIsNone(contradictory["in_effect_now"])
        with self.assertRaises(ValueError):
            models.alert_item(as_of=as_of, window=q.day, id="z", sent=datetime(2026, 11, 4))
        with self.assertRaises(ValueError):
            models.alert_item(as_of=as_of, window=q.day, id="z", in_effect_now=True)

    def test_top_status_and_exit_code(self):
        cases = [(("ok", "ok", None, "none_active"), "ok", 0),
                 (("ok", "unavailable", "beyond_provider_horizon", "none_reported"), "ok", 0),
                 (("ok", "unavailable", "before_dataset_start", "not_applicable"), "ok", 0),
                 (("ok", "unavailable", "no_data_for_date", "active"), "partial", 0),
                 (("ok", "partial", None, "active"), "partial", 0),
                 (("ok", "ok", None, "unavailable"), "partial", 0),
                 (("partial", "ok", None, "none_active"), "partial", 0),
                 (("unavailable", "ok", None, "none_active"), "failed", 1)]
        for args, status, code in cases:
            with self.subTest(args=args):
                self.assertEqual(status, models.top_status(*args))
                self.assertEqual(code, models.exit_code(args[0]))

    def test_document_skeletons(self):
        q = query(units="imperial")
        document = models.document_skeleton(q)
        self.assertEqual(["schema_version", "status", "request", "day", "units", "weather", "air_quality", "alerts"],
                         list(document))
        self.assertEqual(("weather.v1", None, "°F", "2026-11-05"), (document["schema_version"], document["status"],
                                                                     document["units"]["temperature"],
                                                                     document["day"]["local_date"]))
        self.assertEqual({"schema_version": "weather.v1", "status": "invalid_input", "message": "m"},
                         models.invalid_input_document("m"))


class ReplacementProviderTests(unittest.TestCase):
    """A synthetic backend implementing ``fetch(client, query)`` satisfies the contract unchanged."""

    def test_future_day_is_a_complete_forecast(self):
        q = query(date="tomorrow", units="imperial")
        result = SyntheticWeatherProvider().fetch(None, q)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("ok", "forecast", 24, "synthetic"), (result.body["status"], result.body["source"]["data_kind"],
                                                               len(result.body["hourly"]), result.body["source"]["provider"]))
        self.assertTrue(all(row["precipitation_probability"] == 20 for row in result.body["hourly"]))

    def test_today_splits_rows_at_retrieval_and_never_forecasts_the_past(self):
        q = query(date="today", now=NOW)           # NOW is 00:40 local in Cambridge
        result = SyntheticWeatherProvider(retrieved_at=NOW).fetch(None, q)
        self.assertEqual([], contract_problems(result, q))
        kinds = [row["data_kind"] for row in result.body["hourly"]]
        self.assertEqual(("past_model_data", "forecast", "mixed", "ok"), (kinds[0], kinds[1],
                                                                          result.body["source"]["data_kind"],
                                                                          result.body["status"]))
        self.assertIsNone(result.body["hourly"][0]["precipitation_probability"])
        self.assertEqual([result.body["hourly"][0]["time"]],
                         result.body["field_availability"]["precipitation_probability"]["not_applicable_past"])

    def test_missing_rows_make_the_body_partial_but_still_conformant(self):
        q = query(date="2026-11-05")
        result = SyntheticWeatherProvider(drop_last_rows=2).fetch(None, q)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("partial", 22), (result.body["status"], len(result.body["hourly"])))
        failed = SyntheticWeatherProvider(fail_with="provider_timeout").fetch(None, q)
        self.assertEqual((False, "provider_timeout"), (failed.usable, failed.reason))
        self.assertEqual(["result not usable: provider_timeout"], contract_problems(failed, q))

    def test_schema_is_identical_across_providers_and_unit_systems(self):
        class Replacement(SyntheticWeatherProvider):
            name, product, attribution = "replacement", "other-model", "Replacement attribution"

        q_metric, q_imperial = query(date="2026-11-05"), query(date="2026-11-05", units="imperial")
        sections = {}
        for provider in (SyntheticWeatherProvider(), Replacement()):
            for q in (q_metric, q_imperial):
                body = provider.fetch(None, q).body
                section = models.section_from_body("weather", units.render_weather_body(body, q.units),
                                                   [Attempt(provider.name, "selected", 10)])
                sections[(provider.name, q.units)] = json.loads(json.dumps(section, allow_nan=False))
        shapes = {tuple(sorted(json.dumps(_shape(section)) for _ in [0])) for section in sections.values()}
        self.assertEqual(1, len(shapes), "section shape must not depend on provider or units")
        metric, imperial = sections[("synthetic", "metric")], sections[("synthetic", "imperial")]
        self.assertEqual((10.0, 50.0), (metric["hourly"][0]["temperature"], imperial["hourly"][0]["temperature"]))
        original, replacement = sections[("synthetic", "metric")], sections[("replacement", "metric")]
        differences = {path for path in _leaves(original) if _get(original, path) != _get(replacement, path)}
        self.assertEqual({("source", "provider"), ("source", "product"), ("attribution"), ("attempts", 0, "provider")},
                         {d if len(d) > 1 else d[0] for d in differences})

    def test_contract_check_catches_a_misbehaving_backend(self):
        q = query(date="2026-11-05")
        result = SyntheticWeatherProvider().fetch(None, q)
        result.body["hourly"][0]["data_kind"] = "forecast"
        result.body["hourly"][0]["precipitation_probability"] = 12
        result.body["hourly"][0]["time"] = result.body["hourly"][0]["time"] - timedelta(days=1)
        del result.body["hourly"][1]["visibility"]
        problems = contract_problems(result, q)
        self.assertTrue(any("outside window" in p for p in problems))
        self.assertTrue(any("row keys" in p for p in problems))


def _shape(value):
    if isinstance(value, dict):
        return {k: _shape(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_shape(value[0])] if value else []
    return type(value).__name__ if value is not None else "null"


def _leaves(value, prefix=()):
    if isinstance(value, dict):
        for k, v in value.items():
            yield from _leaves(v, prefix + (k,))
    elif isinstance(value, list):
        for i, v in enumerate(value):
            yield from _leaves(v, prefix + (i,))
    else:
        yield prefix


def _get(value, path):
    for key in path:
        value = value[key]
    return value


if __name__ == "__main__":
    unittest.main()
