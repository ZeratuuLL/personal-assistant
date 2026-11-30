"""The catalogs of the Node launchers and setup classify the frozen baseline rows as stated.

Covers ``flight.json``, ``browser.json``, ``hotel.json``, ``hotel_connector.json``,
``setup.json`` and ``build_browser_extension.json`` against the frozen probes, P12-P15,
L10, L11, the setup spellings, EX-2 and the T02 option sweep. Offline: classification only.
"""
import json
import unittest

from packages.run_cli import catalog, form, results
from packages.run_cli.classify import Invocation, classify, classify_text

from . import TESTS_DIR, baseline_rows

DATA = TESTS_DIR.parent / "acceptance" / "data"
REJ_U = results.unsupported_command()
NODE_FILES = ("flight.json", "browser.json", "hotel.json", "hotel_connector.json", "setup.json",
              "build_browser_extension.json")
NODE_LAUNCHERS = ("npm run flight", "npm run browser", "npm run hotel", "npm run hotel-connector",
                  "npm run setup", "npm run setup:credentials", "npm run build:browser-extension")


def _probes():
    return json.loads((DATA / "probes.json").read_text(encoding="utf-8"))["probes"]


def _inventory():
    return json.loads((DATA / "inventory.json").read_text(encoding="utf-8"))


def _is_node(text: str) -> bool:
    return any(text == launcher or text.startswith(launcher + " ") for launcher in NODE_LAUNCHERS)


def _expansions(probe):
    """The submitted texts of one probe: once per provider when it carries ``{S}``."""
    text = probe["text_expanded"]
    if "{S}" not in text:
        return [(None, text)]
    return [(provider, text.replace("{S}", provider)) for provider in probe["providers"]]


class NodeCatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = catalog.load()
        cls.files = {file.path.name: file for file in cls.catalog.files if file.path.name in NODE_FILES}
        cls.node_ids = {command.id for file in cls.files.values() for command in file.commands}

    def assertInvocation(self, text, entry_id, payload=None):
        invocation = classify_text(text, payload, self.catalog)
        self.assertIsInstance(invocation, Invocation, f"{text!r} gave {invocation}")
        self.assertEqual(invocation.entry_id, entry_id)
        return invocation

    def test_every_file_is_present(self):
        self.assertEqual(sorted(self.files), sorted(NODE_FILES))

    def test_ids_classes_tags_providers_and_entry_points_equal_the_inventory(self):
        inventory = {entry["id"]: entry for entry in _inventory()["entries"]}
        expected = {entry_id for entry_id, entry in inventory.items()
                    if entry["in_listing"] and entry["launcher"] and _is_node(entry["launcher"].removesuffix(" --"))}
        self.assertEqual(self.node_ids, expected)
        for file in self.files.values():
            for command in file.commands:
                entry = inventory[command.id]
                with self.subTest(command.id):
                    self.assertEqual(command.command_class, entry["class"])
                    self.assertEqual(list(command.tags), entry["tags"])
                    self.assertEqual(list(command.providers), entry["providers"])
                    self.assertEqual(file.entry_point, entry["entry_point"])
                    if entry["each"]:
                        self.assertEqual(list(command.option("--source").enum), entry["providers"])

    def test_every_probe_classifies_to_its_id_and_delivers_its_words(self):
        probes = [probe for probe in _probes() if probe["kind"] == "command" and _is_node(probe["text_expanded"])]
        self.assertEqual({probe["inventory_id"] for probe in probes}, self.node_ids)
        for probe in probes:
            for provider, text in _expansions(probe):
                with self.subTest(probe["id"], provider=provider):
                    invocation = self.assertInvocation(text, probe["inventory_id"])
                    self.assertEqual(list(invocation.words), form.split(text)[4:])
                    self.assertIsNone(invocation.payload)

    def test_help_on_the_four_node_launchers(self):
        for script in ("flight", "hotel", "browser", "hotel-connector"):
            with self.subTest(script):
                invocation = self.assertInvocation(f"npm run {script} -- --help", "HP-1")
                self.assertEqual(invocation.words, ("--help",))
        for script in ("setup", "build:browser-extension"):
            with self.subTest(script):
                self.assertNotEqual(getattr(classify_text(f"npm run {script} -- --help", None, self.catalog),
                                            "entry_id", None), "HP-1")

    def test_parameter_fault_rows(self):
        rows = baseline_rows("P")
        for row_id in ("P12", "P13", "P14", "P15"):
            row = rows[row_id]
            with self.subTest(row_id):
                self.assertEqual(classify_text(row["text"], row["payload"], self.catalog),
                                 results.invalid_parameter(row["expect"]["name"]))
        self.assertEqual([rows[f"P{n}"]["expect"]["name"] for n in range(12, 16)],
                         ["--source", "--confirm", "--adults", "--bogus"])

    def test_literal_rows(self):
        rows = baseline_rows("L")
        l10 = self.assertInvocation(rows["L10"]["text"], "F-11")
        delivered = list(l10.words)
        self.assertEqual(delivered[delivered.index("--stops") + 1], "=0")
        self.assertEqual(delivered[delivered.index("--cabin") + 1], ">=Main")
        self.assertEqual(delivered, form.split(rows["L10"]["text"])[4:])

        l11 = self.assertInvocation(rows["L11"]["text"], "H-9")
        delivered = list(l11.words)
        query = delivered[delivered.index("--query") + 1]
        hotels = delivered[delivered.index("--hotels") + 1]
        self.assertEqual(json.loads(query)["destination"], "Coeur d'Alene, ID, USA")
        self.assertEqual(json.loads(hotels), [{"source": "ihg", "hotel": "Kimpton EPIC — Miami's Riverfront"}])
        self.assertNotIn("'\\''", query + hotels)

    def test_generated_apostrophe_forms(self):
        # The form `commandLine` in hotel layers/request.ts prints for a search (T07 part B, G2).
        generated = ("npm run hotel -- search --source ihg --profile pa_probe --destination 'Coeur d'\\''Alene, ID, USA' "
                     "--check-in 2027-03-10 --check-out 2027-03-13 --adults 2 --currency USD --payments cash,points")
        invocation = self.assertInvocation(generated, "H-8")
        words = list(invocation.words)
        self.assertEqual(words[words.index("--destination") + 1], "Coeur d'Alene, ID, USA")
        # An unquoted backslash-apostrophe is a literal apostrophe.
        bare = "npm run hotel -- search --source ihg --profile pa_probe --destination O\\'Fallon --check-in 2027-03-10 --check-out 2027-03-13 --adults 2"
        words = list(self.assertInvocation(bare, "H-8").words)
        self.assertEqual(words[words.index("--destination") + 1], "O'Fallon")

    def test_setup_spellings(self):
        su1 = self.assertInvocation("npm run setup", "SU-1")
        self.assertEqual(su1.words, ())
        self.assertEqual(su1.launcher.name, "setup")
        su2a = self.assertInvocation("npm run setup:credentials", "SU-2")
        self.assertEqual(su2a.words, ())
        self.assertEqual(su2a.launcher.name, "setup:credentials")
        su2b = self.assertInvocation("npm run setup -- --credentials", "SU-2")
        self.assertEqual(su2b.words, ("--credentials",))
        self.assertEqual(su2b.launcher.name, "setup")
        self.assertIs(su2a.file, su2b.file)
        self.assertIs(su1.file, su2b.file)
        self.assertEqual(self.assertInvocation("npm run build:browser-extension", "SU-3").words, ())

    def test_setup_markers_cover_both_spellings(self):
        expected = [("Setup log: ", ("stdout",)), ("Details saved at ", ("stderr",))]
        for text in ("npm run setup", "npm run setup:credentials", "npm run setup -- --credentials"):
            with self.subTest(text):
                file = classify_text(text, None, self.catalog).file
                self.assertEqual([(item.marker, item.streams) for item in file.diagnostics], expected)

    def test_declared_markers(self):
        markers = {name: [(item.marker, item.streams) for item in file.diagnostics] for name, file in self.files.items()}
        self.assertEqual(markers["flight.json"], [
            ("Logs saved at ", ("stderr",)), ("Setup diagnostics: ", ("stdout",)), ("Enrollment diagnostics: ", ("stdout",)),
            ("Credential migration diagnostics: ", ("stdout",)), ("Login diagnostics: ", ("stdout",))])
        self.assertEqual(markers["browser.json"], [("Logs: ", ("stderr",))])
        self.assertEqual(markers["hotel.json"], [("Diagnostic: ", ("stderr",)), ("Debug log: ", ("stdout", "stderr"))])
        self.assertEqual(markers["hotel_connector.json"], [])
        self.assertEqual(markers["build_browser_extension.json"], [])

    def test_upgrade_rerun_without_save_backup_is_still_h14(self):
        probe = next(probe for probe in _probes() if probe["id"] == "H-14")
        words = form.split(probe["text_expanded"])
        index = words.index("--save-backup")
        rerun = words[:index] + words[index + 2:]
        invocation = classify(rerun, None, self.catalog)
        self.assertIsInstance(invocation, Invocation)
        self.assertEqual(invocation.entry_id, "H-14")
        self.assertEqual(list(invocation.words), rerun[4:])

    def test_ex2_and_unknown_flight_commands_are_unsupported(self):
        for word in ("start", "status", "inspect", "login", "open"):
            with self.subTest(word):
                self.assertEqual(classify_text(f"npm run flight -- browser {word} --source united --profile pa_probe",
                                               None, self.catalog), REJ_U)
        rows = baseline_rows("U")
        for row_id in ("U3", "U19", "U20"):
            with self.subTest(row_id):
                self.assertEqual(classify_text(rows[row_id]["text"], None, self.catalog), REJ_U)
        self.assertEqual(classify_text("npm run flight sources", None, self.catalog), REJ_U)
        self.assertEqual(classify_text("npm run setup:credentials --credentials", None, self.catalog), REJ_U)

    def test_option_sweep(self):
        """Every declared option absent from an entry's probes, added to its first probe, keeps the entry."""
        probes = [probe for probe in _probes() if probe["kind"] == "command" and probe["inventory_id"] in self.node_ids]
        for file in self.files.values():
            for command in file.commands:
                own = [probe for probe in probes if probe["inventory_id"] == command.id]
                texts = [text for probe in own for _, text in _expansions(probe)]
                used = {word for text in texts for word in form.split(text)}
                first = _expansions(own[0])[0][1]
                for option in command.options:
                    if option.name in used:
                        continue
                    if option.kind == "flag":
                        added = [option.name]
                    elif option.numeric:
                        added = [option.name, "1"]
                    elif option.enum:
                        added = [option.name, option.enum[0]]
                    else:
                        added = [option.name, "x"]
                    words = form.split(first) + added
                    with self.subTest(command.id, option=option.name):
                        invocation = classify(words, None, self.catalog)
                        self.assertIsInstance(invocation, Invocation, f"{words} gave {invocation}")
                        self.assertEqual(invocation.entry_id, command.id)


if __name__ == "__main__":
    unittest.main()
