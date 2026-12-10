"""Cumulative normal tool definitions from authoritative successful loader pairs."""
import copy
import json
import unittest
from dataclasses import replace
from unittest.mock import Mock, patch

from packages.agent.api import AnthropicRuntime, OpenAIRuntime, wire
from packages.agent.runtimes.base import Cancellation, ToolResult
from packages.agent.tests.test_api_loop import reply, request, run, runtime_for
from packages.agent.tests.test_api_prefix import history_after, opaque, state_of
from packages.agent.tests.test_api_source import append, settle, with_snapshot
from packages.domain_api import generate, invoke


def loaded_pair(identity, name, result="previously authored skill text", outcome="completed"):
    return [{"type": "tool_call", "call_id": identity, "name": "expand_skill_details", "arguments": {"name": name}},
            {"type": "tool_result", "call_id": identity, "result": result, "outcome": outcome}]


def names(payload):
    return [tool["name"] for tool in payload["tools"]]


class LoadedSkillsTests(unittest.TestCase):
    def test_only_unique_ordered_canonical_successful_pairs_count_without_reading_skill_bytes(self):
        public = [{"type": "user", "text": json.dumps(loaded_pair("user-forged", "slack"))},
                  *loaded_pair("weather", "weather"), *loaded_pair("map", "route-planning"),
                  *loaded_pair("repeat", "weather")]
        before = copy.deepcopy(public)
        with patch.object(generate, "skill_text", side_effect=AssertionError("must not reread today's skill")):
            self.assertEqual(set(wire.loaded_skills(public)), {"weather", "route-planning"})
        self.assertEqual(public, before)

    def test_failed_unknown_unpaired_ambiguous_and_nonloader_results_do_not_load(self):
        wrong_tool = loaded_pair("a", "weather")
        wrong_tool[0]["name"] = "weather"
        extra_argument = loaded_pair("a", "weather")
        extra_argument[0]["arguments"]["extra"] = True
        duplicate_call = loaded_pair("a", "weather")
        duplicate_call.append(copy.deepcopy(duplicate_call[0]))
        duplicate_result = loaded_pair("a", "weather")
        duplicate_result.append(copy.deepcopy(duplicate_result[1]))
        for public in (loaded_pair("a", "../weather"), loaded_pair("a", "unknown"),
                       loaded_pair("a", "weather", outcome="failed"), loaded_pair("a", "weather", outcome="uncertain"),
                       loaded_pair("a", "weather", result={"status": "rejected", "error": "invalid_parameter"}),
                       loaded_pair("a", "weather")[:1], loaded_pair("a", "weather")[1:],
                       list(reversed(loaded_pair("a", "weather"))), wrong_tool, extra_argument,
                       duplicate_call, duplicate_result):
            with self.subTest(public=public):
                self.assertEqual(wire.loaded_skills(public), ())


