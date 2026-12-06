"""The generator (node 5): tool list equals the definitions, committed output is current,
host schemas agree with the examples, and rules read as stated."""
import contextlib
import io
import json
import shutil
import unittest
import unittest.mock

import jsonschema

from packages.domain_api import definition, generate
from packages.domain_api.validate import check_examples, validate

PACKAGE_DIR = definition.PACKAGE_DIR
SCRATCH = PACKAGE_DIR.parents[1] / ".dev" / "domain-api-tests" / "generate"


def run(argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        status = generate.main(argv)
    return status, out.getvalue()


class GenerateCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.definitions = definition.load_all()
        cls.document = generate.tools_document(cls.definitions)
        cls.by_name = {tool["name"]: tool for tool in cls.document["tools"]}


class ToolListTest(GenerateCase):
    def test_tool_list_equals_the_definitions(self):
        expected = {}
        for tool, loaded in self.definitions.items():
            for operation in loaded.operations.values():
                name = tool if operation.effect == "read" else tool + "_write"
                expected.setdefault(name, (tool, operation.effect, []))[2].append(operation.name)
        self.assertEqual(set(expected), set(self.by_name))
        for name, (tool, effect, operations) in expected.items():
            with self.subTest(binding=name):
                entry = self.by_name[name]
                self.assertEqual((tool, effect, operations), (entry["tool"], entry["effect"], entry["operations"]))
                selector = self.definitions[tool].selector
                self.assertEqual(operations, entry["input_schema"]["properties"][selector]["enum"])

    def test_reads_and_writes_are_separate_bindings(self):
        for entry in self.document["tools"]:
            loaded = self.definitions[entry["tool"]]
            effects = {loaded.operations[op].effect for op in entry["operations"]}
            self.assertEqual({entry["effect"]}, effects, entry["name"])
        self.assertIn("slack_write", self.by_name)
        self.assertNotIn("send_message", self.by_name["slack"]["operations"])
        self.assertNotIn("weather_write", self.by_name)

    def test_committed_json_is_current(self):
        status, output = run(["--check", "--only", "json"])
        self.assertEqual(0, status, output)
        self.assertEqual(generate.TOOLS_FILE.read_text(encoding="utf-8"), generate.tools_json(self.definitions))

    def test_check_reports_stale_output_and_writes_nothing(self):
        shutil.rmtree(SCRATCH, ignore_errors=True)
        SCRATCH.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, SCRATCH, True)
        for path in definition.DEFAULT_DIRECTORY.glob("*.json"):
            shutil.copy(path, SCRATCH / path.name)
        changed = json.loads((SCRATCH / "weather.json").read_text())
        changed["description"] += " Changed."
        (SCRATCH / "weather.json").write_text(json.dumps(changed))
        before = generate.TOOLS_FILE.read_bytes()
        status, output = run(["--check", "--only", "json", "--definitions", str(SCRATCH)])
        self.assertEqual(1, status)
        self.assertIn("STALE packages/domain_api/generated/tools.json", output)
        self.assertEqual(before, generate.TOOLS_FILE.read_bytes())

    def test_output_is_deterministic(self):
        self.assertEqual(generate.tools_json(self.definitions), generate.tools_json(definition.load_all()))
        self.assertEqual(generate.reference_markdown(self.definitions),
                         generate.reference_markdown(definition.load_all()))


