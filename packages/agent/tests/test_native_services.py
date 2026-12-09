"""Private native contract containers, with synthetic source material only."""
from dataclasses import FrozenInstanceError
from pathlib import Path
import unittest

from packages.agent.runtimes.base import NativeCapture, NativeServices, TurnContext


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


if __name__ == "__main__":
    unittest.main()