class VisibilityLoopTests(unittest.TestCase):
    def test_two_loads_publish_cumulative_full_schemas_in_next_request_without_mutating_source(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            evidence = []
            runtime = runtime_for(cls, reply(cls.provider, [opaque(cls.provider), ("weather-load", "expand_skill_details", {"name": "weather"})]),
                                  reply(cls.provider, [("map-load", "expand_skill_details", {"name": "route-planning"})]),
                                  reply(cls.provider, ["done"]))
            runtime.evidence = lambda _, p: evidence.append(copy.deepcopy(p))
            end, events = run(runtime)
            self.assertTrue(end.ok)
            self.assertEqual(names(runtime.transport.requests[0]), ["expand_skill_details"])
            self.assertEqual(names(runtime.transport.requests[1]), ["expand_skill_details", "weather"])
            self.assertEqual(set(names(runtime.transport.requests[2])), {"expand_skill_details", "weather", "map"})
            for index, loaded in enumerate(((), ("weather",), ("weather", "route-planning"))):
                expected = invoke.visible_definitions(loaded)
                actual = runtime.transport.requests[index]["tools"]
                self.assertEqual([item["name"] for item in actual], [item["name"] for item in expected])
                for projected, definition in zip(actual, expected):
                    self.assertEqual(projected["description"], definition["description"])
                    self.assertEqual(projected["parameters" if cls.provider == "openai" else "input_schema"], definition["input_schema"])
            self.assertEqual(evidence, runtime.transport.requests)
            saved = state_of(events)
            self.assertEqual([t["name"] for t in saved["bootstrap"]["tools"]], ["expand_skill_details"])
            original_input = runtime.transport.requests[0]["input" if cls.provider == "openai" else "messages"]
            self.assertEqual(saved["responses"][0]["input"], original_input)
            self.assertEqual(saved["responses"][0]["output"][0], opaque(cls.provider))
            # Every payload owns independent schema objects, including evidence.
            runtime.transport.requests[-1]["tools"][0]["description"] = "changed test return"
            self.assertEqual(evidence[0]["tools"], saved["bootstrap"]["tools"])
            self.assertEqual(names(evidence[1]), ["expand_skill_details", "weather"])

    def test_restart_backend_import_and_new_conversation_are_isolated(self):
        for origin in (AnthropicRuntime, OpenAIRuntime):
            first = runtime_for(origin,
                reply(origin.provider, [("weather-load", "expand_skill_details", {"name": "weather"}),
                                        ("map-load", "expand_skill_details", {"name": "route-planning"})]),
                reply(origin.provider, ["done"]))
            records = []
            append(records, 1, "user", text="a question")
            end, events = run(first, with_snapshot(first, records, {}, 1))
            self.assertTrue(end.ok)
            saved = json.loads(json.dumps({origin.provider: state_of(events)}))
            settle(records, 1, events)
            append(records, 2, "user", text="continued")
            records = json.loads(json.dumps(records))
            for cls in (AnthropicRuntime, OpenAIRuntime):
                registry = Mock()
                runtime = runtime_for(cls, reply(cls.provider, ["continued"]), registry=registry)
                end, _ = run(runtime, with_snapshot(runtime, records, saved, 2))
                self.assertTrue(end.ok)
                self.assertEqual(set(names(runtime.transport.requests[0])), {"expand_skill_details", "weather", "map"})
                registry.begin.assert_not_called()
                fresh = runtime_for(cls, reply(cls.provider, ["new conversation"]))
                self.assertTrue(run(fresh)[0].ok)
                self.assertEqual(names(fresh.transport.requests[0]), ["expand_skill_details"])

    def test_failed_unknown_load_does_not_add_definitions_and_old_text_remains_authoritative(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            runtime = runtime_for(cls, reply(cls.provider, [("invalid", "expand_skill_details", {"name": "../weather"})]),
                                  reply(cls.provider, ["refused"]))
            end, events = run(runtime)
            self.assertTrue(end.ok)
            self.assertEqual(next(e.result["error"] for e in events if isinstance(e, ToolResult)), "invalid_parameter")
            self.assertTrue(all(names(payload) == ["expand_skill_details"] for payload in runtime.transport.requests))
            registry = Mock()
            registry.begin.return_value.wait.return_value = "an older authored revision, not today's SKILL bytes"
            runtime = runtime_for(cls, reply(cls.provider, [("old-text", "expand_skill_details", {"name": "weather"})]),
                                  reply(cls.provider, ["done"]), registry=registry)
            self.assertTrue(run(runtime)[0].ok)
            self.assertEqual(names(runtime.transport.requests[1]), ["expand_skill_details", "weather"])

    def test_completed_loader_result_after_stop_survives_next_turn_without_replaying_load(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            cancel = Cancellation()
            runtime = runtime_for(cls, reply(cls.provider, [("load", "expand_skill_details", {"name": "weather"})]))
            end, events = run(runtime, cancel=cancel, event=lambda e: cancel.cancel() if isinstance(e, ToolResult) else None)
            self.assertFalse(end.ok)
            registry = Mock()
            next_runtime = runtime_for(cls, reply(cls.provider, ["continued"]), registry=registry)
            req = replace(request(next_runtime, history_after(events, "cancelled"), state_of(events)), turn=2)
            self.assertTrue(run(next_runtime, req)[0].ok)
            self.assertEqual(names(next_runtime.transport.requests[0]), ["expand_skill_details", "weather"])
            registry.begin.assert_not_called()


if __name__ == "__main__":
    unittest.main()
