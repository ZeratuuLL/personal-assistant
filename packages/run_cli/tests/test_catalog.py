import copy
import json
import shutil
import unittest

import packages.run_cli as run_cli
from packages.run_cli import catalog, results

from . import FIXTURE_CATALOG, REPO_ROOT

SCRATCH = REPO_ROOT / ".dev" / "run-cli-tests" / "catalog"

BASELINE_REJ_U = ('{"status":"rejected","error":"unsupported_command","message":"This command is not supported. '
                  'Check the skill instructions for the right command."}')
BASELINE_REJ_P_NAMED = ('{"status":"rejected","error":"invalid_parameter","parameter":"<name>",'
                        '"message":"Invalid parameter: <name>."}')
BASELINE_REJ_P_NONE = '{"status":"rejected","error":"invalid_parameter","parameter":null,"message":"Invalid parameter."}'

VALID = {
    "launcher": {"kind": "bin", "name": "sample"},
    "entry_point": "packages/sample/cli.py",
    "help": True,
    "diagnostics": [],
    "excluded": [],
    "commands": [{"id": "SA-1", "words": ["run"], "class": "R", "tags": [],
                  "positionals": [{"name": "QUERY", "required": True}],
                  "options": [{"name": "--country", "kind": "value"}, {"name": "--json", "kind": "flag"}]}],
}


class ResultsTest(unittest.TestCase):
    def test_rejections_are_byte_equal_to_the_baseline(self):
        self.assertEqual(results.dumps(results.unsupported_command()), BASELINE_REJ_U)
        self.assertEqual(results.dumps(results.invalid_parameter("--latitude")),
                         BASELINE_REJ_P_NAMED.replace("<name>", "--latitude"))
        self.assertEqual(results.dumps(results.invalid_parameter("QUERY")),
                         BASELINE_REJ_P_NAMED.replace("<name>", "QUERY"))
        self.assertEqual(results.dumps(results.invalid_parameter()), BASELINE_REJ_P_NONE)

    def test_serializer_orders_keys_whatever_the_input_order(self):
        shuffled = {"message": "Invalid parameter.", "parameter": None, "error": "invalid_parameter",
                    "status": "rejected"}
        self.assertEqual(results.dumps(shuffled), BASELINE_REJ_P_NONE)

    def test_completed_shapes(self):
        self.assertEqual(results.dumps(results.completed(0, {"a": 1})),
                         '{"status":"completed","exit_code":0,"output":{"a":1}}')
        self.assertEqual(results.dumps(results.completed(2, "text\n", stderr="warn\n")),
                         '{"status":"completed","exit_code":2,"output":"text\\n","stderr":"warn\\n"}')
        self.assertEqual(results.dumps(results.completed(0, "x", job="j-1")),
                         '{"status":"completed","exit_code":0,"output":"x","job":"j-1"}')

    def test_running_and_cancelled_shapes(self):
        self.assertEqual(results.dumps(results.running("j-1", "so far")),
                         '{"status":"running","job":"j-1","output":"so far","stderr":""}')
        self.assertEqual(results.dumps(results.cancelled("j-1", "so far")),
                         '{"status":"cancelled","job":"j-1","output":"so far"}')
        self.assertEqual(results.dumps(results.cancelled("j-1", "", stderr="e")),
                         '{"status":"cancelled","job":"j-1","output":"","stderr":"e"}')

    def test_non_ascii_is_kept(self):
        self.assertEqual(results.dumps(results.completed(0, "São Paulo 東京 🌧")),
                         '{"status":"completed","exit_code":0,"output":"São Paulo 東京 🌧"}')

    def test_is_rejection(self):
        self.assertTrue(results.is_rejection(results.unsupported_command()))
        self.assertFalse(results.is_rejection(results.completed(0, "")))


