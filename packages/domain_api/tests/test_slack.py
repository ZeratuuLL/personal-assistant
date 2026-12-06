"""The slack definition: loads, maps every operation to an approved catalog command, and holds the A16 and A19 rows."""
import json
import shutil
import unittest
import uuid
from pathlib import Path

from packages.domain_api import definition, results
from packages.domain_api.validate import check_examples, validate
from packages.run_cli import catalog as catalog_module
from packages.run_cli import classify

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

    def test_unknown_operation_is_unsupported(self):
        self.assertEqual(self.check(operation="login"), results.unsupported_operation())


if __name__ == "__main__":
    unittest.main()
