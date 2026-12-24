"""The ``todo`` definition: free text travels as data, the record rules are refused before any step,
every backend failure has a line, and the real ``bin/todo`` runs against an isolated store."""
import copy
import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

from filelock import FileLock

from packages.domain_api import definition, errors, results, trace
from packages.domain_api.invoke import Registry
from packages.domain_api.validate import Request, check_examples, validate
from packages.todo.tests.kit import REPO, StoreCase

FIRST, SECOND = "5b0c8f6e-3d7a-4c19-9e52-a1f47d08b6c3", "c27e41d9-80b5-4f3a-b6d1-7e95f20c3a48"
READS = {"list", "show", "values", "status"}
# Every code the todo command can report.
CODES = {"INVALID_INPUT", "NOT_FOUND", "INVALID_TRANSITION", "CONFLICT", "REQUEST_ID_CONFLICT", "BUSY",
         "WRITE_OUTCOME_UNKNOWN", "CANCELLED", "STORE_FULL", "STORE_MALFORMED", "SCHEMA_TOO_NEW", "STORAGE_ERROR",
         "INTERNAL_ERROR"}
# The real command, except that syncing the saved change fails and closes the store folder.
UNCHECKABLE_WRITE = f"""#!{sys.executable}
import sys
sys.path.insert(0, {str(REPO)!r})
from packages.device_state import files
from packages.todo import cli
def close(folder):
    folder.chmod(0)
    raise OSError("fsync failed")
files.sync_directory = close
sys.exit(cli.main())
"""
TODO = definition.load(definition.DEFAULT_DIRECTORY / "todo.json", require_bound=True)


def check(**arguments):
    return validate("todo", arguments, {"todo": TODO})


def public_failure(test, loaded, output, code, **options):
    original = copy.deepcopy(output)
    test.assertEqual(errors.detect_code(loaded, output, ""), code)
    result = errors.error_summary(code, loaded, partial=errors.partial_of(output, code, loaded), **options)
    for word in ("keychain", "macos", "chrome", "browser", "extension", "device", "checkout", "environment",
                 "client libraries", "file permissions", "/users/", "terminal", "npm", "docs/", "bin/",
                 "--maps", "auth authorize"):
        test.assertNotIn(word, json.dumps(result).lower(), (loaded.tool, code, options))
    test.assertEqual(output, original)
    return result


class TodoDefinitionTest(unittest.TestCase):
    def test_examples_validate_and_effects_are_classed(self):
        self.assertEqual([], check_examples(TODO))
        self.assertEqual({name: "read" if name in READS else "write" for name in TODO.operations},
                         {name: operation.effect for name, operation in TODO.operations.items()})

    def test_free_text_is_payload_and_never_a_command_word(self):
        request = check(operation="add", text="--json 'x' \"y\"", notes="-n", request_id=FIRST)
        self.assertIsInstance(request, Request, request)
        command = TODO.command(request.operation, request.arguments)
        self.assertEqual(("bin/todo", "add", "--json"), command.words)
        self.assertEqual({"text": "--json 'x' \"y\"", "notes": "-n", "request_id": FIRST, "origin": "direct",
                          "allow_duplicate": False}, command.payload)

    def test_record_rules_are_refused_before_any_step(self):
        add = {"operation": "add", "text": "Lamp", "request_id": FIRST}
        for arguments, field in (
            ({"operation": "add", "text": "Lamp"}, "request_id"),
            ({**add, "request_id": "1"}, "request_id"),
            ({**add, "text": "x" * 501}, "text"),
            ({**add, "locations": [""]}, "locations"),
            ({**add, "people": ["p"] * 21}, "people"),
            ({**add, "kind": "note", "due": "2026-12-24"}, "due"),
            ({**add, "kind": "note", "due_text": "later"}, "due_text"),
            ({**add, "kind": "note", "timezone": "UTC"}, "timezone"),
            ({**add, "kind": "note", "origin": "implicit"}, "origin"),
            ({**add, "due": "tomorrow"}, "due"),
            ({**add, "due": "2026-12-24T09:00"}, "due"),
            ({"operation": "list", "kind": "note", "due_state": "undated"}, "due_state"),
            ({"operation": "list", "limit": 501}, "limit"),
            ({"operation": "show", "reference": "lamp"}, "reference"),
            ({"operation": "update", "reference": "#1"}, "text"),
            ({"operation": "update", "reference": "#1", "due": "2026-12-24", "clear": ["due"]}, "due"),
            ({"operation": "complete", "references": []}, "references"),
        ):
            with self.subTest(arguments=arguments):
                self.assertEqual(results.invalid_parameter(field), check(**arguments))
        self.assertEqual(results.unsupported_operation(), check(operation="purge", references=["#1"]))

    def test_every_backend_code_and_detail_has_a_public_line(self):
        self.assertEqual(CODES, set(TODO.errors))
        source = "".join((REPO / "packages/todo" / f"{name}.py").read_text() for name in ("models", "operations"))
        details = set(re.findall(r'(?:detail=|",\s*)"([A-Z]+_[A-Z_]+)"', source))
        self.assertEqual(details - CODES, set(TODO.error_details["INVALID_INPUT"]))
        for code in CODES - {"INTERNAL_ERROR"}:
            for detail in (None, *TODO.error_details.get(code, {})):
                public_failure(self, TODO, {"code": code}, code, detail=detail)
        self.assertEqual(errors.UNKNOWN_CODE, errors.error_summary("INTERNAL_ERROR", TODO)["error"])
        self.assertEqual({"WRITE_OUTCOME_UNKNOWN", "CANCELLED"}, TODO.uncertain_errors)
        self.assertIn("same request_id", TODO.errors["WRITE_OUTCOME_UNKNOWN"])


