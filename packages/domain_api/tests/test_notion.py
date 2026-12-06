"""The ``notion`` definition and the staged data-key check (node 6f).

The definition loads, maps every operation to an approved catalog command with fixed words,
accepts the requests rows A18 and A19 need, and rejects unknown control fields and invalid
combinations before any step. The staged module (``packages/notion/staged.py``) checks
caller-chosen property names against the target's current schema before a write, and
awaits provider background work; it is exercised here with stand-in sessions.
"""
import asyncio
import json
import subprocess
import unittest
from types import SimpleNamespace
from unittest import mock

from mcp.types import CallToolResult, TextContent

from packages.domain_api import definition, results
from packages.domain_api.validate import Request, check_examples, validate
from packages.notion import client as notion_client
from packages.notion import staged
from packages.notion.common import NotionError
from packages.run_cli import catalog as run_cli_catalog
from packages.run_cli import classify

PATH = definition.DEFAULT_DIRECTORY / "notion.json"
PAGE = "https://app.notion.com/p/42af1c79af2f814fbe40e38bf457072a"
DS = "collection://f336d0bc-b841-465b-8045-024475c079dd"
TITLE = "parity dev-20261202T1006Z"
ROWS = {
    # A18: create an empty private page with only a title, find it, read it and its comments.
    "A18 create": {"operation": "create_private_page", "profile": "home", "workspace": "default", "title": TITLE},
    "A18 find by search": {"operation": "search", "profile": "home", "workspace": "default", "query": TITLE},
    "A18 find in private": {"operation": "list_private_pages", "profile": "home", "workspace": "default"},
    "A18 read": {"operation": "fetch", "profile": "home", "workspace": "default", "id": PAGE, "include_discussions": True},
    "A18 comments": {"operation": "get_comments", "profile": "home", "workspace": "default", "page_id": PAGE, "include_resolved": True},
    # A19: connection status without any sign-in, and which connections are saved.
    "A19 profiles": {"operation": "list_profiles"},
    "A19 workspaces": {"operation": "list_workspaces", "profile": "home"},
    "A19 status": {"operation": "status", "profile": "home", "workspace": "default"},
}


class NotionCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.definition = definition.load(PATH)
        cls.definitions = {"notion": cls.definition}
        cls.catalog = run_cli_catalog.load()

    def check(self, arguments):
        return validate("notion", arguments, self.definitions)

    def built(self, arguments):
        request = self.check(arguments)
        self.assertIsInstance(request, Request, request)
        command = request.definition.command(request.operation, request.arguments)
        return request, command, classify.classify(list(command.words), command.payload, self.catalog)


class DefinitionTest(NotionCase):
    def test_loads_and_examples_validate(self):
        self.assertEqual("notion", self.definition.tool)
        self.assertEqual([], check_examples(self.definition))
        self.assertIn("notion", definition.load_all())

    def test_every_operation_maps_to_an_approved_command_with_matching_effect(self):
        for operation in self.definition.operations.values():
            self.assertTrue(operation.examples, operation.name)
            for example in operation.examples:
                with self.subTest(operation=operation.name):
                    request, command, invocation = self.built(example)
                    self.assertIsInstance(invocation, classify.Invocation, invocation)
                    self.assertEqual("--json", command.words[-1])
                    if invocation.entry_id != "N-7":
                        self.assertIn(invocation.entry_id, {"N-1", "N-3", "N-5"})
                        self.assertEqual("read", operation.effect)
                        continue
                    # A content call: the fixed tool is approved, and its intent is the operation's effect.
                    tool = command.words[2]
                    intent = command.words[command.words.index("--intent") + 1]
                    self.assertEqual(operation.effect, intent)
                    self.assertEqual(intent, notion_client.policy(tool, intent, command.payload))
                    self.assertEqual(["-"], [command.words[command.words.index("--arguments-file") + 1]])

    def test_comments_description_says_what_an_empty_result_means(self):
        # A18: for a page with no discussions Notion returns only suggested_edits_status
        # (seen through both bin/notion and the dispatcher); the model must read that as no comments.
        description = self.definition.operations["get_comments"].description
        self.assertIn("A successful page-wide read (no discussion_id or cursor) with no discussion entries "
                      "means no comments in that scope (include_resolved adds resolved ones).", description)
        self.assertIn("suggested_edits_status is about suggested edits only.", description)

    def test_only_write_outcome_unknown_is_uncertain(self):
        # The utility turns every failure after a write was sent into WRITE_OUTCOME_UNKNOWN
        # (packages/notion/client.py execute), so no other code can follow a sent write.
        self.assertEqual(frozenset({"WRITE_OUTCOME_UNKNOWN"}), self.definition.uncertain_errors)

    def test_the_unclassified_catch_all_is_its_own_code(self):
        self.assertEqual("The tool encountered an unknown type of error.", self.definition.errors["NOTION_INTERNAL_ERROR"])
        self.assertNotIn("unknown", self.definition.errors["CONNECTION_ERROR"])

    def test_every_approved_tool_is_reachable_and_no_other(self):
        tools = {self.definition.operations[name].command["args"][1]
                 for name in self.definition.operations if self.definition.operations[name].command["args"][0] == "call"}
        approved = {"notion-" + name for name in notion_client.READ | notion_client.WRITE}
        self.assertLessEqual(tools, approved)
        # Covered: the page lists, ai search, comments and every approved write.
        for name in ["list-private-pages", "list-shared-pages", "list-recent-pages", "list-favorite-pages", "ai-search",
                     "get-comments", *notion_client.WRITE]:
            self.assertIn("notion-" + name, tools)


