"""CLI boundary: one finite JSON document on stdout, agreed exit codes, no request for invalid input.

``report.run`` and ``report.run_search`` are patched where the test is about the
boundary itself; the coordinator is exercised through ``main`` with protocol fakes
where the test is about the end-to-end command, including bodies that cannot be
presented in the requested units.
"""
import io
import json
import unittest
from unittest.mock import patch

from packages.weather import cli, models, report, transport, units
from packages.weather.report import Report

from helpers import NOW, SyntheticWeatherProvider, hourly_instants

VALID_GET = ["get", "--latitude", "42.3751", "--longitude", "-71.1056", "--timezone", "America/New_York",
             "--date", "tomorrow", "--country", "US"]


def run_main(argv):
    """``(exit code, stdout text)`` for one ``main`` call with the network boundary guarded."""
    output = io.StringIO()
    with patch("sys.stdout", output):
        code = cli.main(argv)
    return code, output.getvalue()


def run_main_utf8(argv):
    """``(exit code, stdout bytes decoded)`` through a strict UTF-8 writer, as a real terminal or pipe is.

    ``StringIO`` accepts any ``str``; only an encoding writer shows text the document
    cannot carry, so this is the writer the encoding regressions use.
    """
    stdout = io.TextIOWrapper(io.BytesIO(), encoding="utf-8", errors="strict", write_through=True)
    with patch("sys.stdout", stdout):
        code = cli.main(argv)
    stdout.flush()
    return code, stdout.buffer.getvalue().decode("utf-8")


def _reject_constant(name):
    raise AssertionError(f"non-finite JSON constant {name} in the document")


def one_document(text: str) -> dict:
    """The single stdout line parsed strictly: NaN or Infinity in the document fails here."""
    lines = text.splitlines()
    assert len(lines) == 1, f"expected exactly one line on stdout, got {len(lines)}"
    return json.loads(lines[0], parse_constant=_reject_constant)


class InvalidInputTests(unittest.TestCase):
    def test_invalid_inputs_emit_one_document_exit_2_and_make_no_request(self):
        cases = {
            "latitude": VALID_GET[:2] + ["91"] + VALID_GET[3:],
            "longitude text": VALID_GET[:4] + ["east"] + VALID_GET[5:],
            "timezone": VALID_GET[:6] + ["Mars/Phobos"] + VALID_GET[7:],
            "date format": VALID_GET[:8] + ["2026-11-5"] + VALID_GET[9:],
            "date range": VALID_GET[:8] + ["2099-01-01"] + VALID_GET[9:],
            "country": VALID_GET[:10] + ["USA"],
            "units": VALID_GET + ["--units", "kelvin"],
            "deadline low": VALID_GET + ["--deadline", "0.5"],
            "deadline high": VALID_GET + ["--deadline", "16"],
            "deadline text": VALID_GET + ["--deadline", "soon"],
            "missing timezone": [a for a in VALID_GET if a not in ("--timezone", "America/New_York")],
            "unknown option": VALID_GET + ["--bogus"],
            "unknown command": ["forecast", "Cambridge"],
            "no command": [],
            "search too short": ["search", "A"],
            "search country": ["search", "Cambridge", "--country", "USA"],
        }
        for name, argv in cases.items():
            with self.subTest(case=name), \
                    patch.object(report, "run", side_effect=AssertionError("run called")) as run, \
                    patch.object(report, "run_search", side_effect=AssertionError("search called")) as run_search, \
                    patch.object(transport, "make_client", side_effect=AssertionError("client built")):
                code, out = run_main(argv)
                document = one_document(out)
                self.assertEqual(2, code)
                self.assertEqual({"schema_version": "weather.v1", "status": "invalid_input"},
                                 {k: document[k] for k in ("schema_version", "status")})
                self.assertTrue(isinstance(document["message"], str) and document["message"])
                self.assertEqual((0, 0), (run.call_count, run_search.call_count))

    def test_help_returns_zero_without_a_document(self):
        for argv in (["--help"], ["get", "-h"], ["search", "--help"]):
            with self.subTest(argv=argv):
                code, out = run_main(argv)
                self.assertEqual(0, code)
                self.assertIn("usage:", out)


