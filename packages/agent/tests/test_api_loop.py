"""Native wire fixtures prove app handling, not live undeclared-tool support."""
import copy
import json
import threading
import unittest
from dataclasses import replace
from decimal import Decimal
from unittest.mock import Mock, patch

from packages.agent.api import AnthropicRuntime, OpenAIRuntime
from packages.agent.api.models import MODELS
from packages.agent.api.transport import ProviderError
from packages.agent.credentials import ApiKey, ApiKeyRequired
from packages.agent.runtimes.base import (AssistantMessage, Cancellation, Continuation, Final,
                                         ManagedCallbacks, ManagedRequest, Text, ToolCall, ToolResult, Usage)
from packages.domain_api import definition, generate, invoke
from packages.domain_api.tests.test_dispatch import DispatchCase, PROBE

RUNTIMES = (OpenAIRuntime, AnthropicRuntime)


def reply(provider, parts, raw_usage=None):
    """Native SSE fixture sequence. Calls are (id, name, arguments); strings are text."""
    raw_usage = raw_usage or {"input_tokens": 100, "output_tokens": 10}
    if provider == "openai":
        events, output = [], []
        for i, part in enumerate(parts):
            if isinstance(part, str):
                events += [{"type": "response.output_text.delta", "output_index": i,
                            "content_index": 0, "delta": c} for c in (part[:2], part[2:])]
                item = {"id": f"message{i}", "type": "message", "status": "completed", "role": "assistant",
                        "content": [{"type": "output_text", "text": part, "annotations": []}]}
            elif isinstance(part, dict):
                item = part
            else:
                cid, name, arguments = part
                args = json.dumps(arguments)
                item = {"type": "function_call", "id": f"fc{i}", "status": "completed",
                        "call_id": cid, "name": name, "arguments": args}
                events.extend([{"type": "response.function_call_arguments.delta", "output_index": i,
                                "delta": args[:3]},
                               {"type": "response.function_call_arguments.delta", "output_index": i,
                                "delta": args[3:]}])
            output.append(item)
            events.append({"type": "response.output_item.done", "output_index": i, "item": item})
        return events + [{"type": "response.completed", "response": {"status": "completed",
                         "output": output, "usage": raw_usage}}]
    events = [{"type": "message_start", "message": {"role": "assistant", "content": [],
               "usage": {**raw_usage, "output_tokens": 1}}}]
    calls = False
    for i, part in enumerate(parts):
        if isinstance(part, str):
            block, deltas = {"type": "text", "text": ""}, [{"type": "text_delta", "text": part}]
        elif isinstance(part, dict):
            block, deltas = part, []
        else:
            cid, name, args = part
            calls = True
            value = json.dumps(args)
            block = {"type": "tool_use", "id": cid, "name": name, "input": {}}
            deltas = [{"type": "input_json_delta", "partial_json": p} for p in (value[:3], value[3:])]
        events.append({"type": "content_block_start", "index": i, "content_block": block})
        events.extend({"type": "content_block_delta", "index": i, "delta": d} for d in deltas)
        events.append({"type": "content_block_stop", "index": i})
    return events + [{"type": "message_delta", "delta": {"stop_reason": "tool_use" if calls else "end_turn"},
                      "usage": {"output_tokens": raw_usage["output_tokens"]}}, {"type": "message_stop"}]


class Scripted:
    def __init__(self, *scripts):
        self.scripts = list(scripts)
        self.requests = []

    def stream(self, provider, payload, key, cancel, on_event):
        self.requests.append(copy.deepcopy(payload))
        script = self.scripts.pop(0)
        if isinstance(script, Exception):
            raise script
        for event in script:
            on_event(copy.deepcopy(event))


def request(runtime, history=None, continuation=None):
    return ManagedRequest("a" * 32, 1, runtime.name, runtime.catalog[0].id, runtime.catalog[0].default_effort,
                          history or [{"type": "user", "text": "a question"}], continuation)


def run(runtime, req=None, cancel=None, event=None, tool=None, child=None):
    events = []
    def emit(value):
        events.append(value)
        if event:
            event(value)
    end = runtime.run(req or request(runtime), ManagedCallbacks(emit, tool or (lambda _: None),
                      child or (lambda _: None)), cancel or Cancellation())
    return end, events


