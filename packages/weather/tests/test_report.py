"""Source selection, alert eligibility, body preparation and default source chains."""
from datetime import timedelta
import json
import unittest

from packages.weather import models, report
from packages.weather.models import ProviderResult
from packages.weather.report import AttemptState, Decision, Source, decide, eligible, prepare

from helpers import (NOW, SyntheticWeatherProvider, hourly_instants, query, synthetic_periods, synthetic_rows,
                     synthetic_summary)


def weather_provider(name="open-meteo", product="forecast", **overrides) -> SyntheticWeatherProvider:
    provider = SyntheticWeatherProvider(**overrides)
    provider.name, provider.product = name, product
    provider.attribution = f"{name} synthetic attribution"
    return provider


def weather_body(q, name="open-meteo", **overrides) -> dict:
    return weather_provider(name, **overrides).fetch(None, q).body


def partial_weather_body(q, name="open-meteo") -> dict:
    """A usable body whose visibility is a provider_null hole on every row (status partial)."""
    availability = models.Availability()
    rows = synthetic_rows(q.day)
    periods = synthetic_periods(q.day, availability=availability)
    for row in rows:
        row["visibility"] = None
        availability.hole("visibility", "provider_null", row["time"])
    source = models.source_block(name, "forecast", data_kind="forecast", retrieved_at=NOW,
                                 spatial=models.spatial_block("requested_point", q.latitude, q.longitude))
    body = models.weather_body(q.day, source=source, hourly=rows, periods=periods, availability=availability,
                               summary=synthetic_summary(q.day, rows, periods),
                               semantics=models.semantics_block(interval="preceding_hour", probability_threshold=">0.1 mm",
                                                                probability_basis="ensemble", gust_meaning="maximum",
                                                                uv_meaning="mean"),
                               attribution=f"{name} synthetic attribution")
    assert body["status"] == "partial"
    return body


def air_quality_body(q, name="open-meteo") -> dict:
    rows = [models.air_quality_row(t, us_aqi=52, pm2_5=10.4, pm10=14.2, ozone=61.0, nitrogen_dioxide=9.3,
                                   sulphur_dioxide=1.2, carbon_monoxide=188.0) for t in hourly_instants(q.day)]
    source = models.source_block(name, "air-quality", data_kind="modeled", retrieved_at=NOW,
                                 spatial=models.spatial_block("model_grid_cell", 42.4, -71.1))
    return models.air_quality_body(q.day, source=source, hourly=rows, availability=models.Availability(),
                                   attribution=f"{name} air quality attribution", summary=models.air_quality_summary(rows))


def alerts_body(q, status, provider, *, authority, basis, items=()) -> dict:
    return models.alerts_body(status=status, as_of=NOW, coverage=models.coverage_block(authority, provider, basis),
                              source=models.alerts_source_block(provider, "alerts", retrieved_at=NOW),
                              items=list(items), attribution=f"{provider} alerts attribution")


def nws_active(q, country_known=True) -> dict:
    item = models.alert_item(as_of=NOW, window=q.day, id="urn:oid:test", event="Flood Warning", headline="h",
                             description="d", instruction="i", issuer="NWS Boston MA", severity="Moderate",
                             urgency="Expected", certainty="Likely", message_type="Alert", language="en-US",
                             link="https://api.weather.gov/alerts/test", sent=NOW, effective=NOW, onset=NOW,
                             expires=NOW + timedelta(hours=6), ends=NOW + timedelta(hours=6))
    return alerts_body(q, "active", "nws", authority="official", basis="country_and_point" if country_known else None,
                       items=[item])


def nws_none_active(q) -> dict:
    return alerts_body(q, "none_active", "nws", authority="official", basis="country_and_point")


def nws_none_reported(q) -> dict:
    return alerts_body(q, "none_reported", "nws", authority="none", basis=None)


def vc_none_reported(q) -> dict:
    return alerts_body(q, "none_reported", "visual-crossing", authority="secondary_unverified", basis="provider_relay")


def vc_none_active(q) -> dict:
    return alerts_body(q, "none_active", "visual-crossing", authority="secondary_unverified", basis="provider_relay")


def state(provider, published=None, *, started=True, role=None, kind="weather") -> AttemptState:
    """A chain entry for ``decide``: ``published`` is a body dict, a reason string, a ProviderResult or None."""
    source = Source(provider, lambda client, q: None, role=role)
    result = None
    if isinstance(published, ProviderResult):
        result = published
    elif isinstance(published, str):
        result = ProviderResult.failure(provider, published)
    elif isinstance(published, dict):
        result = ProviderResult.success(provider, published)
    entry = AttemptState(kind, source)
    if started or result is not None:
        entry.started_at = 100.0
    if result is not None:
        entry.published, entry.completed_at = result, 100.3
    return entry


