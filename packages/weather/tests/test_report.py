"""Selection and coordination: arrival orders, cutoffs, eligibility, independence, replaceability,
preparation inside the attempt.

Every backend here is a protocol fake implementing ``fetch(client, query) -> ProviderResult``;
no real adapter is imported. ``decide`` is exercised directly with published states, and
the threaded coordinator with fakes that answer, fail, stall or hold their result until
released. Timing tests use a 1 s deadline (cutoff 0.8 s, primary slot 0.625 s) with wide
margins; they measure real time. Cutoff-ordering tests inject ``LaggingClock`` so the
numeric cutoff passes at a chosen moment while the coordinator is still asleep.
"""
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import json
import math
import threading
import time
import unittest
from unittest.mock import patch

from packages.weather import models, report, units
from packages.weather.models import Attempt, ProviderResult
from packages.weather.report import AttemptState, Coordinator, Decision, Source, decide, eligible, prepare

from helpers import (NOW, SyntheticWeatherProvider, contract_problems, hourly_instants, query, synthetic_periods,
                     synthetic_rows, synthetic_summary)

DEADLINE = 1.0
CUTOFF = DEADLINE - report.SERIALIZATION_RESERVE
SLOT = DEADLINE * report.PRIMARY_SLOT_FRACTION


# ---------------------------------------------------------------- fakes and bodies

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


class Tracker:
    """Counts fakes in flight at once, to prove the single-flight lock."""

    def __init__(self):
        self._lock = threading.Lock()
        self.in_flight = self.max_in_flight = 0

    def enter(self):
        with self._lock:
            self.in_flight += 1
            self.max_in_flight = max(self.max_in_flight, self.in_flight)

    def leave(self):
        with self._lock:
            self.in_flight -= 1


class Fake:
    """A protocol-compatible backend with a scripted answer.

    ``respond`` is a ProviderResult, a body dict (wrapped as success), a reason string
    (wrapped as failure), an exception instance (raised) or a callable of the query.
    ``delay`` sleeps before computing; ``gate`` is an Event the fake waits on after
    computing and before returning, so a result can exist without being published.
    """

    def __init__(self, provider, respond, *, delay=0.0, gate=None, tracker=None):
        self.provider, self.respond, self.delay, self.gate, self.tracker = provider, respond, delay, gate, tracker
        self.calls = 0
        self.started_at = self.computed_at = self.returned_at = None
        self.budget = None
        self.query = None

    def fetch(self, client, q):
        self.calls += 1
        self.started_at = time.monotonic()
        self.query = q
        self.budget = client.timeout.connect
        if self.tracker:
            self.tracker.enter()
        try:
            if self.delay:
                time.sleep(self.delay)
            result = self._result(q)
            self.computed_at = time.monotonic()
            if self.gate is not None:
                self.gate.wait()
            self.returned_at = time.monotonic()
            return result
        finally:
            if self.tracker:
                self.tracker.leave()

    def _result(self, q):
        respond = self.respond(q) if callable(self.respond) else self.respond
        if isinstance(respond, BaseException):
            raise respond
        if isinstance(respond, ProviderResult):
            return respond
        if isinstance(respond, str):
            return ProviderResult.failure(self.provider, respond, "scripted failure")
        return ProviderResult.success(self.provider, respond)

    def source(self, role=None, lock=None) -> Source:
        return Source(self.provider, self.fetch, role=role, lock=lock)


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


def run_with(q, *, weather=(), air_quality=(), alerts=(), sources=None):
    chains = sources if sources is not None else {"weather": list(weather), "air_quality": list(air_quality),
                                                  "alerts": list(alerts)}
    started = time.monotonic()
    result = report.run(q, sources=chains)
    return result, time.monotonic() - started


def attempts_of(section) -> list:
    return [(a["provider"], a["outcome"], a["reason"]) for a in section["attempts"]]


def timed_query(**overrides):
    return replace(query(**overrides), deadline=DEADLINE)


def finite_json(document) -> str:
    """Serialize exactly as the CLI does; raises for NaN/Infinity or an unserializable value."""
    return json.dumps(document, ensure_ascii=False, allow_nan=False)


class LaggingClock:
    """A monotonic clock whose readings can be pinned past the cutoff while the coordinator sleeps.

    Readings are real time until ``jump(offset)``, after which every reader sees
    ``cutoff + offset``, where ``cutoff`` is derived from the coordinator's own first
    read (``t0``) exactly as the coordinator derives it. ``watch_main()`` arms
    ``main_read``, which is set by the coordinator's next read: the coordinator wakes
    only for a publication or its timer, so a worker that waits on ``main_read`` after
    an earlier publication knows the coordinator has processed that publication and
    gone back to waiting. ``jump_on_main_read(offset)`` pins the clock only from the
    coordinator's next read on, leaving an in-flight worker's publication read real.
    """

    def __init__(self, deadline: float):
        self._deadline = deadline
        self._lock = threading.Lock()
        self._main = threading.current_thread()
        self.t0 = None
        self._pinned = None
        self._pin_on_main_read = None
        self._watching = False
        self.main_read = threading.Event()

    @property
    def cutoff(self) -> float:
        return self.t0 + self._deadline - report.SERIALIZATION_RESERVE  # same expression as Coordinator.run

    def __call__(self) -> float:
        real = time.monotonic()
        with self._lock:
            if self.t0 is None:
                self.t0 = real
            is_main = threading.current_thread() is self._main
            if is_main and self._pin_on_main_read is not None:
                self._pinned, self._pin_on_main_read = self.cutoff + self._pin_on_main_read, None
            if self._pinned is not None:
                return self._pinned
            if is_main and self._watching:
                self.main_read.set()
        return real

    def watch_main(self) -> None:
        self.main_read.clear()
        self._watching = True

    def jump(self, offset: float) -> None:
        with self._lock:
            self._pinned = self.cutoff + offset

    def jump_on_main_read(self, offset: float) -> None:
        with self._lock:
            self._pin_on_main_read = offset


