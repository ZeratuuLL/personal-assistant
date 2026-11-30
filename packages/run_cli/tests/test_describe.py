"""The tool description and the supported-command listing (T12, T01 content)."""
import json
import unittest

import jsonschema

from packages.run_cli import WAIT_LIMIT_SECONDS, catalog
from packages.run_cli.describe import INPUT_SCHEMA, command_spellings, description, listing

from . import FIXTURE_CATALOG

PARAMETER_FIELDS = {"name", "required", "kind", "numeric", "enum", "payload"}


class DescriptionTest(unittest.TestCase):
    def test_fields(self):
        described = description()
        self.assertEqual(described["name"], "run_cli")
        self.assertEqual(described["wait_limit_seconds"], WAIT_LIMIT_SECONDS)
        self.assertIn(f"{WAIT_LIMIT_SECONDS} seconds", described["description"])
        self.assertEqual(described["input_schema"], INPUT_SCHEMA)
        json.dumps(described)

    def test_schema_accepts_the_four_request_shapes(self):
        validator = jsonschema.Draft202012Validator(description()["input_schema"])
        validator.check_schema(INPUT_SCHEMA)
        for request in (
            {"command": "bin/weather search 'Cambridge' --country US"},
            {"command": "./bin/notion call x --arguments-file -", "payload": {"id": "PAGE"}},
            {"job": "j-3f9c2a71b0d4"},
            {"job": "j-3f9c2a71b0d4", "cancel": True},
            {"diagnostic": "/path/the/tool/printed"},
        ):
            with self.subTest(request=request):
                self.assertTrue(validator.is_valid(request))

    def test_schema_rejects_other_shapes(self):
        validator = jsonschema.Draft202012Validator(INPUT_SCHEMA)
        for request in (
            {}, {"command": ""}, {"command": 42}, {"command": None}, {"payload": {}},
            {"command": "bin/weather search x", "payload": [1]},
            {"command": "bin/weather search x", "extra": 1},
            {"job": "j-1", "cancel": False}, {"job": "j-1", "cancel": "true"},
            {"job": "j-1", "diagnostic": "/x"}, {"diagnostic": 5}, "bin/weather search x", 5,
        ):
            with self.subTest(request=request):
                self.assertFalse(validator.is_valid(request))


class ListingTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = catalog.load()
        cls.listing = listing(cls.catalog)

    def test_one_entry_per_catalog_id_and_no_excluded_command(self):
        ids = [entry["id"] for entry in self.listing["commands"]]
        self.assertEqual(ids, [command.id for _file, command in self.catalog.commands()])
        self.assertEqual(len(ids), len(set(ids)))
        excluded = {item.id for file in self.catalog.files for item in file.excluded}
        self.assertTrue(excluded)
        self.assertFalse(excluded & set(ids))
        excluded_spellings = {spelling for file in self.catalog.files for item in file.excluded
                              for spelling in command_spellings(file.launcher, item.words)}
        listed = {spelling for entry in self.listing["commands"] for spelling in entry["command"]}
        self.assertFalse(excluded_spellings & listed)

    def test_entry_fields(self):
        self.assertEqual(self.listing["wait_limit_seconds"], WAIT_LIMIT_SECONDS)
        for entry in self.listing["commands"]:
            with self.subTest(entry=entry["id"]):
                self.assertLessEqual({"id", "command", "entry_point", "class", "tags", "providers", "parameters"},
                                     set(entry))
                for parameter in entry["parameters"]:
                    self.assertLessEqual(PARAMETER_FIELDS, set(parameter))
                    self.assertIn(parameter["kind"], ("positional", "flag", "value"))

    def test_weather_entry(self):
        (w1,) = [entry for entry in self.listing["commands"] if entry["id"] == "W-1"]
        self.assertEqual(w1["command"], ["bin/weather search", "./bin/weather search"])
        self.assertEqual(w1["entry_point"], "packages/weather/cli.py")
        self.assertEqual(w1["class"], "R")
        query = next(p for p in w1["parameters"] if p["name"] == "QUERY")
        self.assertEqual((query["kind"], query["required"]), ("positional", True))

    def test_setup_spellings_include_the_alias(self):
        by_id = {entry["id"]: entry for entry in self.listing["commands"]}
        self.assertEqual(by_id["SU-1"]["command"], ["npm run setup"])
        self.assertEqual(by_id["SU-2"]["command"], ["npm run setup -- --credentials", "npm run setup:credentials"])

    def test_payload_and_enum_parameters(self):
        by_id = {entry["id"]: entry for entry in self.listing["commands"]}
        arguments_file = next(p for p in by_id["S-7"]["parameters"] if p["name"] == "--arguments-file")
        self.assertTrue(arguments_file["payload"])
        self.assertTrue(arguments_file["required"])
        enums = [p for entry in self.listing["commands"] for p in entry["parameters"] if p["enum"]]
        self.assertTrue(enums)
        self.assertTrue(all(isinstance(p["enum"], list) for p in enums))

    def test_help_launchers(self):
        expected = [spelling for file in self.catalog.files if file.help
                    for spelling in command_spellings(file.launcher, ["--help"])]
        self.assertEqual(self.listing["help_launchers"], expected)
        self.assertIn("bin/weather --help", expected)
        self.assertIn("./bin/weather --help", expected)

    def test_listing_is_json(self):
        json.dumps(self.listing)


class SpellingTest(unittest.TestCase):
    def test_fixture_alias_spellings(self):
        for file in catalog.load(FIXTURE_CATALOG).files:
            for command in file.commands:
                spellings = command_spellings(file.launcher, command.words)
                self.assertEqual(len(spellings), len(set(spellings)))
                self.assertTrue(spellings[0].startswith(file.launcher.spellings()[0]))


if __name__ == "__main__":
    unittest.main()
