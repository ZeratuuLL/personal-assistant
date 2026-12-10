"""API-v3 source identity, shared logical clocks and bounded coverage."""
import copy
import json
import unittest
from dataclasses import replace
from unittest.mock import Mock, patch

from packages.agent import assistant_mode
from packages.agent.api import AnthropicRuntime, OpenAIRuntime, wire
from packages.agent.api.transport import ProviderError
from packages.agent.context import build_context, build_history_snapshot, history_evidence, private_segment
from packages.agent.credentials import ApiKey
from packages.agent.runtimes.base import AssistantMessage, Continuation, Final, NativeCapture, ToolCall, ToolResult
from packages.agent.tests.test_api_loop import reply, request, run, runtime_for
from packages.agent.tests.test_api_prefix import FIRST, SECOND, opaque, state_of


def append(records, turn, kind, **fields):
    records.append({"seq": len(records) + 1, "turn": turn, "type": kind, **fields})


def settle(records, turn, events, status="completed"):
    entries = []
    for event in events:
        if isinstance(event, AssistantMessage):
            entries.append({"type": "assistant", "text": event.text})
        elif isinstance(event, ToolCall):
            entries.append({"type": "tool_call", "call_id": event.call_id, "name": event.name,
                            "arguments": event.arguments})
        elif isinstance(event, ToolResult):
            entries.append({"type": "tool_result", "call_id": event.call_id, "result": event.result,
                            "outcome": event.outcome})
    for entry in entries:
        if entry["type"] != "assistant":
            append(records, turn, entry["type"], **{k: v for k, v in entry.items() if k != "type"})
    append(records, turn, "end", status=status, **({"history": entries} if status == "completed" else {}))


def with_snapshot(runtime, records, sources, turn):
    snapshot = build_history_snapshot(records, provider=runtime.provider, runtime=runtime.name,
                                      wire_format=runtime.history_wire_format, continuations=sources,
                                      through_turn=turn - 1)
    return replace(request(runtime, build_context(records), sources.get(runtime.provider)),
                   turn=turn, snapshot=snapshot)


