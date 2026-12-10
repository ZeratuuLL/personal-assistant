"""Fixed native reconstruction remains separate from strict API validation."""
import copy
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from packages.agent import assistant_mode
from packages.agent.api import wire
from packages.agent.api.transport import ProviderError


def project(blocks):
    """Synthetic native paragraph/tool-name normalizer supplied by the owner."""
    text = "\n\n".join(b["text"] for b in blocks if b["type"] == "text")
    calls = [{"type": "tool_call", "call_id": b["id"], "name": b["name"].removeprefix("native__"),
              "arguments": b["input"]} for b in blocks if b["type"] == "tool_use"]
    return ([{"type": "assistant", "text": text}] if text else []) + calls


class NativeWireTests(unittest.TestCase):
    def setUp(self):
        self.target = {"runtime": "claude-code-local", "protocol": "anthropic-native-v1", "model": "native-model"}
        self.bootstrap = {"system": "stable policy", "tools": []}
        self.output = [{"type": "thinking", "thinking": "", "signature": "unchanged-signature"},
                       {"type": "text", "text": "first paragraph"}, {"type": "text", "text": "second paragraph"},
                       {"type": "tool_use", "id": "native-call-id", "name": "native__probe", "input": {"operation": "read"}}]
        captured = [{"role": "user", "content": "old user"}, {"role": "system", "content": "old owned clock"}]
        self.state = {"version": 3, "provider": "anthropic", "target": copy.deepcopy(self.target),
                      "bootstrap": copy.deepcopy(self.bootstrap), "input": copy.deepcopy(captured),
                      "updates": [{"turn": 1, "anchor": 1, "item": captured[1]}],
                      "context_updates": [{"turn": 1, "text": "old owned clock"}],
                      "responses": [{"anchor": 1, "input": captured, "output": self.output,
                                     "output_digest": wire.digest(self.output), "public": project(self.output)}]}
        self.history = [{"turn": 1, "type": "user", "text": "old user"},
                        *[{"turn": 1, **e} for e in project(self.output)],
                        {"turn": 1, "type": "tool_result", "call_id": "native-call-id", "result": {"facts": [1]}, "outcome": "completed"},
                        {"turn": 1, "type": "turn_end", "status": "completed"},
                        {"turn": 2, "type": "user", "text": "actual-current-user"}]

    def restore(self, state=None, **kwargs):
        return wire.initial_native_anthropic(self.history, self.state if state is None else state,
            **{"target": self.target, "bootstrap": self.bootstrap, "turn": 2,
               "context_update": "captured-current-clock", "project_response": project, **kwargs})

    def test_native_projection_preserves_raw_blocks_ids_prefix_and_inputs_without_effects(self):
        before = copy.deepcopy((self.history, self.state, self.target, self.bootstrap))
        with patch.object(assistant_mode, "context_update", side_effect=AssertionError("no clock")), \
                patch("packages.agent.credentials.get_api_key", side_effect=AssertionError("no credentials")):
            public, messages, state = self.restore()
        self.assertEqual(messages[:2], self.state["input"])
        self.assertEqual(messages[2], {"role": "assistant", "content": self.output})
        self.assertEqual(messages[3]["content"], [{"type": "tool_result", "tool_use_id": "native-call-id",
                                                "content": '{"facts":[1]}', "is_error": False}])
        self.assertEqual(messages[-2:], [{"role": "user", "content": "actual-current-user"},
                                        {"role": "system", "content": "captured-current-clock"}])
        self.assertEqual(public[1]["text"], "first paragraph\n\nsecond paragraph")
        self.assertEqual(state["responses"][0]["output"], self.output)
        self.assertEqual(before, (self.history, self.state, self.target, self.bootstrap))
        messages[2]["content"][0]["signature"] = "modified return value"
        self.assertEqual(self.output[0]["signature"], "unchanged-signature")

    def test_no_surviving_capture_uses_none_with_public_and_owned_context_intact(self):
        public, messages, state = wire.initial_native_anthropic(self.history, None, target=self.target,
            bootstrap=self.bootstrap, turn=2, context_update="captured-current-clock",
            owned_context_updates=[{"turn": 1, "text": "old owned clock"}], project_response=project)
        self.assertEqual(state["responses"], [])
        self.assertIn({"role": "system", "content": "old owned clock"}, messages)
        self.assertEqual(len([e for e in public if e["type"] == "tool_call"]), 1)
        self.assertNotIn("unchanged-signature", str(messages))
        fake = copy.deepcopy(self.state)
        fake.update(responses=[], input=[])
        with self.assertRaises(ProviderError):
            self.restore(fake)

    def test_wrong_target_or_changed_required_source_refuses(self):
        for mutation in ("runtime", "protocol", "provider", "prefix", "output", "public", "duplicate", "model"):
            state, target = copy.deepcopy(self.state), copy.deepcopy(self.target)
            if mutation == "runtime":
                target["runtime"] = "anthropic-api"
            elif mutation == "protocol":
                target["protocol"] = "unknown"
            elif mutation == "provider":
                state["provider"] = "openai"
            elif mutation == "prefix":
                state["responses"][0]["input"][0]["content"] = "changed"
            elif mutation == "output":
                state["responses"][0]["output"][0]["signature"] = "changed"
            elif mutation == "public":
                state["responses"][0]["public"][0]["text"] = "invented normalization"
            elif mutation == "model":
                target["model"] = "other-model"
            else:
                response = state["responses"][0]
                response["output"].append(copy.deepcopy(response["output"][-1]))
                response["public"] = project(response["output"])
                response["output_digest"] = wire.digest(response["output"])
            with self.subTest(mutation=mutation), self.assertRaises(ProviderError) as error:
                self.restore(state, target=target)
            self.assertEqual(error.exception.code, "session_unavailable")

    def test_native_projector_cannot_change_ids_or_modify_retained_output(self):
        def changed_ids(blocks):
            value = project(blocks)
            value[-1]["call_id"] = "rewritten-id"
            return value
        with self.assertRaises(ProviderError):
            self.restore(project_response=changed_ids)
        def changes_copy(blocks):
            value = project(blocks)
            blocks[0]["signature"] = "changed by callback"
            return value
        _, messages, state = self.restore(project_response=changes_copy)
        self.assertEqual(messages[2]["content"], self.output)
        self.assertEqual(state["responses"][0]["output"], self.output)

    def test_api_validators_and_initial_never_accept_native_protocol_or_projector(self):
        for protocol in ("anthropic-native-v1", "unknown"):
            state = copy.deepcopy(self.state)
            state["target"]["protocol"] = protocol
            with self.assertRaises(ProviderError):
                wire.validate_source("anthropic", self.history, state)
            snapshot = SimpleNamespace(source_continuations={"anthropic": state})
            with self.assertRaises(ProviderError):
                wire.snapshot_context(snapshot, self.history, provider="anthropic", continuation=state)
            for continuation in (None, state):
                with self.assertRaises(ProviderError):
                    wire.initial("anthropic", self.history, continuation, target=state["target"],
                                 bootstrap=self.bootstrap, turn=2, context_update=lambda: "unused")
        state = copy.deepcopy(self.state)
        state["target"]["protocol"] = "messages-2026-10-21"
        with self.assertRaises(ProviderError):
            wire.validate_source("anthropic", self.history, state)  # API projection does not join native paragraphs.


if __name__ == "__main__":
    unittest.main()