def runtime_for(cls, *scripts, **kwargs):
    return cls(transport=Scripted(*scripts), key_loader=lambda _: ApiKey("fixture-key"),
               evidence=lambda *_: None, **kwargs)


class LoopTests(unittest.TestCase):
    def test_missing_key_no_transport_or_evidence_and_catalog_available(self):
        for cls in RUNTIMES:
            runtime = cls(transport=Mock(), key_loader=Mock(side_effect=ApiKeyRequired()), evidence=Mock())
            self.assertTrue(runtime.catalog)
            self.assertEqual(run(runtime)[0], Final(False, "api_key_required"))
            runtime.transport.stream.assert_not_called()
            runtime.evidence.assert_not_called()

    def test_key_reloaded_after_enrollment_without_runtime_restart(self):
        for cls in RUNTIMES:
            runtime = runtime_for(cls, reply(cls.provider, ["answer"]))
            runtime.key_loader = Mock(side_effect=[ApiKeyRequired(), ApiKey("replacement")])
            self.assertFalse(run(runtime)[0].ok)
            self.assertTrue(run(runtime)[0].ok)
            self.assertEqual(runtime.key_loader.call_count, 2)

    def test_exact_expansion_normal_definitions_and_ordered_history(self):
        for cls in RUNTIMES:
            provider = cls.provider
            runtime = runtime_for(cls, reply(provider, ["early", ("load", "expand_skill_details", {"name": "weather"})]),
                                  reply(provider, ["late"]))
            end, events = run(runtime)
            self.assertEqual(end, Final(True))
            self.assertFalse(any(isinstance(e, Final) for e in events))
            public = [e for e in events if isinstance(e, (AssistantMessage, ToolCall, ToolResult))]
            self.assertEqual([type(e) for e in public], [AssistantMessage, ToolCall, ToolResult, AssistantMessage])
            self.assertEqual(public[2].result, generate.skill_text("weather"))
            self.assertEqual("".join(e.text for e in events if isinstance(e, Text)), "earlylate")
            self.assertEqual([e.data for e in events if isinstance(e, Continuation)][-1]["responses"][0]["public"][0],
                             {"type": "assistant", "text": "early"})
            self.assertEqual([t["name"] for t in runtime.transport.requests[0]["tools"]], ["expand_skill_details"])
            self.assertEqual([t["name"] for t in runtime.transport.requests[1]["tools"]], ["expand_skill_details", "weather"])
            for payload in runtime.transport.requests:
                self.assertTrue(all(t["strict"] is False for t in payload["tools"]))
            second = runtime.transport.requests[1]
            if provider == "openai":
                self.assertEqual(second["input"][-1]["call_id"], "load")
                self.assertEqual(second["input"][-1]["output"], generate.skill_text("weather"))
                self.assertIs(second["store"], False)
                self.assertEqual(second["truncation"], "disabled")
                self.assertNotIn("previous_response_id", second)
            else:
                block = second["messages"][-1]["content"][0]
                self.assertEqual(block["tool_use_id"], "load")
                self.assertEqual(block["content"], generate.skill_text("weather"))

    def test_unknown_names_and_invalid_parameters_are_correlated_refusals(self):
        for cls in RUNTIMES:
            runtime = runtime_for(cls, reply(cls.provider, [("bad", "bash", {"command": "echo surprise"}),
                                   ("invalid", "expand_skill_details", {"name": "../weather"})]),
                                   reply(cls.provider, ["refused"]))
            end, events = run(runtime)
            self.assertTrue(end.ok)
            results = [e for e in events if isinstance(e, ToolResult)]
            self.assertEqual([e.call_id for e in results], ["bad", "invalid"])
            self.assertEqual([e.result["error"] for e in results], ["unsupported_operation", "invalid_parameter"])
            self.assertEqual([e.outcome for e in results], ["failed", "failed"])
            if cls.provider == "anthropic":
                self.assertEqual([b["tool_use_id"] for b in runtime.transport.requests[1]["messages"][-1]["content"]],
                                 ["bad", "invalid"])

    def test_partial_arguments_truncation_and_stream_error_never_dispatch(self):
        for cls in RUNTIMES:
            full = reply(cls.provider, [("x", "weather", {"operation": "day"})])
            variants = [full[:-1], full[:2], full[:-1] + [{"type": "error", "error": {"message": "secret"}}]]
            for events in variants:
                registry = Mock()
                runtime = runtime_for(cls, events, registry=registry)
                end, seen = run(runtime)
                self.assertFalse(end.ok)
                registry.begin.assert_not_called()
                self.assertTrue(all(not e.data["responses"] for e in seen if isinstance(e, Continuation)))

    def test_malformed_arguments_duplicate_ids_and_inconsistent_final_fail(self):
        for cls in RUNTIMES:
            for parts in [[("x", "weather", []), ("y", "weather", {})],
                          [("x", "weather", {}), ("x", "weather", {})]]:
                registry = Mock()
                runtime = runtime_for(cls, reply(cls.provider, parts), registry=registry)
                self.assertFalse(run(runtime)[0].ok)
                registry.begin.assert_not_called()
        script = reply("openai", ["answer"])
        script[-1]["response"]["output"] = []
        self.assertFalse(run(runtime_for(OpenAIRuntime, script))[0].ok)

    def test_opaque_continuation_exact_and_full_history_after_restart_and_handoff(self):
        for cls in RUNTIMES:
            opaque = ({"type": "reasoning", "id": "rs1", "summary": [], "encrypted_content": "opaque-exact"}
                      if cls.provider == "openai" else
                      {"type": "thinking", "thinking": "reasoning", "signature": "signed-exact"})
            runtime = runtime_for(cls, reply(cls.provider, [opaque, ("load", "expand_skill_details", {"name": "weather"})]),
                                  reply(cls.provider, ["answer"]))
            end, events = run(runtime)
            self.assertTrue(end.ok)
            continuation = next(e.data for e in reversed(events) if isinstance(e, Continuation))
            history = request(runtime).history + [
                {"type": "assistant", "text": e.text} if isinstance(e, AssistantMessage) else
                {"type": "tool_call", "call_id": e.call_id, "name": e.name, "arguments": e.arguments} if isinstance(e, ToolCall) else
                {"type": "tool_result", "call_id": e.call_id, "result": e.result, "outcome": e.outcome}
                for e in events if isinstance(e, (AssistantMessage, ToolCall, ToolResult))] + [{"type": "turn_end", "status": "completed"},
                       {"type": "user", "text": "长" * 1500 + "kept-random-marker"}]
            restart = runtime_for(cls, reply(cls.provider, ["next"]))
            self.assertTrue(run(restart, replace(request(restart, history, json.loads(json.dumps(continuation))), turn=2))[0].ok)
            payload = restart.transport.requests[0]
            native = payload["input"] if cls.provider == "openai" else payload["messages"]
            self.assertIn(opaque, native if cls.provider == "openai" else [b for m in native if isinstance(m["content"], list) for b in m["content"]])
            self.assertIn("长" * 1500, json.dumps(payload, ensure_ascii=False))
            self.assertIn("opaque-exact" if cls.provider == "openai" else "signed-exact", json.dumps(payload))
            other = AnthropicRuntime if cls is OpenAIRuntime else OpenAIRuntime
            switched = runtime_for(other, reply(other.provider, ["switched"]))
            self.assertTrue(run(switched, request(switched, history))[0].ok)
            sent = json.dumps(switched.transport.requests[0], ensure_ascii=False)
            self.assertNotIn("signed-exact", sent)
            self.assertNotIn("opaque-exact", sent)
            self.assertIn("kept-random-marker", sent)
            self.assertIn("answer", sent)

    def test_context_limit_then_larger_model_preserves_full_input_no_replay(self):
        for cls in RUNTIMES:
            small = replace(next(m for m in MODELS if m.provider == cls.provider), id="test-model-small",
                            context_tokens=4000, max_output_tokens=500)
            large = replace(small, id="test-model-large", context_tokens=8000)
            history = [{"type": "user", "text": "old"},
                       {"type": "tool_call", "call_id": "write1", "name": "probe_write", "arguments": {"operation": "write"}},
                       {"type": "tool_result", "call_id": "write1", "result": {"status": "ok"}, "outcome": "completed"},
                       {"type": "assistant", "text": "written"}, {"type": "turn_end", "status": "completed"},
                       {"type": "user", "text": "x" * 15000}]
            registry = Mock()
            runtime = runtime_for(cls, ProviderError("context_limit_exceeded"), reply(cls.provider, ["fits"]),
                                  models=[small, large], registry=registry)
            req = request(runtime, history)
            end, events = run(runtime, req)
            self.assertEqual(end, Final(False, "context_limit_exceeded"))
            saved = [e.data for e in events if isinstance(e, Continuation)][-1]
            with patch("packages.agent.assistant_mode.context_update", side_effect=AssertionError("must reuse saved turn clock")):
                self.assertTrue(run(runtime, replace(req, model=large.id, continuation=saved))[0].ok)
            before, after = runtime.transport.requests
            before["model"] = large.id
            self.assertEqual(before, after)
            registry.begin.assert_not_called()
            self.assertEqual(history[-1]["text"], "x" * 15000)

    def test_cancel_before_dispatch_or_after_result_prevents_next_call_and_http(self):
        for cls in RUNTIMES:
            for target in (ToolCall, ToolResult):
                cancel = Cancellation()
                registry = Mock()
                registry.begin.return_value.wait.return_value = {"status": "ok"}
                runtime = runtime_for(cls, reply(cls.provider, [("one", "probe", {}), ("two", "probe", {})]), registry=registry)
                end, events = run(runtime, cancel=cancel, event=lambda e: cancel.cancel() if isinstance(e, target) else None)
                self.assertFalse(end.ok)
                self.assertEqual(registry.begin.call_count, 0 if target is ToolCall else 1)
                self.assertEqual(len(runtime.transport.requests), 1)
                self.assertTrue(any(isinstance(e, Continuation) for e in events))
                self.assertIsInstance(events[-1], target)

    def test_failed_cancelled_and_crashed_writes_keep_complete_private_output_and_never_replay(self):
        from packages.agent.context import public_history
        for cls in RUNTIMES:
            for status in ("failed", "cancelled", "interrupted"):
                opaque = ({"type": "reasoning", "id": "r", "summary": [], "encrypted_content": "retain-exact"}
                          if cls.provider == "openai" else
                          {"type": "thinking", "thinking": "private thought", "signature": "retain-exact"})
                cancel = Cancellation()
                registry = Mock()
                registry.begin.return_value.wait.return_value = {"status": "ok", "data": {"written": True}}
                runtime = runtime_for(cls, reply(cls.provider, [opaque, "unsaved", ("write", "probe_write", {"operation": "write"}),
                                                                ("unstarted", "probe_write", {"operation": "write"})]),
                                      registry=registry)
                # A persisted ToolCall followed by a crash/stop has an uncertain
                # outcome. The second proposed call was never persisted/executed.
                _, events = run(runtime, cancel=cancel, event=lambda e: cancel.cancel() if isinstance(e, ToolCall) else None)
                private = [e.data for e in events if isinstance(e, Continuation)][-1]
                records = [{"turn": 1, "type": "user", "text": "a question"},
                           {"turn": 1, "type": "tool_call", "call_id": "write", "name": "probe_write", "arguments": {"operation": "write"}}]
                if status == "failed":
                    records.append({"turn": 1, "type": "tool_result", "call_id": "write", "outcome": "uncertain",
                                    "result": {"status": "error", "uncertain": True, "partial": {"written": True}}})
                records.extend([{"turn": 1, "type": "end", "status": status}, {"turn": 2, "type": "user", "text": "check previous action"}])
                history = public_history(records)
                self.assertFalse(any(e["type"] == "assistant" for e in history))
                next_registry = Mock()
                resumed = runtime_for(cls, reply(cls.provider, ["outcome uncertain"]), registry=next_registry)
                end, _ = run(resumed, replace(request(resumed, history, private), turn=2))
                self.assertTrue(end.ok)
                sent = json.dumps(resumed.transport.requests[0])
                self.assertIn("retain-exact", sent)
                self.assertIn("uncertain", sent)
                self.assertIn("not_executed", sent)
                self.assertIn(status, sent)
                if status == "failed":
                    self.assertIn("written", sent)
                next_registry.begin.assert_not_called()
                self.assertEqual(len(resumed.transport.requests), 1)

    def test_t15_loop_emits_cumulative_usage_and_unlisted_saved_model_cost_unknown(self):
        from packages.agent.tests.test_api_usage import counts
        for cls in RUNTIMES:
            model = replace(next(m for m in MODELS if m.provider == cls.provider),
                            rates={"input": Decimal(3), "read": Decimal(".30"), "write_30m": Decimal("3.75"),
                                   "write_5m": Decimal("3.75"), "output": Decimal(15)})
            raw = counts(cls.provider, 1200, 0, 1024 if cls.provider == "anthropic" else 0, 80)
            if cls.provider == "openai":
                raw["output_tokens_details"] = {"reasoning_tokens": 30}
            runtime = runtime_for(cls, reply(cls.provider, [("load", "expand_skill_details", {"name": "weather"})], raw),
                                  reply(cls.provider, ["answer"], counts(cls.provider, 300, 1024, 0, 150)), models=[model])
            end, events = run(runtime)
            self.assertTrue(end.ok)
            snapshots = [e.data for e in events if isinstance(e, Usage) and e.data.get("complete")]
            self.assertEqual([v["requests"] for v in snapshots], [1, 2])
            self.assertEqual(Decimal(snapshots[-1]["cost_usd"]),
                             Decimal(".0120972" if cls.provider == "anthropic" else ".0082572"))
            req = request(runtime)
            unknown = runtime_for(cls, reply(cls.provider, ["still works"], counts(cls.provider, 100, 0, 0, 10)), models=[])
            end, events = run(unknown, req)
            self.assertTrue(end.ok)
            self.assertIsNone([e.data for e in events if isinstance(e, Usage)][-1]["cost_usd"])

    def test_thinking_signature_deltas_and_malformed_json(self):
        script = reply("anthropic", [{"type": "thinking", "thinking": "", "signature": ""}, "answer"])
        script[2:2] = [{"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "thought"}},
                       {"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": "signature"}}]
        end, events = run(runtime_for(AnthropicRuntime, script))
        self.assertTrue(end.ok)
        private = [e.data for e in events if isinstance(e, Continuation)][-1]
        self.assertEqual(private["responses"][0]["output"][0],
                         {"type": "thinking", "thinking": "thought", "signature": "signature"})
        self.assertNotIn("thought", "".join(e.text for e in events if isinstance(e, Text)))
        for cls in RUNTIMES:
            script = reply(cls.provider, [("x", "weather", {})])
            if cls.provider == "openai":
                script[-1]["response"]["output"][0]["arguments"] = '{"bad"'
            else:
                script[2]["delta"]["partial_json"] = '{"bad"'
            registry = Mock()
            end, _ = run(runtime_for(cls, script, registry=registry))
            self.assertFalse(end.ok)
            registry.begin.assert_not_called()

    def test_partial_usage_never_claims_known_final_cost_and_provider_output_limit_fails(self):
        for cls in RUNTIMES:
            script = reply(cls.provider, ["partial"])
            if cls.provider == "anthropic":
                script = script[:-1]
            else:
                script[-1]["type"] = "response.incomplete"
                script[-1]["response"]["status"] = "incomplete"
            end, events = run(runtime_for(cls, script))
            self.assertFalse(end.ok)
            if cls.provider == "anthropic":
                self.assertIsNone([e.data for e in events if isinstance(e, Usage)][-1]["cost_usd"])
            self.assertFalse(any(isinstance(e, ToolCall) for e in events))
            self.assertTrue(all(not e.data["responses"] for e in events if isinstance(e, Continuation)))

    def test_private_history_envelope_never_reaches_request_and_foreign_continuation_fails(self):
        for cls in RUNTIMES:
            history = [{"type": "user", "text": "question", "private_path": "/machine/secret-path",
                        "pid": 123, "sink_token": "private-sink-token", "trace_id": "private-trace-id"}]
            runtime = runtime_for(cls, reply(cls.provider, ["answer"]))
            end, events = run(runtime, request(runtime, history))
            self.assertTrue(end.ok)
            payload = json.dumps(runtime.transport.requests)
            for value in ("/machine/secret-path", "private-sink-token", "private-trace-id"):
                self.assertNotIn(value, payload)
            private = [e.data for e in events if isinstance(e, Continuation)][-1]
            private["provider"] = "different"
            self.assertFalse(run(runtime, request(runtime, history, private))[0].ok)
            self.assertEqual(len(runtime.transport.requests), 1)

    def test_unpriced_openai_processing_tier_never_reports_standard_cost(self):
        script = reply("openai", ["answer"])
        script[-1]["response"]["service_tier"] = "priority"
        end, events = run(runtime_for(OpenAIRuntime, script))
        self.assertTrue(end.ok)
        self.assertIsNone([e.data for e in events if isinstance(e, Usage)][-1]["cost_usd"])

    def test_non_json_nan_function_argument_never_executes(self):
        script = reply("openai", [("x", "weather", {})])
        script[-1]["response"]["output"][0]["arguments"] = '{"value": NaN}'
        registry = Mock()
        self.assertFalse(run(runtime_for(OpenAIRuntime, script, registry=registry))[0].ok)
        registry.begin.assert_not_called()

    def test_stop_racing_settled_result_preserves_facts_without_next_action_or_reply(self):
        for cls in RUNTIMES:
            for value, expected in [({"status": "ok", "data": {"written": True}}, "completed"),
                                    ({"status": "error", "error": "cancelled", "uncertain": True,
                                      "partial": {"written": "maybe"}}, "uncertain"),
                                    ({"status": "error", "error": "cancelled", "partial": {"rows": 2}}, "cancelled")]:
                started, release, aborted = threading.Event(), threading.Event(), threading.Event()
                cancel, outcome = Cancellation(), []
                call = Mock()
                def wait():
                    started.set()
                    if not release.wait(3):
                        raise AssertionError("fixture result not released")
                    return copy.deepcopy(value)
                call.wait.side_effect = wait
                call.cancel.side_effect = aborted.set
                registry = Mock()
                registry.begin.return_value = call
                runtime = runtime_for(cls, reply(cls.provider, [("one", "probe_write", {"operation": "write"}),
                                                               ("two", "probe_write", {"operation": "write"})]), registry=registry)
                thread = threading.Thread(target=lambda: outcome.append(run(runtime, cancel=cancel)))
                thread.start()
                try:
                    self.assertTrue(started.wait(3))
                    cancel.cancel()
                    self.assertTrue(aborted.is_set())
                    release.set()
                    thread.join(3)
                    self.assertFalse(thread.is_alive())
                    end, events = outcome[0]
                    self.assertFalse(end.ok)
                    self.assertEqual([e for e in events if isinstance(e, ToolResult)], [ToolResult("one", value, expected)])
                    self.assertIsInstance(events[-1], ToolResult)
                    self.assertEqual(registry.begin.call_count, 1)
                    self.assertEqual(len(runtime.transport.requests), 1)
                    self.assertFalse(any(isinstance(e, (Text, AssistantMessage)) for e in events))
                finally:
                    cancel.cancel()
                    release.set()
                    thread.join(3)

    def test_provider_refusals_are_text_not_task_calls(self):
        script = reply("openai", ["cannot help"])
        for e in script:
            if e["type"] == "response.output_text.delta":
                e["type"] = "response.refusal.delta"
        item = script[-1]["response"]["output"][0]
        item["content"] = [{"type": "refusal", "refusal": "cannot help"}]
        runtime = runtime_for(OpenAIRuntime, script)
        end, events = run(runtime)
        self.assertTrue(end.ok)
        self.assertEqual([e.text for e in events if isinstance(e, AssistantMessage)], ["cannot help"])