class SourceTests(unittest.TestCase):
    def test_credential_binding_rotation_refuses_before_http_and_never_enters_wire(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            first = runtime_for(cls, reply(cls.provider, [opaque(cls.provider), "answer"]))
            with patch.object(ApiKey, "reveal", side_effect=AssertionError("HTTP header only")):
                end, events = run(first)
            self.assertTrue(end.ok)
            state = state_of(events)
            binding = ApiKey("fixture-key").private_binding(cls.provider)
            self.assertEqual(state["target"]["credential_binding"], binding)
            self.assertNotIn(binding, json.dumps(first.transport.requests))
            self.assertNotIn(binding, str([e for e in events if not isinstance(e, Continuation)]))
            records = []
            append(records, 1, "user", text="a question")
            settle(records, 1, events)
            append(records, 2, "user", text="next")
            for mutation in ("rotated", "missing"):
                saved = copy.deepcopy(state)
                second = runtime_for(cls, reply(cls.provider, ["unused"]))
                if mutation == "rotated":
                    second.key_loader = lambda _: ApiKey("different-key")
                else:
                    saved["target"].pop("credential_binding")
                end, emitted = run(second, with_snapshot(second, records, {cls.provider: saved}, 2))
                self.assertEqual(end, Final(False, "session_unavailable"))
                self.assertFalse(second.transport.requests)
                self.assertFalse(emitted)

    def test_foreign_api_clocks_survive_round_trip_without_rewriting_original_prefix(self):
        records, sources, first_input = [], {}, None
        for turn, cls, text, clock in ((1, AnthropicRuntime, "a question", FIRST),
                                      (2, OpenAIRuntime, FIRST, SECOND),
                                      (3, AnthropicRuntime, "last-user-once", "third-owned-clock")):
            append(records, turn, "user", text=text)
            registry = Mock()
            registry.begin.return_value.wait.return_value = {"status": "ok", "written": True}
            parts = [opaque(cls.provider), ("durable-call", "probe_write", {})] if turn == 1 else ["answer"]
            runtime = runtime_for(cls, reply(cls.provider, parts), reply(cls.provider, ["finished"]), registry=registry)
            req = with_snapshot(runtime, records, sources, turn)
            with patch.object(assistant_mode, "context_update", return_value=clock) as capture:
                end, events = run(runtime, req)
            self.assertTrue(end.ok, (turn, end, req.snapshot.issues))
            capture.assert_called_once_with()
            sources[cls.provider] = state_of(events)
            settle(records, turn, events)
            sent = runtime.transport.requests[0]
            native = sent["input" if cls.provider == "openai" else "messages"]
            if turn == 1:
                first_input = copy.deepcopy(native)
                registry.begin.assert_called_once()
            else:
                registry.begin.assert_not_called()
                self.assertIn("durable-call", json.dumps(native))
                self.assertEqual(sources[cls.provider]["context_updates"][:2],
                                 [{"turn": 1, "text": FIRST}, {"turn": 2, "text": SECOND}])
                self.assertEqual(sum(item.get("role") == "user" and item.get("content") == FIRST for item in native), 1)
            if turn == 3:
                self.assertEqual(native[:len(first_input)], first_input)
                self.assertEqual(json.dumps(native).count("opaque-exact"), 1)
                self.assertEqual(json.dumps(native).count("last-user-once"), 1)
        self.assertEqual(sources["openai"]["context_updates"], sources["anthropic"]["context_updates"][:2])

    def test_validator_without_active_user_preserves_order_and_completed_unexecuted_proposal(self):
        from packages.agent.runtimes.base import Cancellation, Usage
        for cls in (OpenAIRuntime, AnthropicRuntime):
            cancel, records = Cancellation(), []
            runtime = runtime_for(cls, reply(cls.provider, [opaque(cls.provider), ("proposal", "probe_write", {})]))
            append(records, 1, "user", text="a question")
            _, events = run(runtime, cancel=cancel, event=lambda e: cancel.cancel()
                            if isinstance(e, Usage) and e.data.get("complete") else None)
            settle(records, 1, events, "cancelled")
            state = state_of(events)
            before = json.dumps(state)
            with patch.object(assistant_mode, "context_update", side_effect=AssertionError("pure validation")):
                validated = wire.validate_source(cls.provider, build_context(records), state)
            self.assertEqual(validated["covered_turns"], [1])
            self.assertIn("not_executed", json.dumps(validated["input"]))
            self.assertIn("opaque-exact", json.dumps(validated["input"]))
            self.assertEqual(json.dumps(state), before)
            changed = json.loads(json.dumps(state, sort_keys=True))
            with self.assertRaises(ProviderError):
                wire.validate_source(cls.provider, build_context(records), changed)
            changed = copy.deepcopy(state)
            changed["responses"][0]["public"][0]["name"] = "different_tool"
            with self.assertRaises(ProviderError):
                wire.validate_source(cls.provider, build_context(records), changed)
            changed = copy.deepcopy(state)
            response = changed["responses"][0]
            response["output"].append(copy.deepcopy(response["output"][-1]))
            response["public"].append(copy.deepcopy(response["public"][-1]))
            response["output_digest"] = wire.digest(response["output"])
            with self.assertRaises(ProviderError):
                wire.validate_source(cls.provider, build_context(records), changed)

    def test_unknown_legacy_native_and_unmatched_actions_cannot_borrow_current_api_coverage(self):
        for kind in ("legacy", "native_start", "unmatched_call"):
            records, runtime = [], runtime_for(OpenAIRuntime, reply("openai", ["answer"]))
            append(records, 1, "user", text="unreported old turn")
            if kind == "native_start":
                append(records, 1, "native_tool_start", call_id="private-start")
            if kind == "unmatched_call":
                append(records, 1, "tool_call", call_id="unmatched", name="probe_write", arguments={})
            append(records, 1, "end", status="failed")
            append(records, 2, "user", text="a question")
            # A valid new API source does not attest how the old turn ended.
            _, events = run(runtime, replace(request(runtime, build_context(records)), turn=2))
            saved = state_of(events)
            self.assertNotIn(1, wire.validate_source("openai", build_context(records), saved)["covered_turns"])
            next_runtime = runtime_for(OpenAIRuntime)
            end, emitted = run(next_runtime, with_snapshot(next_runtime, records, {"openai": saved}, 2))
            self.assertEqual(end, Final(False, "session_unavailable"))
            self.assertFalse(next_runtime.transport.requests)
            self.assertFalse(emitted)

    def test_explicit_native_clock_projects_once_but_required_native_opaque_refuses(self):
        records = []
        append(records, 1, "user", text=FIRST)
        output = [{"type": "text", "text": "native-answer"}]
        public = [{"type": "assistant", "text": "native-answer"}]
        capture = NativeCapture(model="native-model", projected_prefix={"system": "policy", "tools": [], "messages": [
            {"role": "user", "content": FIRST}, {"role": "system", "content": FIRST}]},
            source_response={"content": output}, context_updates=({"turn": 1, "text": FIRST},),
            context_bindings=({"turn": 1, "user_message_index": 0, "update_message_index": 1},))
        segment = private_segment(provider="anthropic", runtime="claude-code-local",
            wire_format="native-fixture", source_id="fixture-source", compatible_runtimes=("claude-code-local",),
            response={"anchor": 1, "public": public, "output": output}, complete=True)
        append(records, 1, "private_segment", segment=segment, capture=capture.to_dict())
        append(records, 1, "end", status="completed", history=public)
        records[-1]["history_evidence"] = history_evidence(records, turn=1, source_id="fixture-capture",
                                                          complete=True, segment_sequences=(2,))
        append(records, 2, "user", text="actual-current-user")
        runtime = runtime_for(OpenAIRuntime, reply("openai", ["answer"]))
        req = with_snapshot(runtime, records, {}, 2)
        self.assertTrue(req.snapshot.complete, req.snapshot.issues)
        with patch.object(assistant_mode, "context_update", return_value=SECOND):
            end, events = run(runtime, req)
        self.assertTrue(end.ok)
        native = runtime.transport.requests[0]["input"]
        self.assertEqual(native[1:3], [{"role": "user", "content": FIRST}, {"role": "developer", "content": FIRST}])
        self.assertEqual(state_of(events)["context_updates"], [{"turn": 1, "text": FIRST}, {"turn": 2, "text": SECOND}])
        # Same source now explicitly requires the API target: it cannot drop it.
        segment.update(provider="openai", wire_format="responses-v1", compatible_runtimes=["openai-api"],
                       required_runtimes=["openai-api"])
        records[2]["history_evidence"] = history_evidence(records[:3], turn=1, source_id="fixture-capture",
                                                         complete=True, segment_sequences=(2,))
        runtime = runtime_for(OpenAIRuntime)
        end, _ = run(runtime, with_snapshot(runtime, records, {}, 2))
        self.assertEqual(end, Final(False, "session_unavailable"))
        self.assertFalse(runtime.transport.requests)

    def test_conflicting_owned_clock_and_dropped_selected_source_refuse_before_http(self):
        runtime, records = runtime_for(AnthropicRuntime, reply("anthropic", ["answer"])), []
        append(records, 1, "user", text="a question")
        _, events = run(runtime)
        settle(records, 1, events)
        append(records, 2, "user", text="next")
        saved = state_of(events)
        for mutation in ("conflict", "dropped"):
            changed = copy.deepcopy(saved)
            if mutation == "conflict":
                changed["context_updates"][0]["text"] = "different-clock"
            next_runtime = runtime_for(AnthropicRuntime)
            req = with_snapshot(next_runtime, records, {"anthropic": changed}, 2)
            if mutation == "dropped":
                req = replace(req, continuation=None)
            end, _ = run(next_runtime, req)
            self.assertEqual(end, Final(False, "session_unavailable"))
            self.assertFalse(next_runtime.transport.requests)

    def test_failed_request_and_cancelled_write_snapshot_coverage_preserves_facts(self):
        from packages.agent.runtimes.base import Cancellation
        for cls in (OpenAIRuntime, AnthropicRuntime):
            for status in ("failed", "cancelled"):
                records, cancel, registry = [], Cancellation(), Mock()
                registry.begin.return_value.wait.return_value = {"status": "ok", "written": True}
                script = ProviderError() if status == "failed" else reply(cls.provider, [opaque(cls.provider),
                                                                           ("write", "probe_write", {})])
                runtime = runtime_for(cls, script, registry=registry)
                append(records, 1, "user", text="a question")
                _, events = run(runtime, with_snapshot(runtime, records, {}, 1), cancel=cancel,
                                event=lambda e: cancel.cancel() if isinstance(e, ToolResult) else None)
                settle(records, 1, events, status)
                saved = state_of(events)
                self.assertEqual(wire.validate_source(cls.provider, build_context(records), saved)["covered_turns"], [1])
                append(records, 2, "user", text="continue")
                next_registry = Mock()
                second = runtime_for(cls, reply(cls.provider, ["continued"]), registry=next_registry)
                end, _ = run(second, with_snapshot(second, records, {cls.provider: saved}, 2))
                self.assertTrue(end.ok)
                next_registry.begin.assert_not_called()
                sent = json.dumps(second.transport.requests)
                self.assertIn(status, sent)
                if status == "cancelled":
                    self.assertIn("written", sent)
                    self.assertIn("opaque-exact", sent)
                    registry.begin.assert_called_once()
                # Even otherwise covered API history cannot hide a native start.
                changed = copy.deepcopy(records)
                changed.insert(-2, {"turn": 1, "type": "native_tool_start", "call_id": "unmatched-private"})
                for seq, entry in enumerate(changed, 1):
                    entry["seq"] = seq
                blocked = runtime_for(cls)
                end, _ = run(blocked, with_snapshot(blocked, changed, {cls.provider: saved}, 2))
                self.assertEqual(end, Final(False, "session_unavailable"))
                self.assertFalse(blocked.transport.requests)

    def test_late_foreign_clock_cannot_be_inserted_into_existing_signed_prefix(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            records = []
            append(records, 1, "user", text="earlier user")
            append(records, 1, "end", status="failed")
            append(records, 2, "user", text="a question")
            runtime = runtime_for(cls, reply(cls.provider, [opaque(cls.provider), "answer"]))
            _, events = run(runtime, replace(request(runtime, build_context(records)), turn=2))
            settle(records, 2, events)
            append(records, 3, "user", text="next")
            saved = state_of(events)
            before = json.dumps(saved)
            with self.assertRaises(ProviderError), patch.object(assistant_mode, "context_update") as clock:
                wire.initial(cls.provider, build_context(records), saved, target=saved["target"],
                             bootstrap=saved["bootstrap"], turn=3, context_update=assistant_mode.context_update,
                             owned_context_updates=[{"turn": 1, "text": "late-owned-context"}])
            clock.assert_not_called()
            self.assertEqual(json.dumps(saved), before)


if __name__ == "__main__":
    unittest.main()
