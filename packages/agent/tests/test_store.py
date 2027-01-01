import shutil
import stat
import unittest
import uuid
from pathlib import Path

from packages.agent.context import public_history
from packages.agent.runner import Turns, _Turn
from packages.agent.runtimes.base import AssistantMessage, Text, ToolCall, ToolResult
from packages.agent.server import _jpeg_size
from packages.agent.store import Missing, Store, calls, messages, shorten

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


class CallsTests(unittest.TestCase):
    def records(self, *rows):
        return [{"turn": 1, "type": kind, **fields} for kind, fields in rows]

    def test_a_stopped_cli_turn_places_each_call_after_the_text_before_it(self):
        records = self.records(
            ("tool_call", {"call_id": "s", "name": "expand_skill_details", "arguments": {"name": "weather"}}),
            ("tool_result", {"call_id": "s", "result": None, "outcome": "completed"}),
            ("assistant_fragment", {"text": "\U0001f642 Rain.\n\n"}),
            ("tool_call", {"call_id": "w", "name": "weather", "arguments": {}}),
            ("tool_result", {"call_id": "w", "result": None, "outcome": "completed"}),
            ("tool_call", {"call_id": "h", "name": "hotel", "arguments": {}}))
        load = {"tool": "Skill", "skill": "weather", "outcome": "completed", "at": 0}
        weather = {"tool": "Weather", "outcome": "completed", "at": 10}
        hotel = {"tool": "Hotel search", "outcome": None, "at": 10}
        self.assertEqual(calls(records), {1: [load, weather, hotel]})
        records.append({"turn": 1, "type": "end", "status": "cancelled"})
        self.assertEqual(calls(records), {1: [load, weather, {**hotel, "outcome": "uncertain"}]})

    def test_an_api_turn_counts_whole_segments_only(self):
        records = self.records(
            ("user", {"runtime": "openai-api"}),
            ("assistant_fragment", {"text": "Che"}), ("assistant_fragment", {"text": "cking."}),
            ("tool_call", {"call_id": "a", "name": "weather", "arguments": {}}),
            ("tool_result", {"call_id": "a", "result": "Plain text", "outcome": "completed"}))
        first = {"tool": "Weather", "outcome": "uncertain", "at": 0}
        self.assertEqual(calls(records), {1: [first]})
        records += self.records(
            ("assistant", {"text": "Checking."}),
            ("tool_call", {"call_id": "b", "name": "invented", "arguments": {}}),
            ("tool_result", {"call_id": "b", "result": {"status": "rejected"}, "outcome": "failed"}))
        self.assertEqual(calls(records), {1: [first, {"tool": "Unknown tool", "outcome": "failed", "at": 9}]})


    def test_a_saved_load_of_an_api_turn_shows_its_skill_and_how_it_ended(self):
        def load(arguments, result):
            return calls(self.records(
                ("user", {"runtime": "local-api"}),
                ("tool_call", {"call_id": "s", "name": "expand_skill_details", "arguments": arguments}),
                ("tool_result", {"call_id": "s", "result": result, "outcome": "completed"})))[1][0]

        refused = {"status": "rejected", "error": "invalid_parameter"}
        for arguments, result, skill, outcome in (
                ({"name": "weather"}, "# Weather", "weather", "completed"), ({"name": "private words"}, refused, "", "failed"),
                ({}, refused, "", "failed"), ({"name": ["weather"]}, refused, "", "failed"), (None, refused, "", "failed"),
                ({"name": "todo"}, {"status": "error", "error": "cancelled"}, "todo", "cancelled"),
                ({"name": "todo"}, None, "todo", "uncertain")):
            self.assertEqual(load(arguments, result), {"tool": "Skill", "skill": skill, "outcome": outcome, "at": 0})


class CallPlaceTests(unittest.TestCase):
    """A call's place on the live stream is the place saved for it."""

    def place(self, runtime, items, **kind):
        root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        store = Store(root)
        turn = _Turn(store.create(runtime, "m", "low")["id"], 1)
        store.append(turn.conversation_id, 1, "user", text="", runtime=runtime)
        vars(turn).update(kind)
        turns = Turns(store, "", None)
        for item in items:
            turns._event(turn, item)
        events, _ = turn.events.after(0, 0)
        self.assertEqual("".join(data["text"] for name, data in events if name == "text"), "ab\U0001f642cd")
        live = [data for name, data in events if name.startswith("call_")]
        self.assertEqual(live, [{"turn": 1, "call_id": "w", "tool": "Weather", "at": 4},
                                {"turn": 1, "call_id": "w", "outcome": "completed"}])
        self.assertEqual(calls(store.records(turn.conversation_id)),
                         {1: [{"tool": "Weather", "outcome": "completed", "at": 4}]})

    def test_api_text_streams_before_its_ordered_records(self):
        self.place("openai-api", [Text("ab\U0001f642"), Text("cd"), AssistantMessage("ab\U0001f642"),
                                  ToolCall("w", "weather", {}), ToolResult("w", {"status": "ok"}),
                                  AssistantMessage("cd")], managed=True)

    def test_cli_repeats_and_unmatched_results_are_ignored(self):
        call = ToolCall("w", "weather", {})
        self.place("codex-local", [Text("ab\U0001f642"), ToolResult("x", None), call, call, ToolResult("w", None),
                                   ToolResult("w", None, "failed"), Text("cd")], ordinary=True)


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