# ---------------------------------------------------------------- decide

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

    def test_empty_chain_is_unavailable_provider_error(self):
        for closed in (False, True):
            self.assertEqual(Decision(None, (), "provider_error"), decide("weather", [], closed=closed))

    def test_genuine_out_of_coverage_survives_removal_and_an_ineligible_body(self):
        q = self.q
        nws = state("nws", "out_of_coverage", role="official", kind="alerts")
        self.assertEqual(Decision(None, ("failed",), "out_of_coverage"), decide("alerts", [nws], closed=False))
        self.assertEqual(Decision(None, ("failed", "usable_not_selected"), "out_of_coverage"), decide("alerts", [
            nws, state("visual-crossing", vc_none_active(q), role="secondary", kind="alerts")], closed=False, country="US"))
        self.assertEqual(Decision(None, ("failed", "usable_not_selected", "not_started"), "out_of_coverage"), decide(
            "alerts", [nws, state("visual-crossing", vc_none_active(q), role="secondary", kind="alerts"),
                       state("extra", started=False, role="secondary", kind="alerts")], closed=True, country="US"))

    def test_last_failure_in_priority_order_decides_whatever_the_arrival_order(self):
        q = self.q
        first = state("nws", "out_of_coverage", role="official", kind="alerts")
        second = state("visual-crossing", "rate_limited", role="secondary", kind="alerts")
        first.completed_at, second.completed_at = 100.9, 100.1  # the secondary published first
        self.assertEqual(Decision(None, ("failed", "failed"), "rate_limited"), decide("alerts", [first, second], closed=False))
        official_empty = state("nws", nws_none_reported(q), role="official", kind="alerts")
        failed_secondary = state("visual-crossing", "provider_timeout", role="secondary", kind="alerts")
        failed_secondary.completed_at, official_empty.completed_at = 100.1, 100.9
        self.assertEqual(Decision(None, ("usable_not_selected", "failed"), "provider_timeout"),
                         decide("alerts", [official_empty, failed_secondary], closed=False))
        self.assertEqual(Decision(None, ("failed", "usable_not_selected"), "invalid_payload"), decide("alerts", [
            state("nws", "invalid_payload", role="official", kind="alerts"),
            state("visual-crossing", vc_none_active(q), role="secondary", kind="alerts")], closed=False, country="US"))
        self.assertEqual(Decision(None, ("usable_not_selected", "pending_at_deadline"), "deadline_exceeded"), decide(
            "alerts", [official_empty, state("visual-crossing", role="secondary", kind="alerts")], closed=True))

    def test_added_third_backend_is_used_after_two_failures(self):
        states = [state("open-meteo", "provider_error"), state("visual-crossing", "invalid_payload"),
                  state("extra", weather_body(self.q, "extra"))]
        self.assertEqual(Decision(2, ("failed", "failed", "selected"), None), decide("weather", states, closed=False))

    def test_decide_is_pure(self):
        states = [state("open-meteo", "provider_error"), state("visual-crossing", self.fallback_ok)]
        before = [(s.started_at, s.published, s.completed_at) for s in states]
        first = decide("weather", states, closed=False)
        self.assertEqual(first, decide("weather", states, closed=False))
        self.assertEqual(before, [(s.started_at, s.published, s.completed_at) for s in states])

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

    def test_secondary_none_active_is_never_selected(self):
        states = [state("visual-crossing", vc_none_active(self.q), role="secondary", kind="alerts")]
        self.assertEqual(Decision(None, ("usable_not_selected",), "provider_error"),
                         decide("alerts", states, closed=False, country="US"))

    def test_rule_holds_for_a_synthetic_official_role_provider(self):
        q = self.q
        none_active = alerts_body(q, "none_active", "synthetic-official", authority="official", basis="country_and_point")
        none_reported = alerts_body(q, "none_reported", "synthetic-official", authority="none", basis=None)
        self.assertEqual(0, decide("alerts", [state("synthetic-official", none_active, role="official", kind="alerts")],
                                   closed=False, country="US").selected)
        self.assertIsNone(decide("alerts", [state("synthetic-official", none_active, role="official", kind="alerts")],
                                 closed=False, country=None).selected)
        self.assertEqual(Decision(1, ("usable_not_selected", "selected"), None), decide("alerts", [
            state("synthetic-official", none_reported, role="official", kind="alerts"),
            state("visual-crossing", vc_none_reported(q), role="secondary", kind="alerts")], closed=False))


# ---------------------------------------------------------------- coordinator with fakes

