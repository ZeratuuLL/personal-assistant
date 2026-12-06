"""The gmail and calendar definitions (node 6d): rows A11 to A15, A19 and A20.

Each request a row needs validates and maps to a command the existing ``run_cli`` classifier
accepts; invalid requests are rejected before any step. Nothing here starts a process.
"""
import json
import re
import unittest
from pathlib import Path

from packages.domain_api import definition, results
from packages.domain_api.validate import Request, check_examples, validate
from packages.run_cli import catalog as run_catalog
from packages.run_cli.classify import Invocation, classify

PACKAGE_DIR = Path(__file__).resolve().parent.parent
REPO = PACKAGE_DIR.parents[1]
GOOGLE = REPO / "packages" / "google_workspace"
TIMEOUT_SENTENCE = ("Human login is still needed. This attempt timed out after 10 minutes. "
                    "Make sure the person is available to sign in before calling this tool again.")
UNREGISTERED = "not.registered.person@example.org"
WRITES = {"create", "update", "cancel", "respond"}
# Codes the Google package can raise that no gmail or calendar operation reaches: profile
# setup, retired gws compatibility, local schema inspection and the action dispatcher.
UNREACHABLE = {"ACCOUNT_REQUIRED", "PROFILE_ACCOUNT_MISMATCH", "GWS_REPLACED", "SCHEMA_LIMIT", "INVALID_ACTION"}
CALENDAR_ONLY = {"CONFLICT", "WRITE_OUTCOME_UNKNOWN", "UNSUPPORTED_EVENT", "ORGANIZER_REQUIRED",
                 "ORGANIZER_ACTION_REQUIRED", "NOT_PARTICIPANT", "AMBIGUOUS_PARTICIPANT",
                 "INCOMPLETE_ATTENDEES", "PRIMARY_CALENDAR_REQUIRED", "RECURRENCE_SCOPE"}
ETAG = '"3181161784712000"'


def invalid(name):
    return results.invalid_parameter(name)


class GoogleDefinitionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.definitions = {tool: definition.load(PACKAGE_DIR / "definitions" / f"{tool}.json")
                           for tool in ("gmail", "calendar")}
        cls.catalog = run_catalog.load()

    def request(self, tool, **arguments):
        outcome = validate(tool, arguments, self.definitions)
        self.assertIsInstance(outcome, Request, outcome)
        return outcome

    def words(self, tool, **arguments):
        """The built words of a valid request, after the classifier accepts them."""
        outcome = self.request(tool, **arguments)
        command = outcome.definition.command(outcome.operation, outcome.arguments)
        invocation = classify(list(command.words), command.payload, self.catalog)
        self.assertIsInstance(invocation, Invocation, (command.words, invocation))
        return outcome, command.words, invocation

    # -- the files ------------------------------------------------------------------------

    def test_files_load_and_examples_validate(self):
        for tool, loaded in self.definitions.items():
            with self.subTest(tool=tool):
                self.assertEqual(loaded.tool, tool)
                self.assertEqual(check_examples(loaded), [])
                for operation in loaded.operations.values():
                    self.assertTrue(operation.examples, operation.name)

    def test_every_operation_with_every_field_is_an_approved_command(self):
        values = {"profile": "personal", "keyword": "invoice", "from": "a@example.com", "to": "b@example.com",
                  "labels": ["INBOX", "UNREAD"], "after": "2027-03-01T00:00:00Z", "before": "2027-03-08T00:00:00Z",
                  "timezone": "UTC", "limit": 5, "page_token": "next", "message_id": "m1", "thread_id": "t1",
                  "calendar": "primary", "calendars": ["primary", "team@example.com"], "query": "standup",
                  "event_id": "e1", "etag": ETAG, "title": "Focus", "start": "2027-03-08T18:00:00Z",
                  "end": "2027-03-08T18:30:00Z", "description": "Notes", "location": "Room 1",
                  "attendees": ["c@example.com"], "add_attendees": ["d@example.com"],
                  "remove_attendees": ["e@example.com"], "google_meet": True, "send_updates": "none",
                  "scope": "event", "response": "declined", "comment": "Later?", "preview": True}
        conflicting = {"update": {"clear_description", "clear_location"}, "respond": {"clear_comment"},
                       "respond_preview": {"clear_comment"}}
        for tool, loaded in self.definitions.items():
            for name, operation in loaded.operations.items():
                with self.subTest(tool=tool, operation=name):
                    arguments = {field: values[field] for field in operation.fields
                                 if field in values and field not in conflicting.get(name, ())}
                    outcome, words, invocation = self.words(tool, operation=name, **arguments)
                    self.assertEqual(words[0], "bin/google")
                    self.assertIn("--json", words)
                    catalog_class = invocation.command.command_class
                    if operation.effect == "write":
                        self.assertIn(name, WRITES)
                        self.assertEqual(catalog_class, "W")
                    elif catalog_class == "W":
                        # A read-classed preview of a write command always previews.
                        self.assertEqual(name, "respond_preview")
                        self.assertIn("--dry-run", words)
                    with self.subTest(minimal=True):
                        minimal = [*operation.required, *(["title"] if name == "update" else [])]
                        self.words(tool, operation=name, **{field: values[field] for field in minimal})

    def test_writes_are_write_classed_and_nothing_else_is(self):
        self.assertEqual({name for name, operation in self.definitions["gmail"].operations.items()
                          if operation.effect == "write"}, set())
        self.assertEqual({name for name, operation in self.definitions["calendar"].operations.items()
                          if operation.effect == "write"}, WRITES)

    def test_error_tables_cover_the_codes_the_package_reports(self):
        raised = set()
        for path in GOOGLE.glob("*.py"):
            if not path.name.startswith("test_"):
                raised |= set(re.findall(r"GoogleError\(\s*['\"]([A-Z][A-Z_]+)['\"]", path.read_text()))
        raised |= {"KEYCHAIN_TIMEOUT", "KEYCHAIN_CANCELLED"}  # raised through _keychain_process._error
        self.assertFalse((raised - UNREACHABLE) - set(self.definitions["calendar"].errors))
        self.assertFalse((raised - UNREACHABLE - CALENDAR_ONLY) - set(self.definitions["gmail"].errors))
        for loaded in self.definitions.values():
            self.assertEqual(loaded.errors["LOGIN_TIMEOUT"], TIMEOUT_SENTENCE)

    def test_codes_that_can_follow_a_sent_write_are_uncertain(self):
        # The utility turns a lost connection, an expired budget or an unreadable answer
        # after a write was sent into WRITE_OUTCOME_UNKNOWN (transport.py _SdkHttp.request,
        # _execute). PROVIDER_ERROR is the one other code a sent write can end with (an
        # unexpected redirect or an unmapped HTTP status), and it is not reconciled.
        self.assertEqual(self.definitions["calendar"].uncertain_errors, {"WRITE_OUTCOME_UNKNOWN", "PROVIDER_ERROR"})
        self.assertEqual(self.definitions["gmail"].uncertain_errors, frozenset())

    def test_readiness_marker_is_the_consent_prompt(self):
        oauth = (GOOGLE / "oauth.py").read_text()
        for loaded in self.definitions.values():
            (readiness,) = loaded.readiness
            self.assertEqual(readiness["streams"], ["stderr"])
            self.assertIn(f'print(f"{readiness["marker"]}', oauth)

    # -- the rows -------------------------------------------------------------------------

    def test_a11_latest_inbox_message_and_its_thread(self):
        _, words, _ = self.words("gmail", operation="search", profile="personal", labels=["INBOX"], limit=1)
        self.assertEqual(words, ("bin/google", "gmail", "search", "--source", "google", "--profile", "personal",
                                 "--label", "INBOX", "--limit", "1", "--json"))
        _, words, _ = self.words("gmail", operation="message", profile="personal", message_id="m1")
        self.assertEqual(words[1:3] + words[-3:], ("gmail", "read", "--message", "m1", "--json"))
        _, words, _ = self.words("gmail", operation="thread", profile="personal", thread_id="t1")
        self.assertEqual(words[1:3] + words[-3:], ("gmail", "thread", "--thread", "t1", "--json"))

    def test_a12_week_listing_and_free_busy(self):
        _, words, _ = self.words("calendar", operation="list", profile="personal",
                                 after="2027-03-01T00:00:00Z", before="2027-03-08T00:00:00Z")
        self.assertIn(("--calendar", "primary"), list(zip(words, words[1:])))
        _, words, invocation = self.words("calendar", operation="freebusy", profile="personal",
                                          after="2027-03-08T18:00:00Z", before="2027-03-08T18:30:00Z")
        self.assertEqual(invocation.command.id, "C-5")
        self.assertIn(("--calendar", "primary"), list(zip(words, words[1:])))

    def test_a13_empty_event_create_read_move_cancel(self):
        outcome, words, invocation = self.words("calendar", operation="create", profile="personal", title="Test 1a2b",
                                                start="2027-03-08T18:00:00Z", end="2027-03-08T18:30:00Z")
        self.assertEqual((outcome.effect, invocation.command.id), ("write", "C-10"))
        self.assertEqual(words, ("bin/google", "calendar", "create", "--source", "google", "--profile", "personal",
                                 "--calendar", "primary", "--title", "Test 1a2b", "--start", "2027-03-08T18:00:00Z",
                                 "--end", "2027-03-08T18:30:00Z", "--send-updates", "none", "--json"))
        for absent in ("--description", "--attendee", "--google-meet", "--dry-run"):
            self.assertNotIn(absent, words)
        self.words("calendar", operation="get", profile="personal", event_id="e1")
        outcome, words, invocation = self.words("calendar", operation="update", profile="personal", event_id="e1",
                                                etag=ETAG, start="2027-03-08T19:00:00Z", end="2027-03-08T19:30:00Z")
        self.assertEqual((outcome.effect, invocation.command.id), ("write", "C-9"))
        self.assertIn(("--send-updates", "none"), list(zip(words, words[1:])))
        self.assertIn(("--scope", "event"), list(zip(words, words[1:])))
        outcome, words, invocation = self.words("calendar", operation="cancel", profile="personal", event_id="e1", etag=ETAG)
        self.assertEqual((outcome.effect, invocation.command.id), ("write", "C-7"))
        self.assertIn(("--send-updates", "none"), list(zip(words, words[1:])))

    def test_a14_received_invitation_unsent_proposal_and_decline_preview(self):
        description = self.definitions["calendar"].operations["list"].description
        self.assertIn("organizer.self", description)
        self.assertIn("self true", description)
        outcome, words, invocation = self.words("calendar", operation="propose_time", profile="personal", event_id="e1",
                                                start="2027-03-08T20:00:00Z", end="2027-03-08T21:00:00Z", timezone="UTC")
        self.assertEqual((outcome.effect, invocation.command.id, invocation.command.command_class), ("read", "C-8", "R"))
        outcome, words, invocation = self.words("calendar", operation="respond_preview", profile="personal",
                                                event_id="e1", etag=ETAG, response="declined")
        self.assertEqual((outcome.effect, invocation.command.id), ("read", "C-6"))
        self.assertIn("--dry-run", words)
        self.assertIn(("--send-updates", "none"), list(zip(words, words[1:])))
        # The write form never previews, and is write-classed.
        outcome, words, _ = self.words("calendar", operation="respond", profile="personal", event_id="e1",
                                       etag=ETAG, response="declined")
        self.assertEqual(outcome.effect, "write")
        self.assertNotIn("--dry-run", words)

    def test_reviewed_create_preview_is_submitted_under_its_event_id(self):
        common = {"profile": "personal", "title": "Planning", "start": "2027-03-08T18:00:00Z",
                  "end": "2027-03-08T18:30:00Z", "attendees": ["guest@example.com"], "send_updates": "all"}
        outcome, words, invocation = self.words("calendar", operation="create", preview=True, **common)
        self.assertIn("--dry-run", words)
        self.assertNotIn("--event-id", words)
        outcome, words, invocation = self.words("calendar", operation="create", event_id="a1b2c3d4e5", **common)
        self.assertEqual((outcome.effect, invocation.command.id), ("write", "C-10"))
        self.assertEqual(words, ("bin/google", "calendar", "create", "--source", "google", "--profile", "personal",
                                 "--calendar", "primary", "--title", "Planning", "--start", "2027-03-08T18:00:00Z",
                                 "--end", "2027-03-08T18:30:00Z", "--attendee", "guest@example.com",
                                 "--event-id", "a1b2c3d4e5", "--send-updates", "all", "--json"))
        self.assertEqual(invocation.words, words[1:])

    def test_a15_free_busy_then_meet_event_then_cancel(self):
        self.words("calendar", operation="freebusy", profile="personal",
                   after="2027-03-09T16:00:00Z", before="2027-03-09T20:00:00Z")
        _, words, _ = self.words("calendar", operation="create", profile="personal", title="Test 3c4d",
                                 start="2027-03-09T16:00:00Z", end="2027-03-09T16:30:00Z", google_meet=True)
        self.assertIn("--google-meet", words)
        self.assertNotIn("--attendee", words)
        self.assertIn(("--send-updates", "none"), list(zip(words, words[1:])))

    def test_a19_connection_status_is_the_read_only_check(self):
        for tool in ("gmail", "calendar"):
            outcome, words, invocation = self.words(tool, operation="connection_status", profile="personal")
            self.assertEqual((outcome.effect, invocation.command.id), ("read", "G-4"))
            self.assertEqual(words[1:3], ("auth", "check"))
        _, words, invocation = self.words("gmail", operation="list_profiles")
        self.assertEqual(invocation.command.id, "G-1")

    def test_a20_unregistered_address_reaches_the_backend_unchanged(self):
        outcome, words, invocation = self.words("gmail", operation="labels", profile=UNREGISTERED)
        self.assertEqual(invocation.command.id, "GM-4")
        self.assertIn(("--profile", UNREGISTERED), list(zip(words, words[1:])))

    # -- rejections before any step -------------------------------------------------------

    def test_invalid_requests_are_rejected(self):
        cases = [
            ("calendar", {"operation": "update", "profile": "p", "event_id": "e1", "etag": ETAG,
                          "description": "x", "clear_description": True}, invalid("clear_description")),
            ("calendar", {"operation": "update", "profile": "p", "event_id": "e1", "etag": ETAG}, invalid("title")),
            ("calendar", {"operation": "update", "profile": "p", "event_id": "e1", "etag": ETAG,
                          "start": "2027-03-08T19:00:00Z"}, invalid("end")),
            ("calendar", {"operation": "propose_time", "profile": "p", "event_id": "e1", "start": "2027-03-08T20:00:00Z",
                          "end": "2027-03-08T21:00:00Z", "timezone": "UTC", "scope": "series"}, invalid("scope")),
            ("calendar", {"operation": "respond_preview", "profile": "p", "event_id": "e1", "etag": ETAG,
                          "response": "declined", "preview": False}, invalid("preview")),
            ("calendar", {"operation": "create", "profile": "p", "title": "x", "start": "2027-03-08T18:00:00Z",
                          "end": "2027-03-08T18:30:00Z", "send_updates": "everyone"}, invalid("send_updates")),
            ("gmail", {"operation": "labels", "profile": "has space"}, invalid("profile")),
            ("gmail", {"operation": "labels"}, invalid("profile")),
            ("gmail", {"operation": "send", "profile": "p"}, results.unsupported_operation()),
        ]
        for tool, arguments, expected in cases:
            with self.subTest(tool=tool, operation=arguments["operation"]):
                self.assertEqual(validate(tool, arguments, self.definitions), expected)

    def test_definitions_name_no_profile_alias_of_their_own(self):
        text = json.dumps([json.loads((PACKAGE_DIR / "definitions" / f"{tool}.json").read_text())
                           for tool in ("gmail", "calendar")])
        self.assertNotIn("--client-json", text)
        self.assertNotIn('"setup"', text)
        self.assertNotIn('"login"', text)


if __name__ == "__main__":
    unittest.main()
