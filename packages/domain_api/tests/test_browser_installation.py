"""Synthetic instance-selection vectors. No subprocess, home, sockets or cleanup."""
import argparse
from dataclasses import FrozenInstanceError
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import tempfile

from packages.domain_api.browser_installation import (NOT_SET_UP, BrowserInstallation, InstallationRefused,
                                                       UnusableRecord, add_arguments, from_arguments, for_request)
from packages.domain_api import dispatch
from packages.domain_api.validate import validate
from packages.agent.runtimes.base import TurnContext
from packages.agent.runtimes.codex_local import CodexLocal
from packages.agent.runtimes.claude_code_local import ClaudeCodeLocal
from packages.agent import assistant_mode

# Synthetic folders live in the checkout's ignored .dev/, never in the system temp folder.
SCRATCH = Path(__file__).resolve().parents[3] / ".dev" / "test-work"


class RecordedTests(unittest.TestCase):
    """An unusable recorded installation adds no startup arguments."""
    def test_an_unusable_record_keeps_no_startup_arguments(self):
        self.assertEqual(UnusableRecord().startup_args(), [])


class InstallationTests(unittest.TestCase):
    def test_complete_unique_operator_pair(self):
        parser = argparse.ArgumentParser(allow_abbrev=False)
        add_arguments(parser)
        SCRATCH.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=SCRATCH) as empty:
            self.assertIsNone(from_arguments(parser.parse_args([]), empty))
        target = BrowserInstallation("a" * 32)
        self.assertEqual(from_arguments(parser.parse_args(target.startup_args())), target)
        with self.assertRaises(FrozenInstanceError):
            target.extension_id = "b" * 32
        for words in (["--browser-installation", "joint"], ["--browser-extension-id", "a" * 32]):
            with self.assertRaises(ValueError):
                from_arguments(parser.parse_args(words))
        for words in (target.startup_args() + target.startup_args(), ["--browser-installation", "legacy"], ["--unknown", "joint"]):
            with self.assertRaises(SystemExit):
                parser.parse_args(words)

    def test_only_eligible_validated_calls_receive_private_flags(self):
        target = BrowserInstallation("a" * 32)
        for tool, operation, arguments, expected in (
            ("flight", "connection_status", {"source": "alaska"}, True),
            ("flight", "search", {"source": "united"}, True),
            ("flight", "search", {"source": "expedia"}, False),
            ("flight", "list_profiles", {"source": "alaska"}, False),
            ("flight", "list_sources", {}, False),
            ("hotel", "hotels", {"accounts": [{"source": "expedia"}]}, False),
            ("hotel", "hotels", {"accounts": [{"source": "expedia"}, {"source": "ihg"}]}, True),
        ):
            request = SimpleNamespace(tool=tool, operation=operation, arguments=arguments)
            self.assertEqual(for_request(request, target), target.utility_args() if expected else [])
            if expected:  # no recorded installation: a browser call refuses with the setup pointer
                with self.assertRaises(InstallationRefused) as refused:
                    for_request(request, None)
                self.assertEqual(str(refused.exception), NOT_SET_UP)
            else:
                self.assertEqual(for_request(request, None), [])

    def test_a_task_cannot_choose_the_installation(self):
        target = BrowserInstallation("a" * 32)
        definitions = dispatch._definitions()
        arguments = {"operation": "connection_status", "source": "alaska", "profile": "fixture"}
        refused = validate("flight", {**arguments, "browser_extension_id": "b" * 32}, definitions)
        self.assertEqual((refused["error"], refused["parameter"]), ("invalid_parameter", "browser_extension_id"))
        request = validate("flight", arguments, definitions)
        words = [*request.definition.command(request.operation, request.arguments).words, *for_request(request, target)]
        self.assertEqual(words[-4:], target.utility_args())
        self.assertEqual(words.count("--extension-id"), 1)
        self.assertNotIn("--installation", words[:-4])

    def test_native_mcp_receives_only_instance_arguments(self):
        target = BrowserInstallation("a" * 32)
        base = dict(conversation_id="fixture", turn=1, checkout=Path("/synthetic/checkout"),
                    private_dir=Path("/synthetic/private"), sink_address="synthetic-sink", sink_token="synthetic-token")
        for selection in (None, target):
            context = TurnContext(**base, browser_installation=selection)
            expected = selection.startup_args() if selection else []
            launch = CodexLocal().launch("synthetic", "high", {}, context)
            encoded = next(value.split("=", 1)[1] for value in launch.argv if value.startswith("mcp_servers.pa.args="))
            self.assertEqual(json.loads(encoded), expected)
            with patch.object(assistant_mode, "write_config", return_value=Path("/synthetic/config")) as write:
                ClaudeCodeLocal().launch("synthetic", "high", {}, context)
                self.assertEqual(write.call_args.args[1]["mcpServers"][assistant_mode.SERVER_NAME]["args"], expected)


if __name__ == "__main__":
    unittest.main()
