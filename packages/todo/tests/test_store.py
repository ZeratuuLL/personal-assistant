import json
import os
import unittest
from unittest.mock import patch

from packages.device_state import files
from packages.todo.models import TodoError
from packages.todo.operations import add_operation
from packages.todo.store import Store
from packages.todo.tests.kit import StoreCase


class StoreTests(StoreCase):

    def test_absent_store_reads_empty_without_snapshot(self):
        document = self.store.read()
        self.assertEqual(document["items"], [])
        self.assertFalse(self.store.path.exists())

    def test_store_lives_in_the_device_directory_and_never_in_a_checkout(self):
        self.assertEqual(self.store.root, files.device_root() / "todo")
        self.assertTrue(self.store.root.is_relative_to(self.home))
        checkout = self.home.parent  # under this repository, and not below the home folder
        with self.assertRaises(TodoError) as caught:
            Store(checkout / "todo")
        self.assertEqual(caught.exception.code, "STORAGE_ERROR")

    def test_commit_creates_private_snapshot_and_backup(self):
        add_operation(self.store, text="One", id_factory=lambda: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        first = self.store.path.read_bytes()
        add_operation(self.store, text="Two", id_factory=lambda: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
        self.assertEqual(self.store.backup.read_bytes(), first)
        if os.name != "nt":
            self.assertEqual(self.store.path.stat().st_mode & 0o077, 0)

    def test_malformed_and_future_schema_fail_closed(self):
        self.store.root.mkdir(parents=True, mode=0o700)
        self.store.path.write_text("not json")
        self.store.path.chmod(0o600)
        with self.assertRaises(TodoError) as caught:
            self.store.read()
        self.assertEqual(caught.exception.code, "STORE_MALFORMED")
        value = {"schema_version": 2, "store_id": "x", "generation": 0,
                 "next_ordinal": 1, "items": []}
        self.store.path.write_text(json.dumps(value))
        self.store.path.chmod(0o600)
        with self.assertRaises(TodoError) as caught:
            self.store.read()
        self.assertEqual(caught.exception.code, "SCHEMA_TOO_NEW")

    def test_post_replace_failure_reconciles(self):
        original = files.sync_directory
        calls = 0
        def fail_once(path):
            nonlocal calls
            calls += 1
            if calls == 1:
                raise OSError("fsync failed")
            return original(path)
        with patch("packages.device_state.files.sync_directory", side_effect=fail_once):
            result = add_operation(self.store, text="One", id_factory=lambda: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        self.assertEqual(result["durability"], "unverified")
        self.assertEqual(len(self.store.read()["items"]), 1)

    def test_replace_failure_is_not_applied(self):
        with patch("packages.device_state.files.os.replace", side_effect=OSError("replace failed")):
            with self.assertRaises(TodoError) as caught:
                add_operation(self.store, text="One", id_factory=lambda: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        self.assertEqual(caught.exception.code, "STORAGE_ERROR")
        self.assertEqual(caught.exception.write_outcome, "not_applied")
        self.assertFalse(self.store.path.exists())

    def test_item_limit_reports_store_full_without_writing(self):
        with patch("packages.todo.store.MAX_ITEMS", 0):
            with self.assertRaises(TodoError) as caught:
                add_operation(self.store, text="One", id_factory=lambda: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        self.assertEqual(caught.exception.code, "STORE_FULL")
        self.assertFalse(self.store.path.exists())

    def test_unreadable_post_replace_state_reports_unknown_outcome(self):
        original = files.atomic_write
        def corrupt_after_replace(path, data):
            if path == self.store.path:
                path.write_bytes(b"{")
                path.chmod(0o600)
                raise OSError("synthetic post-replace failure")
            return original(path, data)
        with patch("packages.device_state.files.atomic_write", side_effect=corrupt_after_replace):
            with self.assertRaises(TodoError) as caught:
                add_operation(self.store, text="One", id_factory=lambda: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        self.assertEqual(caught.exception.code, "WRITE_OUTCOME_UNKNOWN")
        self.assertEqual(caught.exception.write_outcome, "unknown")

    def test_accepted_unicode_and_request_uuid_round_trip(self):
        result = add_operation(
            self.store,
            text="Buy\u00a0milk",
            request_id="00000000-0000-0000-0000-000000000000",
            id_factory=lambda: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        )
        self.assertEqual(result["item"]["text"], "Buy\u00a0milk")
        self.assertEqual(self.store.read()["items"][0]["text"], "Buy\u00a0milk")


if __name__ == "__main__":
    unittest.main()
