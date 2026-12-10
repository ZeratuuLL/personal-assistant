"""Production adapter ownership and private launch capability checks."""
import json
from types import SimpleNamespace
from urllib.parse import urlsplit
import unittest
from unittest.mock import Mock,patch
from packages.agent.runtimes import claude_code_local,codex_local,native_gateway
from packages.agent.runtimes.base import CatalogModel, TurnContext
from packages.agent.runtimes.native_protocol import NativeNames
from packages.agent.tests import test_native_journal as fixture

class NativeLaunchTests(unittest.TestCase):
    def setUp(self):
        fixture.NativeJournalTests.setUp(self)
    snapshot=fixture.NativeJournalTests.snapshot
    append_segment=fixture.NativeJournalTests.append_segment

    def test_claude_launch_binds_model_resume_plugin_and_private_services(self):
        context=TurnContext(self.cid,1,self.root,self.root/"private","event-address","event-token",
                            native_services=self.services)
        gateway=SimpleNamespace(endpoint=urlsplit("https://api.anthropic.com"),plugin=self.root/"plugin",names=NativeNames(),address="http://127.0.0.1:1",close=Mock())
        runtime = claude_code_local.ClaudeCodeLocal()
        runtime.catalog_refresh_end(runtime.catalog_refresh_begin(),
                                    (CatalogModel('selected-model', resolved_id='resolved-wire'),))
        for native in ({},{"session_id":"retained"}):
            with self.subTest(native=native),patch.object(native_gateway,"NativeGateway",return_value=gateway) as bridge,patch.object(claude_code_local,"command_prefix",return_value=("wrapper","policy")):
                launch=runtime.launch("selected-model","high",native,context)
                self.assertEqual(launch.command_prefix,("wrapper","policy"))
                self.assertEqual(bridge.call_args.kwargs["expected_model"],"resolved-wire")
                self.assertEqual(launch.argv[launch.argv.index("--model")+1],"selected-model")
                self.assertEqual(launch.argv[launch.argv.index("--effort")+1],"high")
                self.assertEqual("--resume" in launch.argv,bool(native))
                if native:self.assertEqual(launch.argv[launch.argv.index("--resume")+1],"retained")
                self.assertIn("--include-partial-messages",launch.argv)
                self.assertEqual(launch.env["ANTHROPIC_BASE_URL"],gateway.address)
                registered=launch.argv[launch.argv.index("--tools")+1].split(",")
                self.assertIn("mcp__pa_native__weather",registered)
                self.assertIn("mcp__pa_native__expand_skill_details",registered)
                self.assertNotIn("Bash",registered)
                self.assertNotIn("mcp__pa__weather",registered)
                self.assertIn("--strict-mcp-config",launch.argv)
                self.assertEqual(launch.argv[launch.argv.index("--setting-sources")+1],"")
                config=json.loads(launch.files[0].read_text())["mcpServers"]["pa"]
                self.assertEqual(config["args"],["--require-invocation-channel"])
                for name,value in self.services.invocation_env.items():
                    self.assertEqual(config["env"][name],value)
                    self.assertNotIn(value,launch.argv)
                self.assertEqual(launch.files[0].stat().st_mode&0o777,0o600)
                launch.close()
        self.assertEqual(gateway.close.call_count,2)

    def test_setup_failure_closes_gateway_before_launch_ownership_transfer(self):
        context=TurnContext(self.cid,1,self.root,self.root/"private","sink","token",native_services=self.services)
        gateway=SimpleNamespace(endpoint=urlsplit("https://api.anthropic.com"),close=Mock())
        runtime = claude_code_local.ClaudeCodeLocal()
        runtime.catalog_refresh_end(runtime.catalog_refresh_begin(), (CatalogModel('model'),))
        with patch.object(native_gateway,"NativeGateway",return_value=gateway),patch.object(claude_code_local,"command_prefix",return_value=("wrapper",)),patch.object(claude_code_local.assistant_mode,"write_config",side_effect=OSError):
            with self.assertRaises(OSError):
                runtime.launch("model","high",{},context)
        gateway.close.assert_called_once_with()

    def test_codex_channel_is_required_even_without_private_env(self):
        context=TurnContext(self.cid,1,self.root,self.root/"private","sink","token")
        launch=codex_local.CodexLocal().launch("model","high",{},context)
        self.assertIn('mcp_servers.pa.args=["--require-invocation-channel"]',launch.argv)
        self.assertEqual(launch.env,{})
        self.assertFalse(hasattr(codex_local.CodexLocal(),"history_wire_format"))

if __name__=="__main__":unittest.main()