class CoordinatorTests(unittest.TestCase):
    def setUp(self):
        self.q = timed_query()
        self.om = Fake("open-meteo", lambda q: weather_body(q))
        self.vc = Fake("visual-crossing", lambda q: weather_body(q, "visual-crossing", product="timeline"))
        self.aq = Fake("open-meteo", lambda q: air_quality_body(q))
        self.nws = Fake("nws", lambda q: nws_none_active(q))
        self.vc_alerts = Fake("visual-crossing", lambda q: vc_none_reported(q))

    def chains(self, weather=None, air_quality=None, alerts=None):
        return {"weather": weather if weather is not None else [self.om.source(), self.vc.source()],
                "air_quality": air_quality if air_quality is not None else [self.aq.source()],
                "alerts": alerts if alerts is not None else [self.nws.source(role="official"),
                                                             self.vc_alerts.source(role="secondary")]}

    def test_fast_path_assembles_the_full_document(self):
        result, elapsed = run_with(self.q, sources=self.chains())
        document = result.document
        self.assertLess(elapsed, 0.5)
        self.assertEqual(0, result.exit_code)
        self.assertEqual(("weather.v1", "ok"), (document["schema_version"], document["status"]))
        self.assertEqual(["schema_version", "status", "request", "day", "units", "weather", "air_quality", "alerts"],
                         list(document))
        for kind in models.SECTIONS:
            self.assertEqual(list(models.SECTION_KEYS[kind]), list(document[kind]))
        self.assertEqual([("open-meteo", "selected", None), ("visual-crossing", "not_started", None)],
                         attempts_of(document["weather"]))
        self.assertEqual([("open-meteo", "selected", None)], attempts_of(document["air_quality"]))
        self.assertEqual([("nws", "selected", None), ("visual-crossing", "not_started", None)],
                         attempts_of(document["alerts"]))
        self.assertIsInstance(document["weather"]["attempts"][0]["elapsed_ms"], int)
        self.assertIsNone(document["weather"]["attempts"][1]["elapsed_ms"])
        self.assertEqual(("none_active", {"authority": "official", "provider": "nws", "basis": "country_and_point"}),
                         (document["alerts"]["status"], document["alerts"]["coverage"]))
        self.assertEqual(24, len(document["weather"]["hourly"]))
        json.dumps(document, allow_nan=False)
        self.assertEqual((), result.diagnostics)
        self.assertEqual((0, 0), (self.vc.calls, self.vc_alerts.calls))

    def test_units_are_projected_inside_the_utility(self):
        metric, _ = run_with(self.q, sources=self.chains())
        imperial, _ = run_with(replace(self.q, units="imperial"), sources=self.chains())
        self.assertEqual("imperial", self.om.query.units)
        self.assertEqual(10.0, weather_body(imperial.document and self.om.query)["hourly"][0]["temperature"])  # adapters stay metric
        self.assertEqual("imperial", imperial.document["request"]["units"])
        self.assertEqual(units.units_block("imperial"), imperial.document["units"])
        self.assertEqual(10.0, metric.document["weather"]["hourly"][0]["temperature"])
        self.assertEqual(50.0, imperial.document["weather"]["hourly"][0]["temperature"])
        self.assertEqual(15.0, imperial.document["weather"]["hourly"][0]["visibility"])
        self.assertEqual(52, imperial.document["air_quality"]["hourly"][0]["us_aqi"])

    def test_primary_failure_starts_the_fallback_at_once(self):
        om = Fake("open-meteo", "invalid_payload")
        result, elapsed = run_with(self.q, sources=self.chains(weather=[om.source(), self.vc.source()]))
        weather = result.document["weather"]
        self.assertEqual([("open-meteo", "failed", "invalid_payload"), ("visual-crossing", "selected", None)],
                         attempts_of(weather))
        self.assertEqual("visual-crossing", weather["source"]["provider"])
        self.assertLess(self.vc.started_at - om.returned_at, 0.2)
        self.assertLess(elapsed, SLOT)
        self.assertEqual(("ok", 0), (result.document["status"], result.exit_code))  # a failed attempt is not partial data

    def test_stalled_primary_gets_a_bounded_overlap_at_the_slot(self):
        gate = threading.Event()
        om = Fake("open-meteo", lambda q: weather_body(q), gate=gate)
        started = time.monotonic()
        result, elapsed = run_with(self.q, sources=self.chains(weather=[om.source(), self.vc.source()]))
        try:
            self.assertEqual("visual-crossing", result.document["weather"]["source"]["provider"])
            self.assertEqual([("open-meteo", "pending_at_deadline", None), ("visual-crossing", "selected", None)],
                             attempts_of(result.document["weather"]))
            self.assertAlmostEqual(SLOT, self.vc.started_at - started, delta=0.15)
            # The pending primary keeps priority until the cutoff; the fallback is used only then.
            self.assertAlmostEqual(CUTOFF, elapsed, delta=0.15)
            self.assertLess(self.vc.returned_at - started, CUTOFF - 0.1)
            self.assertLess(self.vc.budget, CUTOFF - SLOT + 0.05)
            self.assertAlmostEqual(CUTOFF, om.budget, delta=0.05)
            self.assertEqual(1, len(result.diagnostics))
            self.assertIn("open-meteo pending", result.diagnostics[0])
        finally:
            gate.set()

    def test_late_primary_before_the_cutoff_beats_the_published_fallback(self):
        om = Fake("open-meteo", lambda q: weather_body(q), delay=SLOT + 0.08)
        result, elapsed = run_with(self.q, sources=self.chains(weather=[om.source(), self.vc.source()]))
        self.assertEqual(1, self.vc.calls)
        self.assertLess(self.vc.returned_at, om.returned_at)
        self.assertEqual([("open-meteo", "selected", None), ("visual-crossing", "usable_not_selected", None)],
                         attempts_of(result.document["weather"]))
        self.assertEqual("open-meteo", result.document["weather"]["source"]["provider"])
        self.assertLess(elapsed, CUTOFF)

    def test_fallback_still_in_flight_when_the_primary_wins_is_recorded_as_pending(self):
        om = Fake("open-meteo", lambda q: weather_body(q), delay=SLOT + 0.08)
        vc = Fake("visual-crossing", lambda q: weather_body(q, "visual-crossing"), delay=0.5)
        result, elapsed = run_with(self.q, sources=self.chains(weather=[om.source(), vc.source()]))
        self.assertEqual([("open-meteo", "selected", None), ("visual-crossing", "pending_at_deadline", None)],
                         attempts_of(result.document["weather"]))
        self.assertLess(elapsed, CUTOFF)  # finalized when the primary published; the overlap is abandoned
        self.assertEqual(1, vc.calls)
        self.assertEqual(("ok", 0), (result.document["status"], result.exit_code))

    def test_result_computed_before_the_cutoff_but_published_after_is_excluded(self):
        gate = threading.Event()
        om = Fake("open-meteo", lambda q: weather_body(q), gate=gate)
        started = time.monotonic()
        result, elapsed = run_with(self.q, sources=self.chains(weather=[om.source()]))
        try:
            self.assertLess(om.computed_at - started, 0.3)
            self.assertAlmostEqual(CUTOFF, elapsed, delta=0.15)
            weather = result.document["weather"]
            self.assertEqual(("unavailable", "provider_timeout", [], None),
                             (weather["status"], weather["reason"], weather["hourly"], weather["summary"]))
            self.assertEqual([("open-meteo", "pending_at_deadline", None)], attempts_of(weather))
            self.assertEqual(("failed", 1), (result.document["status"], result.exit_code))
        finally:
            gate.set()
        time.sleep(0.05)  # the late publication is discarded without error
        self.assertIsNotNone(om.returned_at)

    def test_publication_just_before_the_cutoff_is_included(self):
        om = Fake("open-meteo", lambda q: weather_body(q), delay=CUTOFF - 0.3)
        result, elapsed = run_with(self.q, sources=self.chains(weather=[om.source()]))
        self.assertEqual([("open-meteo", "selected", None)], attempts_of(result.document["weather"]))
        self.assertLess(elapsed, CUTOFF)

    def test_single_flight_lock_admits_one_visual_crossing_request_at_a_time(self):
        lock, tracker = threading.Lock(), Tracker()
        om = Fake("open-meteo", "provider_error")
        nws = Fake("nws", "out_of_coverage")
        vc = Fake("visual-crossing", lambda q: weather_body(q, "visual-crossing"), delay=0.15, tracker=tracker)
        vc_alerts = Fake("visual-crossing", lambda q: vc_none_reported(q), delay=0.15, tracker=tracker)
        result, elapsed = run_with(self.q, sources=self.chains(
            weather=[om.source(), vc.source(lock=lock)],
            alerts=[nws.source(role="official"), vc_alerts.source(role="secondary", lock=lock)]))
        self.assertEqual((1, 1, 1), (vc.calls, vc_alerts.calls, tracker.max_in_flight))
        self.assertEqual("visual-crossing", result.document["weather"]["source"]["provider"])
        self.assertEqual("none_reported", result.document["alerts"]["status"])
        self.assertGreaterEqual(elapsed, 0.3)
        self.assertLess(elapsed, CUTOFF)

    def test_sections_fail_independently(self):
        aq = Fake("open-meteo", "provider_error")
        nws = Fake("nws", "provider_timeout")
        vc_alerts = Fake("visual-crossing", "rate_limited")
        result, _ = run_with(self.q, sources=self.chains(air_quality=[aq.source()], alerts=[
            nws.source(role="official"), vc_alerts.source(role="secondary")]))
        document = result.document
        self.assertEqual(("ok", 24), (document["weather"]["status"], len(document["weather"]["hourly"])))
        self.assertEqual(("unavailable", "provider_error", None, []), (
            document["air_quality"]["status"], document["air_quality"]["reason"], document["air_quality"]["summary"],
            document["air_quality"]["hourly"]))
        self.assertEqual(("unavailable", "rate_limited", []), (
            document["alerts"]["status"], document["alerts"]["reason"], document["alerts"]["items"]))
        self.assertEqual([("nws", "failed", "provider_timeout"), ("visual-crossing", "failed", "rate_limited")],
                         attempts_of(document["alerts"]))
        self.assertEqual(("partial", 0), (document["status"], result.exit_code))
        self.assertEqual(3, len(result.diagnostics))

    def test_total_outage_still_yields_the_full_versioned_document(self):
        failing = {"weather": [Fake("open-meteo", "provider_error").source(), Fake("visual-crossing", "provider_timeout").source()],
                   "air_quality": [Fake("open-meteo", "invalid_payload").source()],
                   "alerts": [Fake("nws", "provider_error").source(role="official"),
                              Fake("visual-crossing", "provider_error").source(role="secondary")]}
        result, elapsed = run_with(self.q, sources=failing)
        document = result.document
        self.assertLess(elapsed, 0.5)
        self.assertEqual(("failed", 1), (document["status"], result.exit_code))
        for kind in models.SECTIONS:
            self.assertEqual(list(models.SECTION_KEYS[kind]), list(document[kind]))
            self.assertEqual("unavailable", document[kind]["status"])
            self.assertIn(document[kind]["reason"], models.REASONS)
        self.assertEqual(([], None, None, {}), (document["weather"]["hourly"], document["weather"]["summary"],
                                                document["weather"]["source"], document["weather"]["field_availability"]))
        self.assertEqual(([], None), (document["air_quality"]["hourly"], document["air_quality"]["summary"]))
        self.assertEqual(({"authority": "none", "provider": None, "basis": None}, []),
                         (document["alerts"]["coverage"], document["alerts"]["items"]))
        self.assertEqual(units.units_block("metric"), document["units"])
        json.dumps(document, allow_nan=False)

    def test_removed_fallback_leaves_the_primary_reason(self):
        om = Fake("open-meteo", "no_data_for_date")
        result, _ = run_with(self.q, sources=self.chains(weather=[om.source()]))
        weather = result.document["weather"]
        self.assertEqual(("unavailable", "no_data_for_date"), (weather["status"], weather["reason"]))
        self.assertEqual([("open-meteo", "failed", "no_data_for_date")], attempts_of(weather))
        self.assertEqual(1, result.exit_code)
        self.assertEqual(list(models.SECTION_KEYS["weather"]), list(weather))
        self.assertEqual(units.units_block("metric"), result.document["units"])
        self.assertEqual(("ok", "none_active"), (result.document["air_quality"]["status"], result.document["alerts"]["status"]))

    def test_added_third_backend_is_reached_through_the_same_chain_rules(self):
        extra = Fake("extra", lambda q: weather_body(q, "extra", product="extra-forecast"))
        om, vc = Fake("open-meteo", "provider_error"), Fake("visual-crossing", "unclassifiable_rows")
        result, elapsed = run_with(self.q, sources=self.chains(weather=[om.source(), vc.source(), extra.source()]))
        weather = result.document["weather"]
        self.assertEqual([("open-meteo", "failed", "provider_error"), ("visual-crossing", "failed", "unclassifiable_rows"),
                          ("extra", "selected", None)], attempts_of(weather))
        self.assertEqual(("extra", "ok", 0), (weather["source"]["provider"], weather["status"], result.exit_code))
        self.assertLess(elapsed, SLOT)
        self.assertEqual(list(models.SECTION_KEYS["weather"]), list(weather))

    def test_missing_section_chain_is_unavailable_not_absent(self):
        result, _ = run_with(self.q, sources={"weather": [self.om.source()], "alerts": []})
        document = result.document
        for kind in ("air_quality", "alerts"):
            self.assertEqual(("unavailable", "provider_error", []), (
                document[kind]["status"], document[kind]["reason"], document[kind]["attempts"]))
            self.assertEqual(list(models.SECTION_KEYS[kind]), list(document[kind]))
        self.assertEqual(units.units_block("metric"), document["units"])
        self.assertEqual(("ok", "partial", 0), (document["weather"]["status"], document["status"], result.exit_code))

    def test_genuine_out_of_coverage_is_kept_when_the_secondary_is_removed_or_ineligible(self):
        nws = Fake("nws", "out_of_coverage")
        removed, _ = run_with(self.q, sources=self.chains(alerts=[nws.source(role="official")]))
        self.assertEqual(("unavailable", "out_of_coverage", [("nws", "failed", "out_of_coverage")]), (
            removed.document["alerts"]["status"], removed.document["alerts"]["reason"], attempts_of(removed.document["alerts"])))
        vc = Fake("visual-crossing", lambda q: vc_none_active(q))
        ineligible, _ = run_with(self.q, sources=self.chains(alerts=[nws.source(role="official"), vc.source(role="secondary")]))
        self.assertEqual(("unavailable", "out_of_coverage",
                          [("nws", "failed", "out_of_coverage"), ("visual-crossing", "usable_not_selected", None)]), (
            ineligible.document["alerts"]["status"], ineligible.document["alerts"]["reason"],
            attempts_of(ineligible.document["alerts"])))
        self.assertEqual(1, vc.calls)
        for document in (removed.document, ineligible.document):
            self.assertEqual(list(models.SECTION_KEYS["alerts"]), list(document["alerts"]))
            self.assertEqual(("ok", "partial", 0), (document["weather"]["status"], document["status"], 0))

    def test_replacing_the_primary_backend_changes_only_its_provenance(self):
        q = replace(self.q, units="imperial")
        with_om, _ = run_with(q, sources=self.chains(weather=[self.om.source()]))
        replacement = SyntheticWeatherProvider()
        with_synthetic, _ = run_with(q, sources=self.chains(weather=[Source(replacement.name, replacement.fetch)]))
        self.assertEqual(replacement.calls, 1)

        def normalize(document):
            copy = json.loads(json.dumps(document))
            section = copy["weather"]
            section["source"]["provider"] = section["source"]["product"] = section["attribution"] = "X"
            for attempt in section["attempts"]:
                attempt["provider"], attempt["elapsed_ms"] = "X", 0
            for kind in ("air_quality",):
                for attempt in copy[kind]["attempts"]:
                    attempt["elapsed_ms"] = 0
            for attempt in copy["alerts"]["attempts"]:
                attempt["elapsed_ms"] = 0
            copy["alerts"]["as_of"] = "X"
            return copy

        self.assertEqual(json.dumps(normalize(with_om.document)), json.dumps(normalize(with_synthetic.document)))
        self.assertEqual(("open-meteo", "synthetic"), (with_om.document["weather"]["source"]["provider"],
                                                       with_synthetic.document["weather"]["source"]["provider"]))
        self.assertEqual([], contract_problems(replacement.fetch(None, q), q))

    def test_no_provider_shaped_rows_or_keys_leak(self):
        body = weather_body(self.q)
        body["raw_payload"] = {"hourly_units": {"temperature_2m": "°C"}}
        om = Fake("open-meteo", body)
        nws = Fake("nws", lambda q: nws_active(q))
        result, _ = run_with(self.q, sources=self.chains(weather=[om.source()], alerts=[nws.source(role="official")]))
        document = result.document
        self.assertNotIn("raw_payload", json.dumps(document))
        for row in document["weather"]["hourly"]:
            self.assertEqual(list(models.WEATHER_ROW_KEYS), list(row))
            self.assertEqual(["category", "details", "label", "scheme", "provider_code", "provider_description"],
                             list(row["condition"]))
        for row in document["air_quality"]["hourly"]:
            self.assertEqual(list(models.AIR_QUALITY_ROW_KEYS), list(row))
        for item in document["alerts"]["items"]:
            self.assertEqual(list(models.ALERT_ITEM_KEYS), list(item))
        for kind in models.SECTIONS:
            for attempt in document[kind]["attempts"]:
                self.assertEqual(["provider", "outcome", "elapsed_ms", "reason"], list(attempt))
                self.assertIn(attempt["outcome"], models.ATTEMPT_OUTCOMES)
            for causes in document[kind].get("field_availability", {}).values():
                self.assertTrue(set(causes) <= set(models.FIELD_CAUSES))
        self.assertEqual("active", document["alerts"]["status"])

    def test_fields_are_never_filled_from_another_provider(self):
        om = Fake("open-meteo", lambda q: partial_weather_body(q))
        result, _ = run_with(self.q, sources=self.chains(weather=[om.source(), self.vc.source()]))
        weather = result.document["weather"]
        self.assertEqual("partial", weather["status"])
        self.assertTrue(all(row["visibility"] is None for row in weather["hourly"]))
        self.assertEqual(24, len(weather["field_availability"]["visibility"]["provider_null"]))
        self.assertEqual([("open-meteo", "selected", None), ("visual-crossing", "not_started", None)],
                         attempts_of(weather))
        self.assertEqual(0, self.vc.calls)
        self.assertEqual("partial", result.document["status"])

    def test_past_day_alerts_are_not_applicable_before_any_request(self):
        q = replace(query(date="2015-06-01"), deadline=DEADLINE)
        result, _ = run_with(q, sources=self.chains())
        alerts = result.document["alerts"]
        self.assertEqual({"status": "not_applicable", "reason": "past_date", "coverage": {
            "authority": "none", "provider": None, "basis": "not_requested"}, "source": None, "items": [],
            "attempts": [], "attribution": None}, {k: v for k, v in alerts.items() if k != "as_of"})
        self.assertTrue(alerts["as_of"].endswith("Z"))
        self.assertEqual((0, 0), (self.nws.calls, self.vc_alerts.calls))
        self.assertEqual("ok", result.document["status"])

    def test_official_none_reported_starts_the_secondary_at_once(self):
        nws = Fake("nws", lambda q: nws_none_reported(q))
        q = replace(self.q, country=None)
        result, elapsed = run_with(q, sources=self.chains(alerts=[nws.source(role="official"),
                                                                 self.vc_alerts.source(role="secondary")]))
        alerts = result.document["alerts"]
        self.assertLess(self.vc_alerts.started_at - nws.returned_at, 0.2)
        self.assertLess(elapsed, SLOT)
        self.assertEqual([("nws", "usable_not_selected", None), ("visual-crossing", "selected", None)], attempts_of(alerts))
        self.assertEqual(("none_reported", "secondary_unverified", "visual-crossing"), (
            alerts["status"], alerts["coverage"]["authority"], alerts["source"]["provider"]))

    def test_official_active_with_unknown_country_skips_the_secondary(self):
        nws = Fake("nws", lambda q: nws_active(q, False))
        result, _ = run_with(replace(self.q, country=None), sources=self.chains(
            alerts=[nws.source(role="official"), self.vc_alerts.source(role="secondary")]))
        alerts = result.document["alerts"]
        self.assertEqual([("nws", "selected", None), ("visual-crossing", "not_started", None)], attempts_of(alerts))
        self.assertEqual(("active", 1, {"authority": "official", "provider": "nws", "basis": None}),
                         (alerts["status"], len(alerts["items"]), alerts["coverage"]))
        self.assertEqual(0, self.vc_alerts.calls)

    def test_official_none_active_without_a_country_is_not_selected(self):
        result, _ = run_with(replace(self.q, country=None), sources=self.chains())
        self.assertEqual([("nws", "usable_not_selected", None), ("visual-crossing", "selected", None)],
                         attempts_of(result.document["alerts"]))
        self.assertEqual("none_reported", result.document["alerts"]["status"])

    def test_secondary_failure_leaves_the_official_body_unselected(self):
        nws = Fake("nws", lambda q: nws_none_reported(q))
        vc = Fake("visual-crossing", "provider_error")
        result, _ = run_with(replace(self.q, country=None), sources=self.chains(
            alerts=[nws.source(role="official"), vc.source(role="secondary")]))
        alerts = result.document["alerts"]
        self.assertEqual(("unavailable", "provider_error", None), (alerts["status"], alerts["reason"], alerts["source"]))
        self.assertEqual([("nws", "usable_not_selected", None), ("visual-crossing", "failed", "provider_error")],
                         attempts_of(alerts))
        self.assertEqual(("partial", 0), (result.document["status"], result.exit_code))

    def test_secondary_pending_at_the_cutoff_is_deadline_exceeded(self):
        gate = threading.Event()
        nws = Fake("nws", lambda q: nws_none_reported(q))
        vc = Fake("visual-crossing", lambda q: vc_none_reported(q), gate=gate)
        result, elapsed = run_with(replace(self.q, country=None), sources=self.chains(
            alerts=[nws.source(role="official"), vc.source(role="secondary")]))
        try:
            alerts = result.document["alerts"]
            self.assertAlmostEqual(CUTOFF, elapsed, delta=0.15)
            self.assertEqual(("unavailable", "deadline_exceeded"), (alerts["status"], alerts["reason"]))
            self.assertEqual([("nws", "usable_not_selected", None), ("visual-crossing", "pending_at_deadline", None)],
                             attempts_of(alerts))
            self.assertEqual("ok", result.document["weather"]["status"])
        finally:
            gate.set()

    def test_synthetic_official_role_provider_is_treated_by_role(self):
        official = Fake("synthetic-official", lambda q: alerts_body(
            q, "none_active", "synthetic-official", authority="official", basis="country_and_point"))
        with_country, _ = run_with(self.q, sources=self.chains(alerts=[official.source(role="official")]))
        self.assertEqual(("none_active", [("synthetic-official", "selected", None)]),
                         (with_country.document["alerts"]["status"], attempts_of(with_country.document["alerts"])))
        without, _ = run_with(replace(self.q, country=None), sources=self.chains(alerts=[official.source(role="official")]))
        self.assertEqual(("unavailable", "provider_error", [("synthetic-official", "usable_not_selected", None)]), (
            without.document["alerts"]["status"], without.document["alerts"]["reason"], attempts_of(without.document["alerts"])))
        self.assertEqual(list(models.SECTION_KEYS["alerts"]), list(without.document["alerts"]))

    def test_per_attempt_client_budget_is_the_remaining_time(self):
        run_with(self.q, sources=self.chains())
        self.assertLessEqual(self.om.budget, CUTOFF)
        self.assertGreater(self.om.budget, CUTOFF - 0.2)

    def test_run_returns_at_the_cutoff_while_a_stalled_thread_is_abandoned(self):
        gate = threading.Event()
        om = Fake("open-meteo", lambda q: weather_body(q), gate=gate)
        result, elapsed = run_with(self.q, sources=self.chains(weather=[om.source()]))
        self.assertAlmostEqual(CUTOFF, elapsed, delta=0.15)
        self.assertEqual(1, result.exit_code)
        stuck = [t for t in threading.enumerate() if t.name == "weather-weather-open-meteo"]
        self.assertTrue(stuck and all(t.daemon for t in stuck))
        gate.set()

    def test_adapter_exception_costs_one_attempt(self):
        om = Fake("open-meteo", RuntimeError("boom"))
        result, _ = run_with(self.q, sources=self.chains(weather=[om.source(), self.vc.source()]))
        self.assertEqual([("open-meteo", "failed", "provider_error"), ("visual-crossing", "selected", None)],
                         attempts_of(result.document["weather"]))
        self.assertTrue(any("adapter raised RuntimeError" in line for line in result.diagnostics))
        result, _ = run_with(self.q, sources=self.chains(weather=[Source("open-meteo", lambda client, q: {"raw": True})]))
        self.assertEqual([("open-meteo", "failed", "provider_error")], attempts_of(result.document["weather"]))

    def test_coordinator_rejects_a_deadline_inside_the_reserve(self):
        with self.assertRaises(ValueError):
            Coordinator(self.q, {}, deadline=report.SERIALIZATION_RESERVE)


