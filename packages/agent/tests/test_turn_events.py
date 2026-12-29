"""A running turn's events: what a joining client gets first, that it then misses and repeats nothing,
which tool calls and answers of a CLI turn are saved, and what its tool server is told of the message's location."""
import os
import shutil
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from packages.agent import origin
from packages.agent.api import wire
from packages.agent.context import owned_clocks, public_history
from packages.agent.runner import Events, Turns, _Turn
from packages.agent.runtimes.base import Text, ToolCall, ToolResult
from packages.agent.store import Store
from packages.domain_api import mcp_server

WORK = Path(__file__).resolve().parents[3] / ".dev" / "test-work"

STARTED = ("turn_started", {"seq": 1, "turn": 3})


def text(words):
    return "text", {"turn": 3, "text": words}


def tool(kind, call_id, **fields):
    return f"tool_{kind}", {"turn": 3, "call_id": call_id, **fields}


def running(*events):
    turn = Events()
    turn.put(STARTED, *events)
    return turn


class TurnEventsTests(unittest.TestCase):
    def test_a_join_before_the_first_text_gets_the_start_and_then_all_text(self):
        turn = running()
        opening, position = turn.join()
        self.assertEqual(opening, [STARTED])
        turn.put(text("Hello"))
        self.assertEqual(turn.after(position, 0), ([text("Hello")], False))

    def test_text_right_after_the_summary_arrives_once(self):
        turn = running(text("one "), text("two "))
        opening, position = turn.join()
        turn.put(text("three"))
        self.assertEqual(opening, [STARTED, text("one two ")])
        self.assertEqual(turn.after(position, 0), ([text("three")], False))

    def test_a_join_at_the_end_gets_the_final_event_or_is_refused(self):
        turn, final = running(text("all")), ("turn_completed", {"seq": 2, "turn": 3})
        _, position = turn.join()
        self.assertEqual(turn.after(position, 0), ([], False))
        turn.end(final)
        self.assertEqual(turn.after(position, 0), ([final], True))
        self.assertIsNone(turn.join())

    def test_a_server_stop_ends_without_a_final_event(self):
        turn = running(text("part"))
        _, position = turn.join()
        turn.end()
        self.assertEqual(turn.after(position, 0), ([], True))

    def test_the_summary_keeps_the_latest_prompt_of_each_open_call(self):
        turn = running(tool("progress", "a"), tool("readiness", "a", message="Sign in to A."),
                       tool("progress", "b"), tool("readiness", "b", message="Sign in to B."),
                       tool("readiness", "b", message="Enter the code for B."), tool("progress", "c"),
                       tool("result", "a", status="completed"))
        self.assertEqual(turn.join()[0], [STARTED, tool("progress", "b"),
                                          tool("readiness", "b", message="Enter the code for B."), tool("progress", "c")])

    def test_the_summary_repeats_every_call_in_order_after_the_whole_text(self):
        def call(kind, call_id, **fields):
            return f"call_{kind}", {"turn": 3, "call_id": call_id, **fields}

        first, ended = call("started", "a", tool="Weather", at=4), call("ended", "a", outcome="completed")
        second = call("started", "b", tool="Maps", at=6)
        turn = running(text("ab🙂"), first, tool("progress", "a"), tool("result", "a", status="completed"), ended,
                       text("cd"), second, tool("progress", "b"))
        self.assertEqual(turn.join()[0], [STARTED, text("ab🙂cd"), first, ended, second, tool("progress", "b")])

    def test_readers_do_not_take_events_from_each_other(self):
        turn = running(text("one"), text("two"))
        self.assertEqual(turn.after(0, 0), turn.after(0, 0))
        self.assertEqual(turn.after(0, 0), ([STARTED, text("one"), text("two")], False))


