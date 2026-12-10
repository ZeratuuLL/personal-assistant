"""Complete projected prefixes and logical clocks survive API continuation."""
import copy
import datetime
import json
import unittest
from dataclasses import replace
from unittest.mock import Mock, patch

from packages.agent import assistant_mode
from packages.agent.api import AnthropicRuntime, OpenAIRuntime
from packages.agent.api.transport import ProviderError
from packages.agent.context import public_history
from packages.agent.runtimes.base import AssistantMessage, Cancellation, Continuation, Final, ToolCall, ToolResult, Usage
from packages.agent.tests.test_api_loop import reply, request, run, runtime_for

FIRST = assistant_mode.context_update(now=datetime.datetime(2026, 12, 9, 23, 59, tzinfo=datetime.timezone.utc))
SECOND = assistant_mode.context_update(now=datetime.datetime(2026, 12, 10, 0, 1, tzinfo=datetime.timezone.utc))


def state_of(events):
    return [e.data for e in events if isinstance(e, Continuation)][-1]


def input_of(provider, payload):
    return payload["input" if provider == "openai" else "messages"]


def opaque(provider):
    return ({"type": "reasoning", "id": "reasoning-id", "summary": [], "encrypted_content": "opaque-exact"}
            if provider == "openai" else {"type": "thinking", "thinking": "", "signature": "opaque-exact"})


def history_after(events, status="completed"):
    entries = []
    for event in events:
        if isinstance(event, AssistantMessage):
            entries.append({"type": "assistant", "text": event.text})
        elif isinstance(event, ToolCall):
            entries.append({"type": "tool_call", "call_id": event.call_id, "name": event.name, "arguments": event.arguments})
        elif isinstance(event, ToolResult):
            entries.append({"type": "tool_result", "call_id": event.call_id, "result": event.result, "outcome": event.outcome})
    records = [{"turn": 1, "type": "user", "text": "a question"}]
    records.extend({"turn": 1, **e} for e in entries if e["type"] != "assistant")
    ending = {"turn": 1, "type": "end", "status": status}
    if status == "completed":
        ending["history"] = entries
    records.extend([ending, {"turn": 2, "type": "user", "text": "followup-current-once"}])
    return public_history(records)