class RowTest(NotionCase):
    def test_row_requests_validate_and_map(self):
        expected = {"A19 profiles": "N-1", "A19 workspaces": "N-3", "A19 status": "N-5"}
        for row, arguments in ROWS.items():
            with self.subTest(row=row):
                _, _, invocation = self.built(arguments)
                self.assertIsInstance(invocation, classify.Invocation, invocation)
                self.assertEqual(expected.get(row, "N-7"), invocation.entry_id)

    def test_a18_private_page_has_no_parent_no_content_and_is_synchronous(self):
        request, command, _ = self.built(ROWS["A18 create"])
        self.assertEqual("write", request.effect)
        self.assertEqual(["call", "notion-create-pages", "--intent", "write"], list(command.words[1:5]))
        self.assertEqual({"pages": [{"properties": {"title": TITLE}}], "creation_mode": "draft", "allow_async": False},
                         command.payload)

    def test_a19_status_never_opens_sign_in(self):
        _, command, _ = self.built(ROWS["A19 status"])
        self.assertEqual(("bin/notion", "auth", "check", "--no-login"), command.words[:4])
        self.assertIsNone(command.payload)

    def test_every_write_asks_for_a_synchronous_result_where_notion_offers_it(self):
        for name, operation in self.definition.operations.items():
            if operation.command["args"][1:2] in (["notion-create-pages"], ["notion-update-page"]):
                self.assertIs(False, operation.command["payload"]["allow_async"], name)


class BoundaryTest(NotionCase):
    def test_unknown_control_fields_and_operations_are_rejected_before_any_step(self):
        cases = [
            ({"operation": "delete_page", "profile": "home", "page_id": PAGE}, results.unsupported_operation()),
            ({"operation": "fetch", "profile": "home", "id": PAGE, "tool": "notion-delete-pages"}, results.invalid_parameter("tool")),
            ({"operation": "fetch", "profile": "home", "id": PAGE, "intent": "write"}, results.invalid_parameter("intent")),
            ({"operation": "create_private_page", "profile": "home", "title": TITLE, "parent_page_id": PAGE},
             results.invalid_parameter("parent_page_id")),
            ({"operation": "create_private_page", "profile": "home", "title": TITLE, "properties": {"Status": "x"}},
             results.invalid_parameter("properties")),
            ({"operation": "status", "workspace": "default"}, results.invalid_parameter("profile")),
            ({"operation": "fetch", "profile": "Home!", "id": PAGE}, results.invalid_parameter("profile")),
            ({"operation": "create_view", "profile": "home", "data_source_id": DS, "view_name": "v", "view_type": "table",
              "database_id": "d", "parent_page_id": PAGE}, results.invalid_parameter("parent_page_id")),
            ({"operation": "create_comment", "profile": "home", "page_id": PAGE, "markdown": "x",
              "discussion_id": "discussion://a/b/c", "reply_to_comment_id": "c"}, results.invalid_parameter("reply_to_comment_id")),
            ({"operation": "get_comments", "profile": "home", "page_id": PAGE, "cursor": "c"}, results.invalid_parameter("discussion_id")),
            ({"operation": "create_database", "profile": "home", "schema": 'CREATE TABLE ("Name" TITLE)', "database_type": "tasks"},
             results.invalid_parameter("database_type")),
        ]
        with mock.patch.object(subprocess, "Popen", side_effect=AssertionError("no process may start")):
            for arguments, expected in cases:
                with self.subTest(arguments=sorted(arguments)):
                    self.assertEqual(expected, self.check(arguments))

    def test_open_property_keys_never_select_a_tool_operation_or_target(self):
        keys = {"operation": "x", "tool": "notion-delete-pages", "page_id": "other", "parent": "other",
                "--intent": "write", "data_source_id": "other", "command": "delete"}
        plain = {"operation": "create_database_page", "profile": "home", "data_source_id": DS, "properties": {"Name": "a"}}
        _, base, _ = self.built(plain)
        request, command, invocation = self.built({**plain, "properties": keys})
        self.assertEqual("create_database_page", request.operation)
        self.assertEqual(base.words, command.words)
        self.assertEqual("N-7", invocation.entry_id)
        self.assertEqual(keys, command.payload["pages"][0]["properties"])
        self.assertEqual({"data_source_id": DS}, command.payload["parent"])
        # The staged check, not the keys, decides; these names are not in any schema.
        self.assertEqual(("data_source", DS), staged.data_keys("notion-create-pages", command.payload)[0])

    def test_open_keys_are_never_echoed_by_validation(self):
        outcome = self.check({"operation": "update_page_properties", "profile": "home", "page_id": PAGE,
                              "properties": {"": "secret-value"}})
        self.assertEqual(results.invalid_parameter("properties"), outcome)
        self.assertNotIn("secret-value", json.dumps(outcome))