class CutoffOrderingTests(unittest.TestCase):
    """Publication at or after the numeric cutoff never becomes selected, whatever the coordinator's scheduling."""

    def setUp(self):
        self.q = timed_query()
        self.om_body = weather_body(self.q)
        self.vc_body = weather_body(self.q, "visual-crossing", product="timeline")

    def test_late_primary_under_coordinator_lag_cannot_displace_the_timely_fallback(self):
        """The fallback is published before the numeric cutoff; the primary's publication read is
        30 ms after it while the coordinator is still asleep, having last read the clock before the
        cutoff. The late primary is excluded and recorded pending, not selected."""
        for offset, expected in ((0.03, "excluded"), (0.0, "excluded"), (-0.001, "selected")):
            with self.subTest(publication_offset_from_cutoff=offset):
                clock = LaggingClock(DEADLINE)

                def timely_fallback(q):
                    clock.watch_main()
                    return self.vc_body

                def late_primary(q):
                    clock.main_read.wait(timeout=5.0)  # the coordinator has processed the fallback and sleeps again
                    clock.jump(offset)                  # now the numeric cutoff is reached before this publication
                    return self.om_body

                om, vc = Fake("open-meteo", late_primary), Fake("visual-crossing", timely_fallback)
                started = time.monotonic()
                result = report.run(self.q, sources={"weather": [om.source(), vc.source()]}, clock=clock)
                elapsed = time.monotonic() - started
                weather = result.document["weather"]
                self.assertTrue(clock.main_read.is_set() and om.returned_at is not None)
                self.assertLess(om.returned_at - started, CUTOFF - 0.05)  # published while the coordinator still waited
                self.assertLess(elapsed, CUTOFF - 0.05)  # finalized by the publication, not by the cutoff timer
                if expected == "excluded":
                    self.assertEqual([("open-meteo", "pending_at_deadline", None), ("visual-crossing", "selected", None)],
                                     attempts_of(weather))
                    self.assertEqual("visual-crossing", weather["source"]["provider"])
                    self.assertEqual(1, len(result.diagnostics))
                    self.assertIn("open-meteo pending", result.diagnostics[0])
                else:
                    self.assertEqual([("open-meteo", "selected", None), ("visual-crossing", "usable_not_selected", None)],
                                     attempts_of(weather))
                    self.assertEqual("open-meteo", weather["source"]["provider"])
                self.assertEqual(("ok", 0), (weather["status"], result.exit_code))
                self.assertEqual((1, 1), (om.calls, vc.calls))

    def test_single_source_publication_at_the_cutoff_is_excluded_and_before_it_included(self):
        for offset, status in ((0.0, "unavailable"), (1e-3, "unavailable"), (-1e-3, "ok")):
            with self.subTest(publication_offset_from_cutoff=offset):
                clock = LaggingClock(DEADLINE)

                def primary(q):
                    clock.jump(offset)
                    return self.om_body

                om = Fake("open-meteo", primary, delay=0.05)
                started = time.monotonic()
                result = report.run(self.q, sources={"weather": [om.source()]}, clock=clock)
                self.assertLess(time.monotonic() - started, CUTOFF - 0.05)
                weather = result.document["weather"]
                self.assertEqual(status, weather["status"])
                if status == "unavailable":
                    self.assertEqual(("provider_timeout", [("open-meteo", "pending_at_deadline", None)], 1),
                                     (weather["reason"], attempts_of(weather), result.exit_code))
                else:
                    self.assertEqual([("open-meteo", "selected", None)], attempts_of(weather))

    def test_coordinator_closes_before_deciding_when_its_own_read_reaches_the_cutoff(self):
        """A fallback published before the cutoff wakes a coordinator whose read is now at the cutoff:
        it closes first and finalizes in that pass, so the pending primary is recorded at once."""
        clock = LaggingClock(DEADLINE)
        gate = threading.Event()

        def fallback(q):
            clock.jump_on_main_read(0.0)  # this publication's own read stays real (before the cutoff)
            return self.vc_body

        om = Fake("open-meteo", lambda q: self.om_body, gate=gate)
        vc = Fake("visual-crossing", fallback)
        started = time.monotonic()
        result = report.run(self.q, sources={"weather": [om.source(), vc.source()]}, clock=clock)
        elapsed = time.monotonic() - started
        try:
            self.assertLess(elapsed, CUTOFF - 0.05)
            self.assertIsNone(om.returned_at)
            weather = result.document["weather"]
            self.assertEqual([("open-meteo", "pending_at_deadline", None), ("visual-crossing", "selected", None)],
                             attempts_of(weather))
            self.assertEqual(("visual-crossing", "ok", 0), (weather["source"]["provider"], weather["status"], result.exit_code))
        finally:
            gate.set()

    def test_alert_eligibility_and_failure_precedence_hold_at_the_cutoff(self):
        """S1: an official ``none_reported`` stays unselected; S3: the secondary late at the cutoff is
        ``deadline_exceeded`` with ``pending_at_deadline``; other sections are untouched."""
        clock = LaggingClock(DEADLINE)
        q = replace(self.q, country=None)

        def official(q_):
            clock.watch_main()
            return nws_none_reported(q_)

        def late_secondary(q_):
            clock.main_read.wait(timeout=5.0)
            clock.jump(0.02)
            return vc_none_reported(q_)

        nws, vc = Fake("nws", official), Fake("visual-crossing", late_secondary)
        om = Fake("open-meteo", lambda q_: self.om_body)
        started = time.monotonic()
        result = report.run(q, sources={"weather": [om.source()], "alerts": [
            nws.source(role="official"), vc.source(role="secondary")]}, clock=clock)
        self.assertLess(time.monotonic() - started, CUTOFF - 0.05)
        alerts = result.document["alerts"]
        self.assertEqual(("unavailable", "deadline_exceeded", None, []), (alerts["status"], alerts["reason"],
                                                                          alerts["source"], alerts["items"]))
        self.assertEqual([("nws", "usable_not_selected", None), ("visual-crossing", "pending_at_deadline", None)],
                         attempts_of(alerts))
        self.assertIsNotNone(vc.returned_at)
        self.assertEqual(("ok", 24, 0), (result.document["weather"]["status"], len(result.document["weather"]["hourly"]),
                                         result.exit_code))


