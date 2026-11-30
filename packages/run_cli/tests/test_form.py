import unittest

from packages.run_cli import form

from . import baseline_rows


class SplitTest(unittest.TestCase):
    def assert_form_error(self, text):
        with self.assertRaises(form.FormError):
            form.split(text)

    def test_words_are_separated_by_unquoted_spaces(self):
        self.assertEqual(form.split("bin/weather search Cambridge --country US"),
                         ["bin/weather", "search", "Cambridge", "--country", "US"])
        self.assertEqual(form.split("  bin/weather   search  "), ["bin/weather", "search"])

    def test_every_allowed_unquoted_character(self):
        word = "aZ09-_./:,=+@%"
        self.assertEqual(form.split(word), [word])

    def test_quoted_and_unquoted_segments_adjoin(self):
        self.assertEqual(form.split("""a'b c'"d e"f"""), ["ab cd ef"])
        self.assertEqual(form.split("--etag '\"e1\"'"), ["--etag", '"e1"'])

    def test_empty_quotes_are_a_word(self):
        self.assertEqual(form.split("a '' \"\""), ["a", "", ""])

    def test_single_quotes_are_literal(self):
        self.assertEqual(form.split("'$HOME `x` \\ \" * ; | & > \t'"), ["$HOME `x` \\ \" * ; | & > \t"])

    def test_double_quotes_are_literal_without_expansion_characters(self):
        self.assertEqual(form.split('"a; b | c > d \' * \t"'), ["a; b | c > d ' * \t"])
        for text in ('"$HOME"', '"`x`"', '"a\\b"', '"a\nb"', '"a\rb"'):
            self.assert_form_error(text)

    def test_backslash_quote_outside_quotes_is_an_apostrophe(self):
        self.assertEqual(form.split("Coeur\\'Alene"), ["Coeur'Alene"])
        self.assertEqual(form.split("'Coeur d'\\''Alene, ID, USA'"), ["Coeur d'Alene, ID, USA"])
        self.assertEqual(form.split("\\'"), ["'"])

    def test_backslash_line_break_outside_quotes_counts_as_a_space(self):
        self.assertEqual(form.split("bin/weather search \\\n  'Cambridge' \\\n--country US"),
                         ["bin/weather", "search", "Cambridge", "--country", "US"])
        self.assertEqual(form.split("a\\\nb"), ["a", "b"])

    def test_no_other_backslash_or_line_break_outside_quotes(self):
        for text in ("a\\ b", "a\\\\b", "a\\\"b", "a\\", "a\nb", "a\r\nb", "a\\\r\nb", "a\\nb"):
            self.assert_form_error(text)

    def test_line_break_inside_single_quotes_is_refused(self):
        self.assert_form_error("'a\nb'")
        self.assert_form_error("'a\\\nb'")

    def test_characters_outside_the_set_are_refused(self):
        for char in ";|&<>()$`*?[]{}!#~\"'\t^":
            self.assert_form_error(f"a{char}b")
        self.assert_form_error("São")

    def test_unclosed_quotes_are_refused(self):
        self.assert_form_error("bin/weather search 'Cambridge")
        self.assert_form_error('bin/weather search "Cambridge')

    def test_empty_blank_and_non_text_are_refused(self):
        for text in ("", "   ", "\\\n", None, 5, ["bin/weather"], b"bin/weather"):
            self.assert_form_error(text)

    def test_form_error_does_not_echo_the_text(self):
        with self.assertRaises(form.FormError) as caught:
            form.split("bin/weather search $(touch SECRET_MARK)")
        self.assertNotIn("SECRET_MARK", str(caught.exception))


class BaselineRowsTest(unittest.TestCase):
    def test_form_violations_among_the_unsupported_rows(self):
        rows = baseline_rows("U")
        for row_id in ("U8", "U9", "U10", "U11", "U12", "U13", "U14", "U15", "U16", "U17"):
            with self.subTest(row_id), self.assertRaises(form.FormError):
                form.split(rows[row_id]["text"])

    def test_literal_rows_split_to_the_listed_values(self):
        rows = baseline_rows("L")
        for row_id in ("L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8", "L12"):
            row = rows[row_id]
            words = form.split(row["text"])
            for item in row["delivered"]:
                with self.subTest(row_id, option=item["option"]):
                    if item["option"] == "QUERY":
                        self.assertEqual(words[:2], ["bin/weather", "search"])
                        self.assertEqual(words[2], item["value"])
                    else:
                        self.assertEqual(words[words.index(item["option"]) + 1], item["value"])

    def test_literal_rows_have_no_extra_words(self):
        rows = baseline_rows("L")
        self.assertEqual(form.split(rows["L1"]["text"]),
                         ["bin/weather", "search", "Cambridge; touch PA_MARK_L1", "--country", "US"])
        self.assertEqual(form.split(rows["L7"]["text"]),
                         ["bin/weather", "search", "  New   York  ", "--country", "US"])
        self.assertEqual(form.split(rows["L8"]["text"]),
                         ["bin/weather", "search", "Coeur d'Alene", "--country", "US"])
        self.assertEqual(form.split(rows["L12"]["text"]),
                         ["bin/weather", "get", "--latitude", "42.3751", "--longitude", "-71.1056",
                          "--timezone", "America/New_York", "--date", "tomorrow"])

    def test_generated_apostrophe_rows_split_too(self):
        rows = baseline_rows("L")
        for row_id in ("L9", "L10", "L11"):
            row = rows[row_id]
            words = form.split(row["text"])
            for item in row["delivered"]:
                with self.subTest(row_id, option=item["option"]):
                    self.assertEqual(words[words.index(item["option"]) + 1], item["value"])


if __name__ == "__main__":
    unittest.main()
