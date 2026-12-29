"""The tools each loaded skill makes visible, and the wording of a rule in a tool's schema."""
import unittest

from packages.domain_api import definition, generate, invoke


class BuilderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.definitions = definition.load_all()
        cls.tools = {tool["name"]: tool for tool in generate.tools_document(cls.definitions)["tools"]}

    def test_field_notes_cover_the_whole_operation_set(self):
        def described(tool, field):
            return self.tools[tool]["input_schema"]["properties"][field]["description"]
        self.assertIn("Not used by: list_profiles.", described("notion", "profile"))
        self.assertIn("Used by: create_private_page, create_subpage, create_database_page, insert_page_content, "
                      "replace_page_content. Required by: insert_page_content, replace_page_content.", described("notion", "content"))
        self.assertIn("Used by: list, freebusy, create, update, propose_time. Required by: propose_time. "
                      "In update: `timezone` needs `start`.", described("calendar", "timezone"))
        self.assertIn('In add: `due` is not allowed when `kind` is "note".', described("todo", "due"))

    def test_authoritative_skill_union_keeps_complete_schemas_in_canonical_order(self):
        cases = [((), ()), (("weather",), ("weather",)),
                 (("weather", "place-info", "weather"), ("map", "weather")),
                 (("meeting-scheduling",), ("calendar", "gmail")),
                 (("place-info", "route-planning"), ("map",)), (generate.SKILLS, tuple(self.tools))]
        for loaded, names in cases:
            with self.subTest(loaded=loaded):
                self.assertEqual(invoke.visible_definitions(loaded),
                                 [invoke.loader_definition(), invoke.location_definition(),
                                  *(self.tools[name] for name in names)])
        with self.assertRaises(generate.UnknownSkill):
            invoke.visible_definitions(["not-a-skill"])


class ReferenceTest(unittest.TestCase):
    def test_rule_wording(self):
        self.assertEqual("Give exactly one of `a` or `b`; if several are given, the rejection names one of them.",
                         generate.rule_text({"kind": "exactly_one_of", "fields": ["a", "b"]}))
        self.assertEqual("`a` is only allowed when `b` includes \"x\".",
                         generate.rule_text({"kind": "forbidden_if", "field": "a",
                                             "when": {"not": {"field": "b", "contains": "x"}}}))


if __name__ == "__main__":
    unittest.main()
