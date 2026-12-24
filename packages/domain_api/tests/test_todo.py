"""The ``todo`` definition: free text travels as data, the record rules are refused before any step,
and every backend failure has a line."""
import copy
import json
import re
import unittest

from packages.domain_api import definition, errors, results
from packages.domain_api.validate import Request, check_examples, validate
from packages.todo.tests.kit import REPO

FIRST = "5b0c8f6e-3d7a-4c19-9e52-a1f47d08b6c3"
READS = {"list", "show", "values", "status"}
# Every code the todo command can report.
CODES = {"INVALID_INPUT", "NOT_FOUND", "INVALID_TRANSITION", "CONFLICT", "REQUEST_ID_CONFLICT", "BUSY",
         "WRITE_OUTCOME_UNKNOWN", "CANCELLED", "STORE_FULL", "STORE_MALFORMED", "SCHEMA_TOO_NEW", "STORAGE_ERROR",
         "INTERNAL_ERROR"}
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


if __name__ == "__main__":
    unittest.main()
