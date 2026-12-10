"""Authoritative loader pairs survive history delivery without replay or truncation."""
import copy
import datetime
import json
from pathlib import Path
import shutil
import unittest
import uuid
from unittest.mock import Mock, patch

from packages.agent import assistant_mode
from packages.agent.api import AnthropicRuntime, OpenAIRuntime, wire
from packages.agent.api.transport import ProviderError
from packages.agent.context import ContextLimitExceeded, build_context, history_evidence, public_history
from packages.agent.runtimes.base import Final, ManagedRequest, NativeCapture
from packages.agent.store import Store
from packages.agent.tests.test_api_loop import run, runtime_for
from packages.domain_api import generate, invoke

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "history-visibility-tests"


class VisibilityHistoryTests(unittest.TestCase):
    def setUp(self):
        self.root = ROOT / uuid.uuid4().hex
        self.store = Store(self.root)
        self.addCleanup(shutil.rmtree, self.root)
        self.cid = self.store.create("anthropic-api", "model", "high")["id"]

    def seed(self):
        self.store.append(self.cid, 1, "user", text="Load the requested instructions")
        exchange = []
        for skill, outcome in (("weather", "completed"), ("meeting-scheduling", "completed"),
                               ("place-info", "failed"), ("route-planning", "uncertain")):
            call = {"type": "tool_call", "call_id": "load-" + skill, "name": "expand_skill_details",
                    "arguments": {"name": skill}}
            result = {"type": "tool_result", "call_id": call["call_id"], "outcome": outcome,
                      "result": generate.skill_text(skill) if outcome == "completed" else
                      {"status": "error"} if outcome == "failed" else None}
            for entry in (call, result):
                self.store.append(self.cid, 1, entry["type"], **{k: v for k, v in entry.items() if k != "type"})
            exchange.extend((call, result))
        exchange.append({"type": "assistant", "text": "Loaded."})
        records = self.store.records(self.cid)
        ending = {"status": "completed", "reply": "Loaded.", "history": exchange}
        pending = {"seq": records[-1]["seq"] + 1, "turn": 1, "type": "end", **ending}
        evidence = history_evidence([*records, pending], turn=1, source_id="fixture-captured-history",
                                    complete=True, segment_sequences=())
        self.store.append(self.cid, 1, "end", **ending, history_evidence=evidence)
        return public_history(self.store.records(self.cid))

    def assert_visible(self, public):
        loaded = wire.loaded_skills(public)
        self.assertEqual(set(loaded), {"weather", "meeting-scheduling"})
        definitions = invoke.visible_definitions(loaded)
        self.assertEqual({d["name"] for d in definitions},
                         {"expand_skill_details", "weather", "gmail", "calendar", "calendar_write"})
        return definitions

    def test_snapshot_restart_restore_and_backend_change_preserve_successful_loader_pairs(self):
        original_public = self.seed()
        self.assert_visible(original_public)
        self.store.append(self.cid, 2, "user", text="Continue this conversation")
        records = self.store.records(self.cid)
        with patch.object(invoke.Registry, "begin", side_effect=AssertionError("history must never execute")):
            for provider in ("anthropic", "openai"):
                self.store.set_settings(self.cid, "model", "high", runtime=provider + "-api")
                restarted = Store(self.root)
                snapshot = restarted.snapshot(self.cid, provider=provider, runtime=provider + "-api",
                                              wire_format=wire.PROTOCOLS[provider], through_turn=1)
                self.assertTrue(snapshot.complete, snapshot.issues)
                self.assertEqual(snapshot.public_history, original_public)
                self.assert_visible(snapshot.public_history)
                history = [*snapshot.public_history, *snapshot.current_exchange]
                bootstrap = wire.bootstrap(provider, "unchanged policy")
                bootstrap_before = copy.deepcopy(bootstrap)
                target = {"model": "model", "protocol": wire.PROTOCOLS[provider]}
                public, native, continuation = wire.initial(
                    provider, history, None, target=target, bootstrap=bootstrap, turn=2,
                    context_update=lambda: "Current date and time (UTC): 2026-12-10T01:02:03Z")
                self.assert_visible(public)
                restarted.set_continuation(self.cid, provider, continuation)
                saved = Store(self.root).continuation(self.cid, provider)
                restored, restored_input, restored_source = wire.initial(
                    provider, history, saved, target=target, bootstrap=bootstrap, turn=2,
                    context_update=Mock(side_effect=AssertionError("saved turn clock must be reused")))
                self.assertEqual(restored, public)
                self.assertEqual(restored_input, native)
                self.assertEqual(restored_source, saved)
                self.assertEqual(bootstrap, bootstrap_before)
                self.assertEqual([d["name"] for d in bootstrap["tools"]], ["expand_skill_details"])
                self.assert_visible(restored)
                for skill in ("weather", "meeting-scheduling"):
                    self.assertEqual(next(e["result"] for e in restored
                                          if e["type"] == "tool_result" and e["call_id"] == "load-" + skill),
                                     generate.skill_text(skill))
        self.assertEqual(self.store.records(self.cid), records)
        fresh = self.store.create("openai-api", "model", "high")["id"]
        self.store.append(fresh, 1, "user", text="A separate conversation")
        fresh_history = public_history(self.store.records(fresh))
        self.assertEqual(wire.loaded_skills(fresh_history), ())
        self.assertEqual([d["name"] for d in invoke.visible_definitions(wire.loaded_skills(fresh_history))],
                         ["expand_skill_details"])

    def test_late_import_restores_loader_pair_without_rewriting_historical_tools(self):
        self.store.append(self.cid, 1, "user", text="Read weather instructions")
        self.store.append(self.cid, 1, "end", status="completed", reply="Loaded.")
        self.store.append(self.cid, 2, "user", text="Continue")
        call = {"type": "tool_call", "call_id": "original-loader-id", "name": "expand_skill_details",
                "arguments": {"name": "weather"}}
        result = {"type": "tool_result", "call_id": call["call_id"], "outcome": "completed",
                  "result": generate.skill_text("weather")}
        reply = {"type": "assistant", "text": "Loaded."}
        first_output = [{"type": "tool_use", "id": call["call_id"], "name": call["name"], "input": call["arguments"]}]
        messages = [{"role": "user", "content": "Read weather instructions"}]
        captures = []
        for index, (anchor, projected, output, loaded) in enumerate((
                (1, [call], first_output, ()),
                (3, [reply], [{"type": "text", "text": "Loaded."}], ("weather",)))):
            prefix = {"system": "historical policy", "tools": invoke.visible_definitions(loaded),
                      "messages": copy.deepcopy(messages)}
            capture = NativeCapture(model="historical-model", projected_prefix=prefix,
                                    source_response={"content": output})
            record = self.store.append_private_segment(
                self.cid, 2, provider="anthropic", runtime="claude-code-local", wire_format="anthropic-native-v1",
                source_id=f"original-response-{index}", compatible_runtimes=("claude-code-local",),
                response={"anchor": anchor, "public": projected, "output": output}, complete=True,
                source_turn=1, capture=capture)
            captures.append(record)
            messages.extend([{"role": "assistant", "content": first_output},
                             {"role": "user", "content": [{"type": "tool_result", "tool_use_id": call["call_id"],
                                                          "content": result["result"], "is_error": False}]}])
        prior_records = self.store.records(self.cid)
        entries = [{"type": "user", "text": "Read weather instructions"}, call, result, reply,
                   {"type": "turn_end", "status": "completed"}]
        with patch.object(invoke.Registry, "begin", side_effect=AssertionError("imports must never execute")):
            self.store.import_public_history(
                self.cid, target_turn=1, source_id="proven-loader-source", entries=tuple(entries),
                capture_sequences=tuple(r["seq"] for r in captures), through_seq=prior_records[-1]["seq"])
            evidence = history_evidence(self.store.records(self.cid), turn=1, source_id="proven-loader-source",
                                        complete=True, segment_sequences=tuple(r["seq"] for r in captures))
            self.store.attest_history(self.cid, 1, evidence)
            snapshot = Store(self.root).snapshot(
                self.cid, provider="openai", runtime="openai-api", wire_format="responses-v1", through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(wire.loaded_skills(snapshot.public_history), ("weather",))
        self.assertEqual([e for e in snapshot.public_history if e["type"] in ("tool_call", "tool_result")],
                         [{"turn": 1, **call}, {"turn": 1, **result}])
        self.assertEqual(snapshot.source_private_segments, captures)
        self.assertEqual([d["name"] for d in captures[0]["capture"]["projected_prefix"]["tools"]],
                         ["expand_skill_details"])
        self.assertEqual({d["name"] for d in captures[1]["capture"]["projected_prefix"]["tools"]},
                         {"expand_skill_details", "weather"})
        self.assertEqual(self.store.records(self.cid)[:len(prior_records)], prior_records)

    def test_complete_visible_schemas_reach_budget_callback_and_context_refusal_keeps_history(self):
        self.seed()
        self.store.append(self.cid, 2, "user", text="Keep the complete prior conversation")
        records = self.store.records(self.cid)
        before = copy.deepcopy(records)
        expected = invoke.visible_definitions(("weather", "meeting-scheduling"))
        for runtime_class in (OpenAIRuntime, AnthropicRuntime):
            provider = runtime_class.provider
            bootstrap = wire.bootstrap(provider, "policy")
            seen = []
            # Synthetic provider-counter result tests the existing exact-counter
            # seam; it is not a byte estimate or a production tokenizer.
            provider_count = Mock(return_value=101)

            def counter(public):
                payload = wire.payload(provider, "model", "high", wire.history_input(provider, public),
                                       bootstrap, 50, tools=wire.visible_tools(provider, public))
                seen.append(payload)
                return provider_count(payload)

            with self.assertRaises(ContextLimitExceeded):
                build_context(records, max_input_tokens=100, count_tokens=counter)
            self.assertEqual(provider_count.call_args.args[0], seen[0])
            for tool in seen[0]["tools"]:
                source = next(d for d in expected if d["name"] == tool["name"])
                self.assertEqual(tool["parameters" if provider == "openai" else "input_schema"], source["input_schema"])
            self.assertEqual({d["name"] for d in seen[0]["tools"]}, {d["name"] for d in expected})
            registry = Mock()
            runtime = runtime_for(runtime_class, ProviderError("context_limit_exceeded"), registry=registry)
            model = runtime.catalog[0]
            request = ManagedRequest(self.cid, 2, runtime.name, model.id, model.default_effort, public_history(records))
            outcome, _ = run(runtime, request)
            self.assertEqual(outcome, Final(False, "context_limit_exceeded"))
            registry.begin.assert_not_called()
            sent = runtime.transport.requests[0]
            self.assertEqual(sent["tools"], seen[0]["tools"])
            sent_input = sent["input" if provider == "openai" else "messages"]
            self.assertIn(json.dumps(generate.skill_text("weather"), ensure_ascii=False),
                          json.dumps(sent_input, ensure_ascii=False))
            self.assertEqual(public_history(records), request.history)
        self.assertEqual(self.store.records(self.cid), before)

    def test_logical_utc_clock_is_after_actual_user_and_restores_without_new_clock(self):
        now = datetime.datetime(2026, 12, 9, 17, 2, 3, tzinfo=datetime.timezone(datetime.timedelta(hours=-8)))
        clock = assistant_mode.context_update(now=now)
        self.assertEqual(clock, "Current date and time (UTC): 2026-12-10T01:02:03Z\n")
        for provider in ("openai", "anthropic"):
            history = [{"turn": 1, "type": "user", "text": "Add an event tomorrow at 10:00."}]
            bootstrap = wire.bootstrap(provider, "policy")
            target = {"model": "model", "protocol": wire.PROTOCOLS[provider]}
            public, native, source = wire.initial(provider, history, None, target=target, bootstrap=bootstrap,
                                                   turn=1, context_update=lambda: clock)
            self.assertEqual(native[-2:], [{"role": "user", "content": history[0]["text"]},
                                           {"role": "developer" if provider == "openai" else "system", "content": clock}])
            restored_public, restored_input, restored_source = wire.initial(
                provider, history, json.loads(json.dumps(source)), target=target, bootstrap=bootstrap, turn=1,
                context_update=Mock(side_effect=AssertionError("historical clock must not be regenerated")))
            self.assertEqual((restored_public, restored_input, restored_source), (public, native, source))


if __name__ == "__main__":
    unittest.main()
