"""Assistant startup disclosure contains policy and the canonical skill catalog."""
import datetime
import unittest
from unittest.mock import patch

from packages.agent import assistant_mode
from packages.domain_api import generate


class AssistantModeTest(unittest.TestCase):
    def test_only_loader_is_disclosed_as_a_binding(self):
        self.assertEqual(assistant_mode.bindings(), ["expand_skill_details"])

    def test_catalog_contains_exact_canonical_names_and_descriptions_only(self):
        with patch.object(assistant_mode, "text", return_value="Policy.\n"):
            text = assistant_mode.text_with_skills()
        for entry in generate.skills_document()["skills"]:
            self.assertIn(f"- `{entry['id']}`: {entry['description']}", text)
            self.assertNotIn(entry["text"], text)
        for private in ("input_schema", "run_task", "skill_text", "/Users/", "bin/pa-tools", "exec"):
            self.assertNotIn(private, text)

    def test_bootstrap_captures_one_current_logical_utc_timestamp(self):
        instant = datetime.datetime(2026, 12, 9, 23, 30, tzinfo=datetime.timezone(datetime.timedelta(hours=-8)))
        with patch.object(assistant_mode.datetime, "datetime", wraps=datetime.datetime) as clock:
            clock.now.return_value = instant
            text = assistant_mode.text_with_skills()
        clock.now.assert_called_once_with(datetime.timezone.utc)
        self.assertEqual(text.count("Current date and time (UTC): 2026-12-10T07:30:00Z"), 1)
        self.assertEqual(assistant_mode.text_with_skills(now=instant), text)
        with self.assertRaises(ValueError):
            assistant_mode.text_with_skills(now=datetime.datetime(2026, 12, 9))

    def test_app_server_arguments_always_require_channel_and_return_a_fresh_list(self):
        arguments = assistant_mode.server_arguments()
        self.assertEqual(arguments, ["--require-invocation-channel"])
        arguments.clear()
        self.assertEqual(assistant_mode.server_arguments(), ["--require-invocation-channel"])