class PrefixTests(unittest.TestCase):
    def first_turn(self, cls):
        runtime = runtime_for(cls, reply(cls.provider, [opaque(cls.provider), "early",
                              ("load-exact-id", "expand_skill_details", {"name": "weather"})]),
                              reply(cls.provider, ["answer"]))
        end, events = run(runtime)
        self.assertEqual(end, Final(True))
        return runtime, events

    def test_bootstrap_original_prefix_and_owned_clock_survive_restart_with_one_update_per_turn(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            with patch.object(assistant_mode, "context_update", side_effect=[FIRST, SECOND]) as clock:
                first, events = self.first_turn(cls)
                saved = json.loads(json.dumps(state_of(events)))
                registry = Mock()
                second = runtime_for(cls, reply(cls.provider, ["next"]), registry=registry)
                end, next_events = run(second, replace(request(second, history_after(events), saved), turn=2))
                self.assertTrue(end.ok)
                self.assertEqual(clock.call_count, 2)  # Three model generations, two logical turns.
            first_input = input_of(cls.provider, first.transport.requests[0])
            first_final_input = input_of(cls.provider, first.transport.requests[-1])
            next_input = input_of(cls.provider, second.transport.requests[0])
            self.assertEqual(first_final_input[:len(first_input)], first_input)
            self.assertEqual(next_input[:len(first_final_input)], first_final_input)
            self.assertEqual(first.transport.requests[-1]["tools"], second.transport.requests[0]["tools"])
            self.assertEqual([t["name"] for t in first.transport.requests[0]["tools"]], ["expand_skill_details"])
            if cls.provider == "anthropic":
                self.assertEqual(first.transport.requests[0]["system"], second.transport.requests[0]["system"])
                self.assertNotIn(FIRST, first.transport.requests[0]["system"])
            else:
                self.assertEqual(first_input[0], next_input[0])
                self.assertEqual(first_input[0]["role"], "developer")
                self.assertNotIn("instructions", second.transport.requests[0])
            self.assertEqual(next_input[-2], {"role": "user", "content": "followup-current-once"})
            self.assertEqual(next_input[-1], {"role": "developer" if cls.provider == "openai" else "system", "content": SECOND})
            self.assertEqual(json.dumps(next_input).count("followup-current-once"), 1)
            self.assertEqual([u["item"]["content"] for u in state_of(next_events)["updates"]], [FIRST, SECOND])
            self.assertEqual(json.dumps(next_input).count("2026-12-09T23:59:00Z"), 1)
            self.assertEqual(json.dumps(next_input).count("opaque-exact"), 1)
            self.assertIn("load-exact-id", json.dumps(next_input))
            registry.begin.assert_not_called()
            self.assertEqual(saved, state_of(events))

    def test_changed_required_policy_tools_prefix_or_opaque_refuse_before_network(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            with patch.object(assistant_mode, "context_update", return_value=FIRST):
                _, events = self.first_turn(cls)
            original = state_of(events)
            for mutation in ("policy", "tools", "history", "captured_input", "missing_opaque", "model", "legacy", "missing_source"):
                saved, history = copy.deepcopy(original), history_after(events)
                runtime = runtime_for(cls)
                req = replace(request(runtime, history, saved), turn=2)
                if mutation == "tools":
                    saved["bootstrap"]["tools"][0]["description"] += "changed"
                elif mutation == "history":
                    history[0]["text"] += "changed"
                elif mutation == "captured_input":
                    saved["responses"][0]["input"] = []
                elif mutation == "missing_opaque":
                    saved["responses"][0]["output"].pop(0)
                elif mutation == "model":
                    req = replace(req, model="other-model")
                elif mutation == "legacy":
                    saved["version"] = 2
                elif mutation == "missing_source":
                    del saved["responses"][0]["input"]
                with patch.object(assistant_mode, "text_with_skills", return_value="changed") if mutation == "policy" else patch.object(
                        assistant_mode, "context_update", return_value=SECOND):
                    end, emitted = run(runtime, req)
                self.assertEqual(end, Final(False, "session_unavailable"), mutation)
                self.assertEqual(runtime.transport.requests, [])
                self.assertEqual(emitted, [])
            self.assertEqual(original, state_of(events))

    def test_stop_after_complete_usage_keeps_opaque_source_without_reply_or_dispatch(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            registry, cancel = Mock(), Cancellation()
            first = runtime_for(cls, reply(cls.provider, [opaque(cls.provider),
                                ("not-executed", "probe_write", {"operation": "write"})]), registry=registry)
            with patch.object(assistant_mode, "context_update", return_value=FIRST):
                end, events = run(first, cancel=cancel, event=lambda e: cancel.cancel()
                                  if isinstance(e, Usage) and e.data.get("complete") else None)
            self.assertFalse(end.ok)  # Shared runner owns the cancelled terminal status.
            self.assertFalse(any(isinstance(e, (AssistantMessage, ToolCall)) for e in events))
            saved = state_of(events)
            self.assertEqual(saved["responses"][0]["output"][0], opaque(cls.provider))
            second = runtime_for(cls, reply(cls.provider, ["continued"]), registry=registry)
            with patch.object(assistant_mode, "context_update", return_value=SECOND):
                end, _ = run(second, replace(request(second, history_after(events, "cancelled"), saved), turn=2))
            self.assertTrue(end.ok)
            sent = json.dumps(input_of(cls.provider, second.transport.requests[0]))
            self.assertIn("opaque-exact", sent)
            self.assertIn("not_executed", sent)
            registry.begin.assert_not_called()

    def test_failed_request_and_cancelled_call_retain_clock_prefix_facts_and_opaque(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            for status in ("failed", "cancelled"):
                registry, cancel = Mock(), Cancellation()
                registry.begin.return_value.wait.return_value = {"status": "ok", "data": {"written": True}}
                script = ProviderError() if status == "failed" else reply(cls.provider, [opaque(cls.provider),
                    ("write-id", "probe_write", {"operation": "write"})])
                first = runtime_for(cls, script, registry=registry)
                with patch.object(assistant_mode, "context_update", return_value=FIRST):
                    end, events = run(first, cancel=cancel, event=lambda e: cancel.cancel() if isinstance(e, ToolResult) else None)
                self.assertFalse(end.ok)
                saved = json.loads(json.dumps(state_of(events)))
                self.assertEqual(saved["updates"][0]["item"]["content"], FIRST)
                second_registry = Mock()
                second = runtime_for(cls, reply(cls.provider, ["continued"]), registry=second_registry)
                with patch.object(assistant_mode, "context_update", return_value=SECOND):
                    end, _ = run(second, replace(request(second, history_after(events, status), saved), turn=2))
                self.assertTrue(end.ok)
                original_input = input_of(cls.provider, first.transport.requests[0])
                next_input = input_of(cls.provider, second.transport.requests[0])
                self.assertEqual(next_input[:len(original_input)], original_input)
                self.assertIn(status, json.dumps(next_input))
                if status == "cancelled":
                    self.assertIn("opaque-exact", json.dumps(next_input))
                    self.assertIn("written", json.dumps(next_input))
                    registry.begin.assert_called_once()
                second_registry.begin.assert_not_called()


if __name__ == "__main__":
    unittest.main()
