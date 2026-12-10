"""Native capability selection and callback provenance, never provider membership alone."""
import unittest
from unittest.mock import Mock, patch

from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runner import Turns
from packages.agent.runtimes.base import Launch, NativeCapture
from packages.agent.store import Store
from packages.agent.tests.kit import REPO, Workspace
from packages.agent.tests.test_native_lifetime import Runtime, command

ANTHROPIC = ("anthropic", "anthropic-native-v1")
OPENAI = ("openai", "openai-native-v1")
LEGACY = ("anthropic", "anthropic-messages-v1")
ABSENT = object()


def target(pair):
    return {"provider": pair[0], "wire_format": pair[1]}


def capture(pair):
    if pair == OPENAI:
        return NativeCapture(provider=pair[0], wire_format=pair[1], model="model",
            projected_prefix={"instructions": "policy", "tools": [],
                              "input": [{"role": "user", "content": "question"}]},
            source_response={"output": [{"role": "assistant", "content": "answer"}]})
    return NativeCapture(model="model", projected_prefix={"system": "policy", "tools": [],
        "messages": [{"role": "user", "content": "question"}]},
        source_response={"content": [{"type": "text", "text": "answer"}]})


def append(services, pair, captured=None):
    output = captured.source_response.get("output", captured.source_response.get("content", [])) if captured else []
    return services.append_segment(**target(pair), source_id="synthetic-capture",
        compatible_runtimes=("synthetic-native",), required_runtimes=("synthetic-native",),
        response={"anchor": 1, "public": [{"type": "assistant", "text": "answer"}], "output": output},
        complete=False, capture=captured)


class PairBindingTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.store = Store(self.ws.home)

    def driver(self, prepare, *, provider=ABSENT, wire=ABSENT):
        runtime = Runtime(prepare)
        if provider is not ABSENT:
            runtime.provider = provider
        if wire is not ABSENT:
            runtime.history_wire_format = wire
        turns = Turns(self.store, str(REPO), lambda _: runtime)
        self.addCleanup(turns.shutdown)
        cid = self.store.create(runtime.name, "model", "medium")["id"]
        return turns, runtime, cid

    def finish(self, stream):
        events = []
        while (event := stream.get(timeout=5)) is not None:
            events.append(event)
        return events

    def refused(self, turns, cid):
        with patch("packages.agent.runner.procs.spawn") as spawn, patch(
                "packages.domain_api.invoke.Registry.begin") as effect:
            events = self.finish(turns.start(cid, "question"))
        self.assertEqual(events[-1][0], "turn_failed")
        self.assertEqual(events[-1][1]["error_code"], "session_unavailable")
        spawn.assert_not_called()
        effect.assert_not_called()
        records = self.store.records(cid)
        self.assertEqual([r["type"] for r in records], ["user", "end"])
        self.assertNotIn("reply", records[-1])
        self.assertEqual(self.store.meta(cid)["native"], {})

    def test_explicit_missing_provider_or_unsupported_pair_refuses_before_prepare(self):
        for provider, wire in ((ABSENT, OPENAI[1]), (None, OPENAI[1]),
                               (OPENAI[0], ANTHROPIC[1]), (ANTHROPIC[0], "messages-2026-10-21"),
                               (OPENAI[0], "responses-v1"), (ANTHROPIC[0], None)):
            with self.subTest(provider=provider, wire=wire):
                prepare = Mock(side_effect=AssertionError("invalid declaration reached launch"))
                turns, _, cid = self.driver(prepare, provider=provider, wire=wire)
                self.refused(turns, cid)
                prepare.assert_not_called()

    def test_supported_pair_requires_callable_launch(self):
        for pair in (ANTHROPIC, OPENAI):
            with self.subTest(pair=pair):
                turns, runtime, cid = self.driver(lambda _: Launch(command()), provider=pair[0], wire=pair[1])
                runtime.launch = None
                self.refused(turns, cid)

    def test_provider_alone_and_absent_descriptor_preserve_legacy_alias_capture(self):
        for provider in (ABSENT, "openai", "anthropic"):
            with self.subTest(provider=provider):
                seen = []
                original = capture(LEGACY)
                def prepare(context):
                    self.assertIsNone(context.snapshot)
                    services = context.native_services
                    self.assertTrue(services.refresh_snapshot(**target(LEGACY)).complete)
                    seen.append(append(services, LEGACY, original))
                    return Launch(command())
                turns, _, cid = self.driver(prepare, provider=provider)
                self.assertEqual(self.finish(turns.start(cid, "question"))[-1][0], "turn_completed")
                saved = next(r for r in self.store.records(cid) if r["type"] == "private_segment")
                self.assertEqual(saved["seq"], seen[0])
                self.assertEqual(saved["capture"], original.to_dict())
                self.assertEqual((saved["segment"]["provider"], saved["segment"]["wire_format"]), LEGACY)

    def test_authoritative_callbacks_require_selected_pair_not_just_supported_pair(self):
        for selected, requested in ((ANTHROPIC, OPENAI), (OPENAI, ANTHROPIC), (ANTHROPIC, LEGACY),
                                     (OPENAI, ("openai", "responses-v1"))):
            for operation in ("refresh_snapshot", "inspect_snapshot", "append_segment"):
                with self.subTest(selected=selected, requested=requested, operation=operation):
                    def prepare(context):
                        services = context.native_services
                        if operation == "append_segment":
                            append(services, requested)
                        else:
                            getattr(services, operation)(**target(requested))
                        self.fail("mismatched callback accepted")
                    turns, _, cid = self.driver(prepare, provider=selected[0], wire=selected[1])
                    self.refused(turns, cid)

    def test_legacy_callbacks_cannot_opt_into_either_authoritative_pair(self):
        for pair in (ANTHROPIC, OPENAI):
            for operation in ("refresh_snapshot", "inspect_snapshot", "append_segment"):
                with self.subTest(pair=pair, operation=operation):
                    def prepare(context):
                        if operation == "append_segment":
                            append(context.native_services, pair)
                        else:
                            getattr(context.native_services, operation)(**target(pair))
                        self.fail("legacy callback claimed authoritative capability")
                    turns, _, cid = self.driver(prepare, provider=pair[0])
                    self.refused(turns, cid)

    def test_v1_capture_is_refused_on_selected_openai_native_turn(self):
        original = capture(ANTHROPIC)
        turns, _, cid = self.driver(lambda context: append(context.native_services, OPENAI, original),
                                    provider=OPENAI[0], wire=OPENAI[1])
        self.refused(turns, cid)

    def test_v2_capture_is_refused_for_other_selected_pair_or_legacy_arguments(self):
        original = capture(OPENAI)
        for selected, requested in ((ANTHROPIC, ANTHROPIC), (None, LEGACY), (None, ("openai", "responses-v1"))):
            with self.subTest(selected=selected, requested=requested):
                turns, _, cid = self.driver(lambda context: append(context.native_services, requested, original),
                    provider=selected[0] if selected else ABSENT, wire=selected[1] if selected else ABSENT)
                self.refused(turns, cid)

    def test_matching_captures_persist_exactly_and_inspection_stays_bound_during_drain(self):
        for pair in (ANTHROPIC, OPENAI):
            with self.subTest(pair=pair):
                original = capture(pair)
                seen = []
                def prepare(context):
                    self.assertIsNotNone(context.snapshot)
                    self.assertEqual(context.snapshot.current_exchange[0]["text"], "question")
                    services = context.native_services
                    services.refresh_snapshot(**target(pair))
                    def close():
                        with self.assertRaises(NativeHistoryUnavailable):
                            services.refresh_snapshot(**target(pair))
                        seq = append(services, pair, original)
                        inspected = services.inspect_snapshot(**target(pair))
                        self.assertEqual(inspected.sequence, seq)
                        other = OPENAI if pair == ANTHROPIC else ANTHROPIC
                        with self.assertRaises(NativeHistoryUnavailable):
                            services.inspect_snapshot(**target(other))
                        seen.append(services)
                    return Launch(command(), close=close)
                turns, _, cid = self.driver(prepare, provider=pair[0], wire=pair[1])
                self.assertEqual(self.finish(turns.start(cid, "question"))[-1][0], "turn_completed")
                records = self.store.records(cid)
                saved = next(r for r in records if r["type"] == "private_segment")
                self.assertEqual(saved["capture"], original.to_dict())
                self.assertEqual((saved["segment"]["provider"], saved["segment"]["wire_format"]), pair)
                self.assertFalse(records[-1]["history_evidence"]["complete"], "capture does not imply complete history")
                with self.assertRaises(NativeHistoryUnavailable):
                    seen[0].inspect_snapshot(**target(pair))
