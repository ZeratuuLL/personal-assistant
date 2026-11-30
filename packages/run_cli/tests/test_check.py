"""The consistency check (``packages.run_cli.check``): clean tree, each divergence kind, exit 2.

Each test copies the real catalog into a scratch folder under the repository's ignored
``.dev/`` directory, changes one thing, and runs the check against it. Parser-side changes
use a modified parser passed in place of the launcher's own. The TypeScript tables are read
once with Node and reused. Nothing is started except Node for the tables and the check's own
module for the entry-point test.
"""
import contextlib
import importlib
import io
import json
import shutil
import subprocess
import sys
import unittest

from packages.run_cli import check

from . import REPO_ROOT

CATALOG_DIR = REPO_ROOT / "packages" / "run_cli" / "catalog"
SCRATCH = REPO_ROOT / ".dev" / "run_cli-check-tests"


def _parser(module, factory):
    return getattr(importlib.import_module(module), factory)()


class CheckTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tables = check.read_ts_tables(REPO_ROOT)

    def setUp(self):
        self.scratch = SCRATCH / self.id().rsplit(".", 1)[-1]
        shutil.rmtree(self.scratch, ignore_errors=True)
        self.addCleanup(shutil.rmtree, self.scratch, True)

    def catalog(self, filename=None, change=None):
        """A copy of the real catalog with ``change(document)`` applied to one file."""
        target = self.scratch / "catalog"
        shutil.copytree(CATALOG_DIR, target)
        if filename:
            path = target / filename
            document = json.loads(path.read_text(encoding="utf-8"))
            change(document)
            path.write_text(json.dumps(document), encoding="utf-8")
        return target

    def run_check(self, catalog_dir=None, **kwargs):
        kwargs.setdefault("ts_tables", self.tables)
        return check.run_check(catalog_dir or self.catalog(), **kwargs)

    def assertDiverges(self, result, *fragments):
        status, lines = result
        divergences = [line for line in lines if line.startswith("DIVERGENCE ")]
        self.assertEqual(status, 1, "\n".join(lines))
        self.assertEqual(lines[-1], f"FAILED: {len(divergences)} divergence(s)")
        for fragment in fragments:
            self.assertTrue(any(fragment in line for line in divergences),
                            f"no divergence names {fragment!r}:\n" + "\n".join(divergences))

    @staticmethod
    def command(document, entry_id):
        return next(c for c in document["commands"] if c["id"] == entry_id)

    @staticmethod
    def option(command, name):
        return next(o for o in command["options"] if o["name"] == name)

    # ------------------------------------------------------------ clean tree

    def test_entry_point_exits_zero_on_this_tree_and_lists_conditional_and_not_compared(self):
        done = subprocess.run([sys.executable, "-m", "packages.run_cli.check"], cwd=REPO_ROOT,
                              capture_output=True, text=True, timeout=300)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        lines = done.stdout.splitlines()
        self.assertEqual(lines[-1], "OK: no divergence")
        self.assertFalse([line for line in lines if line.startswith("DIVERGENCE")])
        self.assertIn("CONDITIONAL bin/slack S-7 TOOL: ", "\n".join(lines))
        self.assertTrue(any(line.startswith("CONDITIONAL bin/slack S-7 --arguments-file: ") for line in lines))
        self.assertTrue(any(line.startswith("CONDITIONAL npm run flight F-11 (search) required_one_of") for line in lines))
        self.assertIn("NOT COMPARED npm run setup / npm run setup:credentials: scripts/setup.mjs has no exported option table", lines)
        self.assertTrue(any(line.startswith("NOT COMPARED npm run build:browser-extension: ") for line in lines))
        self.assertTrue(any(line.startswith("NOT COMPARED npm run hotel: H-3 (profile add) per-command option set") for line in lines))
        for launcher in ("bin/weather", "bin/place-info", "bin/route-plan", "bin/google", "bin/notion", "bin/slack",
                         "bin/device-state", "npm run flight", "npm run browser", "npm run hotel", "npm run hotel-connector"):
            self.assertTrue(any(line.startswith(f"CHECKED {launcher}: ") for line in lines), launcher)

    def test_main_rejects_arguments_with_exit_two(self):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(check.main(["--unexpected"]), 2)
        self.assertTrue(out.getvalue().startswith("ERROR: could not run: "))

    # ------------------------------------------------------------ inventory

    def test_catalog_that_does_not_load_diverges(self):
        target = self.catalog()
        (target / "weather.json").write_text("{", encoding="utf-8")
        self.assertDiverges(self.run_check(target), "DIVERGENCE catalog load: weather.json")

    def test_inventory_class_tags_providers_and_ids(self):
        def change(document):
            self.command(document, "W-1")["class"] = "W"
            self.command(document, "W-1")["tags"] = ["J"]
            self.command(document, "W-2")["providers"] = ["Open-Meteo"]
            self.command(document, "W-2")["id"] = "W-9"
        self.assertDiverges(self.run_check(self.catalog("weather.json", change)),
                            "inventory W-1: class", "inventory W-1: tags", "inventory W-9: catalog command is not in",
                            "inventory W-2: inventory entry has no catalog command")

    # ------------------------------------------------------------ subcommand parsers

    def weather_parser_with(self, edit):
        def factory():
            parser = _parser("packages.weather.cli", "build_parser")
            edit(parser)
            return parser
        return {"weather": factory}

    @staticmethod
    def subparser(parser, *words):
        import argparse
        for word in words:
            sub = next(a for a in parser._actions if isinstance(a, argparse._SubParsersAction))
            parser = sub.choices[word]
        return parser

    def test_option_only_in_parser(self):
        parsers = self.weather_parser_with(lambda p: self.subparser(p, "get").add_argument("--extra"))
        self.assertDiverges(self.run_check(parsers=parsers), "W-2 (get): option --extra is in the parser but not the catalog")

    def test_option_only_in_catalog(self):
        change = lambda d: self.command(d, "W-1")["options"].append({"name": "--extra", "kind": "flag"})
        self.assertDiverges(self.run_check(self.catalog("weather.json", change)),
                            "W-1 (search): option --extra is in the catalog but not the parser")

    def test_flag_or_value_enumeration_numeric_and_required(self):
        def change(document):
            get = self.command(document, "W-2")
            self.option(get, "--country")["kind"] = "flag"
            self.option(get, "--units")["enum"] = ["metric"]
            self.option(get, "--deadline")["numeric"] = "integer"
            self.option(get, "--timezone")["required"] = False
        self.assertDiverges(self.run_check(self.catalog("weather.json", change)),
                            "--country is a flag in the catalog but a value", "--units enumeration differs",
                            "--deadline numeric type differs", "--timezone is optional in the catalog but required")

    def test_positionals(self):
        change = lambda d: self.command(d, "W-1")["positionals"].__setitem__(0, {"name": "QUERY", "required": False})
        self.assertDiverges(self.run_check(self.catalog("weather.json", change)), "W-1 (search): positionals differ")

    def test_required_exclusive_group(self):
        change = lambda d: self.command(d, "PI-1").pop("required_one_of")
        self.assertDiverges(self.run_check(self.catalog("place_info.json", change)),
                            "PI-1 (get): required exclusive groups differ")

    def test_conditional_item_is_compared_as_optional(self):
        def change(document):
            option = self.option(self.command(document, "W-2"), "--country")
            option.update(required=True, conditional=True, reason="test reason")
        status, lines = self.run_check(self.catalog("weather.json", change))
        self.assertEqual(status, 0, "\n".join(lines))
        self.assertIn("CONDITIONAL bin/weather W-2 --country: test reason", lines)

    def test_route_plan_union_with_when_option(self):
        change = lambda d: self.option(self.command(d, "RP-1"), "--origin").__setitem__("required", True)
        self.assertDiverges(self.run_check(self.catalog("route_plan.json", change)),
                            "RP-1/RP-2 (plan): --origin is required in the catalog but optional")

    def test_coverage_subcommand_choices_and_exclusions(self):
        def change(document):
            document["excluded"] = []
            document["commands"].append({"id": "RP-9", "words": ["auth", "rotate"], "class": "N", "tags": []})
        self.assertDiverges(self.run_check(self.catalog("route_plan.json", change)),
                            "bin/route-plan auth enroll: real subcommand is neither",
                            "bin/route-plan auth rotate: catalog command is not a real subcommand",
                            "inventory RP-9")

    def test_excluded_entry_that_is_not_real(self):
        change = lambda d: d["excluded"].append({"words": ["profile", "gone"], "id": "EX-4"})
        self.assertDiverges(self.run_check(self.catalog("google.json", change)),
                            "bin/google profile gone: excluded entry is not a real subcommand")

    # ------------------------------------------------------------ flat parsers

    def test_slack_tool_without_conditional_is_reported(self):
        def change(document):
            tool = self.command(document, "S-7")["positionals"][0]
            tool.pop("conditional")
            tool.pop("reason")
        self.assertDiverges(self.run_check(self.catalog("slack.json", change)),
                            "bin/slack S-7 (call): positional TOOL is required but the flat parser cannot express")

    def test_flat_action_coverage_and_options(self):
        def change(document):
            document["excluded"] = []
            self.command(document, "S-4")["options"] = [{"name": "--client-id", "kind": "flag"},
                                                         {"name": "--extra", "kind": "value"}]
        self.assertDiverges(self.run_check(self.catalog("slack.json", change)),
                            "bin/slack serve: real subcommand is neither",
                            "S-4 (configure): --client-id is a flag in the catalog",
                            "S-4 (configure): option --extra is in the catalog but not the parser",
                            "(shared): parser option --redirect-uri is used by no catalog command")

    def test_flat_requirement_without_conditional(self):
        change = lambda d: self.option(self.command(d, "DS-2"), "--from").__setitem__("required", True)
        self.assertDiverges(self.run_check(self.catalog("device_state.json", change)),
                            "DS-2 (migrate-slack): --from is required but the flat parser cannot express")

    # ------------------------------------------------------------ TypeScript tables

    def tables_with(self, edit):
        tables = json.loads(json.dumps(self.tables))
        edit(tables)
        return tables

    def test_ts_option_only_in_table_and_only_in_catalog(self):
        tables = self.tables_with(lambda t: t["flight"]["commandOptions"]["search"].append("extra"))
        change = lambda d: self.command(d, "F-12")["options"].append({"name": "--extra", "kind": "value"})
        self.assertDiverges(self.run_check(self.catalog("browser.json", change), ts_tables=tables),
                            "F-11 (search): option --extra is in the table but not the catalog",
                            "F-12 (check): option --extra is in the catalog but not the table")

    def test_ts_flag_or_value(self):
        tables = self.tables_with(lambda t: t["hotel-connector"]["valueFlags"].remove("--save-backup"))
        self.assertDiverges(self.run_check(ts_tables=tables),
                            "H-14 (upgrade): --save-backup is a value in the catalog but a flag")

    def test_ts_coverage(self):
        tables = self.tables_with(lambda t: t["flight"]["commandOptions"].update({"auth-reset": ["source"]}))
        self.assertDiverges(self.run_check(ts_tables=tables),
                            "npm run flight auth reset: real subcommand is neither")

    def test_ts_requirement_without_conditional(self):
        change = lambda d: self.option(self.command(d, "H-13"), "--root").pop("conditional")
        self.assertDiverges(self.run_check(self.catalog("hotel_connector.json", change)),
                            "H-13 (install): --root is required but the option table cannot express")

    def test_hotel_shared_table(self):
        def change(document):
            self.command(document, "H-5")["options"] = [o for o in self.command(document, "H-5")["options"]
                                                        if o["name"] != "--verify-access"]
            self.command(document, "H-4")["options"].append({"name": "--extra", "kind": "flag"})
        self.assertDiverges(self.run_check(self.catalog("hotel.json", change)),
                            "(cliOptions): table option --verify-access is used by no catalog command",
                            "H-4 (browser setup): option --extra is in the catalog but not cliOptions")

    # ------------------------------------------------------------ could not run

    def test_missing_node_toolchain_exits_two(self):
        status, lines = check.run_check(self.catalog(), node=str(self.scratch / "no-node"))
        self.assertEqual(status, 2)
        self.assertTrue(lines[-1].startswith("ERROR: could not run: the Node toolchain"), lines[-1])

    def test_parser_that_cannot_be_imported_exits_two(self):
        original = check.SUBCOMMAND_PARSERS["weather"]
        check.SUBCOMMAND_PARSERS["weather"] = ("packages.weather.no_such_module", "build_parser")
        self.addCleanup(check.SUBCOMMAND_PARSERS.__setitem__, "weather", original)
        status, lines = self.run_check()
        self.assertEqual(status, 2)
        self.assertTrue(lines[-1].startswith("ERROR: could not run: cannot read the parser"), lines[-1])


if __name__ == "__main__":
    unittest.main()
