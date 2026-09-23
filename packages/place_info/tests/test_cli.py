import io
import json
import unittest
from unittest.mock import patch

from packages.place_info.cli import main


class CliTests(unittest.TestCase):
    def test_review_plain_text_fails_before_keychain(self):
        output = io.StringIO()
        with patch("sys.stdout", output), patch("packages.route_planning.credentials.get_key") as get_key:
            code = main(["get", "--place-id", "place1", "--include", "reviews"])
        self.assertEqual(2, code)
        get_key.assert_not_called()
        self.assertIn("requires --json", output.getvalue())

    def test_invalid_argument_never_echoes_value(self):
        output = io.StringIO()
        with patch("sys.stdout", output):
            code = main(["get", "--place-id", "PRIVATE_SENTINEL", "--include", "rating", "--bad", "PRIVATE_SENTINEL"])
        self.assertEqual(2, code)
        self.assertNotIn("PRIVATE_SENTINEL", output.getvalue())

    def test_missing_setup_is_safe_json(self):
        from packages.route_planning.models import RouteError
        output = io.StringIO()
        with patch("sys.stdout", output), patch("packages.route_planning.credentials.get_key",
                side_effect=RouteError("setup_required", "Run bin/route-plan auth enroll.")):
            code = main(["get", "--json", "--place-id", "place1", "--include", "hours"])
        self.assertEqual(2, code)
        self.assertEqual("setup_required", json.loads(output.getvalue())["status"])

    def test_json_before_subcommand_is_accepted(self):
        from packages.route_planning.models import RouteError
        output = io.StringIO()
        with patch("sys.stdout", output), patch("packages.route_planning.credentials.get_key",
                side_effect=RouteError("setup_required", "Run bin/route-plan auth enroll.")):
            code = main(["--json", "get", "--place-id", "place1", "--include", "hours"])
        self.assertEqual(2, code)
        self.assertEqual("setup_required", json.loads(output.getvalue())["status"])


if __name__ == "__main__":
    unittest.main()
