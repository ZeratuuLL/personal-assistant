"""The ``monarch`` tool and skill as each backend sees them, and chats saved before they existed."""
import unittest
from unittest.mock import patch

from packages.agent import store
from packages.agent.api import wire
from packages.domain_api import generate, invoke, mcp_server
from packages.monarch.cli import WANTED

LOAD = [{"type": "tool_call", "call_id": "a", "name": "expand_skill_details", "arguments": {"name": "monarch"}},
        {"type": "tool_result", "call_id": "a", "result": "Monarch skill", "outcome": "completed"}]
# Pinned at fe9bd18f, the last release without the skill.
BEFORE = {"openai": "38c6c4d13f0ba90ce0f93ccc3750eb95115f32d8a9148b7986b8eb1caf451628",
          "anthropic": "f6d399a23b5642ae066a17153a3fef7ada3daaa581bf39f45bf8122d8d4a56ab"}


def names(tools):
    return [tool["name"] for tool in tools]


class MonarchSkillTests(unittest.TestCase):
    def test_the_tool_is_visible_only_after_its_skill_is_loaded(self):
        self.assertNotIn("monarch", names(invoke.visible_definitions(())))
        self.assertEqual(["expand_skill_details", "location", "monarch"], names(invoke.visible_definitions(("monarch",))))

    def test_openai_and_local_requests_gain_the_tool_with_the_load(self):
        self.assertNotIn("monarch", names(wire.request_tools("openai", [])))
        self.assertIn("monarch", names(wire.request_tools("openai", LOAD)))

    def test_anthropic_gets_the_tool_once_in_a_message_and_keeps_its_first_list(self):
        sent = []
        wire.offer_loaded_tools("anthropic", sent, LOAD)
        wire.offer_loaded_tools("anthropic", sent, LOAD)
        self.assertEqual([("system", [("tool_addition", "monarch")])],
                         [(message["role"], [(block["type"], block["tool"]["definition"]["name"]) for block in message["content"]])
                          for message in sent])
        self.assertEqual(wire.request_tools("anthropic", []), wire.request_tools("anthropic", LOAD))
        self.assertNotIn("monarch", names(wire.request_tools("anthropic", LOAD)))

    def test_claude_code_and_codex_list_it_and_none_of_monarchs_own_tools(self):
        listed = {tool.name for tool in mcp_server.ToolServer().tools()}
        self.assertIn("monarch", listed)
        self.assertFalse(listed & set(WANTED))

    def test_its_bubble_has_a_name(self):
        self.assertEqual("Monarch", store.tool_label("monarch"))

    def test_its_description_is_plain_yaml(self):
        """Claude Code and Codex read the front matter as YAML, where a colon and a space start a mapping."""
        skill, = (entry for entry in generate.skills_document()["skills"] if entry["id"] == "monarch")
        self.assertNotIn(": ", skill["description"])

    def test_a_chat_saved_before_the_skill_continues_with_its_own_instructions(self):
        for provider, (earlier, latest) in wire.BOOTSTRAP_UPGRADES.items():
            with self.subTest(provider=provider):
                self.assertIn(BEFORE[provider], earlier)
                old, new = wire.bootstrap(provider, "Earlier instructions"), wire.bootstrap(provider, "Current instructions")
                target = {"model": "made-up", "protocol": wire.PROTOCOLS[provider], "credential_binding": "key"}
                saved = {"version": 5, "provider": provider, "target": target, "bootstrap": old,
                         "context_updates": [], "responses": []}
                with patch.dict(wire.BOOTSTRAP_UPGRADES, {provider: ((*earlier, wire.digest(old)), wire.digest(new))}):
                    _, _, state = wire.initial(provider, [{"turn": 1, "type": "user", "text": "Hello"}], saved, target=target,
                                               bootstrap=new, context_updates=[{"turn": 1, "text": "clock"}])
                self.assertEqual(old, state["bootstrap"])


if __name__ == "__main__":
    unittest.main()