class PictureTests(unittest.TestCase):
    def setUp(self):
        self.root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, self.root)
        self.store = Store(self.root)
        self.id = self.store.create("anthropic-api", "m", "low")["id"]

    def send(self, turn, text, *pictures):
        attached = {"pictures": self.store.save_pictures(self.id, turn, pictures)} if pictures else {}
        self.store.append(self.id, turn, "user", text=text, **attached)
        self.store.append(self.id, turn, "end", status="completed", reply="ok")

    def test_saved_pictures_are_private_files_and_reach_the_public_history(self):
        self.send(1, "", b"one", b"two")
        self.send(2, "next")
        folder = self.store.conversations / self.id / "pictures"
        self.assertEqual({path.name: path.read_bytes() for path in folder.iterdir()},
                         {"1-1.jpg": b"one", "1-2.jpg": b"two"})
        self.assertEqual([stat.S_IMODE(path.stat().st_mode) for path in (folder, folder / "1-1.jpg")], [0o700, 0o600])
        history = public_history(self.store.records(self.id), lambda row: self.store.pictures(self.id, row))
        self.assertEqual([entry for entry in history if entry["type"] == "user"], [
            {"turn": 1, "type": "user", "text": "", "pictures": [
                {"path": str(folder / name), "media_type": "image/jpeg"} for name in ("1-1.jpg", "1-2.jpg")]},
            {"turn": 2, "type": "user", "text": "next"}])

    def test_messages_name_their_pictures_only_when_they_have_some(self):
        self.send(1, "", b"one", b"two")
        self.send(2, "next")
        self.assertEqual([m for m in messages(self.store.records(self.id)) if m["role"] == "user"], [
            {"turn": 1, "role": "user", "text": "", "status": "completed", "pictures": ["1-1.jpg", "1-2.jpg"]},
            {"turn": 2, "role": "user", "text": "next", "status": "completed"}])

    def test_a_chat_that_starts_without_text_is_named_by_its_pictures(self):
        for text, pictures, expected in [("", [b"one"], "Picture"), ("", [b"one", b"two"], "2 pictures"),
                                         ("What is this?", [b"one"], "What is this?")]:
            with self.subTest(expected=expected):
                self.id = self.store.create("codex-local", "m", "low")["id"]
                self.send(1, text, *pictures)
                self.assertEqual(self.store.preview(self.id), expected)

    def test_only_a_saved_picture_name_gives_a_file(self):
        self.send(1, "", b"one")
        self.assertEqual(self.store.picture_path(self.id, "1-1.jpg").read_bytes(), b"one")
        for name in ("1-2.jpg", "../turns.jsonl", "1-1.jpg.tmp"):
            self.assertRaises(Missing, self.store.picture_path, self.id, name)
        self.store.delete(self.id)
        self.assertRaises(Missing, self.store.picture_path, self.id, "1-1.jpg")
        self.assertEqual((self.store.trash / self.id / "pictures" / "1-1.jpg").read_bytes(), b"one")


class JpegSizeTests(unittest.TestCase):
    def test_a_size_needs_both_markers_and_a_frame_header(self):
        start, end, comment = b"\xff\xd8", b"\xff\xd9", b"\xff\xfe\x00\x04hi"
        frame = b"\xff\xc0\x00\x0b\x08\x04\xb0\x06\x40\x01\x01\x11\x00"
        empty = b"\xff\xc0\x00\x0b\x08\x00\x00\x06\x40\x01\x01\x11\x00"
        tables = b"\xff\xc4\x00\x09\x08\x04\xb0\x06\x40\x01\x01"
        for data, expected in [
            (start + comment + frame + end, (1600, 1200)),
            (start + b"\xff", None), (start + end, None), (start + comment + end, None), (start + tables + end, None),
            (start + empty + end, None), (start + frame, None), (frame + end, None),
        ]:
            with self.subTest(data=data):
                self.assertEqual(_jpeg_size(data), expected)


if __name__ == "__main__":
    unittest.main()
