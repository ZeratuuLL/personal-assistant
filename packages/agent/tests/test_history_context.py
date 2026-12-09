"""History storage and context boundary checks using isolated synthetic state."""
import copy
import json
import os
import shutil
import threading
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from packages.agent.context import (
    ContextLimitExceeded, NativeHistoryUnavailable, build_context, native_history, public_history,
)
from packages.agent.runtimes.base import Cancellation, Native, TurnContext
from packages.agent.store import Store, messages, turns

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "history-tests"


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.root = ROOT / uuid.uuid4().hex
        self.store = Store(self.root)
        self.addCleanup(shutil.rmtree, self.root)
        self.cid = self.store.create("codex-local", "old-model", "high")["id"]

    def append(self, turn, kind, **fields):
        return self.store.append(self.cid, turn, kind, **fields)

    def user(self, turn, text="hello"):
        self.append(turn, "user", text=text, next_actor="agent")

    def end(self, turn, status="completed", **fields):
        self.append(turn, "end", status=status,
                    next_actor="user" if status == "completed" else "agent", **fields)

    def test_old_records_read_without_rewrite_and_native_state_migrates_by_owner(self):
        self.user(1, "old question")
        self.append(1, "launch", model="old-model", effort="high", child={"pid": 123})
        self.end(1, reply="old answer")
        self.store.set_native(self.cid, {"session": "old-native-session"})
        path = self.root / "conversations" / self.cid
        before = {p.name: p.read_bytes() for p in path.iterdir()}
        reopened = Store(self.root)
        history = public_history(reopened.records(self.cid))
        self.assertEqual(history, [
            {"turn": 1, "type": "user", "text": "old question"},
            {"turn": 1, "type": "assistant", "text": "old answer"},
            {"turn": 1, "type": "turn_end", "status": "completed"}])
        self.assertEqual(reopened.native_state(self.cid, "codex-local"),
                         {"data": {"session": "old-native-session"}, "through_turn": None,
                          "input_accepted_through_turn": None})
        self.assertEqual(reopened.native_state(self.cid, "claude-code-local"),
                         {"data": {}, "through_turn": 0, "input_accepted_through_turn": 0})
        self.assertEqual({p.name: p.read_bytes() for p in path.iterdir()}, before)
        reopened.set_settings(self.cid, "api-model", "low", runtime="openai-api")
        self.assertIsNone(reopened.native_state(self.cid, "codex-local")["through_turn"])
        self.assertEqual(reopened.meta(self.cid)["native"], {})
        meta = reopened.meta(self.cid)
        self.assertEqual(turns(reopened.records(self.cid), default_runtime=meta["original_runtime"])[0]["runtime"],
                         "codex-local")
        self.assertEqual((path / "turns.jsonl").read_bytes(), before["turns.jsonl"])

    def test_full_ordered_exchange_usage_settings_and_exact_skill_text_survive_restart(self):
        skill = "# weather\n\n  exact spacing\n雪\n\u2028\u2029\x85" + "x" * 600_000 + "\n"
        result = {"items": [{"id": "domain-item", "content": "y" * 120_000}], "partial": False}
        exchange = [
            {"type": "assistant", "text": "Reading instructions.\n"},
            {"type": "tool_call", "call_id": "public-1", "name": "expand_skill_details",
             "arguments": {"name": "weather"}},
            {"type": "tool_result", "call_id": "public-1", "result": skill, "outcome": "completed"},
            {"type": "assistant", "text": "Now checking weather."},
            {"type": "tool_call", "call_id": "public-2", "name": "weather",
             "arguments": {"location": "Cambridge"}},
            {"type": "tool_result", "call_id": "public-2", "result": result, "outcome": "completed"},
            {"type": "assistant", "text": "Final answer."}]
        self.user(1)
        self.append(1, "launch", runtime="openai-api", model="first-model", effort="high")
        for entry in exchange:
            if entry["type"].startswith("tool_"):
                self.append(1, entry["type"], **{k: v for k, v in entry.items() if k != "type"})
        usage = {"input_tokens": 12, "output_tokens": 8, "cost_usd": None}
        self.append(1, "usage", data=usage)
        reply = "".join(entry["text"] for entry in exchange if entry["type"] == "assistant")
        self.end(1, reply=reply, history=exchange)
        self.store.set_settings(self.cid, "second-model", "low", runtime="anthropic-api")
        self.user(2, "follow up")
        self.append(2, "launch", runtime="anthropic-api", model="second-model", effort="low")
        self.end(2, reply="next")
        self.store.dismiss(self.cid, 1)  # UI hiding cannot remove context.
        records = Store(self.root).records(self.cid)
        projected = build_context(records)
        self.assertEqual(projected[1:8], [{"turn": 1, **entry} for entry in exchange])
        self.assertEqual(next(r["data"] for r in records if r["type"] == "usage"), usage)
        self.assertEqual([(t["runtime"], t["model"], t["effort"]) for t in turns(records)],
                         [("openai-api", "first-model", "high"), ("anthropic-api", "second-model", "low")])
        self.assertEqual(len([r for r in projected if r["type"] == "tool_call"]), 2)
        self.assertEqual(messages(records)[1]["text"], reply)

    def test_failed_cancelled_interrupted_keep_calls_results_but_no_assistant_reply(self):
        for turn, status in enumerate(("failed", "cancelled", "interrupted"), 1):
            self.user(turn, status)
            self.append(turn, "tool_call", call_id=f"call-{turn}", name="calendar_create",
                        arguments={"summary": "meeting"})
            if status == "failed":
                self.append(turn, "tool_result", call_id=f"call-{turn}",
                            result={"id": "created-event"}, outcome="completed")
            before = self.store.records(self.cid)
            for fields in ({"reply": "partial"}, {"history": [{"type": "assistant", "text": "partial"}]}):
                with self.assertRaises(ValueError):
                    self.end(turn, status=status, **fields)
                self.assertEqual(self.store.records(self.cid), before)
            self.end(turn, status=status)
        records = Store(self.root).records(self.cid)
        self.assertFalse(any(m["role"] == "assistant" for m in messages(records)))
        history = public_history(records)
        self.assertFalse(any(m["type"] == "assistant" for m in history))
        outcomes = [m for m in history if m["type"] == "tool_result"]
        self.assertEqual([m["outcome"] for m in outcomes], ["completed", "uncertain", "uncertain"])
        self.assertEqual(outcomes[0]["result"], {"id": "created-event"})

    def test_context_overflow_preserves_records_and_never_executes_historical_calls(self):
        self.user(1, "z" * 5000)
        self.append(1, "tool_call", call_id="write", name="calendar_create", arguments={"summary": "once"})
        self.end(1, status="interrupted")
        records = self.store.records(self.cid)
        before = copy.deepcopy(records)
        counter = lambda context: len(json.dumps(context))
        with self.assertRaises(ContextLimitExceeded) as raised:
            build_context(records, max_input_tokens=10, count_tokens=counter)
        self.assertEqual(raised.exception.code, "context_limit_exceeded")
        complete = build_context(records, max_input_tokens=10000, count_tokens=counter)
        self.assertEqual(complete[0]["text"], "z" * 5000)
        self.assertEqual(records, before)
        self.assertEqual(self.store.records(self.cid), before)
        self.assertEqual(complete, public_history(records))

    def test_private_envelopes_excluded_without_scrubbing_user_or_domain_content(self):
        user = "Discuss trace_id, /Users/example, api_key and machine names as task text."
        payload = {"trace_id": "domain-trace", "api_key": "user-field-name",
                   "hostname": "customer-host", "id": "calendar-id", "nested": {"session": "meeting"}}
        self.user(1, user)
        self.append(1, "launch", argv=["private-program"], cwd="/private-machine", token="PRIVATE_TOKEN")
        self.append(1, "readiness", message="PRIVATE_SIGN_IN", trace_id="PRIVATE_TRACE")
        self.append(1, "tool_call", call_id="public-id", name="notion",
                    arguments=payload, private_trace_id="PRIVATE_TRACE")
        self.append(1, "tool_result", call_id="public-id", result=payload,
                    outcome="completed", provider_request_id="PRIVATE_REQUEST")
        self.append(1, "usage", data={"private": "PRIVATE_USAGE"})
        self.end(1, reply="done")
        opaque = {"signed": "OPAQUE_PROVIDER_ITEM", "nested": [1, {"text": "do not transform"}]}
        self.store.set_continuation(self.cid, "openai", opaque)
        self.store.set_continuation(self.cid, "anthropic", ["other"])
        history = build_context(self.store.records(self.cid))
        wire = json.dumps(history)
        for private in ("PRIVATE_TOKEN", "PRIVATE_SIGN_IN", "PRIVATE_TRACE", "PRIVATE_REQUEST",
                        "PRIVATE_USAGE", "OPAQUE_PROVIDER_ITEM", "private-program", "/private-machine"):
            self.assertNotIn(private, wire)
        self.assertEqual(history[0]["text"], user)
        self.assertEqual(history[1]["arguments"], payload)
        self.assertEqual(history[2]["result"], payload)
        reopened = Store(self.root)
        self.assertEqual(reopened.continuation(self.cid, "openai"), opaque)
        self.assertEqual(reopened.continuation(self.cid, "anthropic"), ["other"])
        self.assertIsNone(reopened.continuation(self.cid, "unknown"))

    def test_independent_native_cursors_supply_intervening_turns_once(self):
        self.user(1)
        self.end(1, reply="native one")
        self.store.set_native(self.cid, {"session": "codex-session"}, runtime="codex-local", through_turn=1)
        self.store.set_settings(self.cid, "api-model", "low", runtime="openai-api")
        self.user(2, "API turn")
        self.end(2, reply="api answer")
        self.store.set_settings(self.cid, "claude-model", "high", runtime="claude-code-local")
        claude = self.store.native_state(self.cid, "claude-code-local")
        self.assertEqual({e["turn"] for e in build_context(self.store.records(self.cid),
                                                         after_turn=claude["through_turn"])}, {1, 2})
        self.user(3, "Claude turn")
        self.end(3, reply="claude answer")
        self.store.set_native(self.cid, {"session": "claude-session"},
                              runtime="claude-code-local", through_turn=3)
        self.store.set_settings(self.cid, "codex-model", "high", runtime="codex-local")
        state = self.store.native_state(self.cid, "codex-local")
        self.assertEqual(state, {"data": {"session": "codex-session"}, "through_turn": 1, "input_accepted_through_turn": 0})
        self.assertEqual({e["turn"] for e in build_context(self.store.records(self.cid),
                                                         after_turn=state["through_turn"])}, {2, 3})
        self.store.set_native(self.cid, state["data"], runtime="codex-local", through_turn=3)
        self.assertEqual(build_context(self.store.records(self.cid), after_turn=3), [])
        self.assertEqual(Store(self.root).native_state(self.cid, "claude-code-local")["data"],
                         {"session": "claude-session"})
        before = self.store.meta(self.cid)
        with self.assertRaises(ValueError):
            self.store.set_native(self.cid, {}, runtime="codex-local", through_turn=2)
        self.assertEqual(self.store.meta(self.cid), before)
        with self.assertRaises(ValueError):
            self.store.set_native(self.cid, {}, runtime="codex-local", through_turn=100)
        self.assertEqual(self.store.meta(self.cid), before)

    def test_input_ack_then_stop_preserves_later_actual_or_uncertain_result(self):
        for known_result in (False, True):
            with self.subTest(known_result=known_result):
                self.cid = self.store.create("codex-local", "model", "high")["id"]
                self.store.set_native(self.cid, {}, runtime="codex-local", through_turn=0)
                self.user(1, "create once")
                self.append(1, "launch", runtime="codex-local")
                self.store.set_native(self.cid, {"session": "native-session"}, runtime="codex-local",
                                      input_accepted_through_turn=1)
                self.append(1, "tool_call", call_id="write", name="calendar_create", arguments={})
                if known_result:
                    self.append(1, "tool_result", call_id="write",
                                result={"id": "created-once"}, outcome="completed")
                self.end(1, status="cancelled")
                state = Store(self.root).native_state(self.cid, "codex-local")
                self.assertEqual(state["input_accepted_through_turn"], 1)
                self.assertEqual(state["through_turn"], 0)
                records = self.store.records(self.cid)
                preserved = public_history(records, after_turn=state["through_turn"])
                result = next(entry for entry in preserved if entry["type"] == "tool_result")
                self.assertEqual(result["outcome"], "completed" if known_result else "uncertain")
                before = copy.deepcopy(records)
                with self.assertRaises(NativeHistoryUnavailable) as error:
                    native_history(records, state, runtime="codex-local", current_turn=2)
                self.assertEqual(error.exception.code, "session_unavailable")
                self.assertEqual(self.store.records(self.cid), before)

    def test_coverage_requires_independent_finalized_evidence_and_late_ack_is_rejected(self):
        self.store.set_native(self.cid, {}, runtime="codex-local", through_turn=0)
        self.user(1)
        self.append(1, "launch", runtime="codex-local")
        self.store.set_native(self.cid, {"session": "native-session"}, runtime="codex-local",
                              input_accepted_through_turn=1)
        before = self.store.meta(self.cid)
        with self.assertRaises(ValueError):
            self.store.set_native(self.cid, {"session": "native-session"},
                                  runtime="codex-local", through_turn=1)
        self.assertEqual(self.store.meta(self.cid), before)
        self.end(1, status="interrupted")
        with self.assertRaises(ValueError):
            self.store.set_native(self.cid, {"session": "native-session"},
                                  runtime="codex-local", input_accepted_through_turn=1)
        self.assertEqual(self.store.meta(self.cid), before)
        # Only a separate host attestation establishes the finalized prefix.
        self.store.set_native(self.cid, {"session": "native-session"},
                              runtime="codex-local", through_turn=1)
        state = self.store.native_state(self.cid, "codex-local")
        self.assertEqual(state["input_accepted_through_turn"], 1)
        self.assertEqual(native_history(self.store.records(self.cid), state, runtime="codex-local", current_turn=2), [])

    def test_unknown_legacy_coverage_differs_from_known_empty_and_never_submits_input(self):
        empty = self.store.native_state(self.cid, "codex-local")
        self.assertEqual(native_history([], empty, runtime="codex-local", current_turn=1), [])
        self.user(1)
        self.append(1, "launch", runtime="codex-local")
        self.end(1, reply="old reply")
        unknown = self.store.native_state(self.cid, "codex-local")
        self.assertIsNone(unknown["through_turn"])
        self.assertIsNone(unknown["input_accepted_through_turn"])
        with self.assertRaises(NativeHistoryUnavailable):
            native_history(self.store.records(self.cid), unknown, runtime="codex-local", current_turn=2)
        # Previously saved v1 cursors were not independent coverage evidence.
        self.store._change(self.cid, lambda meta: meta.update(native_backends={
            "codex-local": {"data": {"session": "old"}, "through_turn": 1}}))
        migrated = self.store.native_state(self.cid, "codex-local")
        self.assertIsNone(migrated["through_turn"])
        self.assertEqual(migrated["data"], {"session": "old"})

    def test_unacknowledged_launch_cannot_be_replayed_even_with_frozen_empty_boundary(self):
        self.store.set_native(self.cid, {}, runtime="codex-local", through_turn=0)
        self.user(1, "possibly consumed input")
        self.append(1, "launch", runtime="codex-local")
        self.store.set_native(self.cid, {"session": "native-session"}, runtime="codex-local")
        self.append(1, "tool_call", call_id="write", name="calendar_create", arguments={})
        self.end(1, status="cancelled")
        state = Store(self.root).native_state(self.cid, "codex-local")
        self.assertEqual(state["through_turn"], 0)
        self.assertEqual(state["input_accepted_through_turn"], 0)
        records = self.store.records(self.cid)
        with self.assertRaises(NativeHistoryUnavailable):
            native_history(records, state, runtime="codex-local", current_turn=2)
        # A different backend has no possibly consumed input from this launch.
        fresh = {"data": {}, "through_turn": 0, "input_accepted_through_turn": 0}
        handoff = native_history(records, fresh, runtime="claude-code-local", current_turn=2)
        self.assertEqual(next(r for r in handoff if r["type"] == "tool_result")["outcome"], "uncertain")
        self.assertEqual(self.store.records(self.cid), records)
        legacy = [{k: v for k, v in record.items() if k != "runtime"} for record in records]
        self.assertEqual(native_history(legacy, fresh, runtime="claude-code-local", current_turn=2), handoff)
        # A complete independent attestation, not the launch, can prove coverage.
        self.store.set_native(self.cid, state["data"], runtime="codex-local", through_turn=1)
        covered = self.store.native_state(self.cid, "codex-local")
        self.assertEqual(native_history(records, covered, runtime="codex-local", current_turn=2), [])

    def test_handoff_excludes_current_input_and_keeps_complete_prior_turns(self):
        self.user(1, "previous request")
        self.end(1, reply="previous answer")
        self.user(2, "current input supplied separately")
        fresh = {"data": {}, "through_turn": 0, "input_accepted_through_turn": 0}
        handoff = native_history(self.store.records(self.cid), fresh, runtime="codex-local", current_turn=2)
        self.assertEqual({entry["turn"] for entry in handoff}, {1})
        self.assertEqual(handoff[0]["text"], "previous request")
        self.assertEqual(handoff[-1], {"turn": 1, "type": "turn_end", "status": "completed"})

    def test_additive_native_fields_preserve_old_positional_construction(self):
        event = Native({"session": "id"})
        self.assertFalse(event.input_accepted)
        self.assertIsNone(event.history_covered_through_turn)
        context = TurnContext("conversation", 1, self.root, self.root, "sink", "token")
        self.assertEqual(context.history, [])
        self.assertEqual(context.history_through_turn, 0)
        self.assertEqual(context.input_accepted_through_turn, 0)

    def test_completed_exchange_cannot_drop_or_change_already_persisted_tool_evidence(self):
        self.user(1)
        self.append(1, "tool_call", call_id="write", name="calendar_create", arguments={})
        before = self.store.records(self.cid)
        with self.assertRaises(ValueError):
            self.end(1, reply="done", history=[{"type": "assistant", "text": "done"}])
        self.assertEqual(self.store.records(self.cid), before)
        with self.assertRaises(ValueError):
            self.append(1, "assistant", text="must stay staged")
        self.assertEqual(self.store.records(self.cid), before)

    def test_accepted_settings_survive_a_failure_before_launch(self):
        self.append(1, "user", text="question", runtime="openai-api", model="selected-model", effort="low")
        self.end(1, status="failed", error_code="api_key_required")
        self.store.set_settings(self.cid, "different", "high", runtime="anthropic-api")
        self.assertEqual(turns(self.store.records(self.cid))[0],
                         {"turn": 1, "runtime": "openai-api", "model": "selected-model",
                          "effort": "low", "dismissed": False})

    def test_successful_exchange_cannot_drop_reply_text(self):
        self.user(1)
        before = self.store.records(self.cid)
        with self.assertRaises(ValueError):
            self.end(1, reply="complete reply", history=[])
        self.assertEqual(self.store.records(self.cid), before)

    def test_short_append_write_does_not_truncate_public_result(self):
        self.user(1)
        original_write = os.write
        with patch("packages.agent.store.os.write", side_effect=lambda fd, data: original_write(fd, data[:97])):
            self.append(1, "tool_result", call_id="full", result="é" * 10000, outcome="completed")
        self.assertEqual(Store(self.root).records(self.cid)[-1]["result"], "é" * 10000)


