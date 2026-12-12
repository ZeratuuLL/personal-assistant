"""CLI public-fact consumer contract; scripted API transport, never a provider."""
import copy
import json
import os
import sys
import unittest
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock, patch

from packages.agent import assistant_mode
from packages.agent.api import AnthropicRuntime, OpenAIRuntime, wire
from packages.agent.context import build_context, build_history_snapshot, history_digest, history_evidence
from packages.agent.runtimes.base import Final
from packages.agent.store import Store
from packages.agent.tests.test_api_loop import reply, request, run, runtime_for
from packages.agent.tests.test_api_prefix import state_of
from packages.agent.tests import test_runtime_bindings as bindings


OLD_CLOCK = "Current date and time (UTC): 2026-12-12T23:30:00Z\n"
NEW_CLOCK = "Current date and time (UTC): 2026-12-13T00:30:00Z\n"


def fixture(runtime="claude-code-local"):
    """Consumer unit fixture, not a claim of Store producer validation."""
    public = [
        {"turn": 1, "type": "user", "text": "weather question"},
        {"turn": 1, "type": "tool_call", "call_id": "load", "name": "expand_skill_details",
         "arguments": {"name": "weather"}},
        {"turn": 1, "type": "tool_result", "call_id": "load", "result": "full authored skill",
         "outcome": "completed"},
        {"turn": 1, "type": "native_tool_attempt", "call_id": "native-only", "name": "weather",
         "arguments": {"count": 1, "flag": True, "nested": [None, 1.5]}},
        {"turn": 1, "type": "native_tool_result", "call_id": "native-only",
         "content": [{"type": "text", "text": "No such tool available: weather"}], "is_error": True},
        {"turn": 1, "type": "assistant", "text": "saved answer"},
    ]
    refs = [{"seq": 2, "turn": 1, "type": "launch", "digest": "a" * 64},
            {"seq": 10, "turn": 1, "type": "end", "digest": "b" * 64}]
    fact = {"version": 1, "turn": 1, "runtime": runtime,
            "launch_ref": {"seq": 2, "digest": "a" * 64},
            "end_ref": {"seq": 10, "digest": "b" * 64},
            "terminal_source_digest": "c" * 64,
            "public_digest": history_digest(public), "clock_digest": history_digest(OLD_CLOCK)}
    document = {"cli_public_sources": [fact], "public_history": public, "source_records": refs,
                "history_through_turn": 1, "owned_context_updates": [{"turn": 1, "text": OLD_CLOCK}],
                "source_continuations": {}, "private_segments": [],
                "issues": ["turn:1:capture_incomplete"]}
    return document, [*copy.deepcopy(public), {"turn": 2, "type": "user", "text": "one hour later?"}]


def snapshot(document):
    return SimpleNamespace(**copy.deepcopy(document), complete=False,
                           payload=wire.encoded(document).encode(), digest=history_digest(document))


