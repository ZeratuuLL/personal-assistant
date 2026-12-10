"""Private native contract containers, with synthetic source material only."""
from dataclasses import FrozenInstanceError
from pathlib import Path
import hashlib
import json
import unittest

from packages.agent.runtimes.base import Launch, NativeCapture, NativeServices, TurnContext


class NativeContractTests(unittest.TestCase):
    def capture(self, **changes):
        values = dict(model="selected-model",
                      projected_prefix={"system": "policy", "tools": [], "messages": [
                          {"role": "user", "content": "Current UTC: literal user text"},
                          {"role": "user", "content": "Current UTC: app value"}]},
                      source_response={"content": [{"type": "thinking", "signature": "private-signature"}]},
                      context_updates=({"turn": 1, "text": "Current UTC: app value"},),
                      context_bindings=({"turn": 1, "user_message_index": 0, "update_message_index": 1},))
        values.update(changes)
        return NativeCapture(**values)

    def test_capture_is_immutable_round_trips_and_preserves_literal_text(self):
        capture = self.capture()
        original = capture.to_dict()
        capture.projected_prefix["messages"].clear()
        capture.source_response["content"][0]["signature"] = "changed"
        capture.context_updates[0]["text"] = "changed"
        capture.context_bindings[0]["turn"] = 9
        self.assertEqual(capture.to_dict(), original)
        self.assertEqual(NativeCapture.from_dict(original), capture)
        self.assertNotIn("private-signature", repr(capture))
        with self.assertRaises(FrozenInstanceError):
            capture.payload = b"changed"
        self.assertNotEqual(self.capture(model="different").payload, capture.payload)

    def test_capture_rejects_transport_envelope_and_ambiguous_bindings(self):
        with self.assertRaises(ValueError):
            self.capture(projected_prefix={"system": "", "tools": [], "messages": [], "headers": {}})
        with self.assertRaises(ValueError):
            self.capture(context_bindings=())
        with self.assertRaises(ValueError):
            self.capture(context_bindings=({"turn": 1, "user_message_index": 1, "update_message_index": 0},))
        with self.assertRaises(ValueError):
            NativeCapture.from_dict({**self.capture().to_dict(), "headers": {}})
        with self.assertRaises(ValueError):
            self.capture(
                context_updates=({"turn": 1, "text": "one"}, {"turn": 2, "text": "two"}),
                context_bindings=({"turn": 1, "user_message_index": 0, "update_message_index": 1},
                                  {"turn": 2, "user_message_index": 0, "update_message_index": 1}))

    def test_old_capture_bytes_and_digest_are_unchanged_when_binding_unknown(self):
        old = {"version": 1, "model": "legacy", "projected_prefix": {
                   "system": "policy", "tools": [], "messages": [{"role": "user", "content": "雪"}]},
               "source_response": {"content": [{"type": "text", "text": "answer"}]},
               "context_updates": [], "context_bindings": []}
        old_bytes = json.dumps(old, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                               allow_nan=False).encode("utf-8")
        restored = NativeCapture.from_dict(old)
        explicit_unknown = NativeCapture(**{k: v for k, v in old.items() if k != "version"},
                                         account_binding=None)
        self.assertEqual(restored.payload, old_bytes)
        self.assertEqual(explicit_unknown.payload, old_bytes)
        self.assertEqual(hashlib.sha256(restored.payload).digest(), hashlib.sha256(old_bytes).digest())
        self.assertIsNone(restored.account_binding)
        self.assertNotIn("account_binding", restored.to_dict())

    def test_known_binding_round_trips_is_private_and_changes_capture_digest(self):
        marker = "native-account-v1:sha256:" + "a" * 64
        original = self.capture()
        known = self.capture(account_binding=marker)
        restored = NativeCapture.from_dict(json.loads(known.payload))
        self.assertEqual(restored.account_binding, marker)
        self.assertEqual(restored.payload, known.payload)
        self.assertNotEqual(hashlib.sha256(known.payload).digest(), hashlib.sha256(original.payload).digest())
        self.assertNotEqual(self.capture(account_binding="native-account-v1:sha256:" + "b" * 64).payload,
                            known.payload)
        self.assertNotIn(marker, repr(known))
        changed = known.to_dict()
        changed["account_binding"] = "native-account-v1:sha256:" + "c" * 64
        self.assertEqual(known.account_binding, marker)

    def test_binding_requires_exact_versioned_digest_and_serialized_unknown_is_omitted(self):
        for marker in ("", "raw-account-uuid", "native-account-v2:sha256:" + "a" * 64,
                       "native-account-v1:sha256:" + "A" * 64,
                       "native-account-v1:sha256:" + "a" * 63, 123):
            with self.subTest(marker=marker), self.assertRaises(ValueError):
                self.capture(account_binding=marker)
        with self.assertRaises(ValueError):
            NativeCapture.from_dict({**self.capture().to_dict(), "account_binding": None})

    def test_launch_keeps_old_constructor_and_does_not_compare_or_render_cleanup(self):
        env = {"PA_INVOCATION_TOKEN": "private-launch-token"}
        files = (Path("owned-file"),)
        legacy = Launch(["native-arg"], env, files)
        calls = []
        close = lambda: calls.append("closed")
        launch = Launch(["native-arg"], env, files, ("wrapper", "--"), close)
        self.assertEqual(legacy.command_prefix, ())
        self.assertIsNone(legacy.close)
        self.assertEqual(launch.argv, legacy.argv)
        self.assertEqual(launch.env, env)
        self.assertEqual(launch.files, files)
        self.assertEqual(launch.command_prefix, ("wrapper", "--"))
        self.assertEqual(launch, Launch(["native-arg"], env, files, ("wrapper", "--"), lambda: None))
        self.assertNotEqual(launch, legacy)
        self.assertEqual(calls, [])
        self.assertNotIn("private-launch-token", repr(launch))
        self.assertNotIn("close=", repr(launch))
        launch.close()
        self.assertEqual(calls, ["closed"])

    def test_service_configuration_is_fresh_private_and_never_invokes_callbacks_on_read(self):
        calls = []
        def callback(**kwargs):
            calls.append(kwargs)
            return 7
        env = {"PA_INVOCATION_ADDRESS": "address", "PA_INVOCATION_TOKEN": "private-token",
               "PA_INVOCATION_SCOPE": "scope"}
        services = NativeServices(invocation_env=env, refresh_snapshot=callback,
                                  append_segment=callback, import_public_history=callback,
                                  attest_history=callback, finish_capture=callback)
        env["PA_INVOCATION_TOKEN"] = "changed"
        services.invocation_env.clear()
        self.assertEqual(services.invocation_env["PA_INVOCATION_TOKEN"], "private-token")
        self.assertEqual(calls, [])
        self.assertIsNone(services.inspect_snapshot)
        self.assertEqual(services.append_segment(source_id="source"), 7)
        self.assertEqual(calls, [{"source_id": "source"}])
        context = TurnContext("cid", 1, Path("."), Path("."), "sink", "sink-token",
                              native_services=services)
        self.assertNotIn("private-token", repr(context))
        self.assertNotIn("private-token", repr(services))
        with self.assertRaises(FrozenInstanceError):
            services.refresh_snapshot = callback
        with self.assertRaises(ValueError):
            NativeServices(invocation_env={**env, "EXTRA": "data"}, refresh_snapshot=callback,
                           append_segment=callback, import_public_history=callback,
                           attest_history=callback, finish_capture=callback)

    def test_optional_inspection_uses_snapshot_protocol_and_stays_private(self):
        from packages.agent.context import build_history_snapshot
        snapshot = build_history_snapshot([], provider="anthropic", runtime="native",
                                          wire_format="synthetic", through_turn=0)
        calls = []

        class Inspect:
            def __repr__(self):
                return "private-inspection-callback"

            def __call__(self, *, provider, wire_format):
                calls.append((provider, wire_format))
                return snapshot

        def unused(**kwargs):
            raise AssertionError("unrelated callback must not be invoked")

        arguments = dict(
            invocation_env={"PA_INVOCATION_ADDRESS": "address", "PA_INVOCATION_TOKEN": "private-token",
                            "PA_INVOCATION_SCOPE": "scope"},
            refresh_snapshot=unused, append_segment=unused, import_public_history=unused,
            attest_history=unused, finish_capture=unused)
        inspect = Inspect()
        services = NativeServices(**arguments, inspect_snapshot=inspect)
        self.assertEqual(calls, [])
        self.assertIs(services.inspect_snapshot(provider="anthropic", wire_format="synthetic"), snapshot)
        self.assertEqual(calls, [("anthropic", "synthetic")])
        self.assertNotIn("private-inspection-callback", repr(services))
        self.assertNotIn("private-token", repr(services))
        self.assertIsNone(NativeServices(**arguments, inspect_snapshot=None).inspect_snapshot)
        with self.assertRaises(FrozenInstanceError):
            services.inspect_snapshot = None
        with self.assertRaises(ValueError):
            NativeServices(**arguments, inspect_snapshot="not callable")


if __name__ == "__main__":
    unittest.main()
