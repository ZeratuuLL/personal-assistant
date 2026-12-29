"""A message's pictures in the Codex command and in both API requests."""
import base64
import tempfile
import unittest
from pathlib import Path

from packages.agent.api import wire
from packages.agent.context import public_history
from packages.agent.runtimes.base import TurnContext
from packages.agent.runtimes.codex_local import CodexLocal
from packages.agent.store import Store

REPO = Path(__file__).resolve().parents[3]
# Synthetic folders live in the checkout's ignored .dev/, never in the system temp folder.
SCRATCH = REPO / ".dev" / "test-work"
FIRST, SECOND = b"\xff\xd8first\xff\xd9", b"\xff\xd8second\xff\xd9"


class PictureBackendTests(unittest.TestCase):
    def setUp(self):
        SCRATCH.mkdir(parents=True, exist_ok=True)
        folder = tempfile.TemporaryDirectory(dir=SCRATCH)
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def codex(self, text, names, native):
        pictures = tuple({"path": str(self.folder / name), "media_type": "image/jpeg"} for name in names)
        context = TurnContext("c", 1, REPO, self.folder / "turns", "sink", "token", text=text, pictures=pictures)
        return CodexLocal().launch("model", "low", native, context)

    def test_codex_gets_each_picture_before_resume_and_an_empty_prompt_without_text(self):
        names = ("1-1.jpg", "1-2.jpg")
        for name in names:
            (self.folder / name).write_bytes(FIRST)
        images = [f"--image={self.folder / name}" for name in names]
        for native, session in (({}, []), ({"thread_id": "saved"}, ["resume", "saved"])):
            plain = self.codex("hi", (), native).argv
            self.assertEqual(plain[-len(session) - 3:], ["-C", str(REPO), *session, "-"])
            start = plain[:len(plain) - len(session) - 1]
            for text, prompt in (("hi", "-"), ("", "")):
                launch = self.codex(text, names, native)
                self.assertEqual(launch.argv, [*start, *images, *session, prompt])
                self.assertIsNone(launch.stdin)

    def test_codex_refuses_a_picture_file_it_would_leave_out(self):
        (self.folder / "a,b.jpg").write_bytes(FIRST)
        for name in ("a,b.jpg", "missing.jpg"):
            with self.subTest(name), self.assertRaises(ValueError):
                self.codex("hi", (name,), {})

    def history(self, text):
        """A saved chat of a message with two pictures, its answer, and a later message without any."""
        store = Store(self.folder / "home")
        chat = store.create("anthropic-api", "model", "low")["id"]
        store.append(chat, 1, "user", text=text, pictures=store.save_pictures(chat, 1, [FIRST, SECOND]))
        store.append(chat, 1, "end", status="completed", reply="seen")
        store.append(chat, 2, "user", text="and now?")
        return public_history(store.records(chat), lambda row: store.pictures(chat, row))

    def test_both_apis_send_an_earlier_message_with_its_pictures_first(self):
        first, second = (base64.b64encode(data).decode() for data in (FIRST, SECOND))
        blocks = {
            "anthropic": ([{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": data}}
                           for data in (first, second)], "text"),
            "openai": ([{"type": "input_image", "image_url": "data:image/jpeg;base64," + data}
                        for data in (first, second)], "input_text"),
        }
        clocks = [{"turn": 1, "text": "clock 1"}, {"turn": 2, "text": "clock 2"}]
        for provider, (images, text_type) in blocks.items():
            for text, texts in (("what is this?", [{"type": text_type, "text": "what is this?"}]), ("", [])):
                with self.subTest(provider, text=text):
                    _, native, _ = wire.initial(
                        provider, self.history(text), None, target={"protocol": wire.PROTOCOLS[provider]},
                        bootstrap=wire.bootstrap(provider, "policy"), context_updates=clocks)
                    users = [item for item in native if item["role"] == "user"]
                    self.assertEqual(users[0], {"role": "user", "content": [*images, *texts]})
                    self.assertEqual(users[-1], {"role": "user", "content": "and now?"})


if __name__ == "__main__":
    unittest.main()