class CLIAPIConsumerTests(unittest.TestCase):
    source_runtime = "claude-code-local"

    def fixture(self):
        return fixture(self.source_runtime)

    def test_both_targets_keep_exact_inert_attempts_clock_and_loaded_definitions_without_replay(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            with self.subTest(provider=cls.provider):
                doc, history = self.fixture()
                snap = snapshot(doc)
                registry = Mock()
                runtime = runtime_for(cls, reply(cls.provider, ["new answer"]), registry=registry)
                req = replace(request(runtime, history), turn=2, snapshot=snap)
                with patch.object(assistant_mode, "context_update", return_value=NEW_CLOCK):
                    final, events = run(runtime, req)
                self.assertEqual(final, Final(True))
                registry.begin.assert_not_called()
                sent = runtime.transport.requests[0]
                native = sent["input" if cls.provider == "openai" else "messages"]
                inert = [json.loads(x["content"]) for x in native if isinstance(x.get("content"), str)
                         and x["content"].startswith('{"type":"native_tool_')]
                self.assertEqual(inert, [{k: v for k, v in e.items() if k != "turn"}
                                         for e in history if e["type"].startswith("native_tool_")])
                self.assertIs(type(inert[0]["arguments"]["count"]), int)
                self.assertIs(type(inert[0]["arguments"]["flag"]), bool)
                self.assertEqual([x["name"] for x in sent["tools"]], ["expand_skill_details", "weather"])
                self.assertEqual(sum(x.get("content") == OLD_CLOCK for x in native), 1)
                self.assertEqual(sum(x.get("content") == NEW_CLOCK for x in native), 1)
                self.assertFalse(snap.complete)
                self.assertEqual(snap.issues, ["turn:1:capture_incomplete"])
                saved = state_of(events)
                before = copy.deepcopy(saved)
                restored = wire.validate_source(cls.provider, history + [
                    {"turn": 2, "type": "assistant", "text": "new answer"}], saved)
                self.assertEqual(restored["input"][:len(native)], native)
                self.assertEqual(saved, before)

    def test_renderer_preserves_order_multiplicity_and_never_makes_native_function_frames(self):
        _, history = self.fixture()
        entries = [history[3], history[4], history[3], history[4]]
        for provider in ("openai", "anthropic"):
            items = wire.history_input(provider, entries)
            self.assertEqual([json.loads(x["content"]) for x in items], entries)
            self.assertTrue(all(set(x) == {"role", "content"} and x["role"] == "user" for x in items))

    def assert_refused(self, doc, history, *, alter_snapshot=None):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            runtime = runtime_for(cls, reply(cls.provider, ["must not run"]), registry=Mock())
            snap = snapshot(doc)
            if alter_snapshot:
                alter_snapshot(snap)
            final, events = run(runtime, replace(request(runtime, history), turn=2, snapshot=snap))
            self.assertEqual(final, Final(False, "session_unavailable"))
            self.assertFalse(runtime.transport.requests)
            runtime.registry.begin.assert_not_called()
            self.assertFalse(events)

    def test_missing_duplicate_foreign_or_malformed_fact_refuses(self):
        changes = [lambda d: d.update(cli_public_sources=[]),
                   lambda d: d["cli_public_sources"].append(copy.deepcopy(d["cli_public_sources"][0])),
                   lambda d: d["cli_public_sources"][0].update(version=True),
                   lambda d: d["cli_public_sources"][0].update(turn=True),
                   lambda d: d["cli_public_sources"][0].update(turn=2),
                   lambda d: d["cli_public_sources"][0].update(runtime="unknown-native"),
                   lambda d: d["cli_public_sources"][0].update(extra="untrusted"),
                   lambda d: d["cli_public_sources"][0].update(terminal_source_digest="unknown")]
        for change in changes:
            doc, history = self.fixture()
            change(doc)
            with self.subTest(change=changes.index(change)):
                self.assert_refused(doc, history)

    def test_source_reference_change_missing_duplicate_type_or_order_refuses(self):
        for change in (lambda d: d["source_records"][0].update(digest="d" * 64),
                       lambda d: d["source_records"].pop(),
                       lambda d: d["source_records"].append(copy.deepcopy(d["source_records"][0])),
                       lambda d: d["cli_public_sources"][0]["launch_ref"].update(seq=True),
                       lambda d: d["source_records"][0].update(type="native_cli_observation"),
                       lambda d: d["cli_public_sources"][0].update(end_ref={"seq": 10, "digest": "e" * 64})):
            doc, history = self.fixture()
            change(doc)
            self.assert_refused(doc, history)

    def test_public_type_order_multiplicity_and_clock_mutations_refuse(self):
        for change in (lambda h: h[3]["arguments"].update(count=True),
                       lambda h: h[4].update(is_error=1),
                       lambda h: h.reverse(), lambda h: h.insert(3, copy.deepcopy(h[3])),
                       lambda h: h[3].update(name="different")):
            doc, history = self.fixture()
            change(history)
            self.assert_refused(doc, history)
        for change in (lambda d: d["owned_context_updates"][0].update(text=NEW_CLOCK),
                       lambda d: d["owned_context_updates"].clear(),
                       lambda d: d["owned_context_updates"].append(copy.deepcopy(d["owned_context_updates"][0])),
                       lambda d: d["public_history"][3]["arguments"].update(count=True)):
            doc, history = self.fixture()
            change(doc)
            self.assert_refused(doc, history)

    def test_fact_does_not_discharge_other_turn_private_unknown_or_incomplete_requirements(self):
        for issue in ("turn:2:capture_incomplete", "turn:1:capture_evidence_missing",
                      "turn:1:unsettled_or_ambiguous", "segment:5:incompatible_private_material",
                      "segment:5:capture_incomplete", "continuation:anthropic:invalid_v3_source"):
            doc, history = self.fixture()
            doc["issues"].append(issue)
            self.assert_refused(doc, history)
        doc, history = self.fixture()
        doc["private_segments"] = [{"response": {"opaque": "required original state"}}]
        self.assert_refused(doc, history)

    def test_payload_mutation_and_selected_api_state_mismatch_refuse(self):
        doc, history = self.fixture()
        self.assert_refused(doc, history, alter_snapshot=lambda s: setattr(s, "digest", "f" * 64))
        for provider in ("openai", "anthropic"):
            doc, history = self.fixture()
            doc["source_continuations"][provider] = {"version": 2, "responses": []}
            with self.assertRaises(wire.ProviderError):
                wire.snapshot_context(snapshot(doc), history, provider=provider, continuation=None)


class CodexAPIConsumerTests(CLIAPIConsumerTests):
    source_runtime = "codex-local"


class CLIAPIStoreTests(bindings.BindingCase):
    complete_cli = bindings.CLIPublicSnapshotTests.complete_cli

    def target(self, cls):
        return {"provider": cls.provider, "runtime": cls.name, "wire_format": cls.history_wire_format}

    def test_actual_store_reopen_handoff_and_second_api_turn_keep_prefix_and_never_reexecute(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            with self.subTest(provider=cls.provider):
                conversation, saved = self.complete_cli()
                original = (self.store.root / "conversations" / conversation / "turns.jsonl").read_bytes()
                snap = self.store.snapshot(conversation, **self.target(cls))
                self.assertFalse(snap.complete)
                self.assertEqual(snap.issues, ("turn:1:capture_incomplete",))
                self.assertEqual(len(snap.cli_public_sources), 1)
                registry = Mock()
                api = self.runtime(cls, reply(cls.provider, ["first API answer"]), registry=registry)
                model = api.catalog[0]
                self.store.set_settings(conversation, model.id, model.default_effort, runtime=api.name)
                self.store = Store(self.ws.home)  # Fresh consumer state, same durable conversation.
                with patch.object(assistant_mode, "context_update", return_value=NEW_CLOCK):
                    outcome = self.finish(self.turns(lambda _: api).start(conversation, "follow up"))
                self.assertEqual(outcome[-1][0], "turn_completed", outcome)
                registry.begin.assert_not_called()
                field = "input" if cls.provider == "openai" else "messages"
                first = api.transport.requests[0][field]
                inert = [json.loads(row["content"]) for row in first
                         if isinstance(row.get("content"), str)
                         and row["content"].startswith('{"type":"native_tool_')]
                self.assertEqual([row["type"] for row in inert], ["native_tool_attempt", "native_tool_result"])
                self.assertEqual(inert[0]["name"], "weather")
                self.assertEqual(inert[0]["call_id"], inert[1]["call_id"])
                self.assertTrue(inert[1]["is_error"])
                self.assertEqual(inert[1]["content"], "No such tool: weather")
                self.assertEqual(sum(row.get("content") == bindings.CLI_CLOCK for row in first), 1)
                self.assertEqual(sum(row.get("content") == NEW_CLOCK for row in first), 1)
                self.assertEqual(self.store.records(conversation)[:len(saved)], saved)
                later = self.runtime(cls, reply(cls.provider, ["second API answer"]), registry=Mock())
                self.store = Store(self.ws.home)
                with patch.object(assistant_mode, "context_update", return_value="third-owned-clock"):
                    outcome = self.finish(self.turns(lambda _: later).start(conversation, "next follow up"))
                self.assertEqual(outcome[-1][0], "turn_completed", outcome)
                later.registry.begin.assert_not_called()
                self.assertEqual(later.transport.requests[0][field][:len(first)], first)
                after = (self.store.root / "conversations" / conversation / "turns.jsonl").read_bytes()
                self.assertEqual(after[:len(original)], original)

    def test_valid_completed_native_thinking_is_not_exported_as_api_signed_state(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            conversation, records = self.complete_cli(fault="opaque")
            snap = self.store.snapshot(conversation, **self.target(cls))
            runtime = self.runtime(cls, reply(cls.provider, ["API answer"]), registry=Mock())
            history = build_context(records) + [{"turn": 2, "type": "user", "text": "follow up"}]
            final, _ = run(runtime, replace(request(runtime, history), turn=2, snapshot=snap))
            self.assertEqual(final, Final(True))
            self.assertEqual(snap.private_segments, [])
            self.assertEqual(snap.source_continuations, {})
            field = "input" if cls.provider == "openai" else "messages"
            self.assertNotIn('"type": "thinking"', json.dumps(runtime.transport.requests[0][field]))
            runtime.registry.begin.assert_not_called()

    def test_actual_source_receipt_seal_session_types_order_clock_mutations_refuse_both_targets(self):
        _, saved = self.complete_cli()
        for damage in ("source", "receipt", "seal", "session", "proof_type", "order", "clock", "argument_type"):
            for cls in (OpenAIRuntime, AnthropicRuntime):
                with self.subTest(damage=damage, provider=cls.provider):
                    rows = copy.deepcopy(saved)
                    end = rows[-1]
                    launch = next(r for r in rows if r["type"] == "launch")
                    receipt = next(r for r in rows if r["type"] == "native_cli_input_accepted")
                    if damage == "source":
                        rows[0]["text"] = "changed user"
                    elif damage == "receipt":
                        receipt["message_id"] = "foreign-input"
                    elif damage == "seal":
                        next(r for r in rows if r["type"] == "admission_seal")["seal"]["drained"] = False
                    elif damage == "session":
                        receipt["session_id"] = "foreign-session"
                    elif damage == "proof_type":
                        end["native_cli_history"]["version"] = True
                    elif damage == "order":
                        i, j, _ = [i for i, r in enumerate(rows) if r["type"] == "native_cli_observation"]
                        rows[i], rows[j] = rows[j], rows[i]
                        rows[i]["seq"], rows[j]["seq"] = rows[j]["seq"], rows[i]["seq"]
                    elif damage == "argument_type":
                        frame = next(r for r in rows if r["type"] == "native_cli_observation")
                        frame["blocks"][0]["input"]["query"] = True
                    else:
                        launch["native_input"]["clock"] = NEW_CLOCK
                    end["history_evidence"] = history_evidence(rows, turn=1, source_id=launch["launch_id"],
                                                               complete=False, segment_sequences=())
                    snap = build_history_snapshot(rows, **self.target(cls))
                    self.assertEqual(snap.cli_public_sources, [])
                    runtime = self.runtime(cls, reply(cls.provider, ["must not run"]), registry=Mock())
                    history = build_context(rows) + [{"turn": 2, "type": "user", "text": "follow up"}]
                    self.assertEqual(run(runtime, replace(request(runtime, history), turn=2, snapshot=snap))[0],
                                     Final(False, "session_unavailable"))
                    self.assertFalse(runtime.transport.requests)
                    runtime.registry.begin.assert_not_called()

    def test_missing_unknown_opaque_and_real_stopped_turn_cannot_handoff(self):
        _, saved = self.complete_cli(fault="opaque")
        variants = []
        for replacement in ([], [{"type": "unsupported"}]):
            rows = copy.deepcopy(saved)
            next(r for r in rows if r["type"] == "native_cli_observation")["blocks"][:1] = replacement
            variants.append(rows)
        partial = bindings.ReceiptFixture("first", fault="partial")
        conversation = self.store.create(partial.name, "fixture", "high")["id"]
        turns = self.turns(lambda _: partial)
        stream = turns.start(conversation, "first")
        self.assertEqual(stream.get(timeout=5)[0], "turn_started")
        self.assertEqual(stream.get(timeout=5)[0], "text")
        self.assertTrue(turns.cancel(conversation))
        self.assertEqual(self.finish(stream)[-1][0], "turn_cancelled")
        variants.append(self.store.records(conversation))
        for rows in variants:
            for cls in (OpenAIRuntime, AnthropicRuntime):
                snap = build_history_snapshot(rows, **self.target(cls))
                self.assertFalse(snap.cli_public_sources)
                runtime = self.runtime(cls, reply(cls.provider, ["must not run"]), registry=Mock())
                history = build_context(rows) + [{"turn": 2, "type": "user", "text": "follow up"}]
                self.assertEqual(run(runtime, replace(request(runtime, history), turn=2, snapshot=snap))[0],
                                 Final(False, "session_unavailable"))
                self.assertFalse(runtime.transport.requests)
                runtime.registry.begin.assert_not_called()


class CodexAPIStoreTests(bindings.BindingCase):
    send_cli_turn = bindings.OrdinaryCLITests.send_cli_turn
    executable = bindings.OrdinaryCLITests.executable
    target = CLIAPIStoreTests.target

    def complete_codex(self):
        # Real registered CLI adapter, MCP, Registry, runner and Store; only the
        # vendor executable is scripted. The rejected call cannot reach a provider.
        script = bindings.SCRIPTED_CODEX_RESUME.replace(
            "assert not learned.isError and learned.content",
            "assert not learned.isError and learned.content\n"
            "                    rejected = await session.call_tool('weather', "
            "{'operation': 'day', 'latitude': 'wrong-type', 'longitude': -122.3, "
            "'timezone': 'America/Los_Angeles', 'date': '2025-07-04'})\n"
            "                    assert rejected.isError")
        self.executable("codex", script)
        conversation = self.store.create("codex-local", "synthetic-model", "high")["id"]
        with (patch.dict(os.environ, {"PATH": str(self.ws.bin) + os.pathsep + os.environ["PATH"],
                                     "PA_FIXTURE_VENDOR_THREAD": str(self.ws.stub_dir / conversation),
                                     "UV_OFFLINE": "1", "UV_PROJECT_ENVIRONMENT": sys.prefix}),
              patch.object(assistant_mode, "context_update", return_value=bindings.CLI_CLOCK)):
            self.assertIn("event: turn_completed", self.send_cli_turn(conversation, "first").text)
        return conversation, self.store.records(conversation)

    def test_completed_store_source_reopens_into_both_apis_without_replaying_failed_calls(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            with self.subTest(provider=cls.provider):
                conversation, saved = self.complete_codex()
                path = self.store.root / "conversations" / conversation / "turns.jsonl"
                prefix = path.read_bytes()
                self.store = Store(self.ws.home)
                snap = self.store.snapshot(conversation, **self.target(cls))
                self.assertFalse(snap.complete)
                self.assertEqual(snap.issues, ("turn:1:capture_incomplete",))
                self.assertEqual([fact["runtime"] for fact in snap.cli_public_sources], ["codex-local"])
                self.assertFalse(any(row["type"] == "native_cli_input_accepted" for row in saved))
                api = self.runtime(cls, reply(cls.provider, ["API answer"]), registry=Mock())
                model = api.catalog[0]
                self.store.set_settings(conversation, model.id, model.default_effort, runtime=api.name)
                with patch.object(assistant_mode, "context_update", return_value=NEW_CLOCK):
                    outcome = self.finish(self.turns(lambda _: api).start(conversation, "follow up"))
                self.assertEqual(outcome[-1][0], "turn_completed", outcome)
                api.registry.begin.assert_not_called()
                sent = api.transport.requests[0]
                field = "input" if cls.provider == "openai" else "messages"
                self.assertEqual([item["name"] for item in sent["tools"]], ["expand_skill_details", "weather"])
                self.assertEqual(sum(row.get("content") == bindings.CLI_CLOCK for row in sent[field]), 1)
                self.assertEqual(sum(row.get("content") == NEW_CLOCK for row in sent[field]), 1)
                failed = next(row for row in saved if row["type"] == "tool_result" and row["outcome"] == "failed")
                expected = wire.history_input(cls.provider, [failed])[0]
                self.assertIn(expected, sent[field])
                self.store = Store(self.ws.home)
                later = self.runtime(cls, reply(cls.provider, ["later answer"]), registry=Mock())
                with patch.object(assistant_mode, "context_update", return_value="third-owned-clock"):
                    self.assertEqual(self.finish(self.turns(lambda _: later).start(conversation, "later"))[-1][0],
                                     "turn_completed")
                later.registry.begin.assert_not_called()
                self.assertEqual(later.transport.requests[0][field][:len(sent[field])], sent[field])
                self.assertEqual(path.read_bytes()[:len(prefix)], prefix)

    def test_damaged_codex_source_transport_clock_and_uncertainty_refuse_both_apis(self):
        _, saved = self.complete_codex()
        for damage in ("source", "clock", "thread", "transport_type", "seal", "order", "argument_type",
                       "uncertain", "failed", "late", "unsupported"):
            rows = copy.deepcopy(saved)
            launch = next(row for row in rows if row["type"] == "launch")
            end = rows[-1]
            if damage == "source":
                rows[0]["text"] = "changed"
            elif damage == "clock":
                launch["codex_input"]["clock"] = NEW_CLOCK
            elif damage == "thread":
                end["codex_input_transport"]["thread_id"] = ""
            elif damage == "transport_type":
                end["codex_input_transport"]["version"] = True
            elif damage == "seal":
                next(row for row in rows if row["type"] == "admission_seal")["seal"]["drained"] = False
            elif damage == "order":
                call = next(i for i, row in enumerate(rows) if row["type"] == "tool_call")
                rows[call], rows[call + 1] = rows[call + 1], rows[call]
            elif damage == "argument_type":
                next(row for row in rows if row["type"] == "tool_call")["arguments"]["name"] = True
            elif damage == "uncertain":
                next(row for row in rows if row["type"] == "tool_result")["outcome"] = "uncertain"
            elif damage == "failed":
                end["status"] = "cancelled"
            elif damage == "late":
                rows.append({"seq": end["seq"] + 1, "turn": 1, "type": "stop", "status": "stopping"})
            else:
                next(row for row in rows if row["type"] == "native_cli_text")["type"] = "unknown-native"
            for cls in (OpenAIRuntime, AnthropicRuntime):
                with self.subTest(damage=damage, provider=cls.provider):
                    if damage == "unsupported":
                        # Lost visible-text provenance is refused by snapshot
                        # construction, before an API request can be prepared.
                        with self.assertRaisesRegex(ValueError, "reply and saved observations disagree"):
                            build_history_snapshot(rows, **self.target(cls))
                        continue
                    snap = build_history_snapshot(rows, **self.target(cls))
                    self.assertFalse(snap.cli_public_sources)
                    api = self.runtime(cls, reply(cls.provider, ["must not run"]), registry=Mock())
                    history = build_context(rows) + [{"turn": 2, "type": "user", "text": "follow up"}]
                    self.assertEqual(run(api, replace(request(api, history), turn=2, snapshot=snap))[0],
                                     Final(False, "session_unavailable"))
                    self.assertFalse(api.transport.requests)
                    api.registry.begin.assert_not_called()


if __name__ == "__main__":
    unittest.main()