class OutputBoundaryTests(unittest.TestCase):
    def test_get_prints_the_report_document_once_with_its_exit_code(self):
        for exit_code in (0, 1):
            document = {"schema_version": "weather.v1", "status": "ok" if exit_code == 0 else "failed",
                        "note": "temperature °C and µg/m³ survive"}
            with self.subTest(exit_code=exit_code), \
                    patch.object(report, "run", return_value=Report(document, exit_code, ())) as run:
                code, out = run_main(VALID_GET + ["--units", "imperial", "--deadline", "3"])
                self.assertEqual(exit_code, code)
                self.assertEqual(document, one_document(out))
                self.assertIn("°C", out)
                query = run.call_args.args[0]
                self.assertEqual(("imperial", 3.0, "US", "2026-11-05"),
                                 (query.units, query.deadline, query.country, query.day.local_date.isoformat()))

    def test_search_prints_the_report_document(self):
        document = {"schema_version": "weather.search.v1", "status": "no_results", "candidates": []}
        with patch.object(report, "run_search", return_value=Report(document, 0, ())) as run_search:
            code, out = run_main(["search", " Cambridge ", "--country", "us"])
        self.assertEqual((0, document), (code, one_document(out)))
        self.assertEqual(models.SearchQuery("Cambridge", "US"), run_search.call_args.args[0])

    def test_default_deadline_and_optional_country(self):
        with patch.object(report, "run", return_value=Report({"schema_version": "weather.v1"}, 0, ())) as run:
            run_main([a for a in VALID_GET if a not in ("--country", "US")])
        query = run.call_args.args[0]
        self.assertEqual((models.DEFAULT_DEADLINE, None, "metric"), (query.deadline, query.country, query.units))


def air_quality_fetch(client, query):
    rows = [models.air_quality_row(t, us_aqi=52.5, pm2_5=10.4) for t in hourly_instants(query.day)]
    source = models.source_block("open-meteo", "air-quality", data_kind="modeled", retrieved_at=NOW,
                                 spatial=models.spatial_block("model_grid_cell", 42.4, -71.1))
    return models.ProviderResult.success("open-meteo", models.air_quality_body(
        query.day, source=source, hourly=rows, availability=models.Availability(), attribution="synthetic AQ",
        summary=models.air_quality_summary(rows)))


def nws_fetch(client, query):
    return models.ProviderResult.success("nws", models.alerts_body(
        status="none_active", as_of=NOW, coverage=models.coverage_block("official", "nws", "country_and_point"),
        source=models.alerts_source_block("nws", "alerts-active", retrieved_at=NOW), items=[],
        attribution="NWS"))