class WeatherCatalogTest(unittest.TestCase):
    def test_default_load_reads_the_package_catalog(self):
        loaded = catalog.load()
        self.assertEqual(loaded.directory, catalog.DEFAULT_DIRECTORY)
        self.assertEqual(loaded.repo_root, REPO_ROOT)
        file = loaded.bin_launcher("weather")
        self.assertEqual(file.entry_point, "packages/weather/cli.py")
        self.assertTrue(file.help)
        self.assertEqual(file.launcher.spellings(), ("bin/weather", "./bin/weather"))
        self.assertEqual([command.id for command in file.commands], ["W-1", "W-2"])

    def test_weather_catalog_matches_the_weather_parser(self):
        from packages.weather.units import UNIT_SYSTEMS
        _, get = catalog.load().command("W-2")
        self.assertEqual(get.option("--units").enum, tuple(UNIT_SYSTEMS))
        self.assertEqual({option.name for option in get.options if option.required},
                         {"--latitude", "--longitude", "--timezone", "--date"})
        self.assertEqual({option.name for option in get.options if option.numeric == "number"},
                         {"--latitude", "--longitude", "--deadline"})
        _, search = catalog.load().command("W-1")
        self.assertEqual([(item.name, item.required) for item in search.positionals], [("QUERY", True)])
        self.assertEqual(search.providers, ("Open-Meteo",))

    def test_wait_limit_is_recorded_once_and_within_bounds(self):
        self.assertIsInstance(run_cli.WAIT_LIMIT_SECONDS, int)
        self.assertTrue(0 < run_cli.WAIT_LIMIT_SECONDS <= 60)


class FixtureCatalogTest(unittest.TestCase):
    def setUp(self):
        self.catalog = catalog.load(FIXTURE_CATALOG, repo_root=REPO_ROOT / "elsewhere")

    def test_directory_and_repo_root_are_recorded(self):
        self.assertEqual(self.catalog.directory, FIXTURE_CATALOG)
        self.assertEqual(self.catalog.repo_root, REPO_ROOT / "elsewhere")
        self.assertEqual([file.path.name for file in self.catalog.files],
                         ["npm_tool.json", "setup.json", "tool.json"])

    def test_aliases_are_the_same_launcher(self):
        primary = self.catalog.npm_launcher("setup")
        alias = self.catalog.npm_launcher("setup:credentials")
        self.assertIs(primary[0], alias[0])
        self.assertEqual(primary[1], ())
        self.assertEqual(alias[1], ("--credentials",))
        self.assertEqual(primary[0].launcher.spellings(), ("npm run setup", "npm run setup:credentials"))
        self.assertEqual([(item.marker, item.streams) for item in alias[0].diagnostics],
                         [("Setup log: ", ("stdout",)), ("Details saved at ", ("stderr",))])
        self.assertIsNone(self.catalog.npm_launcher("setup:other"))
        self.assertIsNone(self.catalog.bin_launcher("setup"))

    def test_conditional_items_load_with_their_reason(self):
        _, call = self.catalog.command("FX-1")
        tool = call.positionals[0]
        self.assertTrue(tool.required and tool.conditional and tool.reason)
        option = call.option("--arguments-file")
        self.assertTrue(option.required and option.conditional and option.payload and option.reason)

    def test_other_fields_load(self):
        file, plan = self.catalog.command("FX-2")
        self.assertIsNone(file.entry_point)
        self.assertEqual(plan.required_one_of, (("--origin", "--origin-query"),))
        self.assertTrue(plan.option("--mode").repeatable)
        self.assertEqual(plan.option("--mode").enum, ("drive", "transit"))
        self.assertEqual(plan.option("--limit").numeric, "integer")
        self.assertEqual(plan.option("--json").kind, "flag")
        self.assertEqual(plan.command_class, "R")
        self.assertEqual(self.catalog.command("FX-3")[1].when_option, "--request-file")
        self.assertEqual([(item.words, item.id) for item in file.excluded], [(("auth", "enroll"), "EX-1")])
        self.assertEqual(self.catalog.command("FN-1")[1].tags, ("J",))
        self.assertIsNone(self.catalog.command("ZZ-9"))
        self.assertEqual(len(self.catalog.commands()), 8)


