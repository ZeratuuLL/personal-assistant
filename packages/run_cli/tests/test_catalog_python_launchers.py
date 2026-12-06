"""The catalogs of the Python launchers against the frozen baseline and the real parsers.

Covers ``place_info.json``, ``route_plan.json``, ``google.json``, ``notion.json``,
``slack.json`` and ``device_state.json``: every T02 probe of these launchers classifies to
its entry with the words delivered unchanged, the option sweep stays valid, the P and Y
rows give their baseline results, the exclusions are unsupported, the inventory facts
match, and each catalog agrees with its launcher's own argparse parser (read in-process;
nothing is started).
"""
import argparse
import importlib
import json
import unittest

from packages.run_cli import catalog, form, results
from packages.run_cli.classify import Invocation, classify_text

from . import TESTS_DIR, baseline_rows

DATA_DIR = TESTS_DIR.parent / "acceptance" / "data"
REJ_U = results.unsupported_command()

LAUNCHERS = {
    "bin/place-info": "place-info",
    "bin/route-plan": "route-plan",
    "bin/google": "google",
    "bin/notion": "notion",
    "bin/slack": "slack",
    "bin/device-state": "device-state",
}
SUBCOMMAND_PARSERS = {
    "place-info": ("packages.place_info.cli", "parser"),
    "route-plan": ("packages.route_planning.cli", "parser"),
    "google": ("packages.google_workspace.cli", "parser"),
    "notion": ("packages.notion.cli", "parser"),
}
FLAT_PARSERS = {
    "slack": ("packages.slack.client", "build_parser"),
    "device-state": ("packages.device_state.cli", "build_parser"),
}


def _data(name):
    return json.loads((DATA_DIR / name).read_text(encoding="utf-8"))


def _payload(raw):
    return None if raw is None else json.loads(raw)


def _parser(spec):
    module, function = spec
    return getattr(importlib.import_module(module), function)()


def _subparsers(parser, path=()):
    """Every (words, parser) pair reachable through subcommands."""
    yield path, parser
    for action in parser._actions:
        if isinstance(action, argparse._SubParsersAction):
            for name, child in action.choices.items():
                yield from _subparsers(child, path + (name,))


def _parser_options(parser):
    """Option facts as the catalog states them, keyed by the first option string."""
    facts = {}
    for action in parser._actions:
        if not action.option_strings or isinstance(action, argparse._HelpAction):
            continue
        numeric = {int: "integer", float: "number"}.get(action.type)
        facts[action.option_strings[0]] = {
            "kind": "flag" if action.nargs == 0 else "value",
            "required": bool(action.required),
            "repeatable": isinstance(action, argparse._AppendAction),
            "numeric": numeric,
            "enum": tuple(action.choices) if action.choices else None,
        }
    return facts


def _catalog_option(option):
    return {
        "kind": option.kind,
        "required": option.required and not option.conditional,
        "repeatable": option.repeatable,
        "numeric": option.numeric,
        "enum": option.enum,
    }


class PythonLauncherCatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = catalog.load()
        cls.inventory = _data("inventory.json")
        cls.probes = _data("probes.json")["probes"]
        cls.y_rows = baseline_rows("Y")
        cls.entries = {entry["id"]: entry for entry in cls.inventory["entries"]
                       if entry["launcher"] in LAUNCHERS}
        cls.files = {name: cls.catalog.bin_launcher(name) for name in LAUNCHERS.values()}

    def _probe_requests(self, probe):
        """The (text, payload) a probe submits; references resolve to their Y row."""
        if probe["kind"] == "ref":
            row = self.y_rows[probe["ref"]]
            return row["text"], _payload(row["payload"])
        return probe["text_expanded"], _payload(probe["payload"])

    def _my_probes(self):
        return [probe for probe in self.probes if probe["inventory_id"] in self.entries]

    def assertValid(self, text, payload, entry_id):
        invocation = classify_text(text, payload, self.catalog)
        self.assertIsInstance(invocation, Invocation, f"{text!r} gave {invocation!r}")
        self.assertEqual(invocation.entry_id, entry_id)
        self.assertEqual(list(invocation.words), form.split(text)[1:])
        return invocation

    def test_every_catalog_loads_with_help(self):
        for name, file in self.files.items():
            with self.subTest(name):
                self.assertIsNotNone(file, name)
                self.assertTrue(file.help)
                self.assertEqual(file.diagnostics, ())

    def test_inventory_facts(self):
        listed = {}
        for name, file in self.files.items():
            for command in file.commands:
                listed[command.id] = (f"bin/{name}", file, command)
        self.assertEqual(set(listed), {entry_id for entry_id, entry in self.entries.items() if entry["in_listing"]})
        for entry_id, (launcher, file, command) in listed.items():
            entry = self.entries[entry_id]
            with self.subTest(entry_id):
                self.assertEqual(launcher, entry["launcher"])
                self.assertEqual(file.entry_point, entry["entry_point"])
                self.assertEqual(list(command.words), entry["words"])
                self.assertEqual(command.command_class, entry["class"])
                self.assertEqual(list(command.tags), entry["tags"])
                self.assertEqual(list(command.providers), entry["providers"])

    def test_every_probe_classifies_to_its_entry(self):
        probes = self._my_probes()
        self.assertEqual({probe["inventory_id"] for probe in probes}, set(self.entries) - {"MS-1"})
        for probe in probes:
            text, payload = self._probe_requests(probe)
            with self.subTest(probe["id"]):
                invocation = self.assertValid(text, payload, probe["inventory_id"])
                self.assertEqual(invocation.payload, payload)
                self.assertEqual(f"bin/{invocation.launcher.name}", probe_launcher(text))

    def test_option_sweep_stays_valid(self):
        first, seen = {}, {}
        for probe in self._my_probes():
            text, payload = self._probe_requests(probe)
            first.setdefault(probe["inventory_id"], (text, payload))
            seen.setdefault(probe["inventory_id"], set()).update(form.split(text))
        for entry_id, (text, payload) in first.items():
            _, command = self.catalog.command(entry_id)
            added = []
            for option in command.options:
                if option.name in seen[entry_id]:
                    continue
                added.append(option.name)
                if option.kind == "value":
                    added.append("1" if option.numeric else option.enum[0] if option.enum else "x")
            with self.subTest(entry_id, added=added):
                swept = text + "".join(f" {word}" for word in added)
                self.assertValid(swept, payload, entry_id)

    def test_help_entry(self):
        for name in LAUNCHERS.values():
            for spelling in (f"bin/{name}", f"./bin/{name}"):
                with self.subTest(spelling):
                    invocation = self.assertValid(f"{spelling} --help", None, "HP-1")
                    self.assertEqual(invocation.words, ("--help",))

    def test_parameter_fault_rows(self):
        rows = baseline_rows("P")
        for row_id in ("P9", "P10", "P11", "P16", "P17", "P18", "P19", "P20"):
            row = rows[row_id]
            with self.subTest(row_id):
                self.assertEqual(classify_text(row["text"], _payload(row["payload"]), self.catalog),
                                 results.invalid_parameter(row["expect"]["name"]))

    def test_payload_rows(self):
        expected = {"Y1": "N-7", "Y2": "S-7", "Y3": "RP-2"}
        for row_id, entry_id in expected.items():
            row = self.y_rows[row_id]
            with self.subTest(row_id):
                invocation = self.assertValid(row["text"], _payload(row["payload"]), entry_id)
                self.assertEqual(invocation.payload, _payload(row["payload"]))
        for row_id in ("Y4", "Y5", "Y6"):
            row = self.y_rows[row_id]
            with self.subTest(row_id):
                self.assertEqual(classify_text(row["text"], _payload(row["payload"]), self.catalog),
                                 results.invalid_parameter(row["expect"]["name"]))

    def test_route_plan_without_request_file_is_rp1(self):
        self.assertValid("bin/route-plan plan --origin 'A St' --destination 'B St' --json", None, "RP-1")
        self.assertEqual(classify_text("bin/route-plan plan --request-file /etc/hosts --json", None, self.catalog),
                         results.invalid_parameter("--request-file"))

    def test_slack_recover_and_no_login_flags(self):
        payload = {"query": "meeting"}
        call = "./bin/slack call slack_search_public_and_private --arguments-file -"
        invocation = self.assertValid(f"{call} --recover", payload, "S-7")
        self.assertEqual(invocation.words[-1], "--recover")
        self.assertEqual(invocation.payload, payload)
        self.assertValid(call, payload, "S-7")
        self.assertValid("./bin/slack tools --no-login", None, "S-6")
        self.assertValid("./bin/slack tools", None, "S-6")
        # each flag belongs to its own command only, and takes no value
        self.assertEqual(classify_text("./bin/slack tools --recover", None, self.catalog),
                         results.invalid_parameter("--recover"))
        self.assertEqual(classify_text(f"{call} --no-login", payload, self.catalog),
                         results.invalid_parameter("--no-login"))
        self.assertEqual(classify_text("./bin/slack status --no-login", None, self.catalog),
                         results.invalid_parameter("--no-login"))
        self.assertEqual(classify_text("./bin/slack tools --no-login extra", None, self.catalog),
                         results.invalid_parameter(None))

    def test_exclusions_and_retired_launchers_are_unsupported(self):
        rows = baseline_rows("U")
        for row_id in ("U18", "U21", "U22", "U23"):
            with self.subTest(row_id):
                self.assertEqual(classify_text(rows[row_id]["text"], None, self.catalog), REJ_U)
        for text in ("./bin/google-auth status --source google --profile pa_probe",
                     "./bin/slack-setup status",
                     "bin/route-plan auth enroll --json",
                     "./bin/slack serve --client-id 1"):
            with self.subTest(text):
                self.assertEqual(classify_text(text, None, self.catalog), REJ_U)
        for name in ("gws", "google-auth", "slack-setup"):
            self.assertIsNone(self.catalog.bin_launcher(name))

    def test_subcommand_catalogs_equal_their_parsers(self):
        for name, spec in SUBCOMMAND_PARSERS.items():
            file = self.files[name]
            parsers = dict(_subparsers(_parser(spec)))
            excluded = {item.words for item in file.excluded}
            grouped = {}
            for command in file.commands:
                grouped.setdefault(command.words, []).append(command)
            for words, commands in grouped.items():
                parser, expected = self._parser_for(parsers, words)
                with self.subTest(name, words=words):
                    actual = {}
                    for command in commands:
                        for option in command.options:
                            facts = _catalog_option(option)
                            if command.when_option == option.name:
                                facts["required"] = False  # present by selection, optional in the parser
                            self.assertEqual(actual.setdefault(option.name, facts), facts)
                    self.assertEqual(actual, expected)
                    groups = sorted(sorted(action.option_strings[0] for action in group._group_actions)
                                    for group in parser._mutually_exclusive_groups if group.required)
                    declared = sorted(sorted(group) for command in commands for group in command.required_one_of)
                    self.assertEqual(declared, groups)
            for words in excluded:
                with self.subTest(name, excluded=words):
                    self._parser_for(parsers, words)

    def _parser_for(self, parsers, words):
        """The parser for ``words``; a trailing choice positional (``auth status``) selects within it."""
        if words in parsers:
            return parsers[words], _parser_options(parsers[words])
        parent = parsers[words[:-1]]
        choices = [action for action in parent._actions
                   if not action.option_strings and action.choices and words[-1] in action.choices]
        self.assertTrue(choices, f"{words} is not a real subcommand")
        return parent, _parser_options(parent)

    def test_every_real_subcommand_is_covered(self):
        for name, spec in SUBCOMMAND_PARSERS.items():
            file = self.files[name]
            known = {command.words for command in file.commands} | {item.words for item in file.excluded}
            for words, parser in _subparsers(_parser(spec)):
                leaves = [words + (choice,) for action in parser._actions
                          if not action.option_strings and action.choices and not isinstance(action, argparse._SubParsersAction)
                          for choice in action.choices]
                has_children = any(isinstance(action, argparse._SubParsersAction) for action in parser._actions)
                for leaf in leaves or ([] if has_children or not words else [words]):
                    with self.subTest(name, words=leaf):
                        self.assertIn(leaf, known)

    def test_flat_catalogs_agree_with_their_parsers(self):
        for name, spec in FLAT_PARSERS.items():
            file = self.files[name]
            parser = _parser(spec)
            action = next(item for item in parser._actions if item.dest == "action")
            with self.subTest(name):
                self.assertEqual(set(action.choices),
                                 {command.words[0] for command in file.commands} | {item.words[0] for item in file.excluded})
                expected = _parser_options(parser)
                used = set()
                for command in file.commands:
                    for option in command.options:
                        used.add(option.name)
                        facts = _catalog_option(option)
                        expected_facts = dict(expected[option.name], required=False)
                        self.assertEqual(facts, expected_facts, f"{command.id} {option.name}")
                        if option.required:
                            self.assertTrue(option.conditional, f"{command.id} {option.name} must be conditional")
                    for positional in command.positionals:
                        if positional.required:
                            self.assertTrue(positional.conditional, f"{command.id} {positional.name} must be conditional")
                self.assertEqual(used, set(expected))


def probe_launcher(text):
    first = form.split(text)[0]
    return first[2:] if first.startswith("./") else first


if __name__ == "__main__":
    unittest.main()
