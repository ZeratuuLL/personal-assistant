"""The builders and the parameter reference: tools follow the definitions, writes are marked,
the committed reference is current, and nothing needs a generated file on disk."""
import contextlib
import copy
import io
import unittest
from unittest import mock

import jsonschema

from packages.domain_api import definition, generate, invoke, results
from packages.domain_api.validate import check_examples


def run(argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        status = generate.main(argv)
    return status, out.getvalue()


class BuilderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.definitions = definition.load_all()
        cls.tools = {tool["name"]: tool for tool in generate.tools_document(cls.definitions)["tools"]}

    def test_each_definition_is_one_tool_with_all_its_operations(self):
        self.assertEqual(sorted(self.definitions), list(self.tools))
        for name, loaded in self.definitions.items():
            self.assertEqual([], check_examples(loaded))
            entry = self.tools[name]
            self.assertEqual(list(loaded.operations), entry["operations"])
            self.assertEqual(list(loaded.operations), entry["input_schema"]["properties"][loaded.selector]["enum"])
            self.assertLessEqual(len(entry["description"]), generate.DESCRIPTION_LIMIT, name)

    def test_field_notes_cover_the_whole_operation_set(self):
        def described(tool, field):
            return self.tools[tool]["input_schema"]["properties"][field]["description"]
        self.assertIn("Not used by: list_profiles.", described("notion", "profile"))
        self.assertIn("Used by: create_private_page, create_subpage, create_database_page, insert_page_content, "
                      "replace_page_content. Required by: insert_page_content, replace_page_content.", described("notion", "content"))
        self.assertIn("Used by: list, freebusy, create, update, propose_time. Required by: propose_time. "
                      "In update: `timezone` needs `start`.", described("calendar", "timezone"))
        self.assertIn('In add: `due` is not allowed when `kind` is "note".', described("todo", "due"))

    def test_schemas_are_flat_accept_examples_and_refuse_other_operations(self):
        for tool, loaded in self.definitions.items():
            for operation in loaded.operations.values():
                entry = self.tools[tool]
                jsonschema.Draft202012Validator.check_schema(entry["input_schema"])
                self.assertFalse({"oneOf", "anyOf", "allOf", "not"} & set(entry["input_schema"]))
                for example in operation.examples:
                    jsonschema.validate(example, entry["input_schema"])
        with self.assertRaises(jsonschema.ValidationError):
            jsonschema.validate({"operation": "create_view"}, self.tools["slack"]["input_schema"])

    def test_every_rule_is_described_on_one_of_its_fields(self):
        for entry in self.tools.values():
            properties = entry["input_schema"]["properties"]
            for operation in entry["operations"]:
                for rule in self.definitions[entry["name"]].operations[operation].rules:
                    text = generate.rule_text(rule)
                    self.assertTrue(any(text in properties[f]["description"] for f in generate.rule_subjects(rule)), text)

    def test_skill_index_and_skill_text(self):
        skills = generate.skills_document()["skills"]
        registry = invoke.Registry(definitions=self.definitions)
        self.assertEqual(list(generate.SKILLS), [entry["id"] for entry in skills])
        self.assertEqual(skills[0]["text"], generate.skill_text(generate.SKILLS[0]))
        for refused in ("unknown", "../weather", "skills/weather/SKILL.md", "/etc/passwd", None,
                        ["weather"], "weather/SKILL.md", "Weather", "r11/weather"):
            with mock.patch("pathlib.Path.read_bytes", side_effect=AssertionError("unexpected read")):
                with self.assertRaises(generate.UnknownSkill):
                    generate.skill_text(refused)
                self.assertEqual(registry.begin("expand_skill_details", {"name": refused}).wait(), results.invalid_parameter("name"))
        for arguments, field in (({"name": "weather", "path": "private"}, "path"),
                                 ({"name": "weather", None: "private"}, None), (None, None)):
            self.assertEqual(registry.begin("expand_skill_details", arguments).wait(), results.invalid_parameter(field))
        with mock.patch("pathlib.Path.read_bytes", side_effect=OSError("private/path")):
            self.assertEqual(registry.begin("expand_skill_details", {"name": "weather"}).wait()["error"], "unknown_error")

    def test_skill_associations_reference_all_tools_named_in_authored_usage(self):
        self.assertEqual(set(generate.SKILL_TOOLS), set(generate.SKILLS))
        for skill, names in generate.SKILL_TOOLS.items():
            text = generate.skill_text(skill)
            self.assertEqual(len(names), len(set(names)))
            for name in names:
                self.assertIn(name, self.tools)
                self.assertIn(f"`{name}`", text, skill)
        self.assertEqual({name for names in generate.SKILL_TOOLS.values() for name in names}, set(self.tools))

    def test_skill_expansion_preserves_authored_line_endings_and_unicode(self):
        authored = "---\r\nname: weather\r\n---\r\nInstructions 東京.\r\n\r\n"
        with mock.patch("pathlib.Path.read_bytes", return_value=authored.encode("utf-8")):
            self.assertEqual(generate.skill_text("weather"), authored)

    def test_builders_need_no_generated_file(self):
        self.assertFalse((generate.PACKAGE_DIR / "generated" / "tools.json").exists())
        self.assertFalse((generate.PACKAGE_DIR / "generated" / "skills.json").exists())
        with mock.patch("pathlib.Path.exists", side_effect=AssertionError("no file lookup")):
            self.assertEqual(len(self.tools), len(generate.tools_document(self.definitions)["tools"]))

    def test_authoritative_skill_union_keeps_complete_schemas_in_canonical_order(self):
        cases = [((), ()), (("weather",), ("weather",)),
                 (("weather", "place-info", "weather"), ("map", "weather")),
                 (("meeting-scheduling",), ("calendar", "gmail")),
                 (("place-info", "route-planning"), ("map",)), (generate.SKILLS, tuple(self.tools))]
        for loaded, names in cases:
            with self.subTest(loaded=loaded):
                self.assertEqual(invoke.visible_definitions(loaded),
                                 [invoke.loader_definition(), *(self.tools[name] for name in names)])
        with self.assertRaises(generate.UnknownSkill):
            invoke.visible_definitions(["not-a-skill"])

    def test_direct_tools_and_independent_fresh_results(self):
        direct = copy.deepcopy(self.tools["weather"])
        direct.update(name="direct_fixture")
        with mock.patch.object(generate, "tools_document", return_value={"tools": [direct, *self.tools.values()]}):
            self.assertEqual(invoke.visible_definitions([]), [invoke.loader_definition(), direct])
            self.assertEqual(invoke.visible_definitions(["weather"])[1], direct)
        visible = invoke.visible_definitions(["weather"])
        visible[0]["input_schema"]["properties"]["name"]["enum"].clear()
        visible[1]["input_schema"]["properties"].clear()
        self.assertEqual(invoke.visible_definitions([]), [invoke.loader_definition()])
        self.assertEqual(invoke.visible_definitions(["weather"])[1], self.tools["weather"])


class ReferenceTest(unittest.TestCase):
    def test_committed_reference_is_current(self):
        status, output = run(["--check"])
        self.assertEqual(0, status, output)

    def test_reference_layout(self):
        definitions = definition.load_all()
        markdown = generate.reference_markdown(definitions)
        for tool, loaded in definitions.items():
            section = markdown.split(f"\n## {tool}\n", 1)[1].split("\n## ", 1)[0]
            self.assertEqual(1, section.count("| Parameter | Type or values | Description |"))
            self.assertEqual(1, section.count(f"| Operation (`{loaded.selector}`) |"))
            for operation in loaded.operations.values():
                self.assertIn(f"| `{operation.name}` | {operation.effect} |", section)
                for rule in operation.rules:
                    self.assertIn(generate.rule_text(rule), section)
            self.assertNotIn("Errors:", section)

    def test_rule_wording(self):
        self.assertEqual("Give exactly one of `a` or `b`; if several are given, the rejection names one of them.",
                         generate.rule_text({"kind": "exactly_one_of", "fields": ["a", "b"]}))
        self.assertEqual("`a` is only allowed when `b` includes \"x\".",
                         generate.rule_text({"kind": "forbidden_if", "field": "a",
                                             "when": {"not": {"field": "b", "contains": "x"}}}))


if __name__ == "__main__":
    unittest.main()
