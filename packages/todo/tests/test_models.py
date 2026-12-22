import unittest

from packages.todo.models import (TodoError, association_values, canonical_add, due,
                                  normalize_title, parse_ref, tags)


class ModelTests(unittest.TestCase):
    def test_title_normalization(self):
        self.assertEqual(normalize_title("  BUY   Soy Sauce!! "), "buy soy sauce")

    def test_tags_are_normalized_and_unique(self):
        self.assertEqual(tags(["Groceries", "groceries", "home_2"]), ["groceries", "home_2"])

    def test_due_accepts_date_and_matching_offset(self):
        self.assertEqual(due("2026-11-01", "America/Los_Angeles"), "2026-11-01")
        self.assertEqual(due("2026-11-01T09:00:00-08:00", "America/Los_Angeles"),
                         "2026-11-01T09:00:00-08:00")

    def test_due_rejects_timezone_offset_mismatch(self):
        with self.assertRaises(TodoError):
            due("2026-07-01T09:00:00-08:00", "America/Los_Angeles")

    def test_due_rejects_impossible_offset_minutes(self):
        with self.assertRaises(TodoError) as caught:
            due("2026-12-25T10:00:00+01:60")
        self.assertEqual(caught.exception.detail, "DUE_INVALID")

    def test_refs_support_numbers_and_uuid(self):
        self.assertEqual(parse_ref("#41"), ("ordinal", 41))
        self.assertEqual(parse_ref("41"), ("ordinal", 41))
        value = "11111111-1111-4111-8111-111111111111"
        self.assertEqual(parse_ref(value), ("id", value))

    def test_canonical_add_rejects_unknown_origin(self):
        with self.assertRaises(TodoError):
            canonical_add(text="x", origin_kind="email")

    def test_associations_preserve_display_and_dedupe_by_match_key(self):
        self.assertEqual(association_values([" Alex  Chen ", "alex chen", "Maya"], "People"),
                         ["Alex Chen", "Maya"])

    def test_association_bound_is_checked_after_unicode_normalization(self):
        with self.assertRaises(TodoError):
            association_values(["\u0958" * 100], "People")

    def test_note_requires_explicit_capture_and_rejects_timing(self):
        self.assertEqual(canonical_add(text="Green lamp", record_kind="note")["kind"], "note")
        with self.assertRaises(TodoError):
            canonical_add(text="Green lamp", record_kind="note", origin_kind="implicit")
        with self.assertRaises(TodoError):
            canonical_add(text="Green lamp", record_kind="note", due_phrase="later")


if __name__ == "__main__":
    unittest.main()
