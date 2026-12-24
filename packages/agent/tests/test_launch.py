"""The clock line of a turn, and the command each native runtime is started with."""
import datetime
import json
import tempfile
import unittest
from pathlib import Path

from packages.agent import assistant_mode
from packages.agent.runtimes.base import TurnContext
from packages.agent.runtimes.claude_code_local import ClaudeCodeLocal
from packages.agent.runtimes.codex_local import CodexLocal

REPO = Path(__file__).resolve().parents[3]
# Synthetic folders live in the checkout's ignored .dev/, never in the system temp folder.
SCRATCH = REPO / ".dev" / "test-work"


class LaunchTests(unittest.TestCase):
    def test_logical_clock_is_utc(self):
        instant = datetime.datetime(2026, 12, 9, 23, 30, tzinfo=datetime.timezone(datetime.timedelta(hours=-8)))
        self.assertEqual(assistant_mode.context_update(now=instant), "Current date and time (UTC): 2026-12-10T07:30:00Z\n")

    def test_fresh_and_resumed_launches_use_the_supplied_clock(self):
        clock = "Current date and time (UTC): 2026-12-12T23:30:00Z\n"
        SCRATCH.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=SCRATCH) as private:
            context = TurnContext("c", 1, REPO, Path(private) / "turns", "sink", "token", context_update=clock)
            policy = assistant_mode.text_for_turn(clock)
            for native in ({}, {"session_id": "saved"}):
                argv = ClaudeCodeLocal().launch("model", "high", native, context).argv
                self.assertEqual(argv[argv.index("--system-prompt") + 1], policy)
                self.assertEqual(argv[argv.index("--system-prompt-snapshot") + 1], "off")
            for native in ({}, {"thread_id": "saved"}):
                argv = CodexLocal().launch("model", "high", native, context).argv
                self.assertIn("developer_instructions=" + json.dumps(policy), argv)


if __name__ == "__main__":
    unittest.main()
