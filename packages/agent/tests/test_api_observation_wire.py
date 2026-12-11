"""Direct rendering of validated observations; source import belongs to context."""
import copy
import json
import unittest

from packages.agent.api import wire


def observation(text):
    return {"type": "assistant_observation", "kind": "reasoning_summary",
            "text": text, "status": "interrupted"}


class ObservationWireTests(unittest.TestCase):
    def test_observation_stays_between_original_turn_facts_and_end_with_exact_text(self):
        for provider in ("openai", "anthropic"):
            for text in ('检查 🛰️ e\u0301\n"quoted"\\path\u0000\r\n', "", "  trailing space  "):
                with self.subTest(provider=provider, text=text):
                    entry = observation(text)
                    before = [{"type": "user", "text": "original request"},
                              {"type": "tool_call", "call_id": "original-call", "name": "weather",
                               "arguments": {"operation": "search", "query": "Paris"}},
                              {"type": "tool_result", "call_id": "original-call", "outcome": "completed",
                               "result": {"status": "ok", "data": {"locations": []}}},
                              {"type": "assistant", "text": "observed partial answer"}]
                    after = [{"type": "turn_end", "status": "cancelled", "error_code": "turn_cancelled"},
                             {"type": "user", "text": "next actual request"}]
                    history = [*before, entry, *after]
                    original = copy.deepcopy(history)
                    rendered = wire.history_input(provider, history)
                    self.assertEqual(rendered[:4], wire.history_input(provider, before))
                    self.assertEqual(rendered[5:], wire.history_input(provider, after))
                    self.assertEqual(len(rendered), len(history))
                    self.assertEqual(rendered[4]["role"], "user")
                    self.assertEqual(set(rendered[4]), {"role", "content"})
                    self.assertEqual(json.loads(rendered[4]["content"]), entry)
                    self.assertEqual(json.loads(rendered[4]["content"])["text"], text)
                    self.assertNotIn('\\u68c0', rendered[4]["content"])
                    self.assertEqual([e for e in history if e["type"] == "user"], [before[0], after[1]])
                    self.assertEqual(history, original)
                    self.assertNotIn({"role": "assistant", "content": text}, rendered)

    def test_shared_per_entry_native_rendering_preserves_repetition_and_user_lookalikes(self):
        entry = observation("same observed text")
        lookalike = json.dumps(entry, ensure_ascii=False)
        history = [{"type": "user", "text": lookalike}, entry,
                   {"type": "assistant", "text": "same observed text"}, copy.deepcopy(entry),
                   {"type": "turn_end", "status": "cancelled"},
                   {"type": "user", "text": "continue"}]
        original = copy.deepcopy(history)
        for provider in ("openai", "anthropic"):
            # API/Claude reconstruction and Codex journal append share this seam.
            incremental = []
            for source_entry in history:
                incremental.extend(wire.history_input(provider, [source_entry]))
            self.assertEqual(incremental, wire.history_input(provider, history))
            self.assertEqual(len(incremental), 6)
            self.assertEqual(incremental[0], {"role": "user", "content": lookalike})
            self.assertEqual(incremental[2], {"role": "assistant", "content": "same observed text"})
            self.assertEqual(incremental[1], incremental[3])
            self.assertEqual(json.loads(incremental[1]["content"]), entry)
            self.assertEqual(incremental[-1], {"role": "user", "content": "continue"})
        self.assertEqual(history, original)


if __name__ == "__main__":
    unittest.main()