class InvalidCatalogTest(unittest.TestCase):
    def setUp(self):
        shutil.rmtree(SCRATCH, ignore_errors=True)
        SCRATCH.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, SCRATCH, ignore_errors=True)

    def write(self, name, document):
        (SCRATCH / name).write_text(json.dumps(document), encoding="utf-8")

    def variant(self, change):
        document = copy.deepcopy(VALID)
        change(document)
        return document

    def assert_refused(self, document, text):
        self.write("sample.json", document)
        with self.assertRaises(catalog.CatalogError) as caught:
            catalog.load(SCRATCH)
        self.assertIn("sample.json", str(caught.exception))
        self.assertIn(text, str(caught.exception))

    def test_valid_document_loads(self):
        self.write("sample.json", VALID)
        self.assertEqual(catalog.load(SCRATCH).command("SA-1")[1].words, ("run",))

    def test_missing_directory(self):
        with self.assertRaises(catalog.CatalogError):
            catalog.load(SCRATCH / "absent")

    def test_not_json(self):
        (SCRATCH / "sample.json").write_text("{", encoding="utf-8")
        with self.assertRaises(catalog.CatalogError):
            catalog.load(SCRATCH)

    def test_schema_violations(self):
        cases = {
            "missing help": lambda d: d.pop("help"),
            "unknown top-level key": lambda d: d.update(extra=1),
            "unknown launcher kind": lambda d: d.update(launcher={"kind": "shell", "name": "x"}),
            "alias on a bin launcher": lambda d: d["launcher"].update(aliases=[]),
            "option kind": lambda d: d["commands"][0]["options"][0].update(kind="text"),
            "option name": lambda d: d["commands"][0]["options"][0].update(name="country"),
            "numeric": lambda d: d["commands"][0]["options"][0].update(numeric="float"),
            "empty enum": lambda d: d["commands"][0]["options"][0].update(enum=[]),
            "conditional option without reason": lambda d: d["commands"][0]["options"][0].update(conditional=True),
            "conditional positional without reason":
                lambda d: d["commands"][0]["positionals"][0].update(conditional=True),
            "diagnostic stream": lambda d: d.update(diagnostics=[{"marker": "Log: ", "streams": ["tty"]}]),
            "excluded id": lambda d: d.update(excluded=[{"words": ["x"], "id": "X-1"}]),
            "excluded without words": lambda d: d.update(excluded=[{"words": [], "id": "EX-1"}]),
        }
        for label, change in cases.items():
            with self.subTest(label):
                self.assert_refused(self.variant(change), "sample.json")

    def test_consistency_violations(self):
        def duplicate_selector(d):
            d["commands"].append({**copy.deepcopy(d["commands"][0]), "id": "SA-2"})

        cases = {
            "when_option --missing is not a declared option":
                lambda d: d["commands"][0].update(when_option="--missing"),
            "required_one_of names undeclared option --missing":
                lambda d: d["commands"][0].update(required_one_of=[["--country", "--missing"]]),
            "same words and when_option": duplicate_selector,
            "an option is declared twice":
                lambda d: d["commands"][0]["options"].append({"name": "--json", "kind": "flag"}),
            "flag --json cannot have": lambda d: d["commands"][0]["options"][1].update(payload=True),
            "also listed as excluded": lambda d: d.update(excluded=[{"words": ["run"], "id": "EX-1"}]),
            "HP-1 is declared by": lambda d: d["commands"][0].update(id="HP-1"),
            "follows an optional one": lambda d: d["commands"][0].update(
                positionals=[{"name": "FIRST"}, {"name": "SECOND", "required": True}]),
        }
        for text, change in cases.items():
            with self.subTest(text):
                self.assert_refused(self.variant(change), text)

    def test_duplicates_across_files(self):
        self.write("a.json", VALID)
        self.write("sample.json", self.variant(lambda d: d["launcher"].update(name="other")))
        with self.assertRaises(catalog.CatalogError) as caught:
            catalog.load(SCRATCH)
        self.assertIn("id SA-1 is also in a.json", str(caught.exception))
        self.write("sample.json", self.variant(lambda d: d["commands"][0].update(id="SB-1")))
        with self.assertRaises(catalog.CatalogError) as caught:
            catalog.load(SCRATCH)
        self.assertIn("launcher bin/sample is also in a.json", str(caught.exception))

    def test_alias_cannot_repeat_another_launcher(self):
        self.write("a.json", self.variant(lambda d: d.update(launcher={"kind": "npm", "script": "one"})))
        self.write("b.json", self.variant(lambda d: (
            d.update(launcher={"kind": "npm", "script": "two", "aliases": [{"script": "one", "supplies": []}]}),
            d["commands"][0].update(id="SB-1"))))
        with self.assertRaises(catalog.CatalogError) as caught:
            catalog.load(SCRATCH)
        self.assertIn("launcher npm run one is also in a.json", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