class DecideTests(unittest.TestCase):
    def setUp(self):
        self.q = query()
        self.ok = weather_body(self.q)
        self.fallback_ok = weather_body(self.q, "visual-crossing", product="timeline")

    def test_waits_for_pending_primary_however_early_the_fallback_published(self):
        states = [state("open-meteo"), state("visual-crossing", self.fallback_ok)]
        self.assertIsNone(decide("weather", states, closed=False))

    def test_primary_published_after_fallback_still_wins(self):
        states = [state("open-meteo", self.ok), state("visual-crossing", self.fallback_ok)]
        self.assertEqual(Decision(0, ("selected", "usable_not_selected"), None), decide("weather", states, closed=False))

    def test_partial_primary_keeps_priority_over_complete_fallback(self):
        states = [state("open-meteo", partial_weather_body(self.q)), state("visual-crossing", self.fallback_ok)]
        decision = decide("weather", states, closed=False)
        self.assertEqual(0, decision.selected)
        self.assertEqual("partial", states[0].published.body["status"])

    def test_pending_primary_at_cutoff_loses_to_published_fallback(self):
        states = [state("open-meteo"), state("visual-crossing", self.fallback_ok)]
        self.assertEqual(Decision(1, ("pending_at_deadline", "selected"), None), decide("weather", states, closed=True))

    def test_primary_failure_waits_for_the_fallback_then_uses_it(self):
        states = [state("open-meteo", "invalid_payload"), state("visual-crossing", started=False)]
        self.assertIsNone(decide("weather", states, closed=False))
        states[1] = state("visual-crossing", self.fallback_ok)
        self.assertEqual(Decision(1, ("failed", "selected"), None), decide("weather", states, closed=False))

    def test_both_failed_reports_the_last_reason(self):
        states = [state("open-meteo", "provider_error"), state("visual-crossing", "unclassifiable_rows")]
        self.assertEqual(Decision(None, ("failed", "failed"), "unclassifiable_rows"), decide("weather", states, closed=False))

    def test_fallback_pending_at_cutoff_after_primary_failure_is_deadline_exceeded(self):
        states = [state("open-meteo", "provider_timeout"), state("visual-crossing")]
        self.assertIsNone(decide("weather", states, closed=False))
        self.assertEqual(Decision(None, ("failed", "pending_at_deadline"), "deadline_exceeded"),
                         decide("weather", states, closed=True))

    def test_primary_pending_at_cutoff_is_provider_timeout(self):
        for states in ([state("open-meteo"), state("visual-crossing")], [state("open-meteo")],
                       [state("open-meteo"), state("visual-crossing", started=False)]):
            with self.subTest(states=[s.source.provider + ("+" if s.started else "-") for s in states]):
                decision = decide("weather", states, closed=True)
                self.assertEqual((None, "provider_timeout"), (decision.selected, decision.reason))
                self.assertEqual("pending_at_deadline", decision.outcomes[0])

    def test_single_source_keeps_its_own_failure_reason(self):
        self.assertEqual(Decision(None, ("failed",), "rate_limited"),
                         decide("air_quality", [state("open-meteo", "rate_limited", kind="air_quality")], closed=False))
        self.assertEqual(Decision(None, ("failed", "not_started"), "beyond_provider_horizon"),
                         decide("weather", [state("open-meteo", "beyond_provider_horizon"),
                                            state("visual-crossing", started=False)], closed=True))

    def test_alert_eligibility_table(self):
        q = self.q
        table = [
            ("official", nws_active(q), "US", True), ("official", nws_active(q, False), None, True),
            ("official", nws_none_active(q), "US", True), ("official", nws_none_active(q), "PR", True),
            ("official", nws_none_active(q), None, False), ("official", nws_none_active(q), "GB", False),
            ("official", nws_none_reported(q), "US", False), ("official", nws_none_reported(q), None, False),
            ("secondary", alerts_body(q, "active", "visual-crossing", authority="secondary_unverified",
                                      basis="provider_relay"), None, True),
            ("secondary", vc_none_active(q), "US", False), ("secondary", vc_none_reported(q), "US", True),
            ("secondary", vc_none_reported(q), None, True)]
        for role, body, country, expected in table:
            with self.subTest(role=role, status=body["status"], country=country):
                self.assertEqual(expected, eligible("alerts", role, body, country))
        for kind in ("weather", "air_quality", "search"):
            self.assertTrue(eligible(kind, None, {"status": "anything"}))

    def test_official_none_reported_is_usable_not_selected_and_secondary_decides(self):
        q = self.q
        official = state("nws", nws_none_reported(q), role="official", kind="alerts")
        self.assertIsNone(decide("alerts", [official, state("visual-crossing", started=False, role="secondary",
                                                              kind="alerts")], closed=False))
        self.assertEqual(Decision(1, ("usable_not_selected", "selected"), None), decide("alerts", [
            official, state("visual-crossing", vc_none_reported(q), role="secondary", kind="alerts")], closed=False))
        self.assertEqual(Decision(None, ("usable_not_selected", "failed"), "provider_error"), decide("alerts", [
            official, state("visual-crossing", "provider_error", role="secondary", kind="alerts")], closed=False))
        self.assertEqual(Decision(None, ("usable_not_selected", "pending_at_deadline"), "deadline_exceeded"),
                         decide("alerts", [official, state("visual-crossing", role="secondary", kind="alerts")],
                                closed=True))
        self.assertEqual(Decision(None, ("usable_not_selected",), "provider_error"),
                         decide("alerts", [official], closed=False))

    def test_official_active_with_unknown_country_is_selected_without_the_secondary(self):
        states = [state("nws", nws_active(self.q, False), role="official", kind="alerts"),
                  state("visual-crossing", started=False, role="secondary", kind="alerts")]
        self.assertEqual(Decision(0, ("selected", "not_started"), None), decide("alerts", states, closed=False, country=None))


