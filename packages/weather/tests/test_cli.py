"""Command-line argument validation: one invalid_input document, exit 2, no request."""
import io
import json
import unittest
from unittest.mock import patch

from packages.weather import cli, report, transport

VALID_GET = ["get", "--latitude", "42.3751", "--longitude", "-71.1056", "--timezone", "America/New_York",
             "--date", "tomorrow", "--country", "US"]


def run_main(argv):
    """``(exit code, stdout text)`` for one ``main`` call with the network boundary guarded."""
    output = io.StringIO()
    with patch("sys.stdout", output):
        code = cli.main(argv)
    return code, output.getvalue()


def one_document(text: str) -> dict:
    """The single stdout line."""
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


if __name__ == "__main__":
    unittest.main()