class CancellationTests(unittest.TestCase):
    def test_stop_aborts_registered_work_once_and_immediately_aborts_late_work(self):
        cancel = Cancellation()
        seen = []
        removed = cancel.register(lambda: seen.append("finished"))
        removed()
        cancel.register(lambda: seen.append("http"))
        cancel.register(lambda: seen.append("tool"))
        cancel.cancel()
        cancel.cancel()
        cancel.register(lambda: seen.append("late"))
        self.assertEqual(seen, ["http", "tool", "late"])
        self.assertTrue(cancel.cancelled)

    def test_one_broken_abort_does_not_skip_other_owned_work(self):
        cancel = Cancellation()
        seen = []
        def broken():
            raise OSError("transport close failed")
        cancel.register(broken)
        cancel.register(lambda: seen.append("tool stopped"))
        cancel.cancel()
        self.assertEqual(seen, ["tool stopped"])

    def test_registration_racing_stop_cannot_escape_cancellation(self):
        for _ in range(30):
            cancel = Cancellation()
            barrier = threading.Barrier(2)
            stopped = []
            def start():
                barrier.wait()
                cancel.register(lambda: stopped.append(True))
            worker = threading.Thread(target=start)
            worker.start()
            barrier.wait()
            cancel.cancel()
            worker.join()
            self.assertEqual(stopped, [True])


if __name__ == "__main__":
    unittest.main()
