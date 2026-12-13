"""Ordinary native launch configuration and the required MCP channel."""
import asyncio
import io
import json
import os
import unittest
from contextlib import redirect_stderr
from dataclasses import replace
from unittest.mock import Mock, patch

from kit import REPO, Workspace
from packages.agent.runtimes import codex_local
from packages.agent.runtimes.base import InvocationServices, TurnContext
from packages.domain_api import generate, invoke, mcp_server


class NativeLaunchTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.invocation_env = {"PA_INVOCATION_ADDRESS": "127.0.0.1:1", "PA_INVOCATION_TOKEN": "fixture-token",
                               "PA_INVOCATION_SCOPE": json.dumps({"conversation_id": "c", "turn": 1,
                                                                  "launch_id": "launch"})}
        self.context = TurnContext("c", 1, REPO, self.ws.home / "turns", "event-address", "event-token",
                                   native_services=InvocationServices(invocation_env=self.invocation_env))

    def test_native_startup_lists_every_full_public_schema_without_skill_discovery(self):
        channel = Mock()
        channel.discovery.side_effect = AssertionError("native tools do not wait for skill discovery")
        server = mcp_server.ToolServer(channel=channel, require_invocation_channel=True)
        tools = asyncio.run(server._list())
        expected = [*generate.tools_document()["tools"], invoke.loader_definition()]
        self.assertEqual({tool.name: (tool.description, tool.inputSchema) for tool in tools},
                         {tool["name"]: (tool["description"], tool["input_schema"]) for tool in expected})
        self.assertEqual(len(tools), len(expected))
        self.assertIn("weather", {tool.name for tool in tools})
        channel.discovery.assert_not_called()
        channel.begin.assert_not_called()

    def test_codex_channel_is_required_even_without_private_env(self):
        launch = codex_local.CodexLocal().launch("model", "high", {}, replace(self.context, native_services=None))
        args = next(arg for arg in launch.argv if arg.startswith("mcp_servers.pa.args="))
        flags = json.loads(args.split("=", 1)[1])
        self.assertEqual(flags, ["--require-invocation-channel"])
        self.assertEqual(launch.env, {})
        self.assertFalse(hasattr(codex_local.CodexLocal(), "history_wire_format"))
        error = io.StringIO()
        with (patch.dict(os.environ, {}, clear=True), redirect_stderr(error),
              patch.object(mcp_server.invoke, "Registry") as registry):
            self.assertEqual(mcp_server.main(flags), 1)
        self.assertEqual(error.getvalue(), "Task invocation is unavailable.\n")
        registry.assert_not_called()


if __name__ == "__main__":
    unittest.main()