class PreparationTests(unittest.TestCase):
    """Every selectable body is rendered and JSON-checked exactly once, inside its attempt."""

    def setUp(self):
        self.q = timed_query(units="imperial")
        self.aq = Fake("open-meteo", lambda q: air_quality_body(q))
        self.nws = Fake("nws", lambda q: nws_none_active(q))
        self.vc_alerts = Fake("visual-crossing", lambda q: vc_none_reported(q))

    def chains(self, weather, air_quality=None, alerts=None):
        return {"weather": weather,
                "air_quality": air_quality if air_quality is not None else [self.aq.source()],
                "alerts": alerts if alerts is not None else [self.nws.source(role="official"),
                                                             self.vc_alerts.source(role="secondary")]}

    def huge(self, name="open-meteo"):
        """A canonical body whose finite 1e308 °C extremes have no imperial representation."""
        return weather_body(self.q, name, temperature=1e308)

    def test_prepare_renders_weather_once_and_passes_other_kinds_through(self):
        body = weather_body(self.q)
        prepared = prepare("weather", ProviderResult.success("open-meteo", body), "imperial")
        self.assertTrue(prepared.usable)
        self.assertEqual(50.0, prepared.body["hourly"][0]["temperature"])
        self.assertEqual(10.0, body["hourly"][0]["temperature"])  # the canonical body is untouched
        self.assertIsInstance(prepared.body["hourly"][0]["time"], str)
        finite_json(prepared.body)
        metric = prepare("weather", ProviderResult.success("open-meteo", body), "metric")
        self.assertEqual(10.0, metric.body["hourly"][0]["temperature"])
        aq = prepare("air_quality", ProviderResult.success("open-meteo", air_quality_body(self.q)), "imperial")
        self.assertEqual((52, "moderate"), (aq.body["hourly"][0]["us_aqi"], aq.body["hourly"][0]["category"]))
        alerts = ProviderResult.success("nws", nws_active(self.q))
        self.assertIs(alerts.body, prepare("alerts", alerts, "imperial").body)
        search = ProviderResult.success("open-meteo", {"schema_version": "weather.search.v1", "candidates": []})
        self.assertIs(search.body, prepare(report.SEARCH, search, None).body)
        failed = ProviderResult.failure("open-meteo", "rate_limited", "scripted")
        self.assertIs(failed, prepare("weather", failed, "imperial"))

    def test_prepare_turns_every_presentation_failure_into_invalid_payload(self):
        nan_source = weather_body(self.q)
        nan_source["source"]["spatial"]["elevation_m"] = float("nan")
        malformed = weather_body(self.q)
        malformed["summary"]["precipitation_total"] = {"basis": "sum_of_intervals"}  # no value: an adapter bug
        aq_inf = air_quality_body(self.q)
        aq_inf["source"]["spatial"]["latitude"] = math.inf
        alert = nws_active(self.q)
        alert["items"][0]["sent"] = datetime(2026, 11, 4, tzinfo=timezone.utc)  # left unrendered
        cases = [
            ("weather", self.huge(), "imperial", "NonFiniteAggregate"),
            ("weather", nan_source, "imperial", "ValueError"),
            ("weather", malformed, "metric", "KeyError"),
            ("weather", weather_body(self.q), "kelvin", "ValueError"),
            ("air_quality", aq_inf, "metric", "ValueError"),
            ("alerts", alert, "metric", "TypeError"),
            (report.SEARCH, {"candidates": [], "retrieved_at": float("nan")}, None, "ValueError"),
        ]
        for kind, body, unit_system, exception in cases:
            with self.subTest(kind=kind, exception=exception):
                prepared = prepare(kind, ProviderResult.success("x", body), unit_system)
                self.assertEqual(("x", False, "invalid_payload"), (prepared.provider, prepared.usable, prepared.reason))
                self.assertIn(f"preparation raised {exception}", prepared.detail)
        huge_metric = prepare("weather", ProviderResult.success("x", self.huge()), "metric")
        self.assertTrue(huge_metric.usable)  # a huge finite value is presentable in metric
        self.assertEqual(1e308, huge_metric.body["summary"]["temperature_max"])
        finite_json(huge_metric.body)

    def test_unrenderable_primary_fails_its_attempt_and_the_fallback_is_selected(self):
        om = Fake("open-meteo", lambda q: self.huge())
        vc = Fake("visual-crossing", lambda q: weather_body(q, "visual-crossing", product="timeline"))
        with patch.object(units, "render_weather_body", wraps=units.render_weather_body) as render:
            result, elapsed = run_with(self.q, sources=self.chains([om.source(), vc.source()]))
        document = result.document
        weather = document["weather"]
        self.assertLess(elapsed, SLOT)  # the failed preparation starts the fallback at once
        self.assertEqual([("open-meteo", "failed", "invalid_payload"), ("visual-crossing", "selected", None)],
                         attempts_of(weather))
        self.assertEqual(("visual-crossing", "ok", 24, 50.0), (weather["source"]["provider"], weather["status"],
                                                                 len(weather["hourly"]), weather["hourly"][0]["temperature"]))
        self.assertEqual(("ok", 0), (document["status"], result.exit_code))
        self.assertEqual(("ok", 24, "none_active"), (document["air_quality"]["status"], len(document["air_quality"]["hourly"]),
                                                     document["alerts"]["status"]))
        self.assertEqual(2, render.call_count)  # once per usable weather body, never again at assembly
        self.assertTrue(any("invalid_payload: preparation raised NonFiniteAggregate" in line for line in result.diagnostics))
        finite_json(document)

    def test_unrenderable_weather_without_a_fallback_keeps_air_quality_and_alerts(self):
        om = Fake("open-meteo", lambda q: self.huge())
        result, _ = run_with(self.q, sources=self.chains([om.source()]))
        document = result.document
        weather = document["weather"]
        self.assertEqual(("unavailable", "invalid_payload", [], [], None, 1),
                         (weather["status"], weather["reason"], weather["hourly"], weather["periods"], weather["summary"],
                          result.exit_code))
        self.assertEqual(list(models.SECTION_KEYS["weather"]), list(weather))
        self.assertEqual(("failed", "ok", "none_active"), (document["status"], document["air_quality"]["status"],
                                                           document["alerts"]["status"]))
        self.assertEqual(52, document["air_quality"]["summary"]["us_aqi_max"])
        finite_json(document)

    def test_each_section_fails_preparation_independently(self):
        aq_body = air_quality_body(self.q)
        aq_body["source"]["spatial"]["longitude"] = float("-inf")
        alert = nws_active(self.q)
        alert["items"][0]["sent"] = datetime(2026, 11, 4, tzinfo=timezone.utc)
        om = Fake("open-meteo", lambda q: weather_body(q))
        aq = Fake("open-meteo", aq_body)
        nws = Fake("nws", alert)
        result, elapsed = run_with(self.q, sources=self.chains([om.source()], air_quality=[aq.source()], alerts=[
            nws.source(role="official"), self.vc_alerts.source(role="secondary")]))
        document = result.document
        self.assertLess(elapsed, SLOT)
        self.assertEqual(("ok", 24, 0), (document["weather"]["status"], len(document["weather"]["hourly"]), result.exit_code))
        self.assertEqual(("unavailable", "invalid_payload", [("open-meteo", "failed", "invalid_payload")]), (
            document["air_quality"]["status"], document["air_quality"]["reason"], attempts_of(document["air_quality"])))
        self.assertEqual([("nws", "failed", "invalid_payload"), ("visual-crossing", "selected", None)],
                         attempts_of(document["alerts"]))
        self.assertEqual(("none_reported", "secondary_unverified"), (document["alerts"]["status"],
                                                                     document["alerts"]["coverage"]["authority"]))
        self.assertLess(self.vc_alerts.started_at - nws.returned_at, 0.2)  # the secondary starts at once
        self.assertEqual("partial", document["status"])
        finite_json(document)

    def test_conversion_happens_once_and_assembly_places_the_prepared_body(self):
        om = Fake("open-meteo", lambda q: weather_body(q))
        rendered, original = [], units.render_weather_body

        def spy(body, unit_system):
            rendered.append(original(body, unit_system))
            return rendered[-1]

        with patch.object(units, "render_weather_body", side_effect=spy) as render_weather, \
                patch.object(units, "render_air_quality_body", wraps=units.render_air_quality_body) as render_aq:
            result, _ = run_with(self.q, sources=self.chains([om.source()]))
        self.assertEqual((1, 1), (render_weather.call_count, render_aq.call_count))
        weather = result.document["weather"]
        self.assertIs(rendered[0]["hourly"], weather["hourly"])  # placed as prepared, never converted again
        self.assertEqual((50.0, 15.0, "°F"), (weather["hourly"][0]["temperature"], weather["hourly"][0]["visibility"],
                                              result.document["units"]["temperature"]))
        self.assertEqual(10.0, om.respond(self.q)["hourly"][0]["temperature"])  # adapters stay metric

    def test_unrenderable_cell_is_a_hole_and_partial_through_the_coordinator(self):
        body = weather_body(self.q)
        body["hourly"][5]["temperature"] = 1e308  # Fahrenheit overflow in one cell: a hole, not an attempt failure
        self.assertEqual(10.0, body["summary"]["temperature_max"])  # the aggregate stays renderable
        om = Fake("open-meteo", body)
        result, _ = run_with(self.q, sources=self.chains([om.source()]))
        weather = result.document["weather"]
        hole_time = weather["hourly"][5]["time"]
        self.assertEqual(("partial", None, [hole_time]), (weather["status"], weather["hourly"][5]["temperature"],
                                                          weather["field_availability"]["temperature"]["invalid_value"]))
        self.assertEqual([("open-meteo", "selected", None)], attempts_of(weather))
        self.assertEqual(("partial", 0), (result.document["status"], result.exit_code))
        finite_json(result.document)

    def test_search_body_is_json_checked_inside_the_attempt(self):
        q = models.parse_search("Cambridge")
        bad = {"schema_version": "weather.search.v1", "status": "ok", "query": {"text": "Cambridge", "country": None},
               "candidates": [{"name": "Cambridge", "latitude": float("nan")}], "retrieved_at": None, "attribution": "x"}
        result = report.run_search(q, deadline=DEADLINE, sources=[Fake("open-meteo", bad).source()])
        self.assertEqual(({"schema_version": "weather.search.v1", "status": "unavailable", "reason": "invalid_payload",
                           "query": {"text": "Cambridge", "country": None}, "candidates": [], "retrieved_at": None,
                           "attribution": None}, 1), (result.document, result.exit_code))
        self.assertTrue(any("preparation raised ValueError" in line for line in result.diagnostics))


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

    def test_missing_adapter_binds_to_a_failed_attempt(self):
        fetch = report._adapter("no_such_adapter", "weather", "ghost")
        result = fetch(None, query())
        self.assertEqual(("ghost", False, "provider_error"), (result.provider, result.usable, result.reason))
        self.assertIn("ModuleNotFoundError", result.detail)


