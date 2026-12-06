"""The slack definition: loads, maps every operation to an approved catalog command, and holds the A16 and A19 rows."""
import contextlib
import io
import json
import shutil
import unittest
import uuid
from pathlib import Path
from unittest import mock

import httpx

from packages.domain_api import definition, errors, results
from packages.domain_api.validate import check_examples, validate
from packages.run_cli import catalog as catalog_module
from packages.run_cli import classify
from packages.slack import client
from packages.slack.storage import SlackError
from packages.device_state.files import BusyStateError

DEFINITION = Path(__file__).resolve().parents[1] / "definitions" / "slack.json"
SCRATCH = Path(__file__).resolve().parents[3] / ".dev" / "domain-api-tests"
FLAGS = {"S-7": "--recover", "S-6": "--no-login"}  # catalog flags the Slack utility now accepts


def catalog_with_slack_flags():
    """The real catalog, plus the two new Slack flags when the catalog does not carry them yet."""
    folder = SCRATCH / f"slack-catalog-{uuid.uuid4().hex}"
    shutil.copytree(catalog_module.DEFAULT_DIRECTORY, folder)
    path = folder / "slack.json"
    document = json.loads(path.read_text())
    for command in document["commands"]:
        flag = FLAGS.get(command["id"])
        if flag and flag not in [option["name"] for option in command["options"]]:
            command["options"].append({"name": flag, "kind": "flag"})
    path.write_text(json.dumps(document))
    try:
        return catalog_module.load(folder)
    finally:
        shutil.rmtree(folder, ignore_errors=True)

CHANNEL = "C024BE7LR"
THREAD = "1767225600.123456"
READS = {"search", "find_channel", "read_channel", "read_thread", "read_canvas", "connection_status"}
# Input properties and required names of the tools the real server lists (saved `slack tools` output).
SERVER = {
    "slack_search_public_and_private": ({"channel_types", "content_types", "cursor", "limit", "sort", "keywords", "filters", "natural_language_query"}, set()),
    "slack_search_channels": ({"channel_types", "cursor", "limit", "keywords", "natural_language_query"}, set()),
    "slack_read_channel": ({"channel_id", "limit", "cursor", "latest", "oldest"}, {"channel_id"}),
    "slack_read_thread": ({"channel_id", "message_ts", "limit", "cursor", "latest", "oldest"}, {"channel_id", "message_ts"}),
    "slack_read_canvas": ({"canvas_id"}, {"canvas_id"}),
    "slack_send_message": ({"channel_id", "message", "thread_ts", "reply_broadcast"}, {"channel_id", "message"}),
    "slack_create_canvas": ({"title", "content"}, {"title", "content"}),
    "slack_update_canvas": ({"canvas_id", "sections"}, {"canvas_id"}),
}
WRITES = {"send_message", "create_canvas", "update_canvas"}


class SlackDefinitionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.slack = definition.load(DEFINITION)
        cls.definitions = {"slack": cls.slack}
        cls.catalog = catalog_with_slack_flags()

    def check(self, **arguments):
        return validate("slack", arguments, self.definitions)

    def test_loads_and_examples_validate(self):
        self.assertEqual(check_examples(self.slack), [])
        self.assertEqual(set(self.slack.operations), READS | WRITES)

    def test_tool_and_argument_names_match_the_server_list(self):
        for operation in self.slack.operations.values():
            command = operation.command
            if command["args"][0] != "call":
                continue
            tool = command["args"][1]
            self.assertIn(tool, SERVER, operation.name)
            properties, required = SERVER[tool]
            keys = set(command["payload"])
            self.assertLessEqual(keys, properties, (operation.name, keys - properties))
            self.assertLessEqual(required, keys, (operation.name, required - keys))

    def test_task_calls_recover_and_the_check_never_does(self):
        for operation in self.slack.operations.values():
            args = operation.command["args"]
            self.assertEqual("--recover" in args, args[0] == "call", operation.name)
        self.assertNotIn("--recover", self.slack.operations["connection_status"].command["args"])

    def test_effect_classes(self):
        for name, operation in self.slack.operations.items():
            self.assertEqual(operation.effect, "write" if name in WRITES else "read", name)

    def test_every_example_command_is_an_approved_catalog_command(self):
        for operation in self.slack.operations.values():
            for example in operation.examples:
                request = self.check(**example)
                self.assertFalse(results.is_rejection(request), (operation.name, request))
                command = self.slack.command(operation.name, request.arguments)
                outcome = classify.classify(list(command.words), command.payload, self.catalog)
                self.assertFalse(isinstance(outcome, dict), (operation.name, outcome))
                self.assertEqual(outcome.entry_id, "S-6" if operation.name == "connection_status" else "S-7")

    def test_search_and_thread_rows(self):  # A16
        found = self.check(operation="search", keywords=["budget"], filters=f"in:<#{CHANNEL}>")
        self.assertFalse(results.is_rejection(found))
        words = self.slack.command("search", found.arguments)
        self.assertEqual(words.words, ("bin/slack", "call", "slack_search_public_and_private", "--recover", "--arguments-file", "-"))
        self.assertEqual(words.payload, {"keywords": ["budget"], "filters": f"in:<#{CHANNEL}>"})
        thread = self.check(operation="read_thread", channel_id=CHANNEL, message_ts=THREAD)
        self.assertFalse(results.is_rejection(thread))
        self.assertEqual(self.slack.command("read_thread", thread.arguments).payload,
                         {"channel_id": CHANNEL, "message_ts": THREAD})

    def test_status_is_the_no_login_check(self):  # A19
        request = self.check(operation="connection_status")
        self.assertEqual(self.slack.command("connection_status", request.arguments).words, ("bin/slack", "tools", "--no-login"))
        self.assertIsNone(self.slack.command("connection_status", request.arguments).payload)

    def test_invalid_requests_are_rejected_before_any_step(self):
        for arguments, name in (
            (dict(operation="search"), None),
            (dict(operation="read_thread", channel_id=CHANNEL, message_ts="12345"), "message_ts"),
            (dict(operation="read_thread", channel_id=CHANNEL), "message_ts"),
            (dict(operation="send_message", channel_id=CHANNEL, message="hi", reply_broadcast=True), None),
            (dict(operation="read_canvas", canvas_id="F0123456789", tool="slack_send_message"), "tool"),
            (dict(operation="connection_status", channel_id=CHANNEL), "channel_id"),
        ):
            with self.subTest(arguments=arguments):
                outcome = self.check(**arguments)
                self.assertTrue(results.is_rejection(outcome))
                if name is not None:
                    self.assertEqual(outcome["parameter"], name)

    def printed(self, error):
        """What the Slack command writes to standard error for this failure."""
        return client.coded_error(error) + "\n"

    def test_known_failures_keep_their_code_through_the_dispatcher_rules(self):
        known = {
            "SLACK_SIGN_IN_REQUIRED": SlackError("Slack sign-in is required. Run ./bin/slack login, then resume the task."),
            "SLACK_IDENTITY_MISMATCH": SlackError("This Slack sign-in belongs to a different user or workspace than the saved connection."),
            "SLACK_IDENTITY_UNCONFIRMED": SlackError("Slack could not confirm which user and workspace this sign-in belongs to."),
            "SLACK_OUTCOME_UNKNOWN": SlackError("Slack did not answer within 5 minutes, so the outcome is unknown."),
            "SLACK_LISTING_TIMEOUT": SlackError("Slack did not answer the tool listing within 5 minutes. Nothing was changed."),
            "SLACK_CONSENT_PAUSED": SlackError("Automatic Slack consent is paused because legacy checkout discovery is unavailable."),
            "SLACK_NOT_CONFIGURED": SlackError("Slack setup is incomplete. Guide the user."),
            "SLACK_BUSY": BusyStateError("Saved state is busy in another process at /x. Retry later."),
            "SLACK_INVALID_ARGUMENTS": SlackError("Slack arguments from standard input are not valid JSON."),
            "SLACK_HTTP_ERROR": httpx.HTTPStatusError("x", request=httpx.Request("POST", "https://x"),
                                                      response=httpx.Response(500, request=httpx.Request("POST", "https://x"))),
            "SLACK_NETWORK_ERROR": httpx.ConnectError("synthetic"),
            "LOGIN_TIMEOUT": SlackError(client.LOGIN_TIMEOUT),
        }
        for expected, error in known.items():
            with self.subTest(expected):
                stderr = self.printed(error)
                code = errors.detect_code(self.slack, "", stderr)
                self.assertEqual(code, expected, stderr)
                summary = errors.error_summary(code, self.slack, uncertain=False)
                self.assertEqual(summary["error"], expected)
                self.assertEqual(summary["message"], errors.message_for(expected, self.slack))

    def test_an_unclassified_exception_becomes_unknown_error(self):
        stderr = self.printed(ValueError("synthetic"))
        self.assertIsNone(errors.detect_code(self.slack, "", stderr))
        summary = errors.error_summary(None, self.slack)
        self.assertEqual((summary["error"], summary["message"]), ("unknown_error", errors.UNKNOWN_MESSAGE))

    def test_the_command_prints_the_code_and_keeps_its_readable_text(self):
        with mock.patch.object(client, "read_arguments", side_effect=SlackError("Slack arguments from standard input are not valid JSON. Correct the input before retrying.")), \
             mock.patch.object(client.sys, "argv", ["slack", "call", "slack_read_canvas", "--arguments-file", "-"]), \
             contextlib.redirect_stderr(io.StringIO()) as stderr:
            self.assertEqual(client.main(), 1)
        text = stderr.getvalue()
        self.assertEqual(text, "SLACK_INVALID_ARGUMENTS: Slack arguments from standard input are not valid JSON. Correct the input before retrying.\n")
        self.assertEqual(errors.detect_code(self.slack, "", text), "SLACK_INVALID_ARGUMENTS")

    def test_every_code_the_client_can_print_is_listed_and_every_listed_code_can_be_printed(self):
        printable = {code for _, code in client.ERROR_CODES} | {
            "SLACK_BUSY", "SLACK_CONNECTION_STATE", "SLACK_HTTP_ERROR", "SLACK_NETWORK_ERROR", "SLACK_SIGN_IN_FAILED"}
        self.assertEqual(printable, set(self.slack.errors))
        for code in self.slack.errors:
            line = errors.message_for(code, self.slack)
            self.assertNotEqual(line, errors.UNKNOWN_MESSAGE, code)
            self.assertNotIn("bin/", line, code)

    def test_codes_after_which_a_write_may_already_have_been_sent_are_marked_uncertain(self):
        # Raised once the content call is on its way (answer timeout, HTTP or transport failure, an interrupt);
        # every other code is raised while opening the session, before any request for the operation.
        marked = {"SLACK_OUTCOME_UNKNOWN", "SLACK_HTTP_ERROR", "SLACK_NETWORK_ERROR", "SLACK_CANCELLED"}
        self.assertEqual(set(self.slack.uncertain_errors), marked)
        for code in self.slack.errors:
            summary = errors.error_summary(code, self.slack, uncertain=code in self.slack.uncertain_errors)
            self.assertEqual(summary.get("uncertain", False), code in marked, code)

    def test_unknown_operation_is_unsupported(self):
        self.assertEqual(self.check(operation="login"), results.unsupported_operation())


if __name__ == "__main__":
    unittest.main()
