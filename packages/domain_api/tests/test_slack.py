"""The slack definition: its commands, the tool names it sends, its rejections and its error codes."""
import unittest
from pathlib import Path

import httpx

from packages.device_state.files import BusyStateError
from packages.domain_api import definition, errors, results
from packages.domain_api.validate import validate
from packages.slack import client

DEFINITION = Path(__file__).resolve().parents[1] / "definitions" / "slack.json"
CHANNEL = "C024BE7LR"
THREAD = "1767225600.123456"
# Input properties of the tools the real server lists (saved `slack tools` output).
SERVER = {
    "slack_search_public_and_private": {"channel_types", "content_types", "cursor", "limit", "sort", "keywords", "filters", "natural_language_query"},
    "slack_search_channels": {"channel_types", "cursor", "limit", "keywords", "natural_language_query"},
    "slack_read_channel": {"channel_id", "limit", "cursor", "latest", "oldest"},
    "slack_read_thread": {"channel_id", "message_ts", "limit", "cursor", "latest", "oldest"},
    "slack_read_canvas": {"canvas_id"},
    "slack_send_message": {"channel_id", "message", "thread_ts", "reply_broadcast"},
    "slack_create_canvas": {"title", "content"},
    "slack_update_canvas": {"canvas_id", "sections"},
}


class SlackDefinitionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.slack = definition.load(DEFINITION, require_bound=True)
        cls.definitions = {"slack": cls.slack}

    def check(self, **arguments):
        return validate("slack", arguments, self.definitions)

    def command(self, **arguments):
        request = self.check(**arguments)
        self.assertFalse(results.is_rejection(request), request)
        return self.slack.command(request.operation, request.arguments)

    def test_tool_names_and_payload_keys_match_the_server_list(self):
        for name, operation in self.slack.operations.items():
            if name == "connection_status":
                continue
            command = self.command(**operation.examples[0])
            tool = command.words[2]
            self.assertEqual(command.words[:2], ("bin/slack", "call"), name)
            self.assertIn("--recover", command.words, name)
            self.assertLessEqual(set(command.payload), SERVER[tool], name)

    def test_search_thread_and_status_rows(self):  # A16, A19
        search = self.command(operation="search", keywords=["budget"], filters=f"in:<#{CHANNEL}>", question="Why?")
        self.assertEqual(search.words[2], "slack_search_public_and_private")
        self.assertEqual(search.payload, {"keywords": ["budget"], "filters": f"in:<#{CHANNEL}>", "natural_language_query": "Why?"})
        thread = self.command(operation="read_thread", channel_id=CHANNEL, message_ts=THREAD)
        self.assertEqual(thread.payload, {"channel_id": CHANNEL, "message_ts": THREAD})
        status = self.command(operation="connection_status")
        self.assertEqual((status.words, status.payload), (("bin/slack", "tools", "--no-login"), None))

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
        self.assertEqual(self.check(operation="login"), results.unsupported_operation())

    def test_known_failures_keep_their_code_and_unclassified_ones_become_unknown(self):
        request = httpx.Request("POST", "https://x")
        known = {
            "SLACK_SIGN_IN_REQUIRED": client.SlackFailure("SLACK_SIGN_IN_REQUIRED", "Slack sign-in is required. Run it."),
            "SLACK_IDENTITY_MISMATCH": client.SlackFailure("SLACK_IDENTITY_MISMATCH", "This Slack sign-in belongs to a different user."),
            "SLACK_OUTCOME_UNKNOWN": client.SlackFailure("SLACK_OUTCOME_UNKNOWN", "Slack did not answer within 5 minutes."),
            "SLACK_BUSY": BusyStateError("Saved state is busy in another process at /x."),
            "SLACK_HTTP_ERROR": httpx.HTTPStatusError("x", request=request, response=httpx.Response(500, request=request)),
            "SLACK_NETWORK_ERROR": httpx.ConnectError("synthetic"),
            "LOGIN_TIMEOUT": client.SlackFailure("LOGIN_TIMEOUT", client.LOGIN_TIMEOUT),
        }
        for expected, error in known.items():
            with self.subTest(expected):
                code = errors.detect_code(self.slack, "", client.coded_error(error) + "\n")
                self.assertEqual(code, expected)
                self.assertEqual(errors.error_summary(code, self.slack)["message"], errors.message_for(expected, self.slack))
        stderr = client.coded_error(ValueError("synthetic")) + "\n"
        summary = errors.error_summary(errors.detect_code(self.slack, "", stderr), self.slack)
        self.assertEqual((summary["error"], summary["message"]), ("unknown_error", errors.UNKNOWN_MESSAGE))


if __name__ == "__main__":
    unittest.main()
