"""The ``notion`` definition: the A18 and A19 requests, the read/write split, open property
keys as data, and the error table's uncertain and catch-all entries."""
import unittest

from packages.domain_api import definition, results
from packages.domain_api.validate import Request, validate
from packages.notion import client as notion_client

PAGE = "https://app.notion.com/p/42af1c79af2f814fbe40e38bf457072a"
DS = "collection://f336d0bc-b841-465b-8045-024475c079dd"
TITLE = "parity dev-20261202T1006Z"


class NotionDefinitionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.definition = definition.load(definition.DEFAULT_DIRECTORY / "notion.json", require_bound=True)

    def build(self, arguments):
        request = validate("notion", arguments, {"notion": self.definition})
        self.assertIsInstance(request, Request, request)
        return request, self.definition.command(request.operation, request.arguments)

    def test_a18_private_page_is_a_synchronous_draft_with_only_a_title(self):
        request, command = self.build({"operation": "create_private_page", "profile": "home", "title": TITLE})
        self.assertEqual("write", request.effect)
        self.assertEqual(("bin/notion", "call", "notion-create-pages", "--intent", "write"), command.words[:5])
        self.assertEqual({"pages": [{"properties": {"title": TITLE}}], "creation_mode": "draft", "allow_async": False},
                         command.payload)

    def test_a19_status_never_opens_sign_in(self):
        _, command = self.build({"operation": "status", "profile": "home", "workspace": "default"})
        self.assertEqual(("bin/notion", "auth", "check", "--no-login"), command.words[:4])
        self.assertIsNone(command.payload)

    def test_a_profile_name_may_join_its_segments_with_single_dots_and_a_workspace_alias_may_not(self):
        status = {"operation": "status", "profile": "lifeng.wei", "workspace": "default"}
        _, command = self.build(status)
        self.assertEqual(("--profile", "lifeng.wei", "--workspace", "default"), command.words[6:10])
        for profile in (".", "..", ".wei", "lifeng.", "lifeng..wei", "lifeng.wei\n", "home\n", "lifeng/wei", "a" * 16 + "." + "b" * 16):
            with self.subTest(profile=profile):
                self.assertEqual(results.invalid_parameter("profile"),
                                 validate("notion", {**status, "profile": profile}, {"notion": self.definition}))
        self.assertEqual(results.invalid_parameter("workspace"),
                         validate("notion", {**status, "workspace": "work.space"}, {"notion": self.definition}))

    def test_every_call_uses_an_approved_tool_with_its_effect_as_intent(self):
        for operation in self.definition.operations.values():
            words = operation.command["args"]
            if words[0] == "call":
                with self.subTest(operation=operation.name):
                    self.assertEqual(operation.effect, notion_client.policy(words[1], operation.effect, {}))

    def test_open_property_keys_never_select_a_tool_operation_or_target(self):
        plain = {"operation": "create_database_page", "profile": "home", "data_source_id": DS, "properties": {"Name": "a"}}
        keys = {"operation": "x", "tool": "notion-delete-pages", "page_id": "other", "--intent": "write"}
        _, base = self.build(plain)
        request, command = self.build({**plain, "properties": keys})
        self.assertEqual(("create_database_page", base.words), (request.operation, command.words))
        self.assertEqual(keys, command.payload["pages"][0]["properties"])
        self.assertEqual({"data_source_id": DS}, command.payload["parent"])

    def test_control_fields_and_invalid_combinations_are_rejected(self):
        cases = [
            ({"operation": "delete_page", "profile": "home", "page_id": PAGE}, results.unsupported_operation()),
            ({"operation": "fetch", "profile": "home", "id": PAGE, "tool": "notion-delete-pages"}, results.invalid_parameter("tool")),
            ({"operation": "create_private_page", "profile": "home", "title": TITLE, "parent_page_id": PAGE},
             results.invalid_parameter("parent_page_id")),
            ({"operation": "create_view", "profile": "home", "data_source_id": DS, "view_name": "v", "view_type": "table",
              "database_id": "d", "parent_page_id": PAGE}, results.invalid_parameter("parent_page_id")),
            ({"operation": "create_view", "profile": "home", "data_source_id": DS, "view_name": "v", "view_type": "dashboard",
              "dashboard_view_id": "d"}, results.invalid_parameter("dashboard_view_id")),
        ]
        for arguments, expected in cases:
            with self.subTest(operation=arguments["operation"]):
                self.assertEqual(expected, validate("notion", arguments, {"notion": self.definition}))

    def test_uncertain_and_catch_all_errors(self):
        self.assertEqual(frozenset({"WRITE_OUTCOME_UNKNOWN"}), self.definition.uncertain_errors)
        self.assertEqual("The tool encountered an unknown type of error.", self.definition.errors["NOTION_INTERNAL_ERROR"])


if __name__ == "__main__":
    unittest.main()
