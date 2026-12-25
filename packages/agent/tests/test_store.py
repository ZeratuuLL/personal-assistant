import shutil
import stat
import unittest
import uuid
from pathlib import Path

from packages.agent.store import Missing, Store, shorten

WORK = Path(__file__).resolve().parents[3] / ".dev" / "test-store"


class PreviewTests(unittest.TestCase):
    def test_a_long_message_ends_at_a_word_with_an_ellipsis(self):
        for text, limit, expected in [
            ("Search for hotels in Miami", 80, "Search for hotels in Miami"),
            ("Search for hotels in Miami Beach", 24, "Search for hotels in…"),
            ("Search for hotels in Miami Beach", 26, "Search for hotels in Miami…"),
            ("Search for hotels, then flights", 21, "Search for hotels…"),
            ("Tell me what I don't know", 18, "Tell me what I…"),
            ("Two lines\n\n  become\tone", 80, "Two lines become one"),
            ("\u5e2e\u6211\u67e5\u4e00\u4e0b\u4e0b\u5468\u53bb\u8fc8\u963f\u5bc6\u7684\u9152\u5e97", 8,
             "\u5e2e\u6211\u67e5\u4e00\u4e0b\u4e0b\u5468\u53bb…"),
            ("\u4e0b\u5468\u5e2e\u6211\u67e5\u4e00\u4e0bMiami\u7684\u9152\u5e97", 10,
             "\u4e0b\u5468\u5e2e\u6211\u67e5\u4e00\u4e0b…"),
            ("https://example.com/abcdefghijklmnopqrstuvwxyz", 20, "https://example.com/…"),
            ("a" * 30, 10, "a" * 10 + "…"),
            (" \n ", 80, ""),
        ]:
            with self.subTest(text=text, limit=limit):
                self.assertEqual(shorten(text, limit), expected)


class DeleteTests(unittest.TestCase):
    def setUp(self):
        self.root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, self.root)
        self.store = Store(self.root)

    def test_delete_moves_the_whole_folder_to_a_private_trash(self):
        kept, gone = (self.store.create("codex-local", "m", "low")["id"] for _ in range(2))
        self.store.append(gone, 1, "user", text="hello", next_actor="agent")
        before = {path.name: path.read_bytes() for path in (self.store.conversations / gone).iterdir()}
        self.store.delete(gone)
        moved = self.root / "trash" / gone
        self.assertEqual({path.name: path.read_bytes() for path in moved.iterdir()}, before)
        self.assertEqual([stat.S_IMODE(path.stat().st_mode) for path in (moved.parent, moved, moved / "turns.jsonl")],
                         [0o700, 0o700, 0o600])
        self.assertEqual([meta["id"] for meta in self.store.all()], [kept])
        for use in (self.store.meta, self.store.records, self.store.delete):
            self.assertRaises(Missing, use, gone)


if __name__ == "__main__":
    unittest.main()
