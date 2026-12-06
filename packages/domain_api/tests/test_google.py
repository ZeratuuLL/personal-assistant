"""The gmail and calendar definitions: write classes, A14 previews, event IDs, A20 and uncertainty."""
import unittest
from pathlib import Path

from packages.domain_api import definition, results
from packages.domain_api.validate import validate

DEFINITIONS = Path(__file__).resolve().parent.parent / "definitions"
ETAG = '"3181161784712000"'


class GoogleDefinitionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.definitions = {tool: definition.load(DEFINITIONS / f"{tool}.json", require_bound=True)
                           for tool in ("gmail", "calendar")}

    def words(self, tool, **arguments):
        request = validate(tool, arguments, self.definitions)
        self.assertFalse(results.is_rejection(request), request)
        return request, request.definition.command(request.operation, request.arguments).words

    def test_only_calendar_changes_are_writes_and_previews_always_preview(self):
        writes = {tool: {name for name, op in loaded.operations.items() if op.effect == "write"}
                  for tool, loaded in self.definitions.items()}
        self.assertEqual(writes, {"gmail": set(), "calendar": {"create", "update", "cancel", "respond"}})
        request, words = self.words("calendar", operation="respond_preview", profile="p", event_id="e1",
                                    etag=ETAG, response="declined")
        self.assertEqual((request.effect, words[1:3]), ("read", ("calendar", "respond")))
        self.assertIn("--dry-run", words)
        self.assertIn(("--send-updates", "none"), list(zip(words, words[1:])))

    def test_reviewed_create_preview_is_submitted_under_its_event_id(self):
        common = {"profile": "p", "title": "Planning", "start": "2027-03-08T18:00:00Z", "end": "2027-03-08T18:30:00Z"}
        _, preview = self.words("calendar", operation="create", preview=True, **common)
        self.assertIn("--dry-run", preview)
        _, words = self.words("calendar", operation="create", event_id="a1b2c3d4e5", **common)
        self.assertEqual(words, ("bin/google", "calendar", "create", "--source", "google", "--profile", "p",
                                 "--calendar", "primary", "--title", "Planning", "--start", "2027-03-08T18:00:00Z",
                                 "--end", "2027-03-08T18:30:00Z", "--event-id", "a1b2c3d4e5",
                                 "--send-updates", "none", "--json"))

    def test_a20_unregistered_address_reaches_the_backend_unchanged(self):
        _, words = self.words("gmail", operation="labels", profile="not.registered@example.org")
        self.assertIn(("--profile", "not.registered@example.org"), list(zip(words, words[1:])))

    def test_proposal_scope_rule_and_uncertain_codes(self):
        request = {"operation": "propose_time", "profile": "p", "event_id": "e1", "start": "2027-03-08T20:00:00Z",
                   "end": "2027-03-08T21:00:00Z", "timezone": "UTC", "scope": "series"}
        self.assertEqual(validate("calendar", request, self.definitions), results.invalid_parameter("scope"))
        self.assertEqual(self.definitions["calendar"].uncertain_errors, {"WRITE_OUTCOME_UNKNOWN", "PROVIDER_ERROR"})
        self.assertEqual(self.definitions["gmail"].uncertain_errors, frozenset())


if __name__ == "__main__":
    unittest.main()