class EndToEndWithFakesTests(unittest.TestCase):
    """``main`` through the real coordinator with protocol fakes bound in place of the adapters."""

    def sources(self, weather_ok=True):
        provider = SyntheticWeatherProvider(fail_with=None if weather_ok else "provider_error")

        def aq(client, query):
            return models.ProviderResult.failure("open-meteo", "beyond_provider_horizon", "no request")

        def chains(query):
            return {"weather": [report.Source(provider.name, provider.fetch)],
                    "air_quality": [report.Source("open-meteo", aq)],
                    "alerts": [report.Source("nws", nws_fetch, role=report.OFFICIAL)]}
        return chains

    def test_get_with_fakes_is_one_document_and_exit_0(self):
        with patch.object(report, "default_sources", self.sources()):
            code, out = run_main(VALID_GET + ["--units", "imperial", "--deadline", "2"])
        document = one_document(out)
        self.assertEqual(0, code)
        self.assertEqual(("ok", "ok", "unavailable", "beyond_provider_horizon", "none_active"), (
            document["status"], document["weather"]["status"], document["air_quality"]["status"],
            document["air_quality"]["reason"], document["alerts"]["status"]))
        self.assertEqual("°F", document["units"]["temperature"])
        self.assertEqual(50.0, document["weather"]["hourly"][0]["temperature"])
        self.assertEqual([{"provider": "synthetic", "outcome": "selected", "elapsed_ms": document["weather"]["attempts"][0]["elapsed_ms"],
                           "reason": None}], document["weather"]["attempts"])

    def test_unavailable_weather_exits_1_with_the_complete_document(self):
        with patch.object(report, "default_sources", self.sources(weather_ok=False)):
            code, out = run_main(VALID_GET + ["--deadline", "2"])
        document = one_document(out)
        self.assertEqual(1, code)
        self.assertEqual(("failed", "unavailable", "provider_error", [], None), (
            document["status"], document["weather"]["status"], document["weather"]["reason"],
            document["weather"]["hourly"], document["weather"]["summary"]))
        self.assertEqual(list(models.SECTION_KEYS["weather"]), list(document["weather"]))
        self.assertEqual("none_active", document["alerts"]["status"])

    def test_conversion_happens_once_for_the_selected_body(self):
        rendered, original = [], units.render_weather_body

        def spy(body, unit_system):
            rendered.append(original(body, unit_system))
            return rendered[-1]

        with patch.object(report, "default_sources", self.sources()), \
                patch.object(units, "render_weather_body", side_effect=spy) as render:
            code, out = run_main(VALID_GET + ["--units", "imperial", "--deadline", "2"])
        document = one_document(out)
        self.assertEqual((0, 1), (code, render.call_count))
        self.assertEqual(rendered[0]["hourly"], document["weather"]["hourly"])
        self.assertEqual((50.0, 15.0), (document["weather"]["hourly"][0]["temperature"],
                                        document["weather"]["hourly"][0]["visibility"]))  # 10 °C, 24.14 km once