class SearchTests(unittest.TestCase):
    def body(self, q):
        return {"schema_version": "weather.search.v1", "status": "ok", "query": {"text": q.text, "country": q.country},
                "candidates": [{"name": "Cambridge", "latitude": 42.3751, "longitude": -71.1056,
                                "timezone": "America/New_York", "country_code": "US"}],
                "retrieved_at": "2026-11-04T05:40:12Z", "attribution": "synthetic"}

    def test_usable_body_is_the_document(self):
        q = models.parse_search("Cambridge", "us")
        fake = Fake("open-meteo", self.body)
        result = report.run_search(q, deadline=DEADLINE, sources=[fake.source()])
        self.assertEqual((self.body(q), 0), (result.document, result.exit_code))
        self.assertLessEqual(fake.budget, CUTOFF)

    def test_failure_and_stall_keep_the_search_keys(self):
        q = models.parse_search("Cambridge")
        failed = report.run_search(q, deadline=DEADLINE, sources=[Fake("open-meteo", "rate_limited").source()])
        self.assertEqual(({"schema_version": "weather.search.v1", "status": "unavailable", "reason": "rate_limited",
                           "query": {"text": "Cambridge", "country": None}, "candidates": [], "retrieved_at": None,
                           "attribution": None}, 1), (failed.document, failed.exit_code))
        gate = threading.Event()
        started = time.monotonic()
        stalled = report.run_search(q, deadline=DEADLINE, sources=[Fake("open-meteo", self.body, gate=gate).source()])
        try:
            self.assertAlmostEqual(CUTOFF, time.monotonic() - started, delta=0.15)
            self.assertEqual(("unavailable", "provider_timeout", 1),
                             (stalled.document["status"], stalled.document["reason"], stalled.exit_code))
        finally:
            gate.set()


if __name__ == "__main__":
    unittest.main()