def text(value):
    return CallToolResult(content=[TextContent(type="text", text=value if isinstance(value, str) else json.dumps(value))])


DS_STATE = ('<data-source url="%s"><data-source-state>{"name":"Trips","schema":{"Name":{"type":"title"},'
            '"Status":{"type":"status"},"Due":{"type":"date"},"URL":{"type":"url"}}}</data-source-state></data-source>' % DS)
DS_SQLITE = ('<data-source url="%s"><sqlite-table>CREATE TABLE "%s" (url TEXT UNIQUE, "Name" TEXT, '
             '"date:Due:start" TEXT, "date:Due:end" TEXT, "date:Due:is_datetime" INTEGER)</sqlite-table></data-source>' % (DS, DS))
DB_PAGE = {"metadata": {"type": "page"}, "text": '<page url="%s"><ancestor-path><parent-data-source url="%s" name="Trips"/>'
           '</ancestor-path><properties>{"Name":"a"}</properties></page>' % (PAGE, DS)}
PLAIN_PAGE = {"metadata": {"type": "page"}, "text": '<page url="%s"><ancestor-path></ancestor-path>'
              '<properties>{"title":"x"}</properties><blank-page>This page is blank</blank-page></page>' % PAGE}
TOOLS = {"notion-fetch": None, "notion-get-async-task": None, "notion-create-pages": None, "notion-update-page": None}


class StandIn:
    """A verified session stand-in: answers fetches from ``documents`` and records every call."""
    def __init__(self, documents=None, tasks=()):
        self.documents, self.tasks, self.calls = documents or {}, list(tasks), []

    async def call_tool(self, name, arguments):
        self.calls.append((name, arguments))
        if name == "notion-fetch":
            document = self.documents.get(arguments["id"])
            return CallToolResult(content=[], isError=True) if document is None else text(document)
        if name == "notion-get-async-task":
            return self.tasks.pop(0)
        return text({"pages": [{"url": PAGE}]})


async def staged_write(session, tool, arguments):
    """The order the staged steps run in: check, then the one write, then await it."""
    await staged.check_data_keys(session, TOOLS, tool, arguments)
    return await staged.settle(session, TOOLS, await session.call_tool(tool, arguments), sleep=session_sleep(session))


def session_sleep(session):
    async def sleep(seconds):
        session.calls.append(("sleep", seconds))
    return sleep


