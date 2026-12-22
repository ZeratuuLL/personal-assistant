from datetime import datetime, timezone
import unittest

from packages.todo.models import TodoError
from packages.todo.operations import (add_operation, list_items, list_values,
                                      transition_operation, update_operation)
from packages.todo.tests.kit import StoreCase


NOW = datetime(2026, 9, 19, 20, 0, tzinfo=timezone.utc)


class OperationTests(StoreCase):
    def setUp(self):
        super().setUp()
        self.ids = iter([
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            "ffffffff-ffff-4fff-8fff-ffffffffffff",
        ])

    def add(self, text, **values):
        return add_operation(self.store, text=text, now=NOW, id_factory=lambda: next(self.ids), **values)

    def test_add_duplicate_and_allow_duplicate(self):
        first = self.add("Buy soy sauce")
        duplicate = self.add(" buy  SOY sauce! ")
        self.assertTrue(first["created"])
        self.assertFalse(duplicate["created"])
        self.assertEqual(duplicate["duplicate_of"], first["item"]["id"])
        second = self.add("Buy soy sauce", allow_duplicate=True)
        self.assertTrue(second["created"])
        self.assertEqual(second["item"]["ordinal"], 2)

    def test_request_replay_survives_dedup_then_completion(self):
        first = self.add("Buy soy sauce")
        request_id = "11111111-1111-4111-8111-111111111111"
        bound = self.add("Buy soy sauce", request_id=request_id)
        self.assertEqual(bound["duplicate_of"], first["item"]["id"])
        transition_operation(self.store, ["#1"], "complete", now=NOW)
        replay = self.add("Buy soy sauce", request_id=request_id)
        self.assertTrue(replay["replayed"])
        self.assertEqual(replay["item"]["status"], "completed")
        self.assertEqual(len(self.store.read()["items"]), 1)

    def test_request_id_changed_input_conflicts(self):
        request_id = "11111111-1111-4111-8111-111111111111"
        self.add("Buy soy sauce", request_id=request_id)
        with self.assertRaisesRegex(TodoError, "different add inputs") as caught:
            self.add("Buy rice", request_id=request_id)
        self.assertEqual(caught.exception.code, "REQUEST_ID_CONFLICT")

    def test_update_revision_and_noop(self):
        self.add("Buy soy sauce", tag_values=["groceries"])
        changed = update_operation(self.store, "#1", {"notes": "Low sodium"}, now=NOW)
        self.assertTrue(changed["changed"])
        self.assertEqual(changed["item"]["revision"], 2)
        noop = update_operation(self.store, "#1", {"notes": "Low sodium"}, now=NOW)
        self.assertFalse(noop["changed"])
        with self.assertRaises(TodoError) as caught:
            update_operation(self.store, "#1", {"text": "Other"}, expected_revision=1)
        self.assertEqual(caught.exception.code, "CONFLICT")

    def test_lifecycle_is_reversible_and_idempotent(self):
        self.add("Buy soy sauce")
        done = transition_operation(self.store, ["#1"], "complete", now=NOW)
        self.assertEqual(done["items"][0]["status"], "completed")
        self.assertFalse(transition_operation(self.store, ["#1"], "complete", now=NOW)["changed"])
        deleted = transition_operation(self.store, ["#1"], "delete", now=NOW)
        self.assertEqual(deleted["items"][0]["status"], "deleted")
        with self.assertRaises(TodoError):
            transition_operation(self.store, ["#1"], "complete", now=NOW)
        reopened = transition_operation(self.store, ["#1"], "reopen", now=NOW)
        self.assertEqual(reopened["items"][0]["status"], "open")

    def test_batch_failure_is_atomic(self):
        self.add("One")
        self.add("Two")
        generation = self.store.read()["generation"]
        with self.assertRaises(TodoError):
            transition_operation(self.store, ["#1", "#999"], "complete", now=NOW)
        document = self.store.read()
        self.assertEqual(document["generation"], generation)
        self.assertEqual([item["status"] for item in document["items"]], ["open", "open"])

    def test_batch_failing_after_a_valid_transition_saves_nothing(self):
        self.add("Task")
        self.add("Note", record_kind="note")
        before = self.snapshots()
        with self.assertRaises(TodoError) as caught:
            transition_operation(self.store, ["#1", "#2"], "complete", now=NOW)
        self.assertEqual(caught.exception.code, "INVALID_TRANSITION")
        self.assertEqual(self.snapshots(), before)

    def test_list_filters_search_tags_due_and_status(self):
        self.add("Buy soy sauce", tag_values=["groceries"], due_value="2026-09-20",
                 timezone_name="America/Los_Angeles", note="Low sodium")
        self.add("Call dentist", tag_values=["health"], due_phrase="next week")
        document = self.store.read()
        self.assertEqual(list_items(document, search="sodium")["total_matching"], 1)
        self.assertEqual(list_items(document, tag_values=["health"])["items"][0]["ordinal"], 2)
        self.assertEqual(list_items(document, due_before="2026-09-20")["total_matching"], 1)
        self.assertEqual(list_items(document, undated=True)["items"][0]["ordinal"], 2)
        transition_operation(self.store, ["#1"], "complete", now=NOW)
        self.assertEqual(list_items(self.store.read())["total_matching"], 1)
        self.assertEqual(list_items(self.store.read(), status="all")["total_matching"], 2)

    def test_people_and_locations_use_or_within_and_across_dimensions(self):
        self.add("Discuss the trip", people_values=["Alex Chen"], location_values=["Alex's home"])
        self.add("Buy soy sauce", location_values=["Grocery Store"])
        self.add("Unrelated", people_values=["Maya"], location_values=["Office"])
        document = self.store.read()
        self.assertEqual(list_items(document, people_values=["alex chen"])["total_matching"], 1)
        self.assertEqual(list_items(document, location_values=["grocery store", "office"])["total_matching"], 2)
        self.assertEqual(list_items(document, people_values=["Alex Chen", "Maya"],
                                    location_values=["office"])["total_matching"], 1)
        self.assertEqual(list_items(document, search="alex chen")["items"][0]["ordinal"], 1)

    def test_note_lifecycle_and_due_restrictions(self):
        note = self.add("Green ceramic lamp", record_kind="note", note="Curved brass stem")
        self.assertEqual(note["item"]["kind"], "note")
        with self.assertRaises(TodoError) as caught:
            transition_operation(self.store, ["#1"], "complete", now=NOW)
        self.assertEqual(caught.exception.code, "INVALID_TRANSITION")
        transition_operation(self.store, ["#1"], "delete", now=NOW)
        self.assertEqual(transition_operation(self.store, ["#1"], "reopen", now=NOW)["items"][0]["status"], "open")
        with self.assertRaises(TodoError):
            update_operation(self.store, "#1", {"due": "2026-09-30"}, now=NOW)

    def test_association_edits_are_set_like(self):
        self.add("Talk", people_values=["Alex Chen"])
        changed = update_operation(self.store, "#1", {"add_people": ["Maya"],
                                                       "add_locations": ["Cafe"]}, now=NOW)
        self.assertEqual(changed["item"]["people"], ["Alex Chen", "Maya"])
        noop = update_operation(self.store, "#1", {"add_people": ["maya"]}, now=NOW)
        self.assertFalse(noop["changed"])
        with self.assertRaises(TodoError):
            update_operation(self.store, "#1", {"add_people": ["Alex"],
                                                 "remove_people": ["alex"]}, now=NOW)

    def test_association_update_bound_is_invalid_input(self):
        self.add("Group", people_values=[f"Person {number}" for number in range(15)])
        with self.assertRaises(TodoError) as caught:
            update_operation(self.store, "#1",
                             {"add_people": [f"Other {number}" for number in range(10)]}, now=NOW)
        self.assertEqual(caught.exception.code, "INVALID_INPUT")
        self.assertEqual(len(self.store.read()["items"][0]["people"]), 15)

    def test_dedup_accounts_for_kind_and_associations(self):
        self.add("Discuss plans", people_values=["Alex Chen"])
        self.assertTrue(self.add("Discuss plans", people_values=["Maya"])["created"])
        first_note = self.add("Interesting lamp", record_kind="note", note="Green")
        second_note = self.add("Interesting lamp", record_kind="note", note="Blue")
        self.assertTrue(first_note["created"])
        self.assertTrue(second_note["created"])
        duplicate = self.add("Interesting lamp", record_kind="note", note="Green")
        self.assertFalse(duplicate["created"])

    def test_due_sort_does_not_need_timezone_and_undated_use_ordinal(self):
        self.add("Undated")
        self.add("Later", due_value="2026-12-01")
        self.add("Sooner", due_value="2026-09-25")
        self.add("Reference", record_kind="note")
        ordered = list_items(self.store.read())["items"]
        self.assertEqual([item["text"] for item in ordered], ["Sooner", "Later", "Undated", "Reference"])

    def test_timed_due_sort_and_date_filter_use_embedded_offset(self):
        self.add("Timed later", due_value="2026-09-25T17:00:00-07:00")
        self.add("Date only", due_value="2026-09-25")
        self.add("Timed sooner", due_value="2026-09-25T09:00:00-07:00")
        ordered = list_items(self.store.read())["items"]
        self.assertEqual([item["text"] for item in ordered], ["Date only", "Timed sooner", "Timed later"])
        self.assertEqual(list_items(self.store.read(), due_before="2026-09-25")["total_matching"], 3)

    def test_overdue_uses_stored_timezone(self):
        self.add("Overdue", due_value="2026-09-18", timezone_name="America/Los_Angeles")
        self.add("Tomorrow", due_value="2026-09-20", timezone_name="America/Los_Angeles")
        result = list_items(self.store.read(), overdue=True, now=NOW)
        self.assertEqual([item["text"] for item in result["items"]], ["Overdue"])

    def test_overdue_requires_timezone_for_date_only_candidate(self):
        self.add("Unknown local end", due_value="2026-09-18", location_values=["Office"])
        self.assertEqual(list_items(self.store.read(), overdue=True, now=NOW,
                                    location_values=["Home"])["total_matching"], 0)
        with self.assertRaises(TodoError) as caught:
            list_items(self.store.read(), overdue=True, now=NOW)
        self.assertEqual(caught.exception.code, "INVALID_INPUT")
        self.assertEqual(caught.exception.detail, "TIMEZONE_NEEDED")
        result = list_items(self.store.read(), overdue=True, now=NOW, timezone_name="UTC")
        self.assertEqual([item["text"] for item in result["items"]], ["Unknown local end"])

    def test_note_due_filter_rejected_and_search_does_not_cross_fields(self):
        self.add("Green", record_kind="note", note="ceramic lamp")
        self.assertEqual(list_items(self.store.read(), item_kind="note",
                                    search="ceramic lamp")["total_matching"], 1)
        self.assertEqual(list_items(self.store.read(), search="green ceramic")["total_matching"], 0)
        with self.assertRaises(TodoError):
            list_items(self.store.read(), item_kind="note", undated=True)

    def test_delete_retains_task_completion_timestamp(self):
        self.add("Done")
        completed = transition_operation(self.store, ["#1"], "complete", now=NOW)["items"][0]
        deleted = transition_operation(self.store, ["#1"], "delete", now=NOW)["items"][0]
        self.assertEqual(deleted["completed_at"], completed["completed_at"])

    def test_values_discovers_stored_identity_labels(self):
        self.add("One", people_values=["Alex Chen"], location_values=["Cafe"])
        self.add("Two", people_values=["alex chen", "Maya"], location_values=["Cafe"])
        values = list_values(self.store.read(), "people")
        self.assertEqual(values["values"], [{"value": "Alex Chen", "count": 2},
                                            {"value": "Maya", "count": 1}])


if __name__ == "__main__":
    unittest.main()
