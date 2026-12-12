"""Ordinary CLI launch contract, with synthetic children and no provider traffic."""
import json
import os
import subprocess
import sys
import unittest
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import patch

from kit import REPO, Workspace
from packages.agent import assistant_mode, procs
from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runtimes.base import CatalogModel, Final, Native, NativeCLIInput, NativeObservationGap, Text, TurnContext
from packages.agent.runtimes.claude_code_local import ClaudeCodeLocal
from packages.agent.runtimes.codex_local import CodexLocal, RUNTIME
from packages.domain_api import generate


class DelegationTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.env = {"PA_INVOCATION_ADDRESS": "127.0.0.1:1",
                    "PA_INVOCATION_TOKEN": "synthetic-private-token",
                    "PA_INVOCATION_SCOPE": json.dumps({"conversation_id": "c", "turn": 1, "launch_id": "l"})}
        self.context = TurnContext("c", 1, REPO, self.ws.home / "turns", "sink", "event-token",
                                   native_services=SimpleNamespace(invocation_env=self.env))
        self.claude = ClaudeCodeLocal()
        self.claude.catalog_refresh_end(self.claude.catalog_refresh_begin(),
                                       (CatalogModel("sonnet", resolved_id="synthetic-wire", efforts=("high",)),))

    def launch(self, native=None):
        return self.claude.launch("sonnet", "high", native or {}, self.context)

    def test_claude_direct_launch_config_and_native_auth_ownership(self):
        for session in (None, "saved-native-session"):
            with self.subTest(session=session):
                launch = self.launch({"session_id": session} if session else {})
                self.assertEqual(launch.command_prefix, ())
                self.assertIsNone(launch.drive)
                self.assertIsNone(launch.close)
                self.assertFalse(hasattr(self.claude, "history_wire_format"))
                argv = launch.argv
                self.assertEqual(argv[:1], ["-p"])
                self.assertEqual(argv[argv.index("--model") + 1], "sonnet")
                self.assertEqual(argv[argv.index("--effort") + 1], "high")
                if session:
                    self.assertEqual(argv[argv.index("--resume") + 1], session)
                else:
                    self.assertNotIn("--resume", argv)
                self.assertEqual(argv[argv.index("--tools") + 1], "")
                self.assertEqual(argv[argv.index("--setting-sources") + 1], "")
                self.assertEqual(argv[argv.index("--system-prompt") + 1], assistant_mode.text_with_skills())
                self.assertEqual(argv[argv.index("--system-prompt-snapshot") + 1], "off")
                self.assertIn("--strict-mcp-config", argv)
                self.assertNotIn("--plugin-dir", argv)
                for name in ("ANTHROPIC_BASE_URL", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
                             "CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"):
                    self.assertNotIn(name, launch.env)
                self.assertEqual(len(launch.files), 1)
                config = launch.files[0]
                self.assertEqual(config.stat().st_mode & 0o777, 0o600)
                server = json.loads(config.read_text())["mcpServers"]
                self.assertEqual(set(server), {"pa"})
                self.assertEqual(server["pa"]["command"], str(REPO / "bin" / "pa-tools"))
                self.assertEqual(server["pa"]["args"], ["--require-invocation-channel"])
                self.assertEqual(server["pa"]["env"], {"PA_EVENT_SINK": "sink", "PA_EVENT_TOKEN": "event-token", **self.env})
                self.assertNotIn("synthetic-private-token", " ".join(argv))
                config.unlink()  # The runner owns launch-file cleanup.

    def test_all_public_native_bindings_are_available_without_loading_skills(self):
        expected = {tool["name"] for tool in generate.tools_document()["tools"]} | {"expand_skill_details"}
        self.assertEqual(set(assistant_mode.bindings()), expected)
        argv = self.launch().argv
        allowed = argv[argv.index("--allowedTools") + 1:argv.index("--disallowedTools")]
        self.assertEqual(set(allowed), {"mcp__pa__" + name for name in expected})
        self.assertIn("mcp__pa__weather", allowed)
        self.assertNotIn("Bash", allowed)
        codex = CodexLocal().launch("model", "high", {}, self.context)
        setting = next(arg for arg in codex.argv if arg.startswith("mcp_servers.pa.enabled_tools="))
        self.assertEqual(set(json.loads(setting.split("=", 1)[1])), expected)
        self.assertIn('mcp_servers.pa.args=["--require-invocation-channel"]', codex.argv)
        self.assertIs(type(RUNTIME), CodexLocal)
        self.assertIsNone(codex.drive)
        self.assertNotIn("app-server", codex.argv)
        self.assertFalse(any("base_url" in arg or "model_provider=" in arg for arg in codex.argv))

    def test_unconsumed_history_refuses_before_config_or_catalog(self):
        self.context = replace(self.context, history=[{
            "type": "tool_result", "call_id": "write-1", "outcome": "uncertain", "result": {}}])
        for runtime in (self.claude, CodexLocal()):
            with self.subTest(runtime=runtime.name), patch.object(assistant_mode, "write_config") as write:
                with self.assertRaises(NativeHistoryUnavailable):
                    runtime.launch("model", "high", {}, self.context)
                write.assert_not_called()

    def test_codex_full_startup_inventory_preserves_fresh_and_resumed_controls(self):
        for native in ({}, {"thread_id": "saved-session"}):
            with self.subTest(resume=bool(native)):
                launch = CodexLocal().launch("model", "low", native, self.context)
                argv = launch.argv
                self.assertNotIn("--enable", argv)
                self.assertFalse(any("mcp_tool_list_changed" in arg or "--app-discovery" in arg for arg in argv))
                self.assertEqual([argv[i + 1] for i, word in enumerate(argv) if word == "--disable"],
                    ["shell_tool", "unified_exec", "apps", "plugins", "code_mode_host", "multi_agent",
                     "image_generation", "goals", "view_image", "sleep_tool"])
                self.assertEqual(argv[argv.index("--model") + 1], "model")
                self.assertIn('model_reasoning_effort="low"', argv)
                self.assertIn("--ignore-user-config", argv)
                self.assertIn("--ignore-rules", argv)
                self.assertEqual(argv[argv.index("-s") + 1], "read-only")
                self.assertEqual(launch.env, self.env)
                self.assertEqual(argv[-3:] if native else argv[-1:],
                                 ["resume", "saved-session", "-"] if native else ["-"])
                settings = dict(arg.split("=", 1) for i, arg in enumerate(argv) if i and argv[i - 1] == "-c")
                self.assertEqual(json.loads(settings["mcp_servers.pa.enabled_tools"]), assistant_mode.bindings())
                self.assertEqual(json.loads(settings["mcp_servers.pa.args"]),
                                 ["--require-invocation-channel"])
                self.assertEqual(json.loads(settings["developer_instructions"]), assistant_mode.text_with_skills())

    def test_codex_prepared_input_preserves_exact_bytes_and_launch_controls(self):
        from packages.agent.cli_history import HISTORY_INSTRUCTION
        runtime = CodexLocal()
        question = "Literal current question\nUnicode café\u2028last line\n"
        envelope = json.dumps({"history":[{"type":"tool_result", "call_id":"prior-call",
            "result":{"status":"ok", "data":{"count":1, "flag":True}}}],
            "current_user":{"text":question}}, ensure_ascii=False)
        clock = "Current date and time (UTC): 2026-12-12T23:30:00Z\n"
        context = replace(self.context, context_update=clock)
        for native in ({}, {"thread_id":"saved-session"}):
            baseline = runtime.launch("model", "low", native, context)
            self.assertIsNone(baseline.stdin)
            for text, instruction in ((question, ""), (envelope, HISTORY_INSTRUCTION)):
                with self.subTest(resume=bool(native), history=bool(instruction)):
                    supplied = NativeCLIInput("", text, instruction)
                    with patch.object(assistant_mode, "context_update", side_effect=AssertionError("no new clock")):
                        launch = runtime.launch("model", "low", native, replace(context, native_input=supplied))
                    self.assertEqual(launch.stdin.encode("utf-8"), text.encode("utf-8"))
                    expected = list(baseline.argv)
                    index = next(i for i, value in enumerate(expected) if value.startswith("developer_instructions="))
                    policy = assistant_mode.text_for_turn(clock) + ("\n" + instruction if instruction else "")
                    expected[index] = "developer_instructions=" + json.dumps(policy)
                    self.assertEqual(launch.argv, expected, "history must not change model, resume, MCP or denied tools")
                    self.assertEqual(policy.count(clock), 1)
                    self.assertNotIn(text, policy)
                    self.assertNotIn("--input-format", launch.argv)
                    self.assertNotIn("--replay-user-messages", launch.argv)
                    self.assertEqual(launch.env, baseline.env)
                    self.assertEqual(launch.argv[-3:] if native else launch.argv[-1:],
                                     ["resume", "saved-session", "-"] if native else ["-"])
                    self.assertEqual(supplied, NativeCLIInput("", text, instruction))
        self.assertEqual(runtime.parse('{"type":"thread.started","thread_id":"saved-session"}'),
                         [Native({"thread_id":"saved-session"})])

    def test_codex_invalid_prepared_input_and_unconsumed_history_refuse(self):
        runtime = CodexLocal()
        invalid = ({"text":"x"}, NativeCLIInput("invented-echo", "x"), NativeCLIInput(None, "x"),
                   NativeCLIInput("", None), NativeCLIInput("", "x", None))
        for supplied in invalid:
            with self.subTest(input_type=type(supplied).__name__), self.assertRaises(NativeHistoryUnavailable):
                runtime.launch("model", "low", {}, replace(self.context, native_input=supplied))
        with self.assertRaises(NativeHistoryUnavailable):
            runtime.launch("model", "low", {"thread_id":"saved"}, replace(self.context,
                native_input=NativeCLIInput("", "new question"), history=[{"type":"assistant", "text":"not consumed"}]))

    def test_scripted_cli_stdin_events_and_environment_without_interception(self):
        self.context = SimpleNamespace(**{**vars(self.context), "context_update":
            "Current date and time (UTC): 2026-12-12T23:30:00Z\n"})
        launch = self.launch()
        prompt = "A complete public request\nwith literal second line."
        child = '''import json, os, sys
prompt = sys.stdin.read()
assert prompt == "A complete public request\\nwith literal second line."
assert "OPENAI_API_KEY" not in os.environ and "ANTHROPIC_API_KEY" not in os.environ
assert os.environ["CLAUDE_CONFIG_DIR"] == "synthetic-native-config"
assert "ANTHROPIC_BASE_URL" not in os.environ
assert "--plugin-dir" not in sys.argv and sys.argv[sys.argv.index("--tools") + 1] == ""
policy = sys.argv[sys.argv.index("--system-prompt") + 1]
assert policy.endswith("\\n\\nCurrent date and time (UTC): 2026-12-12T23:30:00Z\\n")
assert policy.count("Current date and time (UTC):") == 1
for event in [
 {"type":"system","subtype":"init","session_id":"native-owned-id"},
 {"type":"stream_event","event":{"type":"message_start","message":{"id":"m1"}}},
 {"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}},
 {"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"answer"}}},
 {"type":"stream_event","event":{"type":"content_block_stop","index":0}},
 {"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"answer"}]}},
 {"type":"result","subtype":"success","is_error":False,"terminal_reason":"completed"}]:
 print(json.dumps(event), flush=True)
'''
        env = procs.clean_env({"PATH": os.defpath, "CLAUDE_CONFIG_DIR": "synthetic-native-config",
                               "OPENAI_API_KEY": "fake", "ANTHROPIC_API_KEY": "fake", **launch.env})
        result = subprocess.run([sys.executable, "-c", child, *launch.argv], input=prompt,
                                text=True, capture_output=True, env=env, cwd=self.ws.home, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        events = [item for line in result.stdout.splitlines() for item in self.claude.parse(line)]
        self.assertEqual(events, [Native({"session_id": "native-owned-id"}), Text("answer"), Text("\n\n"),
                                  NativeObservationGap(None, None, "assistant", ({"type": "text", "text": "answer"},)),
                                  Final(True)])
        self.assertFalse(events[0].input_accepted)
        self.assertIsNone(events[0].history_covered_through_turn)

    def test_both_cli_instruction_flags_use_only_the_supplied_turn_clock(self):
        prefix = assistant_mode.text_with_skills()
        for turn, update in enumerate(("Current date and time (UTC): 2026-12-12T23:30:00Z\n",
                                       "Current date and time (UTC): 2026-12-13T00:30:00Z\n"), 1):
            context = SimpleNamespace(**{**vars(self.context), "turn": turn, "context_update": update})
            with patch.object(assistant_mode, "context_update", side_effect=AssertionError("must not recapture clock")):
                claude = self.claude.launch("sonnet", "high", {"session_id": "saved"}, context)
                codex = CodexLocal().launch("model", "high", {"thread_id": "saved"}, context)
            self.assertEqual(claude.argv[claude.argv.index("--system-prompt") + 1], prefix + "\n" + update)
            self.assertEqual(claude.argv[claude.argv.index("--system-prompt-snapshot") + 1], "off")
            instruction = next(arg for arg in codex.argv if arg.startswith("developer_instructions="))
            self.assertEqual(json.loads(instruction.split("=", 1)[1]), prefix + "\n" + update)
            self.assertEqual(claude.argv[claude.argv.index("--resume") + 1], "saved")
            self.assertEqual(codex.argv[-3:], ["resume", "saved", "-"])
        self.assertEqual(assistant_mode.text_with_skills(), prefix)

    def test_native_failure_and_lost_session_meanings_preserved(self):
        for native_error, code in (("authentication_failed", "runtime_not_logged_in"),
                                   ("model_not_found", "model_or_effort_rejected")):
            self.assertEqual(self.claude.parse(json.dumps({"type": "assistant", "error": native_error,
                              "message": {"content": []}})), [
                NativeObservationGap(None, None, "assistant", ({"type": "unsupported"},)), Final(False, code)])
        self.assertEqual(self.claude.exit_error(1, "No conversation found with session ID:x"), "session_unavailable")
        self.assertEqual(self.claude.parse('{"type":"result","subtype":"success","is_error":false}'), [])


if __name__ == "__main__":
    unittest.main()