class SchemaTest(GenerateCase):
    def test_every_definition_example_validates(self):
        for loaded in self.definitions.values():
            self.assertEqual([], check_examples(loaded), loaded.tool)

    def test_host_schemas_are_flat_valid_schemas(self):
        for entry in self.document["tools"]:
            with self.subTest(binding=entry["name"]):
                schema = entry["input_schema"]
                jsonschema.Draft202012Validator.check_schema(schema)
                self.assertEqual("object", schema["type"])
                self.assertFalse(schema["additionalProperties"])
                self.assertFalse({"oneOf", "anyOf", "allOf", "not"} & set(schema))

    def test_examples_fit_their_binding_schema(self):
        for tool, loaded in self.definitions.items():
            for operation in loaded.operations.values():
                entry = self.by_name[generate.binding_name(tool, operation.effect)]
                for example in operation.examples:
                    with self.subTest(binding=entry["name"], example=example):
                        jsonschema.validate(example, entry["input_schema"])

    def test_a_read_binding_schema_refuses_a_write_operation(self):
        loaded = self.definitions["slack"]
        write = next(op for op in loaded.operations.values() if op.effect == "write")
        with self.assertRaises(jsonschema.ValidationError):
            jsonschema.validate(write.examples[0], self.by_name["slack"]["input_schema"])

    def test_defaults_patterns_and_formats_are_kept(self):
        route = self.by_name["map"]["input_schema"]["properties"]
        self.assertEqual(["drive"], route["modes"]["default"])
        self.assertEqual(self.definitions["map"].fields["origin_coordinates"]["pattern"],
                         route["origin_coordinates"]["pattern"])
        self.assertEqual(["drive", "transit"], route["modes"]["items"]["enum"])
        weather = self.by_name["weather"]["input_schema"]["properties"]
        self.assertEqual("^[^-]", weather["query"]["pattern"])

    def test_rules_are_described_on_their_fields(self):
        properties = self.by_name["map"]["input_schema"]["properties"]
        one_of = "Give exactly one of `query` or `place_id`; if several are given, the rejection names one of them."
        self.assertIn(one_of, properties["query"]["description"])
        self.assertIn(one_of, properties["place_id"]["description"])
        self.assertIn("`rail_only` is only allowed when `modes` includes \"transit\".",
                      properties["rail_only"]["description"])
        self.assertIn("Used by: route.", properties["modes"]["description"])

    def test_descriptions_summarise_operations_and_needs(self):
        description = self.by_name["map"]["description"]
        self.assertIn("- place: ", description)
        self.assertIn("Needs `include`; one of `query` or `place_id`.", description)
        self.assertNotIn("Give exactly one of", description)
        self.assertIn("Every operation except list_profiles needs `profile`.", self.by_name["notion"]["description"])

    def test_every_rule_is_in_a_field_description(self):
        # Nothing is lost by the short description: each rule of a binding's operations is
        # written on at least one of its fields.
        for entry in self.document["tools"]:
            loaded = self.definitions[entry["tool"]]
            properties = entry["input_schema"]["properties"]
            for operation in entry["operations"]:
                for rule in loaded.operations[operation].rules:
                    with self.subTest(binding=entry["name"], rule=rule):
                        text = generate.rule_text(rule)
                        self.assertTrue(any(text in properties[field]["description"]
                                            for field in generate.rule_subjects(rule)))

    def test_descriptions_stay_under_the_limit(self):
        for entry in self.document["tools"]:
            with self.subTest(binding=entry["name"]):
                self.assertLessEqual(len(entry["description"]), generate.DESCRIPTION_LIMIT)
        self.assertLess(generate.DESCRIPTION_LIMIT, 2000)

    def test_schema_does_not_replace_the_validator(self):
        # Rules stay text in the host schema; the validator still rejects the combination.
        request = {"operation": "place", "query": "Space Needle", "place_id": "abc", "include": ["hours"]}
        jsonschema.validate(request, self.by_name["map"]["input_schema"])
        self.assertEqual("rejected", validate("map", request, self.definitions)["status"])


