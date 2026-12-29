from datetime import datetime, timedelta, timezone
import unittest

from packages.todo import reminders
from packages.todo.models import TodoError
from packages.todo.operations import add_operation, transition_operation
from packages.todo.store import Store
from packages.todo.tests.kit import StoreCase

FIRST, SECOND = "5b0c8f6e-3d7a-4c19-9e52-a1f47d08b6c3", "c27e41d9-80b5-4f3a-b6d1-7e95f20c3a48"


class ReminderTests(StoreCase):
    def setUp(self):
        super().setUp()
        self.store = Store()

    def add(self, request_id=FIRST, **changed):
        return reminders.add(self.store, **{"request_id": request_id, "text": "Stretch",
                                            "due": "2027-01-05T09:00:00-08:00", "timezone": "America/Los_Angeles", **changed})

    def texts(self):
        return [entry["text"] for entry in reminders.listed(self.store.read())["reminders"]]

    def refused(self, code, call, *arguments):
        with self.assertRaises(TodoError) as caught:
            call(*arguments)
        self.assertEqual(caught.exception.code, code)

    def test_only_tasks_with_an_exact_time_in_order_of_the_moment(self):
        add_operation(self.store, text="No day")
        add_operation(self.store, text="A day", due_value="2027-01-05")
        self.add(text="Nine in California")
        self.add(SECOND, text="Nine in New York", due="2027-01-05T09:00:00-05:00", timezone="America/New_York")
        self.assertEqual(self.texts(), ["Nine in New York", "Nine in California"])

    def test_the_fifty_most_recently_completed_follow_newest_first(self):
        start = datetime(2027, 1, 1, tzinfo=timezone.utc)
        for number in range(52):
            item = add_operation(self.store, text=f"Done {number}", due_value="2027-01-01T00:00:00Z")["item"]
            transition_operation(self.store, [item["id"]], "complete", now=start + timedelta(minutes=number))
        self.add()
        self.assertEqual(self.texts(), ["Stretch", *(f"Done {number}" for number in range(51, 1, -1))])

    def test_a_repeated_request_returns_the_same_reminder_and_the_same_words_a_new_one(self):
        made = self.add()
        self.assertEqual(made, {"id": made["id"], "text": "Stretch", "notes": "", "due": "2027-01-05T09:00:00-08:00",
                                "timezone": "America/Los_Angeles", "status": "open", "revision": 1})
        self.assertEqual(self.add(), made)
        self.assertNotEqual(self.add(SECOND)["id"], made["id"])

    def test_the_same_words_are_saved_once_for_each_moment(self):
        def add(due):
            result = add_operation(self.store, text="Stretch", due_value=due)
            return result["item"]["ordinal"], result["created"]
        self.assertEqual(add("2027-01-05T09:00:00-08:00"), (1, True))
        self.assertEqual(add("2027-01-05T17:00:00-08:00"), (2, True))
        self.assertEqual(add("2027-01-05T17:00:00-08:00"), (2, False))
        self.assertEqual(add("2027-01-06T01:00:00Z"), (2, False))  # the same moment, written in UTC

    def test_a_task_without_a_due_value_is_returned_so_that_it_can_get_the_time(self):
        undated = add_operation(self.store, text="Stretch")["item"]["id"]
        timed = add_operation(self.store, text="stretch.", due_value="2027-01-05T09:00:00-08:00")
        self.assertEqual(timed["duplicate_of"], undated)

    def test_change_complete_reopen_and_delete(self):
        made = self.add()["id"]
        moved = reminders.change(self.store, made, {"text": "Walk", "due": "2027-01-05T09:00:00-05:00",
                                                    "timezone": "America/New_York", "status": "completed"})
        self.assertEqual((moved["text"], moved["due"], moved["timezone"], moved["status"]),
                         ("Walk", "2027-01-05T09:00:00-05:00", "America/New_York", "completed"))
        self.assertEqual(reminders.change(self.store, made, {"status": "open"})["status"], "open")
        self.assertEqual([reminders.delete(self.store, made) for _ in range(2)], [made, made])
        self.assertEqual(self.texts(), [])
        self.refused("NOT_FOUND", reminders.change, self.store, made, {"status": "open"})

    def test_what_is_not_a_reminder_is_refused(self):
        undated = add_operation(self.store, text="No day")["item"]["id"]
        self.refused("NOT_FOUND", reminders.change, self.store, undated, {"text": "Changed"})
        self.refused("NOT_FOUND", reminders.delete, self.store, undated)
        made = self.add()["id"]
        for changes in ({}, {"due": "2027-01-05"}, {"due": None}, {"status": "deleted"}, {"notes": "x"},
                        {"due": "2027-01-05T09:00:00-05:00"}):
            self.refused("INVALID_INPUT", reminders.change, self.store, made, changes)


if __name__ == "__main__":
    unittest.main()