class TodoToolTest(StoreCase):
    """Registry, dispatcher, launcher and backend together; HOME is the isolated folder."""

    @classmethod
    def setUpClass(cls):
        cls.uv_cache = subprocess.run(["uv", "cache", "dir"], capture_output=True, text=True, check=True).stdout.strip()

    def setUp(self):
        super().setUp()
        environment = mock.patch.dict(os.environ, {"UV_CACHE_DIR": self.uv_cache,
                                                   trace.HOME_ENV: str(self.home / "traces")})
        environment.start()
        self.addCleanup(environment.stop)
        self.assertTrue(Path.home().is_relative_to(REPO / ".dev"))
        self.registry = Registry(definitions={"todo": TODO})

    def call(self, **arguments):
        return self.registry.begin("todo", arguments).wait()

    def data(self, **arguments):
        result = self.call(**arguments)
        self.assertEqual("ok", result["status"], result)
        return result["data"]

    def test_records_live_through_the_real_launcher(self):
        text = "--due \"Alex's\" list"
        add = {"operation": "add", "text": text, "people": ["Alex Chen"], "request_id": FIRST}
        self.assertTrue(self.data(**add)["created"])
        self.assertTrue(self.data(operation="complete", references=["#1"], expected_revision=1)["changed"])
        replay = self.data(**add)
        self.assertEqual((True, False, "completed"), (replay["replayed"], replay["created"], replay["item"]["status"]))
        found = self.data(operation="list", people=["alex  chen"], status="all")
        self.assertEqual([(1, text)], [(item["ordinal"], item["text"]) for item in found["items"]])
        self.assertEqual((1, False), (found["total_matching"], found["truncated"]))
        self.assertEqual(1, self.data(operation="status")["counts"]["task"]["completed"])
        self.assertTrue(self.store.path.is_file())

    def test_a_write_that_cannot_be_checked_stays_uncertain(self):
        root = self.home.parent / "launcher"
        (root / "bin").mkdir(parents=True)
        (root / "bin" / "todo").write_text(UNCHECKABLE_WRITE)
        (root / "bin" / "todo").chmod(0o700)
        add = {"operation": "add", "text": "Pay rent", "request_id": FIRST}
        failed = Registry(definitions={"todo": TODO}, root=root).begin("todo", add).wait()
        self.store.root.chmod(0o700)
        self.assertEqual(("WRITE_OUTCOME_UNKNOWN", True), (failed["error"], failed.get("uncertain")))
        self.assertTrue(self.data(**add)["replayed"])

    def test_failures_keep_their_meaning_and_certainty(self):
        self.data(operation="add", text="Pay rent", due="2020-01-01", request_id=FIRST)
        for expected, arguments in (
            (("REQUEST_ID_CONFLICT", None), dict(operation="add", text="Other", request_id=FIRST)),
            (("NOT_FOUND", None), dict(operation="delete", references=["#1", "#9"])),
            (("INVALID_INPUT", "TIMEZONE_NEEDED"), dict(operation="list", due_state="overdue")),
            (("INVALID_INPUT", "TEXT_CHARACTERS"), dict(operation="add", text="a\nb", request_id=SECOND)),
        ):
            with self.subTest(expected):
                failed = self.call(**arguments)
                self.assertEqual(expected, (failed["error"], failed.get("detail")))
                self.assertNotIn("uncertain", failed)
        with FileLock(self.store.lock_path, timeout=0, mode=0o600):
            self.assertEqual("BUSY", self.call(operation="list")["error"])
        self.assertEqual("open", self.data(operation="show", reference="#1")["item"]["status"])


if __name__ == "__main__":
    unittest.main()
