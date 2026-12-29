import json
import os
import unittest
from unittest.mock import patch

from packages.device_state import files
from packages.todo.models import TodoError
from packages.todo.operations import add_operation
from packages.todo.store import Store
from packages.todo.tests.kit import StoreCase, failing_check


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

    def test_a_server_with_its_own_storage_keeps_its_own_list_there(self):
        own = self.home.parent / "agent"  # under this repository, which the person's list may not be
        with patch.dict(os.environ, {"PA_AGENT_HOME": str(own)}):
            add_operation(Store(), text="One")
        self.assertTrue((own / "todo" / "todos.json").exists())
        self.assertFalse(files.device_root().exists())
        self.assertEqual(Store().root, files.device_root() / "todo")

    def test_the_usual_storage_folder_means_the_persons_own_list(self):
        usual = files.device_root() / "agent"
        usual.mkdir(parents=True)
        link = self.home / "link"
        link.symlink_to(usual)
        for chosen in ("", str(usual), f"{usual}/", "~" + str(usual).removeprefix(str(self.home)), str(link)):
            with self.subTest(chosen), patch.dict(os.environ, {"PA_AGENT_HOME": chosen}):
                self.assertEqual(Store().root, files.device_root() / "todo")
        with patch.dict(os.environ, {"PA_AGENT_HOME": f"{usual}-test"}):
            self.assertEqual(Store().root, files.device_root().resolve() / "agent-test" / "todo")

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

    def test_failed_check_is_an_error_and_changes_nothing(self):
        add_operation(self.store, text="One")
        add_operation(self.store, text="Two")
        before = self.snapshots()
        for call, moment in ((1, "read"), (2, "before the backup")):
            with self.subTest(moment), failing_check(self.store.path, call):
                with self.assertRaises(TodoError) as caught:
                    add_operation(self.store, text="Three")
                self.assertEqual((caught.exception.code, caught.exception.write_outcome),
                                 ("STORAGE_ERROR", "not_applied"))
            self.assertEqual(self.snapshots(), before)

    def test_remaining_backup_is_never_replaced_by_an_empty_collection(self):
        add_operation(self.store, text="One")
        add_operation(self.store, text="Two")
        self.store.path.unlink()
        before = self.snapshots()
        self.assertEqual(list(before), ["todos.json.bak"])
        with self.assertRaises(TodoError) as caught:
            add_operation(self.store, text="Three")
        self.assertEqual(caught.exception.code, "STORE_MALFORMED")
        self.assertEqual(self.snapshots(), before)

    def test_applied_write_that_cannot_be_checked_reports_unknown_outcome(self):
        # Real permission errors: a closed folder fails the check, a closed file fails the read.
        for closed, mode in ((self.store.root, 0o700), (self.store.path, 0o600)):
            def close(_):
                closed.chmod(0)
                raise OSError("fsync failed")
            with self.subTest(closed.name), patch("packages.device_state.files.sync_directory", side_effect=close):
                try:
                    with self.assertRaises(TodoError) as caught:
                        add_operation(self.store, text="One")
                finally:
                    closed.chmod(mode)
                self.assertEqual((caught.exception.code, caught.exception.write_outcome),
                                 ("WRITE_OUTCOME_UNKNOWN", "unknown"))
            self.assertEqual([item["text"] for item in self.store.read()["items"]], ["One"])
            self.store.path.unlink()

    def test_malformed_saved_fields_are_reported_as_a_malformed_store(self):
        add_operation(self.store, text="One")
        saved = self.store.path.read_bytes()
        for field, value in (("due_timezone", "Mars/Base"), ("kind", ["task"]), ("status", ["open"])):
            with self.subTest(field):
                document = json.loads(saved)
                document["items"][0][field] = value
                self.store.path.write_text(json.dumps(document))
                with self.assertRaises(TodoError) as caught:
                    self.store.read()
                self.assertEqual(caught.exception.code, "STORE_MALFORMED")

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