class SavedCallsTests(unittest.TestCase):
    """Items of a CLI turn through the turn driver into a real chat log."""

    def setUp(self):
        root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        self.store = Store(root)
        self.turns = Turns(self.store, "", None)
        self.turn = _Turn(self.store.create("codex-local", "m", "low")["id"], 1)
        self.turn.ordinary = True

    def feed(self, *items):
        """The records and stream events these items add."""
        saved, streamed = len(self.store.records(self.turn.conversation_id)), len(self.turn.events.after(0, 0)[0])
        for item in items:
            self.turns._event(self.turn, item)
        return (self.store.records(self.turn.conversation_id)[saved:], self.turn.events.after(streamed, 0)[0])

    def test_after_stop_a_late_call_and_answer_are_saved_but_not_streamed(self):
        self.feed(ToolCall("c1", "weather", {"date": "2026-01-01"}))
        self.turn.stop = "cancelled"
        body = {"status": "ok", "data": {"hours": []}}
        records, streamed = self.feed(ToolResult("c1", None, "uncertain"),
                                      ToolCall("c2", "weather", {"date": "2026-01-02"}),
                                      ToolResult("c2", body), Text("late"))
        self.assertEqual([{key: row[key] for key in row if key not in ("seq", "turn")} for row in records], [
            {"type": "tool_call", "call_id": "c2", "name": "weather", "arguments": {"date": "2026-01-02"}},
            {"type": "tool_result", "call_id": "c2", "result": body, "outcome": "completed"}])
        self.assertEqual(self.turn.pending, {"c1"})
        self.assertEqual(streamed, [])

    def test_maps_answers_are_left_out_and_others_stay_with_their_call(self):
        def answer(call_id, **fields):
            return {"status": "ok", "data": {"for": call_id}, **fields}

        w1, w2 = answer("w1"), answer("w2")
        failed = answer("m2", status="error", error="not_found")
        half_emoji = {"day": "\ud83d"}  # not text a file can hold as it is, and no reason to lose the reply
        records, streamed = self.feed(
            ToolCall("m1", "map", {"place": "A"}), ToolCall("w1", "weather", {"day": 1}),
            ToolCall("w2", "weather", half_emoji), ToolCall("m2", "map", {"place": "B"}),
            ToolResult("w1", w1), ToolResult("m1", answer("m1")), ToolResult("m2", failed, "failed"), ToolResult("w2", w2))
        self.assertEqual([row["arguments"] for row in records if row["type"] == "tool_call"],
                         [{"place": "A"}, {"day": 1}, half_emoji, {"place": "B"}])
        self.assertEqual([(row["call_id"], row["result"], row["outcome"]) for row in records if row["type"] == "tool_result"],
                         [("w1", w1, "completed"), ("m1", None, "completed"), ("m2", None, "failed"), ("w2", w2, "completed")])
        self.assertEqual([(data["call_id"], data["outcome"]) for name, data in streamed if name == "call_ended"],
                         [("w1", "completed"), ("m1", "completed"), ("m2", "failed"), ("w2", "completed")])


    def test_a_location_call_is_shown_and_saved_with_its_answer(self):
        body = {"status": "ok", "data": self.turn.origin}
        records, streamed = self.feed(ToolCall("l", "location", {}), ToolResult("l", body))
        self.assertEqual((records[0]["name"], records[1]["result"]), ("location", body))
        self.assertEqual([(name, data.get("tool"), data.get("outcome"), data.get("note")) for name, data in streamed],
                         [("call_started", "Location", None, None),
                          ("call_ended", None, "completed", "No location was sent")])

    def test_the_tool_server_gets_the_location_of_its_own_running_reply_only(self):
        def asked(token):
            with mock.patch.dict(os.environ, {mcp_server.SINK_ENV: self.turns.sink.address, mcp_server.TOKEN_ENV: token}):
                return mcp_server.app_location()

        other = _Turn(self.turn.conversation_id, 2, origin.read({"device": {"kind": "mac", "client": "browser"}}))
        mine, theirs = self.turns.sink.open(self.turn), self.turns.sink.open(other)
        self.assertEqual((asked(mine)["device"], asked(theirs)["device"]), ("unknown device", "Mac (browser)"))
        self.assertIsNone(asked("wrong"))
        self.turns.sink.drain(theirs, lambda: False)
        self.assertIsNone(asked(theirs))


class StoppedBeforeLaunchTests(unittest.TestCase):
    def test_a_chat_whose_message_was_stopped_at_once_can_continue(self):
        root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        store = Store(root)
        turn = _Turn(store.create("openai-api", "m", "low")["id"], 1)
        turn.meta, turn.stop = store.meta(turn.conversation_id), "cancelled"
        store.append(turn.conversation_id, 1, "user", text="first", runtime="openai-api")
        # A runtime without ``run``: the stopped turn must not reach it.
        outcome = Turns(store, "", None)._managed(turn, SimpleNamespace(provider="openai"),
                                                  store.records(turn.conversation_id), "clock 1")
        self.assertEqual(outcome, ("cancelled", None))
        store.append(turn.conversation_id, 1, "end", status="cancelled")
        store.append(turn.conversation_id, 2, "user", text="second", runtime="openai-api")
        records = store.records(turn.conversation_id)
        _, native, _ = wire.initial(
            "openai", public_history(records), None, bootstrap={"prefix": [], "tools": []},
            target={"model": "m", "protocol": wire.PROTOCOLS["openai"], "credential_binding": "key"},
            context_updates=[*owned_clocks(records, None), {"turn": 2, "text": "clock 2"}])
        self.assertEqual(native, [
            {"role": "user", "content": "first"}, {"role": "developer", "content": "clock 1"},
            {"role": "user", "content": '{"type":"turn_end","status":"cancelled"}'},
            {"role": "user", "content": "second"}, {"role": "developer", "content": "clock 2"}])


if __name__ == "__main__":
    unittest.main()
