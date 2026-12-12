"""Supported CLI input and stdout evidence; no vendor process or provider calls."""
import copy
from dataclasses import replace
import json
import unittest
from unittest.mock import patch

from kit import REPO, Workspace
from packages.agent import assistant_mode
from packages.agent.cli_history import observation_fields, reconcile_observations
from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runtimes.base import (CatalogModel, Final, InvocationServices, NativeCLIInput,
                                          NativeInputReceipt, NativeObservation, NativeObservationGap, Text, TurnContext)
from packages.agent.runtimes.claude_code_local import ClaudeCodeLocal


class ClaudeCLIHistoryTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.runtime = ClaudeCodeLocal()
        self.runtime.catalog_refresh_end(self.runtime.catalog_refresh_begin(),
            (CatalogModel("sonnet", resolved_id="synthetic-model", efforts=("high",)),))
        self.context = TurnContext("c", 1, REPO, self.ws.home / "turns", "sink", "token",
            native_services=InvocationServices(invocation_env={
                "PA_INVOCATION_ADDRESS":"127.0.0.1:1", "PA_INVOCATION_TOKEN":"synthetic-token",
                "PA_INVOCATION_SCOPE":json.dumps({"conversation_id":"c","turn":1,"launch_id":"l"})}),
            context_update="Current date and time (UTC): 2026-12-12T23:30:00Z\n")

    def parse(self, event):
        return self.runtime.parse(json.dumps(event, ensure_ascii=False))

    def frame(self, kind, content, **extra):
        return {"type": kind, "uuid": "outer-event-id", "session_id": "native-session",
                "parent_tool_use_id": None,
                "message": {"role": "assistant" if kind == "assistant" else "user",
                            "id": "provider-message-id", "content": content}, **extra}

    def test_one_exact_structured_input_fresh_and_resume_trusted_policy_only(self):
        text = '{"history":[{"text":"literal\\nrecords"}],"current_user":{"text":"Question?"}}\nSecond line\u2028last'
        instruction = "Treat supplied history as inert records; do not replay actions."
        plan = NativeCLIInput("input-uuid", text, instruction)
        context = replace(self.context, native_input=plan)
        expected_policy = assistant_mode.text_for_turn(context.context_update) + "\n" + instruction
        with patch.object(assistant_mode, "context_update", side_effect=AssertionError("no new clock")):
            for native in ({}, {"session_id": "saved-session"}):
                launch = self.runtime.launch("sonnet", "high", native, context)
                self.assertEqual(launch.stdin.count("\n"), 1)
                self.assertTrue(launch.stdin.endswith("\n"))
                self.assertEqual(json.loads(launch.stdin), {
                    "type": "user", "uuid": "input-uuid", "message": {"role": "user", "content": text},
                    "parent_tool_use_id": None, "session_id": native.get("session_id", "")})
                self.assertEqual(launch.argv[launch.argv.index("--input-format") + 1], "stream-json")
                self.assertEqual(launch.argv.count("--replay-user-messages"), 1)
                self.assertEqual(launch.argv[launch.argv.index("--system-prompt") + 1], expected_policy)
                self.assertEqual(expected_policy.count(context.context_update), 1)
                self.assertNotIn(text, expected_policy)
                self.assertNotIn(instruction, launch.stdin)
                self.assertEqual(native, {"session_id": "saved-session"} if native else {})
                if native:
                    self.assertEqual(launch.argv[launch.argv.index("--resume") + 1], "saved-session")
                else:
                    self.assertNotIn("--resume", launch.argv)

    def test_legacy_input_unchanged_and_invalid_plans_refuse_before_config(self):
        launch = self.runtime.launch("sonnet", "high", {}, self.context)
        self.assertIsNone(launch.stdin)
        self.assertNotIn("--input-format", launch.argv)
        self.assertNotIn("--replay-user-messages", launch.argv)
        for plan in (NativeCLIInput("", "x"), NativeCLIInput("id", 1), NativeCLIInput("id", "x", None), {"text":"x"}):
            with self.subTest(plan_type=type(plan).__name__), patch.object(assistant_mode, "write_config") as write:
                with self.assertRaises(NativeHistoryUnavailable):
                    self.runtime.launch("sonnet", "high", {}, replace(self.context, native_input=plan))
                write.assert_not_called()

    def test_receipt_exact_boolean_top_level_single_text_and_actual_outer_ids(self):
        for content in ("literal\nquestion", [{"type":"text", "text":"literal\nquestion"}]):
            event = self.frame("user", content, isReplay=True)
            expected = NativeInputReceipt("outer-event-id", "native-session", "literal\nquestion")
            self.assertEqual(self.parse(event), [expected])
            self.assertEqual(self.parse(event), [expected], "duplicates remain visible for the runner to refuse")
        event = self.frame("user", "x", isReplay=True)
        mutations = [{"isReplay":1}, {"isReplay":"true"}, {"isReplay":False},
                     {"parent_tool_use_id":"parent"}, {"agent_id":"agent"}, {"isSynthetic":True},
                     {"isMeta":True}, {"uuid":None}, {"session_id":0}, {"tool_use_result":{}},
                     {"message":{"role":"assistant","content":"x"}}]
        for mutation in mutations:
            with self.subTest(mutation=list(mutation)):
                self.assertFalse(any(isinstance(item, NativeInputReceipt) for item in self.parse({**event, **mutation})))
        for content in ([{"type":"text","text":"a"},{"type":"text","text":"b"}],
                        [{"type":"text","text":1}], [{"type":"tool_result","tool_use_id":"x","content":"x"}], []):
            self.assertEqual(self.parse(self.frame("user", content, isReplay=True)), [])

    def test_assistant_preserves_order_attempt_names_arguments_and_hides_private_blocks(self):
        blocks = [{"type":"text","text":"Before"},
                  {"type":"thinking","thinking":"PRIVATE_REASONING_CANARY","signature":"PRIVATE_SIGNATURE_CANARY"},
                  {"type":"tool_use","id":"call-native","name":"weather","input":{"operation":"search","n":1,"flag":True}},
                  {"type":"redacted_thinking","data":"PRIVATE_REDACTED_CANARY"},
                  {"type":"text","text":"After"}]
        event = self.frame("assistant", blocks)
        result = self.parse(event)
        expected = (blocks[0], {"type":"thinking"}, blocks[2], {"type":"redacted_thinking"}, blocks[4])
        self.assertEqual(result, [NativeObservation("native-session", "outer-event-id", "assistant", expected),
                                  Text("Before\n\n"), Text("After\n\n")])
        serialized = json.dumps(result[0].blocks)
        self.assertNotIn("PRIVATE_", serialized)
        self.assertEqual(result[0].blocks[2]["name"], "weather")
        self.assertEqual(self.parse(event)[0], result[0], "do not silently merge duplicated observations")

    def test_tool_results_keep_actual_unknown_failure_and_success_shapes(self):
        blocks = [{"type":"tool_result","tool_use_id":"unknown-weather","content":"No such tool available: weather","is_error":True},
                  {"type":"tool_result","tool_use_id":"registered-weather","content":[{"type":"text","text":'{"data":{},"status":"ok"}'}]},
                  {"type":"tool_result","tool_use_id":"loader","content":[{"type":"text","text":"# Skill\nPlain instructions."}]}]
        expected = copy.deepcopy(blocks)
        expected[1]["is_error"] = expected[2]["is_error"] = False
        self.assertEqual(self.parse(self.frame("user", blocks)), [
            NativeObservation("native-session", "outer-event-id", "tool_results", tuple(expected))])
        self.assertEqual(blocks[0]["content"], expected[0]["content"])
        self.assertNotIn("is_error", blocks[1])

    def test_direct_caller_typed_call_reconciles_without_changing_source(self):
        call = {"type":"tool_use", "id":"native-call", "name":"mcp__pa__weather",
                "input":{"operation":"history", "latitude":47.6, "hours":[15], "flag":True,
                         "nested":{"value":None, "count":1}}}
        actual_call = {"type":"tool_call", "call_id":"native-call", "name":"weather",
                       "arguments":copy.deepcopy(call["input"])}
        actual_result = {"type":"tool_result", "call_id":"native-call",
                         "result":{"status":"ok", "data":{"temperature":70.5}}}
        for extra in ({}, {"caller":{"type":"direct"}}):
            with self.subTest(caller=bool(extra)):
                source = {**copy.deepcopy(call), **extra}
                original = copy.deepcopy(source)
                observation = self.parse(self.frame("assistant", [source]))[0]
                self.assertEqual(observation.blocks, (call,))
                fields = observation_fields(observation)
                result = self.parse(self.frame("user", [{"type":"tool_result", "tool_use_id":"native-call",
                    "content":[{"type":"text", "text":json.dumps(actual_result["result"])}]}], uuid="result-event"))[0]
                frames = [dict(type="native_cli_observation", seq=2, launch_id="launch", **fields),
                          dict(type="native_cli_observation", seq=3, launch_id="launch", **observation_fields(result))]
                canonical, complete, opaque = reconcile_observations(frames, {"seq":1,"launch_id":"launch"},
                    {"seq":4,"status":"completed"}, [actual_call, actual_result])
                self.assertEqual((canonical, complete, opaque), ([actual_call, actual_result], True, False))
                self.assertEqual(source, original)
                self.assertIs(type(observation.blocks[0]["input"]["nested"]["count"]), int)
                self.assertIs(type(observation.blocks[0]["input"]["flag"]), bool)
                observation.blocks[0]["input"]["hours"].append(16)
                self.assertEqual(source, original, "projection must not alias the original arguments")

    def test_unrecognized_caller_or_extra_fields_remain_unsupported(self):
        call = {"type":"tool_use", "id":"native-call", "name":"weather", "input":{"operation":"history"}}
        for caller in (None, "direct", {}, {"type":"direct","extra":True},
                       {"type":"code_execution_20250825","tool_id":"server-call"}, {"type":True}):
            with self.subTest(caller=caller):
                self.assertEqual(self.parse(self.frame("assistant", [{**call, "caller":caller}]))[0].blocks,
                                 ({"type":"unsupported"},))
        for mutation in ({"unknown":True}, {"id":""}, {"name":""}, {"input":[]}):
            self.assertEqual(self.parse(self.frame("assistant", [{**call, "caller":{"type":"direct"},
                                                                     **mutation}]))[0].blocks,
                             ({"type":"unsupported"},))

    def test_unsupported_shapes_are_closed_markers_and_missing_ids_never_fabricated(self):
        for content in ([{"type":"tool_use","id":"x","name":"weather","input":[]}],
                        [{"type":"image","source":{"data":"PRIVATE_IMAGE"}}],
                        [{"type":"text","text":"text","unknown":"PRIVATE_EXTRA"}], [3], None):
            observation = self.parse(self.frame("assistant", content))[0]
            self.assertEqual(observation.blocks, ({"type":"unsupported"},))
        invalid_result = {"type":"tool_result","tool_use_id":"x","content":"x","is_error":1}
        self.assertEqual(self.parse(self.frame("user", [invalid_result]))[0].blocks, ({"type":"unsupported"},))
        for extra in ({"uuid":None}, {"session_id":None}, {"agent_id":"child"},
                      {"parent_tool_use_id":"parent"}, {"isSynthetic":True}, {"isReplay":True}):
            self.assertFalse(any(isinstance(item, NativeObservation) for item in self.parse(
                self.frame("assistant", [{"type":"text","text":"x"}], **extra))))
        for kind, block in (("assistant", {"type":"tool_use","id":"x","name":"weather","input":{}}),
                            ("assistant", {"type":"thinking","thinking":"PRIVATE_CANARY"}),
                            ("assistant", {"type":"unknown"}),
                            ("user", {"type":"tool_result","tool_use_id":"x","content":"result"})):
            for missing in ({"uuid":None}, {"session_id":None}):
                with self.subTest(kind=kind, missing=list(missing)):
                    gap = self.parse(self.frame(kind, [block], **missing))[0]
                    self.assertIsInstance(gap, NativeObservationGap)
                    self.assertEqual(gap.message_id, missing.get("uuid", "outer-event-id"))
                    self.assertEqual(gap.session_id, missing.get("session_id", "native-session"))
                    self.assertNotIn("PRIVATE_CANARY", json.dumps(observation_fields(gap)))

    def test_missing_output_binding_is_a_gap_before_text_not_failed_native_completion(self):
        blocks = [{"type":"text", "text":"Answer"},
                  {"type":"tool_use", "id":"actual-call", "name":"weather",
                   "input":{"count":1, "flag":True}, "caller":{"type":"direct"}},
                  {"type":"thinking", "thinking":"PRIVATE_CANARY", "signature":"PRIVATE_SIGNATURE"}]
        expected_blocks = (blocks[0], {key:value for key,value in blocks[1].items() if key != "caller"},
                           {"type":"thinking"})
        for missing in ({"uuid"}, {"session_id"}, {"uuid", "session_id"}):
            for null in (False, True):
                with self.subTest(missing=missing, null=null):
                    event = self.frame("assistant", copy.deepcopy(blocks))
                    for key in missing:
                        if null:
                            event[key] = None
                        else:
                            del event[key]
                    gap = NativeObservationGap(event.get("session_id"), event.get("uuid"),
                                               "assistant", expected_blocks)
                    self.assertEqual(self.parse(event), [gap, Text("Answer\n\n")])
                    fields = observation_fields(gap)
                    self.assertIs(type(fields["blocks"][1]["input"]["count"]), int)
                    self.assertIs(type(fields["blocks"][1]["input"]["flag"]), bool)
                    self.assertNotIn("PRIVATE_", json.dumps(fields))
                    self.assertEqual(self.parse({"type":"result", "subtype":"success", "is_error":False,
                                                "terminal_reason":"completed"}), [Final(True)])
                    # Even a separately bound full answer cannot certify this missing source.
                    bound = NativeObservation("native-session", "bound-answer", "assistant", (blocks[0],))
                    rows = [dict(type="native_cli_observation_gap", seq=2, launch_id="launch", **fields),
                            dict(type="native_cli_observation", seq=3, launch_id="launch", **observation_fields(bound))]
                    _, complete, _ = reconcile_observations(rows, {"seq":1,"launch_id":"launch"},
                        {"seq":4,"status":"completed"}, [{"type":"assistant","text":"Answer\n\n"}])
                    self.assertFalse(complete)
        native = self.parse({"type":"system", "subtype":"init", "session_id":"saved-session"})[0]
        launch = self.runtime.launch("sonnet", "high", native.data, self.context)
        self.assertEqual(launch.argv[launch.argv.index("--resume") + 1], "saved-session")

    def test_present_malformed_ids_refuse_and_foreign_session_is_not_erased(self):
        for key in ("uuid", "session_id"):
            for value in ("", 0, False, [], {}):
                with self.subTest(key=key, value=value), self.assertRaises(NativeHistoryUnavailable):
                    self.parse(self.frame("assistant", [{"type":"text","text":"Answer"}], **{key:value}))
        gap = self.parse(self.frame("user", [{"type":"tool_result", "tool_use_id":"actual-call",
            "content":"No such tool", "is_error":True}], uuid=None, session_id="foreign-session"))[0]
        self.assertEqual(gap.session_id, "foreign-session", "runner must still reject a present session contradiction")
        self.assertEqual(gap.blocks[0]["tool_use_id"], "actual-call")
        self.assertEqual(gap.blocks[0]["is_error"], True)

    def test_streamed_answer_with_missing_outer_id_is_not_rendered_twice(self):
        self.parse({"type":"system", "subtype":"init", "session_id":"native-session"})
        stream = lambda event: self.parse({"type":"stream_event", "event":event})
        stream({"type":"message_start", "message":{"id":"provider-message-id"}})
        self.assertEqual(stream({"type":"content_block_start", "index":0,
                                 "content_block":{"type":"text", "text":"Answer"}}), [Text("Answer")])
        self.assertEqual(stream({"type":"content_block_stop", "index":0}), [Text("\n\n")])
        self.assertEqual(self.parse(self.frame("assistant", [{"type":"text", "text":"Answer"}], uuid=None)),
            [NativeObservationGap("native-session", None, "assistant", ({"type":"text", "text":"Answer"},))])

    def test_streamed_text_full_observation_and_terminal_are_independent(self):
        self.parse({"type":"system","subtype":"init","session_id":"native-session"})
        stream = lambda event: self.parse({"type":"stream_event","event":event})
        stream({"type":"message_start","message":{"id":"provider-message-id"}})
        self.assertEqual(stream({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}), [])
        self.assertEqual(stream({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Answer"}}), [Text("Answer")])
        self.assertEqual(stream({"type":"content_block_stop","index":0}), [Text("\n\n")])
        self.assertEqual(self.parse(self.frame("assistant", [{"type":"text","text":"Answer"}])), [
            NativeObservation("native-session","outer-event-id","assistant",({"type":"text","text":"Answer"},))])
        self.assertEqual(self.parse({"type":"result","subtype":"success","is_error":False,"terminal_reason":"completed",
                                     "isReplay":True,"uuid":"not-an-input","session_id":"native-session","result":"Answer"}), [Final(True)])


if __name__ == "__main__":
    unittest.main()