class WordingTest(unittest.TestCase):
    def test_rule_texts(self):
        cases = [
            ({"kind": "at_least_one_of", "fields": ["a", "b"]}, "Give at least one of `a` or `b`."),
            ({"kind": "conflicts", "fields": ["a", "b", "c"]},
             "Give at most one of `a`, `b` or `c`; if several are given, the rejection names one of them."),
            ({"kind": "requires", "field": "a", "fields": ["b", "c"]}, "`a` needs `b` and `c`."),
            ({"kind": "required_if", "field": "a", "when": {"field": "b", "equals": "x"}},
             "`a` is required when `b` is \"x\"."),
            ({"kind": "forbidden_if", "field": "a", "when": {"field": "b", "present": True}},
             "`a` is not allowed when `b` is given."),
            ({"kind": "forbidden_if", "field": "a", "when": {"not": {"field": "b", "in": [1, 2]}}},
             "`a` is only allowed when `b` is one of 1, 2."),
            ({"kind": "allowed_values", "field": "a", "values": [1, 2], "when": {"not": {"field": "b", "equals": 3}}},
             "`a` may only be 1, 2 when `b` is not 3."),
            ({"kind": "before", "first": "a", "second": "b"}, "`a` must be before `b` when both are given."),
            ({"kind": "before", "first": "a", "second": "b", "allow_equal": True},
             "`a` must be on or before `b` when both are given."),
            ({"kind": "unique_by", "field": "a", "key": "k"}, "Each item of `a` must have a different `k`."),
        ]
        for rule, text in cases:
            with self.subTest(rule=rule):
                self.assertEqual(text, generate.rule_text(rule))

    def test_reference_covers_every_operation(self):
        definitions = definition.load_all()
        markdown = generate.reference_markdown(definitions)
        for tool, loaded in definitions.items():
            section = markdown.split(f"\n## {tool}\n", 1)[1].split("\n## ", 1)[0]
            with self.subTest(tool=tool):
                for name, operation in loaded.operations.items():
                    self.assertIn(f"- `{name}` ({operation.effect}): ", section)
                # One parameter table per tool, each field listed once.
                self.assertEqual(1, section.count("| Parameter | Type | Operations |"))
                fields = {field for operation in loaded.operations.values() for field in operation.fields}
                for field in fields:
                    self.assertEqual(1, section.count(f"\n| `{field}` |"), field)
                # Rules in words; a few examples, one per fence.
                for operation in loaded.operations.values():
                    for rule in operation.rules:
                        self.assertIn(generate.rule_text(rule), section)
                fences = section.count("```json\n")
                self.assertLessEqual(fences, min(generate.REFERENCE_EXAMPLES, len(loaded.operations)))
                if any(op.examples for op in loaded.operations.values()):
                    self.assertGreaterEqual(fences, 1)
        self.assertNotIn("\n### ", markdown)
        self.assertIn("Bindings: `slack` (read); `slack_write` (write).", markdown)
        self.assertIn("| `modes` | array | route | `[\"drive\"]` |", markdown)
        self.assertIn("| `profile` | string | all except list_profiles (required) |", markdown)

    def test_every_json_fence_in_the_reference_parses(self):
        definitions = definition.load_all()
        markdown = generate.reference_markdown(definitions)
        blocks, current = [], None
        for line in markdown.splitlines():
            if current is None and line.strip() == "```json":
                current = []
            elif current is not None and line.strip() == "```":
                blocks.append("\n".join(current))
                current = None
            elif current is not None:
                current.append(line)
        self.assertIsNone(current, "a json fence is not closed")
        self.assertTrue(blocks)
        for block in blocks:
            with self.subTest(block=block[:80]):
                example = json.loads(block)
                self.assertIsInstance(example, dict)
                tool = next(name for name, loaded in definitions.items()
                            if example in [ex for op in loaded.operations.values() for ex in op.examples])
                self.assertEqual("Request", type(validate(tool, example, definitions)).__name__)

    def test_reference_lists_each_error_detail_under_its_code(self):
        definitions = definition.load_all()
        markdown = generate.reference_markdown(definitions)
        with_details = [tool for tool, loaded in definitions.items() if loaded.error_details]
        self.assertIn("flight", with_details)
        self.assertEqual(len(with_details), markdown.count(generate.ERROR_DETAIL_NOTE))
        self.assertIn("optional field `detail`", generate.ERROR_DETAIL_NOTE)
        for tool, loaded in definitions.items():
            section = markdown.split(f"\n## {tool}\n", 1)[1].split("\n## ", 1)[0]
            with self.subTest(tool=tool):
                self.assertEqual(bool(loaded.error_details), "| Code | Detail | Meaning |" in section)
                for code, listed in loaded.error_details.items():
                    self.assertEqual(1, section.count(f"\n| `{code}` | {generate._cell(loaded.errors[code])} |"))
                    for detail, text in listed.items():
                        self.assertEqual(1, section.count(f"\n| `{code}` | `{detail}` | {generate._cell(text)} |"))
                if loaded.error_details:  # the detail table follows the error table
                    self.assertLess(section.index("| Code | Meaning |"), section.index(generate.ERROR_DETAIL_NOTE))
        flight = definitions["flight"].error_details["AUTH_INTERACTION_REQUIRED"]["SESSION_SIGNED_OUT"]
        self.assertIn(f"| `AUTH_INTERACTION_REQUIRED` | `SESSION_SIGNED_OUT` | {flight} |", markdown)

    def test_reference_declares_its_audience_first(self):
        lines = generate.reference_markdown(definition.load_all()).splitlines()
        self.assertEqual("# Task tool parameter reference", lines[0])
        self.assertEqual(generate.REFERENCE_AUDIENCE, lines[2])
        self.assertTrue(lines[2].startswith("Audience: "))


class SkillIndexTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.document = generate.skills_document()
        cls.committed = json.loads(generate.SKILLS_FILE.read_text(encoding="utf-8"))

    def test_index_lists_exactly_the_ten_skills(self):
        skills = [entry["id"] for entry in self.document["skills"] if entry["kind"] == "skill"]
        self.assertEqual(10, len(skills))
        self.assertEqual(list(generate.SKILLS), skills)
        on_disk = sorted(path.parent.name for path in generate.SKILLS_DIR.glob("*/SKILL.md"))
        self.assertEqual(on_disk, sorted(skills))

    def test_entries_carry_declared_ids_descriptions_and_text(self):
        ids = [entry["id"] for entry in self.document["skills"]]
        self.assertEqual(len(ids), len(set(ids)))
        for entry in self.document["skills"]:
            with self.subTest(entry=entry["id"]):
                self.assertEqual({"id", "skill", "kind", "description", "text"}, set(entry))
                self.assertTrue(entry["description"])
                self.assertIn(entry["kind"], ("skill", "reference"))
                if entry["kind"] == "skill":
                    self.assertEqual(entry["id"], entry["skill"])
                    path = generate.SKILLS_DIR / entry["skill"] / "SKILL.md"
                else:
                    self.assertTrue(entry["id"].startswith(entry["skill"] + "/"))
                    path = generate.SKILLS_DIR / entry["skill"] / "references" / (entry["id"].split("/", 1)[1] + ".md")
                self.assertEqual(path.read_text(encoding="utf-8"), entry["text"])

    def test_every_allowlisted_reference_is_a_file_under_its_own_skill(self):
        root = generate.SKILLS_DIR.resolve()
        for skill, files in generate.SKILL_REFERENCES.items():
            self.assertIn(skill, generate.SKILLS)
            for name in files:
                with self.subTest(skill=skill, reference=name):
                    self.assertNotIn("/", name)
                    self.assertTrue(name.endswith(".md"))
                    path = (generate.SKILLS_DIR / skill / "references" / name).resolve()
                    self.assertTrue(path.is_file())
                    self.assertEqual(root / skill / "references", path.parent)
        references = [entry for entry in self.document["skills"] if entry["kind"] == "reference"]
        self.assertEqual(sum(len(files) for files in generate.SKILL_REFERENCES.values()), len(references))

    def scratch_skills(self):
        """A fresh copy of the declared SKILL.md files only, removed after the test.

        Only the declared files are copied, so stray folders in the checkout (an empty
        ``references/``, an earlier run's leftovers) never reach the scratch tree.
        """
        shutil.rmtree(SCRATCH, ignore_errors=True)
        self.addCleanup(shutil.rmtree, SCRATCH, True)
        root = SCRATCH / "skills"
        for skill in generate.SKILLS:
            (root / skill).mkdir(parents=True, exist_ok=True)
            shutil.copy(generate.SKILLS_DIR / skill / "SKILL.md", root / skill / "SKILL.md")
        return root

    def test_allowlisted_reference_is_included(self):
        root = self.scratch_skills()
        references = root / "flight-search" / "references"
        references.mkdir(parents=True, exist_ok=True)
        (references / "keychain.md").write_text("# Keychain\n")
        (references / "other.md").write_text("# Not listed\n")
        allow = {"flight-search": {"keychain.md": "Saved-credential setup for flight sources."}}
        with unittest.mock.patch.object(generate, "SKILL_REFERENCES", allow):
            entries = generate.skills_document(root)["skills"]
        added = [entry for entry in entries if entry["kind"] == "reference"]
        self.assertEqual([{"id": "flight-search/keychain", "skill": "flight-search", "kind": "reference",
                           "description": "Saved-credential setup for flight sources.", "text": "# Keychain\n"}], added)

    def test_committed_index_is_current_and_stores_no_path(self):
        status, output = run(["--check", "--only", "skills"])
        self.assertEqual(0, status, output)
        text = generate.SKILLS_FILE.read_text(encoding="utf-8")
        self.assertNotIn(str(PACKAGE_DIR.parents[1]), text)
        for entry in self.committed["skills"]:
            for key in ("id", "skill", "kind", "description"):
                self.assertFalse(entry[key].startswith("/"), entry[key])
        self.assertNotIn("/Users/", text)

    def test_check_detects_a_stale_index(self):
        root = self.scratch_skills()
        path = root / "weather" / "SKILL.md"
        path.write_text(path.read_text(encoding="utf-8") + "\nOne more line.\n", encoding="utf-8")
        before = generate.SKILLS_FILE.read_bytes()
        status, output = run(["--check", "--only", "skills", "--skills-dir", str(root)])
        self.assertEqual(1, status)
        self.assertIn("STALE packages/domain_api/generated/skills.json", output)
        self.assertEqual(before, generate.SKILLS_FILE.read_bytes())

    def test_a_skill_without_front_matter_is_refused(self):
        root = self.scratch_skills()
        (root / "slack" / "SKILL.md").write_text("# Slack\n", encoding="utf-8")
        status, output = run(["--check", "--only", "skills", "--skills-dir", str(root)])
        self.assertEqual(2, status)
        self.assertIn("ERROR: skills:", output)


if __name__ == "__main__":
    unittest.main()
