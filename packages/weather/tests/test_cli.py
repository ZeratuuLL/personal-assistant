"""CLI boundary: one JSON document on stdout, agreed exit codes, no request for invalid input.

``report.run`` and ``report.run_search`` are patched where the test is about the
boundary itself; the coordinator is exercised through ``main`` with protocol fakes
where the test is about the end-to-end command.
"""
import io
import json
import unittest
from unittest.mock import patch

from packages.weather import cli, models, report, transport
from packages.weather.report import Report

from helpers import NOW, SyntheticWeatherProvider

VALID_GET = ["get", "--latitude", "42.3751", "--longitude", "-71.1056", "--timezone", "America/New_York",
             "--date", "tomorrow", "--country", "US"]


def run_main(argv):
    """``(exit code, stdout text)`` for one ``main`` call with the network boundary guarded."""
    output = io.StringIO()
    with patch("sys.stdout", output):
        code = cli.main(argv)
    return code, output.getvalue()


def one_document(text: str) -> dict:
    lines = text.splitlines()
    assert len(lines) == 1, f"expected exactly one line on stdout, got {len(lines)}"
    return json.loads(lines[0])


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


class EndToEndWithFakesTests(unittest.TestCase):
    """``main`` through the real coordinator with protocol fakes bound in place of the adapters."""

    def sources(self, weather_ok=True):
        provider = SyntheticWeatherProvider(fail_with=None if weather_ok else "provider_error")

        def aq(client, query):
            return models.ProviderResult.failure("open-meteo", "beyond_provider_horizon", "no request")

        def nws(client, query):
            return models.ProviderResult.success("nws", models.alerts_body(
                status="none_active", as_of=NOW, coverage=models.coverage_block("official", "nws", "country_and_point"),
                source=models.alerts_source_block("nws", "alerts-active", retrieved_at=NOW), items=[],
                attribution="NWS"))

        def chains(query):
            return {"weather": [report.Source(provider.name, provider.fetch)],
                    "air_quality": [report.Source("open-meteo", aq)],
                    "alerts": [report.Source("nws", nws, role=report.OFFICIAL)]}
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

    def test_search_with_a_fake_through_the_coordinator(self):
        body = {"schema_version": "weather.search.v1", "status": "ok", "query": {"text": "02139", "country": None},
                "candidates": [{"name": "Cambridge"}], "retrieved_at": "2026-11-04T05:40:12Z", "attribution": "synthetic"}
        with patch.object(report, "default_search_sources", lambda: [
                report.Source("open-meteo", lambda client, query: models.ProviderResult.success("open-meteo", body))]):
            code, out = run_main(["search", "02139"])
        self.assertEqual((0, body), (code, one_document(out)))


if __name__ == "__main__":
    unittest.main()
