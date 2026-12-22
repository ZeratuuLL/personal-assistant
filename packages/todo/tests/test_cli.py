from contextlib import redirect_stderr, redirect_stdout
from io import BytesIO, StringIO, TextIOWrapper
import json
import subprocess
import sys
import unittest
from unittest.mock import patch

from filelock import FileLock

from packages.todo.cli import main
from packages.todo.tests.kit import REPO, StoreCase, failing_check


class CliTests(StoreCase):
    def call(self, operation, *options, **arguments):
        out, err = StringIO(), StringIO()
        stdin = TextIOWrapper(BytesIO(json.dumps(arguments).encode()))
        with patch("sys.stdin", stdin), redirect_stdout(out), redirect_stderr(err):
            code = main([operation, *options], store=self.store)
        return code, out.getvalue() or err.getvalue()

    def json(self, operation, **arguments):
        code, printed = self.call(operation, "--json", **arguments)
        return code, json.loads(printed[printed.index("{"):])

    def test_full_management_flow(self):
        code, added = self.json("add", text="Buy soy sauce", tags=["groceries"])
        self.assertEqual(code, 0)
        self.assertEqual(added["item"]["ordinal"], 1)
        self.assertEqual(self.json("list", search="soy")[1]["total_matching"], 1)
        self.assertTrue(self.json("update", reference="#1", notes="Low sodium")[1]["changed"])
        self.assertEqual(self.json("show", reference="1")[1]["item"]["notes"], "Low sodium")
        for operation, status in (("complete", "completed"), ("reopen", "open"), ("delete", "deleted")):
            self.assertEqual(self.json(operation, references=["#1"])[1]["items"][0]["status"], status)

    def test_text_is_never_read_as_an_option(self):
        text = "--json \"quoted\" and 'single'; $(echo no)"
        code, added = self.json("add", text=text, notes="-n")
        self.assertEqual((code, added["item"]["text"], added["item"]["notes"]), (0, text, "-n"))

    def test_invalid_input_is_structured_and_names_its_cause(self):
        code, result = self.json("add", text="x", tags=["bad tag"])
        self.assertEqual((code, result["code"], result["write_outcome"]), (2, "INVALID_INPUT", "not_applied"))
        code, printed = self.call("add", "--json", text="x", timezone="Mars/Base")
        self.assertEqual(code, 2)
        self.assertTrue(printed.startswith("Error detail: TIMEZONE_UNKNOWN\n"), printed)

    def test_arguments_must_be_one_json_object(self):
        for raw in (b"", b"[]", b"{"):
            with self.subTest(raw=raw), patch("sys.stdin", TextIOWrapper(BytesIO(raw))), \
                    redirect_stderr(StringIO()) as err:
                self.assertEqual(main(["list", "--json"], store=self.store), 2)
                self.assertEqual(json.loads(err.getvalue())["code"], "INVALID_INPUT")

    def test_clear_removes_named_fields_only(self):
        self.json("add", text="Someday", notes="n", due="2026-09-20", due_text="soon", timezone="UTC")
        code, result = self.json("update", reference="#1", clear=["timezone", "notes"])
        self.assertEqual(code, 0)
        item = result["item"]
        self.assertEqual((item["due_timezone"], item["notes"], item["due"], item["due_text"]),
                         (None, "", "2026-09-20", "soon"))
        item = self.json("update", reference="#1", clear=["due", "due_text"])[1]["item"]
        self.assertEqual((item["due"], item["due_text"]), (None, None))

    def test_note_people_location_and_values_flow(self):
        code, added = self.json("add", text="Green ceramic lamp", kind="note", notes="Curved brass stem",
                                people=["Maya"], locations=["Design shop"])
        self.assertEqual(code, 0)
        self.assertEqual(added["item"]["people"], ["Maya"])
        self.assertEqual(self.json("list", people=["maya"], kind="note")[1]["total_matching"], 1)
        self.assertEqual(self.json("values", dimension="people", kind="note", status="all")[1]["values"],
                         [{"value": "Maya", "count": 1}])
        code, invalid = self.json("complete", references=["#1"])
        self.assertEqual(code, 1)
        self.assertEqual(invalid["code"], "INVALID_TRANSITION")

    def test_due_state_selects_undated_or_overdue_tasks(self):
        self.json("add", text="Old", due="2020-01-01", timezone="UTC")
        self.json("add", text="Undated")
        for due_state, text in (("overdue", "Old"), ("undated", "Undated")):
            self.assertEqual([item["text"] for item in self.json("list", due_state=due_state)[1]["items"]], [text])

    def test_status_reports_counts_without_creating_a_snapshot_or_naming_a_path(self):
        code, result = self.json("status")
        self.assertEqual((code, result["exists"], result["counts"]["task"]["open"]), (0, False, 0))
        self.assertNotIn(str(self.home), json.dumps(result))
        self.assertFalse(self.store.path.exists())

    def test_status_reports_malformed_store(self):
        self.store.root.mkdir(parents=True, mode=0o700)
        self.store.path.write_text("broken")
        self.store.path.chmod(0o600)
        code, result = self.json("status")
        self.assertEqual((code, result["malformed"], result["condition"]), (0, True, "STORE_MALFORMED"))
        self.assertNotIn(str(self.home), json.dumps(result))
        self.assertEqual(self.store.path.read_text(), "broken")

    def test_status_never_reports_an_unconfirmed_store_as_empty(self):
        self.json("add", text="One")
        self.json("add", text="Two")
        for call in (1, 2):  # the read, then the size
            with self.subTest(call=call), failing_check(self.store.path, call):
                result = self.json("status")[1]
                self.assertEqual(result["condition"], "STORAGE_ERROR")
                self.assertFalse({"exists", "counts"} & set(result))
        self.store.path.unlink()
        result = self.json("status")[1]
        self.assertEqual((result["condition"], result["malformed"]), ("STORE_MALFORMED", True))
        self.assertFalse({"exists", "counts"} & set(result))

    def test_readable_output(self):
        self.assertEqual(self.call("list")[1], "No matching saved items.\n")
        self.assertEqual(self.call("add", text="Call", people=["Maya"], due="2026-09-20")[1],
                         "#1  Call  due 2026-09-20  with Maya\n")

    def test_subprocess_busy_then_retry_preserves_add(self):
        self.store.root.mkdir(parents=True, mode=0o700)

        def run(operation, **arguments):  # the child inherits the isolated HOME
            return subprocess.run([sys.executable, "-m", "packages.todo.cli", operation, "--json"], cwd=REPO,
                                  input=json.dumps(arguments), capture_output=True, text=True, timeout=10)
        with FileLock(self.store.lock_path, timeout=0, mode=0o600):
            busy = run("add", text="Concurrent task")
        self.assertEqual(busy.returncode, 3)
        self.assertEqual(json.loads(busy.stderr)["code"], "BUSY")
        added = run("add", text="Concurrent task")
        self.assertEqual(added.returncode, 0, added.stderr)
        self.assertEqual(json.loads(run("list").stdout)["total_matching"], 1)


if __name__ == "__main__":
    unittest.main()
