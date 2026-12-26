"""A running turn's events: what a joining client gets first, and that it then misses and repeats nothing."""
import unittest

from packages.agent.runner import Events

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


if __name__ == "__main__":
    unittest.main()
