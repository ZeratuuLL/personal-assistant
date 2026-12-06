"""The app's one tool-call limit against the bounds the tool definitions declare.

A configuration check: nothing is started or timed. Run from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -v
"""
import unittest

from kit import REPO  # noqa: F401  (puts the repository on the import path)

from packages.agent import assistant_mode
from packages.agent.runtimes.base import TurnContext
from packages.agent.runtimes.claude_code_local import RUNTIME as CLAUDE
from packages.agent.runtimes.codex_local import RUNTIME as CODEX
from packages.domain_api import definition

LIMIT_SECONDS = 64_800


class CallLimitTests(unittest.TestCase):
    def test_the_limit_strictly_exceeds_every_declared_bound(self):
        definitions = definition.load_all(require_bound=True)
        self.assertEqual(assistant_mode.CALL_LIMIT_SECONDS, LIMIT_SECONDS)
        largest = definition.check_call_limit(assistant_mode.CALL_LIMIT_SECONDS, definitions)
        self.assertGreater(assistant_mode.CALL_LIMIT_SECONDS, largest)
        with self.assertRaises(definition.CallLimitError):  # equality is rejected, not only a smaller limit
            definition.check_call_limit(largest, definitions)

    def test_every_limit_a_launch_sets_is_that_one_number(self):
        private = REPO / ".dev" / "agent-tests" / "call-limit"
        context = TurnContext(conversation_id="0" * 32, turn=1, checkout=REPO, private_dir=private,
                              sink_address="127.0.0.1:9", sink_token="0" * 32)
        claude = CLAUDE.launch("model", "low", {}, context)
        try:
            import json
            [config] = claude.files
            server = json.loads(config.read_text(encoding="utf-8"))["mcpServers"]["pa"]
            # Claude Code's limits are in milliseconds: the server's own, the global one and the idle one.
            self.assertEqual({server["timeout"], int(claude.env["MCP_TOOL_TIMEOUT"]),
                              int(claude.env["CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT"])}, {LIMIT_SECONDS * 1000})
        finally:
            for path in claude.files:
                path.unlink(missing_ok=True)
            private.rmdir()
        codex = CODEX.launch("model", "low", {}, context)
        self.assertIn(f"mcp_servers.pa.tool_timeout_sec={LIMIT_SECONDS}", codex.argv)
        definition.check_call_limit(LIMIT_SECONDS, definition.load_all(require_bound=True))


if __name__ == "__main__":
    unittest.main()