class DataKeyTest(unittest.TestCase):
    def run_write(self, session, tool, arguments):
        return asyncio.run(staged_write(session, tool, arguments))

    def assert_refused(self, session, tool, arguments, code):
        with self.assertRaises(NotionError) as caught:
            self.run_write(session, tool, arguments)
        self.assertEqual(code, caught.exception.code)
        self.assertNotIn(tool, [name for name, _ in session.calls])  # nothing was written
        return caught.exception

    def database_page(self, properties):
        return {"pages": [{"properties": properties}], "parent": {"data_source_id": DS}, "allow_async": False}

    def test_keys_in_the_data_source_schema_are_written_once(self):
        for document in (DS_STATE, DS_SQLITE):
            with self.subTest(form=document[:60]):
                session = StandIn({DS: document})
                self.run_write(session, "notion-create-pages", self.database_page(
                    {"Name": "Lisbon", "date:Due:start": "2027-03-10", "date:Due:is_datetime": 0}))
                self.assertEqual([("notion-fetch", {"id": DS})], session.calls[:1])
                self.assertEqual(1, [name for name, _ in session.calls].count("notion-create-pages"))

    def test_a_key_outside_the_schema_is_refused_before_the_write_and_not_echoed(self):
        session = StandIn({DS: DS_STATE})
        error = self.assert_refused(session, "notion-create-pages", self.database_page({"Name": "a", "Budget-xyz": 5}),
                                    "PROPERTY_NOT_IN_SCHEMA")
        self.assertNotIn("Budget-xyz", error.message)

    def test_keys_that_look_like_controls_are_only_property_names(self):
        session = StandIn({DS: DS_STATE})
        self.assert_refused(session, "notion-create-pages", self.database_page({"tool": "notion-delete-pages"}),
                            "PROPERTY_NOT_IN_SCHEMA")
        self.assertEqual(["notion-fetch"], [name for name, _ in session.calls])

    def test_pages_outside_a_database_take_only_title_without_a_read(self):
        session = StandIn()
        self.run_write(session, "notion-create-pages",
                       {"pages": [{"properties": {"title": TITLE}}], "creation_mode": "draft", "allow_async": False})
        self.assertEqual(["notion-create-pages"], [name for name, _ in session.calls])
        self.assert_refused(StandIn(), "notion-create-pages",
                            {"pages": [{"properties": {"title": TITLE, "Status": "x"}}], "creation_mode": "draft"},
                            "PROPERTY_NOT_IN_SCHEMA")

    def test_updating_a_database_page_checks_its_data_source(self):
        session = StandIn({PAGE: DB_PAGE, DS: DS_STATE})
        update = {"page_id": PAGE, "command": "update_properties", "properties": {"Status": "Done", "userDefined:URL": "x"},
                  "allow_async": False}
        self.run_write(session, "notion-update-page", update)
        self.assertEqual(["notion-fetch", "notion-fetch", "notion-update-page"], [name for name, _ in session.calls])
        self.assert_refused(StandIn({PAGE: DB_PAGE, DS: DS_STATE}), "notion-update-page",
                            {**update, "properties": {"Owner": "me"}}, "PROPERTY_NOT_IN_SCHEMA")

    def test_updating_a_plain_page_allows_only_title(self):
        update = {"page_id": PAGE, "command": "update_properties", "allow_async": False}
        self.run_write(StandIn({PAGE: PLAIN_PAGE}), "notion-update-page", {**update, "properties": {"title": "New"}})
        self.assert_refused(StandIn({PAGE: PLAIN_PAGE}), "notion-update-page", {**update, "properties": {"Status": "x"}},
                            "PROPERTY_NOT_IN_SCHEMA")

    def test_an_unreadable_schema_refuses_the_write(self):
        self.assert_refused(StandIn(), "notion-create-pages", self.database_page({"Name": "a"}), "SCHEMA_UNAVAILABLE")
        self.assert_refused(StandIn({DS: "<data-source>no schema here</data-source>"}), "notion-create-pages",
                            self.database_page({"Name": "a"}), "SCHEMA_UNAVAILABLE")

    def test_content_edits_and_reads_have_no_data_keys(self):
        for tool, arguments in [("notion-update-page", {"page_id": PAGE, "command": "replace_content", "new_str": "x"}),
                                ("notion-fetch", {"id": PAGE}), ("notion-create-comment", {"page_id": PAGE, "markdown": "x"})]:
            self.assertEqual((None, set()), staged.data_keys(tool, arguments))


def task(status, **extra):
    return text({"async_task": {"task_id": "task_1", "status": status, **extra}})


class AwaitTest(unittest.TestCase):
    def settle(self, session, first):
        return asyncio.run(staged.settle(session, TOOLS, first, sleep=session_sleep(session)))

    def test_a_synchronous_result_is_returned_as_is(self):
        session, result = StandIn(), text({"pages": [{"url": PAGE}]})
        self.assertIs(result, self.settle(session, result))
        self.assertEqual([], session.calls)

    def test_background_work_is_awaited_inside_the_call_at_the_provider_pace(self):
        done = text({"status": "succeeded", "result": {"pages": [{"url": PAGE}]}})
        session = StandIn(tasks=[task("running", suggested_backoff_ms=3000), done])
        final = self.settle(session, task("queued", suggested_backoff_ms=1000))
        self.assertIs(done, final)
        self.assertEqual([("sleep", 1.0), ("notion-get-async-task", {"task_id": "task_1"}),
                          ("sleep", 3.0), ("notion-get-async-task", {"task_id": "task_1"})], session.calls)

    def test_a_failed_task_is_a_tool_error(self):
        session = StandIn(tasks=[text({"status": "failed", "error": "too large"})])
        final = self.settle(session, task("queued"))
        self.assertTrue(final.isError)
        self.assertEqual([("sleep", 2.0), ("notion-get-async-task", {"task_id": "task_1"})], session.calls)

    def test_waiting_needs_the_task_tool(self):
        with self.assertRaises(NotionError) as caught:
            asyncio.run(staged.settle(StandIn(), {"notion-fetch": None}, task("queued")))
        self.assertEqual("TOOL_UNAVAILABLE", caught.exception.code)


if __name__ == "__main__":
    unittest.main()
