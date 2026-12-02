import unittest

from packages.run_cli import catalog, form, results
from packages.run_cli.classify import Invocation, classify, classify_text

from . import FIXTURE_CATALOG, baseline_rows

REJ_U = results.unsupported_command()


def rej_p(name=None):
    return results.invalid_parameter(name)


class WeatherBaselineTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = catalog.load()

    def test_unsupported_rows(self):
        rows = baseline_rows("U")
        row_ids = ["U1", "U2"] + [f"U{number}" for number in range(4, 18)]
        for row_id in row_ids:
            with self.subTest(row_id):
                self.assertEqual(classify_text(rows[row_id]["text"], None, self.catalog), REJ_U)

    def test_parameter_fault_rows(self):
        rows = baseline_rows("P")
        for row_id in ("P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"):
            row = rows[row_id]
            with self.subTest(row_id):
                self.assertEqual(classify_text(row["text"], row["payload"], self.catalog),
                                 rej_p(row["expect"]["name"]))

    def test_named_expectations_are_the_baseline_ones(self):
        rows = baseline_rows("P")
        self.assertEqual([rows[f"P{number}"]["expect"]["name"] for number in range(1, 9)],
                         ["--bogus", "--units", "--timezone", "QUERY", "--latitude", "QUERY", None, "--units"])

    def test_precedence_rows(self):
        rows = baseline_rows("X")
        expected = {"X1": REJ_U, "X2": REJ_U, "X4": rej_p("--bogus"), "X5": rej_p("--timezone")}
        for row_id, result in expected.items():
            with self.subTest(row_id):
                self.assertEqual(classify_text(rows[row_id]["text"], None, self.catalog), result)

    def test_literal_rows_are_valid_and_delivered_unchanged(self):
        rows = baseline_rows("L")
        for row_id in ("L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8", "L12"):
            text = rows[row_id]["text"]
            with self.subTest(row_id):
                invocation = classify_text(text, None, self.catalog)
                self.assertIsInstance(invocation, Invocation)
                self.assertEqual(invocation.entry_id, "W-2" if row_id == "L12" else "W-1")
                self.assertEqual(list(invocation.words), form.split(text)[1:])
                self.assertIsNone(invocation.payload)

    def test_valid_search(self):
        invocation = classify_text("./bin/weather search 'Cambridge' --country US", None, self.catalog)
        self.assertEqual(invocation.entry_id, "W-1")
        self.assertEqual((invocation.launcher.kind, invocation.launcher.name), ("bin", "weather"))
        self.assertEqual(invocation.words, ("search", "Cambridge", "--country", "US"))
        self.assertEqual(invocation.file.entry_point, "packages/weather/cli.py")
        self.assertEqual(invocation.command.id, "W-1")

    def test_valid_get_with_every_option(self):
        text = ("bin/weather get --latitude 42.3751 --longitude -71.1056 --timezone America/New_York "
                "--date 2027-03-10 --units imperial --country US --deadline 8")
        invocation = classify_text(text, None, self.catalog)
        self.assertEqual(invocation.entry_id, "W-2")
        self.assertEqual(list(invocation.words), text.split(" ")[1:])

    def test_help_alone_is_the_help_entry(self):
        invocation = classify_text("bin/weather --help", None, self.catalog)
        self.assertEqual(invocation.entry_id, "HP-1")
        self.assertEqual(invocation.words, ("--help",))
        self.assertIsNone(invocation.command)
        self.assertEqual(classify_text("bin/weather --help search", None, self.catalog), REJ_U)
        self.assertEqual(classify_text("bin/weather search --help", None, self.catalog), rej_p("--help"))

    def test_words_mode_skips_only_the_form(self):
        self.assertEqual(classify(["bin/weather", "search", "a; b $(c)"], None, self.catalog).words,
                         ("search", "a; b $(c)"))
        for words in ([], None, "bin/weather search x", ["bin/weather", 5], [["bin/weather"]]):
            with self.subTest(words=words):
                self.assertEqual(classify(words, None, self.catalog), REJ_U)

    def test_non_text_commands_are_unsupported(self):
        for text in (None, 7, ["bin/weather", "search", "x"], {"command": "bin/weather"}):
            with self.subTest(text=text):
                self.assertEqual(classify_text(text, None, self.catalog), REJ_U)

    def test_other_launcher_spellings_are_unsupported(self):
        for text in ("weather search x", "/bin/weather search x", "../bin/weather search x",
                     "bin/weather/ search x", "bin/ search x", "npm run weather -- search x"):
            with self.subTest(text):
                self.assertEqual(classify_text(text, None, self.catalog), REJ_U)

    def test_equals_form_of_a_value_option(self):
        valid = "bin/weather get --latitude=42.3 --longitude=-71.1 --timezone=UTC --date=today"
        self.assertEqual(classify_text(valid, None, self.catalog).entry_id, "W-2")
        self.assertEqual(classify_text(valid.replace("42.3", "north"), None, self.catalog), rej_p("--latitude"))
        self.assertEqual(classify_text(valid + " --units=kelvin", None, self.catalog), rej_p("--units"))
        self.assertEqual(classify_text(valid + " --bogus=1", None, self.catalog), rej_p("--bogus"))

    def test_value_option_consumes_the_next_word_whatever_it_is(self):
        invocation = classify_text("bin/weather search x --country --bogus", None, self.catalog)
        self.assertEqual(invocation.words, ("search", "x", "--country", "--bogus"))

    def test_value_option_at_the_end_is_passed_through(self):
        text = "bin/weather get --latitude 1 --longitude 2 --timezone UTC --date"
        self.assertEqual(classify_text(text, None, self.catalog).entry_id, "W-2")

    def test_unknown_option_is_named_only_when_it_is_nameable(self):
        base = "bin/weather search x "
        self.assertEqual(classify_text(base + "--", None, self.catalog), rej_p())
        self.assertEqual(classify_text(base + "--a_b", None, self.catalog), rej_p())
        self.assertEqual(classify_text(base + "'--a b'", None, self.catalog), rej_p())
        self.assertEqual(classify_text(base + "--" + "a" * 40, None, self.catalog), rej_p("--" + "a" * 40))
        self.assertEqual(classify_text(base + "--" + "a" * 41, None, self.catalog), rej_p())
        self.assertEqual(classify_text(base + "--name=secret-value", None, self.catalog), rej_p("--name"))

    def test_rejections_never_echo_values(self):
        for text in ("bin/weather get --latitude SECRETVALUE --longitude 1 --timezone UTC --date today",
                     "bin/weather search a SECRETVALUE", "bin/weather search x --bogus=SECRETVALUE",
                     "bin/weather SECRETVALUE"):
            with self.subTest(text):
                self.assertNotIn("SECRETVALUE", results.dumps(classify_text(text, None, self.catalog)))

    def test_single_dash_words_are_positionals(self):
        self.assertEqual(classify_text("bin/weather search -71.1", None, self.catalog).entry_id, "W-1")
        self.assertEqual(classify_text("bin/weather get -x --latitude 1 --longitude 2 --timezone UTC --date today",
                                       None, self.catalog), rej_p())

    def test_payload_without_a_payload_option_is_dropped(self):
        invocation = classify_text("bin/weather search x", {"a": 1}, self.catalog)
        self.assertEqual(invocation.entry_id, "W-1")
        self.assertIsNone(invocation.payload)

    def test_fault_order(self):
        get = "bin/weather get "
        # missing before surplus, surplus before non-numeric, non-numeric before enumeration
        self.assertEqual(classify_text(get + "extra --latitude north --units kelvin", None, self.catalog),
                         rej_p("--longitude"))
        self.assertEqual(classify_text(
            get + "extra --latitude north --longitude 2 --timezone UTC --date today --units kelvin",
            None, self.catalog), rej_p())
        self.assertEqual(classify_text(
            get + "--latitude north --longitude 2 --timezone UTC --date today --units kelvin",
            None, self.catalog), rej_p("--latitude"))
        self.assertEqual(classify_text(
            get + "--latitude 1 --longitude 2 --timezone UTC --date today --deadline soon", None, self.catalog),
            rej_p("--deadline"))

    def test_one_leading_run_cli_word_is_dropped(self):
        for line in ("bin/weather search 'Cambridge; x' --country US", "./bin/weather --help",
                     "bin/weather get --latitude 42.3751 --longitude -71.1056 --timezone UTC --date tomorrow"):
            plain = classify_text(line, None, self.catalog)
            self.assertIsInstance(plain, Invocation)
            for prefix in ("bin/run_cli", "./bin/run_cli"):
                with self.subTest(line=line, prefix=prefix):
                    self.assertEqual(classify_text(f"{prefix} {line}", None, self.catalog), plain)
                    self.assertEqual(classify([prefix, *form.split(line)], None, self.catalog), plain)

    def test_prefixed_faults_are_the_same_faults(self):
        for line in ("bin/weather forecast Cambridge", "bin/weather search --country US",
                     "bin/weather search x --bogus 1", "bin/weather search Cambridge; touch PA_MARK",
                     "weather search Cambridge",
                     "bin/weather get --latitude north --longitude 1 --timezone UTC --date today"):
            with self.subTest(line):
                self.assertEqual(classify_text("bin/run_cli " + line, None, self.catalog),
                                 classify_text(line, None, self.catalog))

    def test_bare_run_cli_is_unsupported(self):
        for text in ("bin/run_cli", "./bin/run_cli", "bin/run_cli --list", "bin/run_cli --help",
                     "bin/run_cli --describe", "bin/run_cli --job j-1"):
            with self.subTest(text):
                self.assertEqual(classify_text(text, None, self.catalog), REJ_U)

    def test_doubled_run_cli_is_unsupported(self):
        for text in ("bin/run_cli bin/run_cli bin/weather search Cambridge",
                     "bin/run_cli ./bin/run_cli bin/weather search Cambridge",
                     "./bin/run_cli bin/run_cli bin/weather search Cambridge",
                     "bin/run_cli bin/run_cli", "bin/weather bin/run_cli search Cambridge"):
            with self.subTest(text):
                self.assertEqual(classify_text(text, None, self.catalog), REJ_U)

    def test_run_cli_word_elsewhere_is_an_ordinary_value(self):
        invocation = classify_text("bin/run_cli bin/weather search bin/run_cli", None, self.catalog)
        self.assertEqual(invocation.words, ("search", "bin/run_cli"))


class FixtureCatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = catalog.load(FIXTURE_CATALOG)

    def check(self, text, payload=None):
        return classify_text(text, payload, self.catalog)

    def test_setup_without_arguments(self):
        invocation = self.check("npm run setup")
        self.assertEqual((invocation.entry_id, invocation.launcher.kind, invocation.launcher.name, invocation.words),
                         ("SU-1", "npm", "setup", ()))

    def test_setup_with_the_written_option(self):
        invocation = self.check("npm run setup -- --credentials")
        self.assertEqual((invocation.entry_id, invocation.launcher.name, invocation.words),
                         ("SU-2", "setup", ("--credentials",)))

    def test_alias_resolves_through_its_supplied_arguments_and_adds_nothing(self):
        invocation = self.check("npm run setup:credentials")
        self.assertEqual((invocation.entry_id, invocation.launcher.kind, invocation.launcher.name, invocation.words),
                         ("SU-2", "npm", "setup:credentials", ()))
        self.assertEqual([item.marker for item in invocation.file.diagnostics],
                         ["Setup log: ", "Details saved at "])
        self.assertIs(invocation.file, self.check("npm run setup").file)

    def test_setup_faults(self):
        self.assertEqual(self.check("npm run setup -- --bogus"), rej_p("--bogus"))
        self.assertEqual(self.check("npm run setup -- extra"), rej_p())
        self.assertEqual(self.check("npm run setup:credentials -- --bogus"), rej_p("--bogus"))
        self.assertEqual(self.check("npm run setup -- --help"), rej_p("--help"))  # this file declares no help

    def test_npm_launcher_needs_the_separator(self):
        valid = self.check("npm run fixture-npm -- search --source alpha --stops '=0'")
        self.assertEqual((valid.entry_id, valid.words), ("FN-1", ("search", "--source", "alpha", "--stops", "=0")))
        self.assertEqual(self.check("npm run fixture-npm search --source alpha"), REJ_U)
        self.assertEqual(self.check("npm run fixture-npm"), REJ_U)
        self.assertEqual(self.check("npm run fixture-npm --"), REJ_U)
        self.assertEqual(self.check("npm run"), REJ_U)
        self.assertEqual(self.check("npm install"), REJ_U)
        self.assertEqual(self.check("npm run --silent fixture-npm -- search --source alpha"), REJ_U)
        self.assertEqual(self.check("npm run unknown-script -- search"), REJ_U)
        self.assertEqual(self.check("bin/fixture-npm search --source alpha"), REJ_U)

    def test_npm_help_and_enumeration(self):
        self.assertEqual(self.check("npm run fixture-npm -- --help").entry_id, "HP-1")
        self.assertEqual(self.check("npm run fixture-npm -- search --source gamma"), rej_p("--source"))
        self.assertEqual(self.check("npm run fixture-npm -- search"), rej_p("--source"))

    def test_excluded_commands_are_unsupported(self):
        self.assertEqual(self.check("npm run fixture-npm -- browser start --source alpha"), REJ_U)
        self.assertEqual(self.check("bin/fixture-tool auth enroll"), REJ_U)
        self.assertEqual(self.check("bin/fixture-tool auth enroll --bogus"), REJ_U)

    def test_longest_words_win(self):
        self.assertEqual(self.check("bin/fixture-tool auth").entry_id, "FX-4")
        self.assertEqual(self.check("./bin/fixture-tool auth status --json").entry_id, "FX-5")
        self.assertEqual(self.check("bin/fixture-tool auth status --bogus"), rej_p("--bogus"))
        self.assertEqual(self.check("bin/fixture-tool auth other"), rej_p())

    def test_conditional_items_are_required_by_the_classifier(self):
        self.assertEqual(self.check("bin/fixture-tool call --arguments-file -", {}), rej_p("TOOL"))
        self.assertEqual(self.check("bin/fixture-tool call some_tool", {}), rej_p("--arguments-file"))
        invocation = self.check("bin/fixture-tool call some_tool --arguments-file -", {"query": "x"})
        self.assertEqual(invocation.entry_id, "FX-1")
        self.assertEqual(invocation.words, ("call", "some_tool", "--arguments-file", "-"))
        self.assertEqual(invocation.payload, {"query": "x"})

    def test_payload_rules(self):
        line = "bin/fixture-tool call some_tool --intent read --arguments-file "
        self.assertEqual(self.check(line + "/etc/hosts"), rej_p("--arguments-file"))
        self.assertEqual(self.check(line + "/etc/hosts", {"id": "x"}), rej_p("--arguments-file"))
        self.assertEqual(self.check(line + "-"), rej_p("--arguments-file"))
        self.assertEqual(self.check(line + "-", [1, 2]), rej_p("--arguments-file"))
        self.assertEqual(self.check(line + "-", "text"), rej_p("--arguments-file"))
        self.assertEqual(self.check(line.rstrip(), {"id": "x"}), rej_p("--arguments-file"))
        self.assertEqual(self.check(line + "- --arguments-file -", {"id": "x"}), rej_p("--arguments-file"))
        self.assertEqual(self.check(line.replace("-file ", "-file=-"), {"id": "x"}).payload, {"id": "x"})
        self.assertEqual(self.check(line + "-", {}).payload, {})

    def test_payload_faults_rank_with_missing_parameters(self):
        line = "bin/fixture-tool call some_tool --arguments-file - "
        self.assertEqual(self.check(line + "--bogus 1"), rej_p("--bogus"))  # unknown first
        self.assertEqual(self.check(line + "extra --intent delete"), rej_p("--arguments-file"))  # before surplus
        self.assertEqual(self.check(line + "extra --intent delete", {}), rej_p("TOOL"))  # surplus before enum
        self.assertEqual(self.check(line + "--intent delete", {}), rej_p("--intent"))

    def test_when_option_selects_between_entries_with_the_same_words(self):
        self.assertEqual(self.check("bin/fixture-tool plan --origin 'A St' --json").entry_id, "FX-2")
        invocation = self.check("bin/fixture-tool plan --request-file - --json", {"origin": {"address": "A St"}})
        self.assertEqual(invocation.entry_id, "FX-3")
        self.assertEqual(invocation.payload, {"origin": {"address": "A St"}})
        self.assertEqual(self.check("bin/fixture-tool plan --request-file -"), rej_p("--request-file"))
        self.assertEqual(self.check("bin/fixture-tool plan --request-file=/etc/hosts", {}), rej_p("--request-file"))
        # with the payload option present, the flag-form options are not this entry's
        self.assertEqual(self.check("bin/fixture-tool plan --request-file - --origin x", {}), rej_p("--origin"))

    def test_required_one_of_names_the_first(self):
        self.assertEqual(self.check("bin/fixture-tool plan --json"), rej_p("--origin"))
        self.assertEqual(self.check("bin/fixture-tool plan --origin-query 'Space Needle'").entry_id, "FX-2")

    def test_repeatable_enumeration_and_integer(self):
        valid = self.check("bin/fixture-tool plan --origin x --mode drive --mode transit --limit 5")
        self.assertEqual(valid.words, ("plan", "--origin", "x", "--mode", "drive", "--mode", "transit", "--limit", "5"))
        self.assertEqual(self.check("bin/fixture-tool plan --origin x --mode drive --mode fly"), rej_p("--mode"))
        self.assertEqual(self.check("bin/fixture-tool plan --origin x --limit many"), rej_p("--limit"))
        self.assertEqual(self.check("bin/fixture-tool plan --origin x --limit 2.5"), rej_p("--limit"))
        self.assertEqual(self.check("bin/fixture-tool plan --origin x --limit many --mode fly"), rej_p("--limit"))
        self.assertEqual(self.check("bin/fixture-tool plan --origin x --limit -3").entry_id, "FX-2")

    def test_flag_with_a_value_is_an_unknown_parameter(self):
        self.assertEqual(self.check("bin/fixture-tool plan --origin x --json=1"), rej_p("--json"))

    def test_bin_help(self):
        invocation = self.check("./bin/fixture-tool --help")
        self.assertEqual((invocation.entry_id, invocation.launcher.name, invocation.words),
                         ("HP-1", "fixture-tool", ("--help",)))

    def test_run_cli_prefix_before_npm_launchers_and_payloads(self):
        plain = self.check("npm run setup:credentials")
        self.assertEqual(self.check("bin/run_cli npm run setup:credentials"), plain)
        line = "./bin/fixture-tool call some_tool --arguments-file -"
        self.assertEqual(self.check("bin/run_cli " + line, {"q": 1}), self.check(line, {"q": 1}))
        self.assertEqual(self.check("bin/run_cli " + line), rej_p("--arguments-file"))
        self.assertEqual(self.check("bin/run_cli npm run fixture-npm search --source alpha"), REJ_U)
        self.assertEqual(self.check("bin/run_cli bin/fixture-tool auth enroll"), REJ_U)


if __name__ == "__main__":
    unittest.main()