class DomainLoopTests(DispatchCase):
    def setUp(self):
        super().setUp()
        self.trace_patch = patch("packages.domain_api.trace.record", return_value=False)
        self.trace_patch.start()
        self.addCleanup(self.trace_patch.stop)

    def test_real_registry_weather_executes_without_skill_load_for_both_providers(self):
        # Keep the maintained weather validation and substitute only its utility
        # with a local child fixture, so this never contacts a weather provider.
        fixture = json.loads((definition.DEFAULT_DIRECTORY / "weather.json").read_text())
        fixture["launcher"] = ["bin/fixture-tool"]
        fixture["command"] = ["emit", "--stdout", '{"locations":[{"name":"Cambridge"}]}', "$fields"]
        path = self.scratch / "definitions" / "weather.json"
        path.write_text(json.dumps(fixture))
        registry = invoke.Registry(definitions=definition.load_all(path.parent), root=self.root)
        arguments = {"operation": "search", "query": "Cambridge", "country": "US"}
        expected = {"status": "ok", "data": {"locations": [{"name": "Cambridge"}]}}
        for cls in RUNTIMES:
            runtime = runtime_for(cls, reply(cls.provider, [("preload/weather", "weather", arguments)]),
                                  reply(cls.provider, ["done"]), registry=registry)
            before, children = len(self.launches()), []
            end, events = run(runtime, child=children.append)
            self.assertTrue(end.ok)
            self.assertEqual(len(self.launches()) - before, 1)
            self.assertEqual([e for e in events if isinstance(e, ToolCall)],
                             [ToolCall("preload/weather", "weather", arguments)])
            self.assertEqual([e for e in events if isinstance(e, ToolResult)],
                             [ToolResult("preload/weather", expected, "completed")])
            self.assertEqual([child["call_id"] for child in children], ["preload/weather"])
            self.assertTrue(all([tool["name"] for tool in payload["tools"]] == ["expand_skill_details"]
                                for payload in runtime.transport.requests))
            second = runtime.transport.requests[1]
            if cls.provider == "openai":
                returned = second["input"][-1]
                self.assertEqual(returned["call_id"], "preload/weather")
                self.assertEqual(json.loads(returned["output"]), expected)
            else:
                returned = second["messages"][-1]["content"][0]
                self.assertEqual(returned["tool_use_id"], "preload/weather")
                self.assertEqual(json.loads(returned["content"]), expected)

    def test_real_registry_executes_before_and_after_loading_with_app_only_readiness(self):
        for cls in RUNTIMES:
            fixture = copy.deepcopy(PROBE)
            fixture["operations"]["read"]["fields"] = []
            fixture["operations"]["read"]["command"] = ["emit", "--stdout", 'PA_READY sign in in the opened tab\n{"facts":[1]}']
            path = self.scratch / "definitions" / "probe.json"
            path.write_text(json.dumps(fixture))
            args = {"operation": "read"}
            registry = invoke.Registry(definitions=definition.load_all(path.parent), root=self.root)
            runtime = runtime_for(cls, reply(cls.provider, [("first:public/id", "probe", args)]),
                                  reply(cls.provider, [("loader", "expand_skill_details", {"name": "weather"}),
                                                       ("second", "probe", args)]),
                                  reply(cls.provider, ["done"]), registry=registry)
            before = len(self.launches())
            children, app = [], []
            end, events = run(runtime, child=children.append, tool=app.append)
            self.assertTrue(end.ok)
            self.assertEqual(len(self.launches()) - before, 2)
            self.assertEqual(len(children), 2)
            self.assertTrue(all({"pid", "pgid", "call_id"} <= c.keys() for c in children))
            self.assertEqual(len([e for e in app if e["kind"] == "readiness"]), 2)
            results = [e.result for e in events if isinstance(e, ToolResult) and e.call_id != "loader"]
            self.assertEqual(results, [{"status": "ok", "data": {"facts": [1]}}] * 2)
            self.assertEqual([c["call_id"] for c in children], ["first:public/id", "second"])
            self.assertTrue(all(e["call_id"] in ("first:public/id", "second") for e in app))
            self.assertNotIn("PA_READY", str(runtime.transport.requests))
            self.assertNotIn("Sign in in the Chrome", str(runtime.transport.requests))
            for payload in runtime.transport.requests[1:]:
                if cls.provider == "openai":
                    model_results = [i["output"] for i in payload["input"] if i.get("type") == "function_call_output"]
                else:
                    model_results = [b["content"] for m in payload["messages"] if isinstance(m["content"], list)
                                     for b in m["content"] if b["type"] == "tool_result"]
                self.assertNotIn("PA_READY", str(model_results))
                self.assertNotIn("Sign in in the Chrome", str(model_results))

    def test_read_binding_cannot_write_and_invalid_parameters_execute_nothing(self):
        registry = invoke.Registry(definitions=self.definitions, root=self.root)
        for cls in RUNTIMES:
            runtime = runtime_for(cls, reply(cls.provider, [("wrong-effect", "probe", {"operation": "write"}),
                                  ("wrong-field", "probe", {"operation": "read", "exit_code": "invalid"})]),
                                  reply(cls.provider, ["refused"]), registry=registry)
            end, events = run(runtime)
            self.assertTrue(end.ok)
            self.assertEqual([e.result["error"] for e in events if isinstance(e, ToolResult)],
                             ["unsupported_operation", "invalid_parameter"])
            self.assertEqual(self.launches(), [])

    def test_native_wrong_type_rejection_is_returned_exactly_then_corrected_named_call_executes_once(self):
        rejection = {"status": "rejected", "error": "invalid_parameter", "parameter": "exit_code",
                     "message": "Invalid parameter: exit_code."}
        for cls in RUNTIMES:
            wrong = {"operation": "read", "exit_code": "0", "stdout_text": '{"facts":[1]}'}
            corrected = {**wrong, "exit_code": 0}
            registry = invoke.Registry(definitions=self.definitions, root=self.root)
            runtime = runtime_for(cls, reply(cls.provider, [("wrong-type-id", "probe", wrong)]),
                                  reply(cls.provider, [("corrected-id", "probe", corrected)]),
                                  reply(cls.provider, ["done"]), registry=registry)
            before = len(self.launches())
            end, events = run(runtime)
            self.assertTrue(end.ok)
            self.assertEqual(len(self.launches()) - before, 1)
            calls = [e for e in events if isinstance(e, ToolCall)]
            self.assertEqual([(e.call_id, e.name, e.arguments) for e in calls],
                             [("wrong-type-id", "probe", wrong), ("corrected-id", "probe", corrected)])
            results = [e for e in events if isinstance(e, ToolResult)]
            self.assertEqual(results[0], ToolResult("wrong-type-id", rejection, "failed"))
            self.assertEqual(results[1], ToolResult("corrected-id", {"status": "ok", "data": {"facts": [1]}}, "completed"))
            next_request = runtime.transport.requests[1]
            if cls.provider == "openai":
                outputs = [e for e in next_request["input"] if e.get("type") == "function_call_output"]
                self.assertEqual(outputs[0]["call_id"], "wrong-type-id")
                returned = outputs[0]["output"]
            else:
                outputs = [b for m in next_request["messages"] if isinstance(m["content"], list)
                           for b in m["content"] if b["type"] == "tool_result"]
                self.assertEqual(outputs[0]["tool_use_id"], "wrong-type-id")
                self.assertTrue(outputs[0]["is_error"])
                returned = outputs[0]["content"]
            self.assertEqual(json.loads(returned), {"result": rejection, "outcome": "failed"})
            for payload in runtime.transport.requests:
                self.assertEqual([tool["name"] for tool in payload["tools"]], ["expand_skill_details"])
                self.assertFalse(payload["tools"][0]["strict"])
            self.assertEqual(wrong["exit_code"], "0")
            self.assertIs(type(corrected["exit_code"]), int)

    def test_cancel_active_domain_call_stops_child_and_never_runs_second_call(self):
        cancel, started = Cancellation(), threading.Event()
        registry = invoke.Registry(definitions=self.definitions, root=self.root)
        runtime = runtime_for(OpenAIRuntime, reply("openai", [("slow", "probe_write", {"operation": "slow_write", "seconds": 20}),
                                                             ("next", "probe_write", {"operation": "write"})]), registry=registry)
        outcome = []
        def app_event(event):
            if event["kind"] == "progress" and event.get("stage") == "started":
                started.set()
        thread = threading.Thread(target=lambda: outcome.append(run(runtime, cancel=cancel, tool=app_event)))
        thread.start()
        try:
            self.assertTrue(started.wait(5))
            from packages.agent.tests.kit import wait_until
            wait_until(lambda: self.launches(), "fixture utility start")
            cancel.cancel()
            thread.join(5)
            self.assertFalse(thread.is_alive())
            self.assertFalse(outcome[0][0].ok)
            self.assertEqual(len(self.launches()), 1)
            self.assertEqual(len(runtime.transport.requests), 1)
            results = [e for e in outcome[0][1] if isinstance(e, ToolResult)]
            self.assertEqual(len(results), 1)
            self.assertEqual(results[0].call_id, "slow")
            self.assertEqual(results[0].outcome, "uncertain")
            self.assertTrue(results[0].result["uncertain"])
        finally:
            cancel.cancel()
            thread.join(5)


if __name__ == "__main__":
    unittest.main()
