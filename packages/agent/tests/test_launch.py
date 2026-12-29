"""The clock line of a turn, and the command each native runtime is started with."""
import base64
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

    def test_claude_code_takes_pictures_as_one_stream_json_message_before_the_text(self):
        SCRATCH.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=SCRATCH) as private:
            files = [Path(private) / name for name in ("1-1.jpg", "1-2.jpg")]
            for file in files:
                file.write_bytes(file.name.encode())
            pictures = tuple({"path": str(file), "media_type": "image/jpeg"} for file in files)
            images = [{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                                   "data": base64.b64encode(file.name.encode()).decode()}} for file in files]
            launch = {}
            for text, sent in (("hi", ()), ("hi", pictures), ("", pictures)):
                context = TurnContext("c", 1, REPO, Path(private) / "turns", "sink", "token", text=text, pictures=sent)
                launch[text, bool(sent)] = ClaudeCodeLocal().launch("model", "low", {"session_id": "saved"}, context)
        plain = launch["hi", False]
        self.assertIsNone(plain.stdin)
        self.assertNotIn("--input-format", plain.argv)
        for text, content in (("hi", [*images, {"type": "text", "text": "hi"}]), ("", images)):
            self.assertEqual(launch[text, True].argv, [*plain.argv, "--input-format", "stream-json"])
            line, rest = launch[text, True].stdin.split("\n")
            self.assertEqual((json.loads(line), rest), ({"type": "user", "message": {"role": "user", "content": content}}, ""))


if __name__ == "__main__":
    unittest.main()