class PreparationTests(unittest.TestCase):
    def test_prepare_renders_weather_once_and_passes_other_kinds_through(self):
        q = query(units="imperial")
        body = weather_body(q)
        prepared = prepare("weather", ProviderResult.success("open-meteo", body), "imperial")
        self.assertTrue(prepared.usable)
        self.assertEqual(50.0, prepared.body["hourly"][0]["temperature"])
        self.assertEqual(10.0, body["hourly"][0]["temperature"])  # the canonical body is untouched
        self.assertIsInstance(prepared.body["hourly"][0]["time"], str)
        json.dumps(prepared.body, allow_nan=False)
        metric = prepare("weather", ProviderResult.success("open-meteo", body), "metric")
        self.assertEqual(10.0, metric.body["hourly"][0]["temperature"])
        aq = prepare("air_quality", ProviderResult.success("open-meteo", air_quality_body(q)), "imperial")
        self.assertEqual((52, "moderate"), (aq.body["hourly"][0]["us_aqi"], aq.body["hourly"][0]["category"]))
        alerts = ProviderResult.success("nws", nws_active(q))
        self.assertIs(alerts.body, prepare("alerts", alerts, "imperial").body)
        search = ProviderResult.success("open-meteo", {"schema_version": "weather.search.v1", "candidates": []})
        self.assertIs(search.body, prepare(report.SEARCH, search, None).body)
        failed = ProviderResult.failure("open-meteo", "rate_limited", "scripted")
        self.assertIs(failed, prepare("weather", failed, "imperial"))


class DefaultSourceTests(unittest.TestCase):
    def test_chains_follow_country_and_date(self):
        def names(sources):
            return [(s.provider, s.role, s.lock is report.VISUAL_CROSSING_LOCK) for s in sources]

        for country in ("US", "PR", None):
            with self.subTest(country=country):
                chains = report.default_sources(query(country=country))
                self.assertEqual([("open-meteo", None, False), ("visual-crossing", None, True)], names(chains["weather"]))
                self.assertEqual([("open-meteo", None, False)], names(chains["air_quality"]))
                self.assertEqual([("nws", "official", False), ("visual-crossing", "secondary", True)], names(chains["alerts"]))
        self.assertEqual([("visual-crossing", "secondary", True)], names(report.default_sources(query(country="GB"))["alerts"]))
        self.assertEqual(["open-meteo", "visual-crossing"],
                         [s.provider for s in report.default_sources(query(date="2026-11-11"))["weather"]])
        self.assertEqual(["open-meteo"], [s.provider for s in report.default_sources(query(date="2026-11-12"))["weather"]])
        self.assertEqual(["open-meteo", "visual-crossing"],
                         [s.provider for s in report.default_sources(query(date="2015-06-01"))["weather"]])
        self.assertEqual(["open-meteo"], [s.provider for s in report.default_search_sources()])


if __name__ == "__main__":
    unittest.main()
