"""Assistant startup disclosure contains policy and the canonical skill catalog."""
import datetime
import unittest
from unittest.mock import patch

from packages.agent import assistant_mode
from packages.domain_api import generate


class AssistantModeTest(unittest.TestCase):
    def test_all_maintained_bindings_are_callable_and_return_a_fresh_list(self):
        expected = ["expand_skill_details", *(tool["name"] for tool in generate.tools_document()["tools"])]
        bindings = assistant_mode.bindings()
        self.assertEqual(bindings, expected)
        bindings.clear()
        self.assertEqual(assistant_mode.bindings(), expected)

    def test_catalog_contains_exact_canonical_names_and_descriptions_only(self):
        with patch.object(assistant_mode, "text", return_value="Policy.\n"):
            text = assistant_mode.text_with_skills()
        for entry in generate.skills_document()["skills"]:
            self.assertIn(f"- `{entry['id']}`: {entry['description']}", text)
            self.assertNotIn(entry["text"], text)
        for private in ("input_schema", "run_task", "skill_text", "/Users/", "bin/pa-tools", "exec"):
            self.assertNotIn(private, text)

    def test_context_update_captures_one_current_logical_utc_timestamp(self):
        instant = datetime.datetime(2026, 12, 9, 23, 30, tzinfo=datetime.timezone(datetime.timedelta(hours=-8)))
        with patch.object(assistant_mode.datetime, "datetime", wraps=datetime.datetime) as clock:
            clock.now.return_value = instant
            text = assistant_mode.context_update()
        clock.now.assert_called_once_with(datetime.timezone.utc)
        self.assertEqual(text.count("Current date and time (UTC): 2026-12-10T07:30:00Z"), 1)
        self.assertEqual(assistant_mode.context_update(now=instant), text)
        with self.assertRaises(ValueError):
            assistant_mode.context_update(now=datetime.datetime(2026, 12, 9))

    def test_clock_updates_leave_bootstrap_and_prior_context_unchanged(self):
        first = datetime.datetime(2026, 12, 9, tzinfo=datetime.timezone.utc)
        second = first + datetime.timedelta(days=1)
        with patch.object(assistant_mode.datetime, "datetime", wraps=datetime.datetime) as clock:
            clock.now.side_effect = [first, second]
            prefix = assistant_mode.text_with_skills()
            clock.now.assert_not_called()
            first_update = assistant_mode.context_update()
            second_update = assistant_mode.context_update()
            self.assertEqual(assistant_mode.text_with_skills(), prefix)
        self.assertEqual(clock.now.call_count, 2)
        self.assertNotIn("Current date and time", prefix)
        self.assertEqual(first_update, "Current date and time (UTC): 2026-12-09T00:00:00Z\n")
        self.assertEqual(second_update, "Current date and time (UTC): 2026-12-10T00:00:00Z\n")

    def test_app_server_arguments_always_require_channel_and_return_a_fresh_list(self):
        arguments = assistant_mode.server_arguments()
        self.assertEqual(arguments, ["--require-invocation-channel", "--app-discovery"])
        arguments.clear()
        self.assertEqual(assistant_mode.server_arguments(), ["--require-invocation-channel", "--app-discovery"])

    def test_turn_policy_uses_supplied_clock_without_changing_prefix_or_reading_time(self):
        prefix = assistant_mode.text_with_skills()
        update = "Current date and time (UTC): 2026-12-12T23:30:00Z\n"
        with patch.object(assistant_mode, "context_update", side_effect=AssertionError("clock already captured")):
            self.assertEqual(assistant_mode.text_for_turn(), prefix)
            self.assertEqual(assistant_mode.text_for_turn(update), prefix + "\n" + update)
        self.assertEqual(assistant_mode.text_with_skills(), prefix)