class UnpresentableBodyTests(unittest.TestCase):
    """Real ``cli.main``: a body with no representation in the requested units costs its attempt only."""

    def chains(self, weather, air_quality=(report.Source("open-meteo", air_quality_fetch),),
               alerts=(report.Source("nws", nws_fetch, role=report.OFFICIAL),)):
        return lambda query: {"weather": list(weather), "air_quality": list(air_quality), "alerts": list(alerts)}

    def huge_primary(self):
        """Finite 1e308 °C in every row and both extremes: imperial rendering has no finite result."""
        provider = SyntheticWeatherProvider(temperature=1e308)
        provider.name = "open-meteo"
        return report.Source("open-meteo", provider.fetch)

    def test_unrenderable_primary_falls_back_to_one_complete_finite_document(self):
        fallback = SyntheticWeatherProvider()
        rendered, original = [], units.render_weather_body

        def spy(body, unit_system):
            rendered.append(original(body, unit_system))
            return rendered[-1]

        with patch.object(report, "default_sources", self.chains([self.huge_primary(), report.Source(fallback.name, fallback.fetch)])), \
                patch.object(units, "render_weather_body", side_effect=spy) as render:
            code, out = run_main(VALID_GET + ["--units", "imperial", "--deadline", "2"])
        document = one_document(out)
        weather = document["weather"]
        self.assertEqual(0, code)
        self.assertEqual(("ok", "ok", "synthetic", 24, 24), (document["status"], weather["status"],
                                                             weather["source"]["provider"], len(weather["hourly"]),
                                                             len(weather["periods"])))
        self.assertEqual([("open-meteo", "failed", "invalid_payload"), ("synthetic", "selected", None)],
                         [(a["provider"], a["outcome"], a["reason"]) for a in weather["attempts"]])
        self.assertEqual(50.0, weather["hourly"][0]["temperature"])
        self.assertEqual(("°F", 2), (document["units"]["temperature"], render.call_count))  # once per usable body
        self.assertEqual(("ok", 53, "moderate", "none_active"), (
            document["air_quality"]["status"], document["air_quality"]["summary"]["us_aqi_max"],
            document["air_quality"]["summary"]["category_at_max"], document["alerts"]["status"]))
        self.assertEqual(list(models.SECTION_KEYS["weather"]), list(weather))

    def test_unrenderable_weather_without_a_fallback_exits_1_with_useful_air_quality_and_alerts(self):
        with patch.object(report, "default_sources", self.chains([self.huge_primary()])):
            code, out = run_main(VALID_GET + ["--units", "imperial", "--deadline", "2"])
        document = one_document(out)
        weather = document["weather"]
        self.assertEqual(1, code)
        self.assertEqual(("failed", "unavailable", "invalid_payload", [], [], None),
                         (document["status"], weather["status"], weather["reason"], weather["hourly"],
                          weather["periods"], weather["summary"]))
        self.assertEqual([("open-meteo", "failed", "invalid_payload")],
                         [(a["provider"], a["outcome"], a["reason"]) for a in weather["attempts"]])
        self.assertEqual(("ok", 24, 53, "none_active", "official"), (
            document["air_quality"]["status"], len(document["air_quality"]["hourly"]),
            document["air_quality"]["hourly"][0]["us_aqi"], document["alerts"]["status"],
            document["alerts"]["coverage"]["authority"]))
        for kind in models.SECTIONS:
            self.assertEqual(list(models.SECTION_KEYS[kind]), list(document[kind]))

    def test_huge_finite_values_are_presentable_in_metric(self):
        with patch.object(report, "default_sources", self.chains([self.huge_primary()])):
            code, out = run_main(VALID_GET + ["--deadline", "2"])
        document = one_document(out)
        self.assertEqual((0, "ok", 1e308, 1e308), (code, document["weather"]["status"],
                                                   document["weather"]["hourly"][0]["temperature"],
                                                   document["weather"]["summary"]["temperature_max"]))

    def test_unserializable_values_in_any_section_cost_that_attempt_only(self):
        def nan_weather(client, query):
            result = SyntheticWeatherProvider().fetch(client, query)
            result.body["source"]["spatial"]["elevation_m"] = float("nan")
            return result

        def inf_air_quality(client, query):
            result = air_quality_fetch(client, query)
            result.body["source"]["spatial"]["latitude"] = float("inf")
            return result

        def object_alerts(client, query):
            result = nws_fetch(client, query)
            result.body["source"]["issued_at"] = NOW  # a datetime left unrendered
            return result

        fallback = SyntheticWeatherProvider()
        chains = self.chains([report.Source("open-meteo", nan_weather), report.Source(fallback.name, fallback.fetch)],
                             air_quality=[report.Source("open-meteo", inf_air_quality)],
                             alerts=[report.Source("nws", object_alerts, role=report.OFFICIAL)])
        with patch.object(report, "default_sources", chains):
            code, out = run_main(VALID_GET + ["--deadline", "2"])
        document = one_document(out)
        self.assertEqual(0, code)
        self.assertEqual(("partial", "ok", "synthetic", "unavailable", "invalid_payload", "unavailable", "invalid_payload"), (
            document["status"], document["weather"]["status"], document["weather"]["source"]["provider"],
            document["air_quality"]["status"], document["air_quality"]["reason"], document["alerts"]["status"],
            document["alerts"]["reason"]))
        self.assertEqual([("open-meteo", "failed", "invalid_payload"), ("synthetic", "selected", None)],
                         [(a["provider"], a["outcome"], a["reason"]) for a in document["weather"]["attempts"]])

    def test_unpaired_surrogate_text_costs_its_attempt_through_a_strict_utf8_writer(self):
        """Provider text that JSON escapes accept but UTF-8 cannot encode must never reach the writer:
        it is that attempt's ``invalid_payload`` and the fallback or the other sections survive."""
        lone = json.loads('"storm \\ud83d warning"')  # an unpaired surrogate, as a provider's JSON escape yields it

        def surrogate_weather(client, query):
            result = SyntheticWeatherProvider().fetch(client, query)
            result.body["attribution"] = f"Weather by {lone}"
            return result

        def surrogate_alerts(client, query):
            result = nws_fetch(client, query)
            result.body["attribution"] = lone
            return result

        fallback = SyntheticWeatherProvider()
        with self.subTest(case="weather primary unencodable, eligible fallback"):
            chains = self.chains([report.Source("open-meteo", surrogate_weather), report.Source(fallback.name, fallback.fetch)])
            with patch.object(report, "default_sources", chains):
                code, out = run_main_utf8(VALID_GET + ["--units", "imperial", "--deadline", "2"])
            document = one_document(out)
            weather = document["weather"]
            self.assertEqual((0, "ok", "ok", "synthetic", 24, 50.0), (code, document["status"], weather["status"],
                                                                      weather["source"]["provider"], len(weather["hourly"]),
                                                                      weather["hourly"][0]["temperature"]))
            self.assertEqual([("open-meteo", "failed", "invalid_payload"), ("synthetic", "selected", None)],
                             [(a["provider"], a["outcome"], a["reason"]) for a in weather["attempts"]])
            self.assertEqual(("ok", 53, "none_active"), (document["air_quality"]["status"],
                                                         document["air_quality"]["summary"]["us_aqi_max"],
                                                         document["alerts"]["status"]))
        with self.subTest(case="weather unencodable without fallback, air quality and alerts useful"):
            with patch.object(report, "default_sources", self.chains([report.Source("open-meteo", surrogate_weather)])):
                code, out = run_main_utf8(VALID_GET + ["--deadline", "2"])
            document = one_document(out)
            self.assertEqual((1, "failed", "unavailable", "invalid_payload", [], None), (
                code, document["status"], document["weather"]["status"], document["weather"]["reason"],
                document["weather"]["hourly"], document["weather"]["summary"]))
            self.assertEqual(("ok", 24, "none_active", "official"), (
                document["air_quality"]["status"], len(document["air_quality"]["hourly"]), document["alerts"]["status"],
                document["alerts"]["coverage"]["authority"]))
            for kind in models.SECTIONS:
                self.assertEqual(list(models.SECTION_KEYS[kind]), list(document[kind]))
        with self.subTest(case="official alerts unencodable, weather intact"):
            chains = self.chains([report.Source(fallback.name, fallback.fetch)],
                                 alerts=[report.Source("nws", surrogate_alerts, role=report.OFFICIAL)])
            with patch.object(report, "default_sources", chains):
                code, out = run_main_utf8(VALID_GET + ["--deadline", "2"])
            document = one_document(out)
            self.assertEqual((0, "partial", "ok", "unavailable", "invalid_payload"), (
                code, document["status"], document["weather"]["status"], document["alerts"]["status"],
                document["alerts"]["reason"]))
            self.assertEqual([("nws", "failed", "invalid_payload")],
                             [(a["provider"], a["outcome"], a["reason"]) for a in document["alerts"]["attempts"]])

    def test_ordinary_non_ascii_provider_text_is_written_unchanged_as_utf8(self):
        text = "Côte d'Azur — 東京 — Zürich — µg/m³ 25 °C 🌧"

        def unicode_alerts(client, query):
            result = nws_fetch(client, query)
            result.body["attribution"] = text
            return result

        provider = SyntheticWeatherProvider()
        chains = self.chains([report.Source(provider.name, provider.fetch)],
                             alerts=[report.Source("nws", unicode_alerts, role=report.OFFICIAL)])
        with patch.object(report, "default_sources", chains):
            code, out = run_main_utf8(VALID_GET + ["--deadline", "2"])
        document = one_document(out)
        self.assertEqual((0, "none_active", text, "°C", "µg/m³"), (
            code, document["alerts"]["status"], document["alerts"]["attribution"], document["units"]["temperature"],
            document["units"]["pollutants"]))
        self.assertIn(text, out)  # ensure_ascii=False: written as the characters themselves, not escapes

    def test_search_with_a_fake_through_the_coordinator(self):
        body = {"schema_version": "weather.search.v1", "status": "ok", "query": {"text": "02139", "country": None},
                "candidates": [{"name": "Cambridge"}], "retrieved_at": "2026-11-04T05:40:12Z", "attribution": "synthetic"}
        with patch.object(report, "default_search_sources", lambda: [
                report.Source("open-meteo", lambda client, query: models.ProviderResult.success("open-meteo", body))]):
            code, out = run_main(["search", "02139"])
        self.assertEqual((0, body), (code, one_document(out)))


if __name__ == "__main__":
    unittest.main()
