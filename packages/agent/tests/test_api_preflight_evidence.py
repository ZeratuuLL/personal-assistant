"""Only a callback-free maintained API missing-key turn can attest local history."""
import json
import threading
import unittest
from unittest.mock import Mock, patch

from packages.agent.context import build_context
from packages.agent.credentials import ApiKey, ApiKeyRequired
from packages.agent.runner import Turns, recover
from packages.agent.runtimes.base import Continuation, Final, Text
from packages.agent.store import Store
from packages.agent.tests.kit import REPO, Workspace, wait_until
from packages.agent.tests.test_api_loop import RUNTIMES, Scripted, reply
from packages.domain_api import invoke


class PreflightTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.store = Store(self.ws.home)

    def runtime(self, cls, *scripts):
        return cls(transport=Scripted(*scripts), key_loader=Mock(side_effect=ApiKeyRequired()),
                   evidence=lambda *_: None)

    def driver(self, runtime, *, store=None, selected=None):
        store = store or self.store
        turns = Turns(store, str(REPO), lambda _: runtime)
        self.addCleanup(turns.shutdown)
        model = runtime.catalog[0]
        cid = store.create(selected or runtime.name, model.id, model.default_effort)["id"]
        return turns, cid

    def finish(self, stream):
        events = []
        while (event := stream.get(timeout=5)) is not None:
            events.append(event)
        return events

    def assert_unattested(self, cid):
        end = self.store.records(cid)[-1]
        self.assertNotIn("history_evidence", end)
        return end

    def test_both_missing_keys_make_no_provider_or_registry_call_and_survive_restart_switch(self):
        for source in RUNTIMES:
            for target in RUNTIMES:
                with self.subTest(source=source.provider, target=target.provider):
                    runtime = self.runtime(source)
                    turns, cid = self.driver(runtime)
                    with patch("packages.domain_api.invoke.Registry", side_effect=AssertionError("preflight executed")):
                        first = self.finish(turns.start(cid, "original request"))
                    self.assertEqual(first[-1][1]["error_code"], "api_key_required")
                    self.assertEqual(runtime.transport.requests, [])
                    records = self.store.records(cid)
                    self.assertEqual([r["type"] for r in records], ["user", "launch", "end"])
                    evidence = records[-1]["history_evidence"]
                    self.assertTrue(evidence["complete"])
                    self.assertEqual(evidence["private_segments"], [])
                    self.assertEqual([r["seq"] for r in evidence["source_records"]], [1, 2, 3])
                    self.assertEqual(self.store.meta(cid).get("continuations", {}), {})
                    turns.shutdown()
                    reopened = Store(self.ws.home)
                    recover(reopened)
                    self.assertEqual(reopened.records(cid), records)
                    registry = invoke.Registry()
                    registry.begin = Mock(wraps=registry.begin)
                    resumed = target(transport=Scripted(reply(target.provider, [
                        ("loader", "expand_skill_details", {"name": "weather"})]), reply(target.provider, ["answer"])),
                        registry=registry, key_loader=lambda _: ApiKey("synthetic-enrolled-key"), evidence=lambda *_: None)
                    model = resumed.catalog[0]
                    reopened.set_settings(cid, model.id, model.default_effort, runtime=resumed.name)
                    resumed_turns = Turns(reopened, str(REPO), lambda _: resumed)
                    self.addCleanup(resumed_turns.shutdown)
                    second = self.finish(resumed_turns.start(cid, "continue now"))
                    self.assertEqual(second[-1][0], "turn_completed")
                    self.assertEqual(registry.begin.call_count, 1)
                    self.assertEqual(len(resumed.transport.requests), 2)
                    self.assertEqual(reopened.records(cid)[:3], records)
                    history = build_context(reopened.records(cid))
                    self.assertEqual(history[:2], [
                        {"turn": 1, "type": "user", "text": "original request"},
                        {"turn": 1, "type": "turn_end", "status": "failed", "error_code": "api_key_required"}])
                    self.assertEqual(sum(e.get("text") == "original request" for e in history), 1)
                    self.assertEqual(json.dumps(resumed.transport.requests[0]).count("original request"), 1)
                    self.assertNotIn("synthetic-enrolled-key", json.dumps(reopened.records(cid)))

    def test_all_callback_channels_count_before_filtering_including_private_writes(self):
        for cls in RUNTIMES:
            for kind in ("text", "ignored-progress", "rejected-child", "continuation"):
                with self.subTest(provider=cls.provider, kind=kind):
                    runtime = self.runtime(cls)
                    def run(request, callbacks, cancel):
                        if kind == "text":
                            callbacks.event(Text(""))
                        elif kind == "ignored-progress":
                            callbacks.tool_event({"kind": "progress", "call_id": "ignored", "stage": "output"})
                        elif kind == "rejected-child":
                            with self.assertRaises(RuntimeError):
                                callbacks.on_child({"call_id": "not-pending"})
                        else:
                            callbacks.event(Continuation(cls.provider, {"private": "synthetic"}))
                        return Final(False, "api_key_required")
                    runtime.run = run
                    turns, cid = self.driver(runtime)
                    self.finish(turns.start(cid, "question"))
                    self.assertEqual(self.assert_unattested(cid)["error_code"], "api_key_required")
                    self.assertEqual([r["type"] for r in self.store.records(cid)], ["user", "launch", "end"])
                    if kind == "continuation":
                        self.assertEqual(self.store.continuation(cid, cls.provider), {"private": "synthetic"})

    def test_extra_duplicate_private_or_out_of_order_records_do_not_attest(self):
        for kind in ("extra", "duplicate-user", "private-segment", "reordered", "changed-selection"):
            with self.subTest(kind=kind):
                runtime = self.runtime(RUNTIMES[0])
                records_patch = None
                def run(request, callbacks, cancel):
                    nonlocal records_patch
                    if kind == "extra":
                        self.store.append(request.conversation_id, request.turn, "native_tool_start", call_id="unknown")
                    elif kind == "duplicate-user":
                        self.store.append(request.conversation_id, request.turn, "user", text="second")
                    elif kind == "private-segment":
                        self.store.append_private_segment(request.conversation_id, request.turn,
                            provider="openai", runtime=runtime.name, wire_format=runtime.history_wire_format,
                            source_id="extra", compatible_runtimes=(runtime.name,), response={"anchor": 1,
                            "public": [], "output": []}, complete=False)
                    else:
                        saved = self.store.records(request.conversation_id)
                        changed = list(reversed(saved)) if kind == "reordered" else [saved[0], {**saved[1], "model": "other"}]
                        records_patch = patch.object(self.store, "records", return_value=changed)
                        records_patch.start()
                    return Final(False, "api_key_required")
                runtime.run = run
                turns, cid = self.driver(runtime)
                try:
                    self.finish(turns.start(cid, "question"))
                finally:
                    if records_patch:
                        records_patch.stop()
                self.assert_unattested(cid)

    def test_fake_class_foreign_selection_provider_and_other_errors_do_not_attest(self):
        class Derived(RUNTIMES[0]):
            pass
        for kind in ("subclass", "foreign-name", "foreign-provider", "foreign-selection", "other-error", "truthy-ok"):
            with self.subTest(kind=kind):
                runtime = self.runtime(Derived if kind == "subclass" else RUNTIMES[0])
                if kind == "foreign-name":
                    runtime.name = "foreign"
                if kind == "foreign-provider":
                    runtime.provider = "anthropic"
                final = Final(False, "api_key_rejected") if kind == "other-error" else Final(0, "api_key_required") if kind == "truthy-ok" else Final(False, "api_key_required")
                runtime.run = lambda *_: final
                turns, cid = self.driver(runtime, selected="foreign" if kind == "foreign-selection" else None)
                self.finish(turns.start(cid, "question"))
                self.assert_unattested(cid)

    def test_stop_and_cleanup_failure_never_attest_a_missing_key(self):
        for kind in ("stop", "cleanup"):
            with self.subTest(kind=kind):
                runtime = self.runtime(RUNTIMES[0])
                entered, release = threading.Event(), threading.Event()
                self.addCleanup(release.set)
                def run(request, callbacks, cancel):
                    if kind == "stop":
                        entered.set()
                        self.assertTrue(release.wait(5))
                    else:
                        turns._running[cid].files = (self.ws.home,)
                    return Final(False, "api_key_required")
                runtime.run = run
                turns, cid = self.driver(runtime)
                stream = turns.start(cid, "question")
                if kind == "stop":
                    self.assertTrue(entered.wait(5))
                    stopper = threading.Thread(target=lambda: turns.cancel(cid))
                    stopper.start()
                    wait_until(lambda: any(r["type"] == "stop" for r in self.store.records(cid)), "accepted Stop")
                    release.set()
                self.finish(stream)
                if kind == "stop":
                    stopper.join(5)
                    self.assertFalse(stopper.is_alive())
                end = self.assert_unattested(cid)
                self.assertEqual(end["status"], "cancelled" if kind == "stop" else "failed")

    def test_current_preflight_does_not_upgrade_earlier_unresolved_history(self):
        for cls in RUNTIMES:
            with self.subTest(provider=cls.provider):
                runtime = self.runtime(cls)
                turns, cid = self.driver(runtime)
                self.store.append(cid, 1, "user", text="uncaptured old input")
                self.store.append(cid, 1, "launch", runtime="old-native")
                old_end = self.store.append(cid, 1, "end", status="failed", error_code="runtime_failed")
                self.finish(turns.start(cid, "missing key now"))
                self.assertTrue(self.store.records(cid)[-1]["history_evidence"]["complete"])
                self.assertEqual(self.store.records(cid)[2], old_end)
                snapshot = self.store.snapshot(cid, provider=cls.provider, runtime=cls.name,
                    wire_format=cls.history_wire_format, through_turn=2)
                self.assertFalse(snapshot.complete)
                runtime.key_loader = lambda _: ApiKey("synthetic-enrolled-key")
                failed = self.finish(turns.start(cid, "still unresolved"))
                self.assertEqual(failed[-1][1]["error_code"], "session_unavailable")
                self.assertEqual(runtime.transport.requests, [])
                self.assert_unattested(cid)
