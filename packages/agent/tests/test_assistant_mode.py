"""Assistant startup disclosure contains policy and the canonical skill catalog."""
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
