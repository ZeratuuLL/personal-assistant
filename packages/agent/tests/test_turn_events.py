"""A turn's events: task-tool events on the stream, and a listener that joins late or again.

The stand-in runtime plays the tool server too (``event:`` steps in ``stub_runtime.py``):
it writes task-tool events to the turn's sink the way ``bin/pa-tools`` does. No real
runtime, tool or provider runs. Run from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -v

Nothing here reads the conversation on a timer to learn how a turn is going: every check
of a running turn waits on an event stream.
"""
import json
import socket
import threading
import time
import unittest

from kit import WAIT_SECONDS, Server, Workspace, pid_alive, wait_until

FINAL = {"turn_completed", "turn_failed", "turn_cancelled", "turn_interrupted"}

READY = "Sign in in the Chrome window that just opened."
READY_STEP = "event:readiness:" + READY.replace(" ", "_")


class Listener(threading.Thread):
    """One event stream, read as it arrives: ``(id, name, data)`` per event. ``drop`` closes the connection."""

    def __init__(self, server: Server, method: str, path: str, body: dict | None = None):
        super().__init__(daemon=True)
        self.events: list[tuple[int | None, str, dict]] = []
        self.status = None
        self.ended = False      # the server ended the stream
        self._dropped = False
        payload = b"" if body is None else json.dumps(body).encode("utf-8")
        head = [f"{method} {path} HTTP/1.1", f"Host: 127.0.0.1:{server.port}", "Connection: close"]
        if body is not None:
            head += ["Content-Type: application/json", f"Content-Length: {len(payload)}"]
        self._socket = socket.create_connection(("127.0.0.1", server.port))
        self._socket.sendall("\r\n".join(head).encode("ascii") + b"\r\n\r\n" + payload)
        self.start()

    def run(self) -> None:
        try:
            with self._socket.makefile("rb") as reader:
                self.status = int(reader.readline().split()[1])
                number, name = None, None
                while line := reader.readline():
                    line = line.decode("utf-8").rstrip("\r\n")
                    if line.startswith("id: "):
                        number = int(line[4:])
                    elif line.startswith("event: "):
                        name = line[7:]
                    elif line.startswith("data: "):
                        self.events.append((number, name, json.loads(line[6:])))
                        number = None
            self.ended = not self._dropped
        except (OSError, ValueError):
            pass  # dropped on purpose
        finally:
            self._socket.close()

    def drop(self) -> None:
        """Leave, as a page that lost its connection does."""
        self._dropped = True
        self._socket.shutdown(socket.SHUT_RDWR)
        self._socket.close()
        self.join(WAIT_SECONDS)

    def names(self) -> list[str]:
        return [name for _, name, _ in self.events]

    def wait_for(self, name: str) -> tuple[int | None, str, dict]:
        return wait_until(lambda: next((event for event in self.events if event[1] == name), None),
                          f"stream event {name}")

    def finish(self) -> "Listener":
        self.join(WAIT_SECONDS)
        assert self.ended, f"the stream did not end; events so far: {self.events}"
        return self


class EventCase(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.ws.install_stub("stub-one")
        self.server = Server(self.ws).start()
        self.addCleanup(lambda: self.server.stop())
        self.conversation = self.server.create()

    def send(self, text: str) -> Listener:
        return Listener(self.server, "POST", f"/v1/conversations/{self.conversation}/turns", {"text": text})

    def follow(self, turn: int, after: int | None = None) -> Listener:
        query = "" if after is None else f"?after={after}"
        return Listener(self.server, "GET", f"/v1/conversations/{self.conversation}/turns/{turn}/events{query}")


class ToolEventTests(EventCase):
    def test_a_sink_event_appears_on_the_turn_stream_before_the_turn_ends(self):
        stream = self.send(f"event:started {READY_STEP} hold:ready event:result hold:end say:done final")
        self.ws.hold_pid("ready")
        number, _, readiness = stream.wait_for("tool_readiness")
        # The turn is still running: the stub waits, nothing final has been sent, and the read says so.
        self.assertFalse(set(stream.names()) & {"turn_completed", "turn_failed", "turn_cancelled"})
        self.assertEqual(self.server.read(self.conversation)["running_turn"], 1)
        self.assertEqual({key: readiness[key] for key in ("turn", "call_id", "sequence", "message")},
                         {"turn": 1, "call_id": "stub-call", "sequence": 2, "message": READY})
        self.assertEqual(stream.names()[:3], ["turn_started", "tool_progress", "tool_readiness"])
        self.assertEqual(stream.events[1][2]["stage"], "started")

        self.ws.release("ready")
        stream.wait_for("tool_result")
        self.ws.release("end")
        stream.finish()
        self.assertEqual(stream.names()[-1], "turn_completed")
        self.assertEqual(sorted(stream.names()), sorted(["turn_started", "tool_progress", "tool_readiness",
                                                         "tool_result", "text", "turn_completed"]))
        self.assertEqual([number for number, _, _ in stream.events], list(range(1, 7)))  # numbered without gaps
        result = next(data for _, name, data in stream.events if name == "tool_result")
        self.assertEqual((result["call_id"], result["status"], result["sequence"]), ("stub-call", "completed", 3))
        self.assertNotIn("exit_code", result)
        read = self.server.read(self.conversation)
        self.assertIsNone(read["running_turn"])
        self.assertEqual(read["messages"][-1]["text"], "done")
        # Events show a running turn; they are not saved.
        self.assertEqual([record["type"] for record in self.ws.records(self.conversation)], ["user", "launch", "end"])

    def test_output_is_said_once_and_lines_that_are_no_events_are_skipped(self):
        stream = self.send("event:started event:output event:output event:junk event:output "
                           f"{READY_STEP} event:output event:output event:result hold:o final")
        stream.wait_for("tool_result")
        self.ws.release("o")
        stream.finish()
        tool = [(name, data.get("stage") or data.get("status") or "readiness") for _, name, data in stream.events
                if name.startswith("tool_")]
        self.assertEqual(tool, [("tool_progress", "started"), ("tool_progress", "output"),
                                ("tool_readiness", "readiness"), ("tool_progress", "output"),
                                ("tool_result", "completed")])

    def test_two_calls_are_told_apart_and_a_dropped_tool_server_ends_its_open_calls_as_lost(self):
        stream = self.send(f"event:started@one event:started@two {READY_STEP}@two event:result@one event:drop "
                           "hold:d final")
        self.ws.hold_pid("d")
        wait_until(lambda: [data for _, name, data in stream.events if name == "tool_result"
                            and data["status"] == "lost"], "the open call to be ended as lost")
        results = {data["call_id"]: data["status"] for _, name, data in stream.events if name == "tool_result"}
        self.assertEqual(results, {"one": "completed", "two": "lost"})
        readiness = next(data for _, name, data in stream.events if name == "tool_readiness")
        self.assertEqual(readiness["call_id"], "two")
        self.ws.release("d")
        self.assertEqual(stream.finish().names()[-1], "turn_completed")


class EndOfTurnTests(EventCase):
    def test_a_result_that_arrives_just_after_the_runtime_ends_is_delivered_and_can_be_read_again(self):
        # ``late:result``: the tool server writes the call's result 0.3 s after the runtime has exited.
        for turn in (1, 2, 3):
            stream = self.send("say:answer event:started late:result final").finish()
            names = stream.names()
            self.assertEqual(names[-1], "turn_completed", names)
            self.assertEqual(sorted(names), ["text", "tool_progress", "tool_result", "turn_completed", "turn_started"])
            self.assertLess(names.index("tool_result"), names.index("turn_completed"))
            before, _, result = stream.wait_for("tool_result")
            self.assertEqual((result["call_id"], result["status"], result["turn"]), ("stub-call", "completed", turn))
            # Read again by a listener that had seen everything up to the event before the result.
            again = self.follow(turn, after=before - 1).finish()
            self.assertEqual(again.names(), ["tool_result", "turn_completed"])
            self.assertEqual(again.events, stream.events[-2:])
            self.assertEqual(self.follow(turn).finish().events, stream.events)
        self.assertEqual(len(self.ws.invocations()), 3)
        self.assertEqual(self.server.read(self.conversation)["messages"][-1]["text"], "answer")

    def test_a_result_written_as_the_runtime_ends_is_delivered_before_the_final_event(self):
        # No wait between the result and the end: the sink line and the runtime's exit race each other.
        for _ in range(12):
            names = self.send("event:started event:result final").finish().names()
            self.assertEqual(names, ["turn_started", "tool_progress", "tool_result", "turn_completed"])

    def test_a_cancelled_turn_says_so_and_does_not_wait_for_late_events(self):
        stream = self.send("say:a event:started late:result hold:never final")
        self.ws.hold_pid("never")
        stream.wait_for("tool_progress")
        self.assertEqual(self.server.post(f"/v1/conversations/{self.conversation}/cancel").status_code, 200)
        names = stream.finish().names()
        self.assertEqual(names[-1], "turn_cancelled", names)
        self.assertNotIn("turn_completed", names)
        read = self.server.read(self.conversation)
        self.assertEqual((read["messages"][-1]["status"], read["running_turn"]), ("cancelled", None))
        # The call that had started is ended on the log too, as cancelled, before the turn's final event.
        result = [data for _, name, data in stream.events if name == "tool_result"]
        self.assertEqual([(data["call_id"], data["status"]) for data in result], [("stub-call", "cancelled")])
        self.assertLess(names.index("tool_result"), names.index("turn_cancelled"))

    def test_a_cancellation_accepted_while_the_turn_waits_for_late_events_is_never_reported_as_completed(self):
        # The runtime ends by itself with a successful final line; its tool server stays connected for 4 s,
        # so the turn is waiting for late events when the cancellation arrives.
        stream = self.send("say:a event:started linger:4 final")
        stream.wait_for("text")
        runtime = wait_until(lambda: self.ws.invocations() and self.ws.invocations()[-1]["pid"], "the launch")
        wait_until(lambda: not pid_alive(runtime), "the runtime to end by itself")
        time.sleep(0.5)  # well inside the wait for the tool server's last events
        self.assertFalse(set(stream.names()) & FINAL, "the turn is still waiting")
        asked = time.monotonic()
        cancelled = self.server.post(f"/v1/conversations/{self.conversation}/cancel")
        self.assertEqual((cancelled.status_code, cancelled.json()), (200, {"cancelled": True}))
        self.assertLess(time.monotonic() - asked, 2.0, "the cancellation ends the wait")
        names = stream.finish().names()
        self.assertEqual(names[-1], "turn_cancelled", names)
        self.assertNotIn("turn_completed", names)
        read = self.server.read(self.conversation)
        self.assertEqual([message["role"] for message in read["messages"]], ["user"])  # no reply is saved
        self.assertEqual((read["messages"][-1]["status"], read["next_actor"]), ("cancelled", "agent"))
        end = self.ws.records(self.conversation)[-1]
        self.assertEqual((end["type"], end["status"]), ("end", "cancelled"))
        self.assertNotIn("reply", end)
        self.assertEqual([data["status"] for _, name, data in stream.events if name == "tool_result"], ["cancelled"])
        # Once the outcome is decided a cancellation is not accepted, and changes nothing.
        late = self.server.post(f"/v1/conversations/{self.conversation}/cancel")
        self.assertEqual((late.status_code, late.json()["error"]["code"]), (409, "not_running"))

    def test_a_call_whose_result_never_arrives_is_ended_as_lost_when_the_wait_runs_out(self):
        # The tool server stays connected and silent for longer than the turn waits (5 s).
        started = time.monotonic()
        stream = self.send("say:b event:started linger:9 final").finish()
        took = time.monotonic() - started
        names = stream.names()
        self.assertEqual(names, ["turn_started", "text", "tool_progress", "tool_result", "turn_completed"])
        result = stream.events[3][2]
        self.assertEqual((result["call_id"], result["status"], result["turn"]), ("stub-call", "lost", 1))
        self.assertTrue(4.5 <= took < 9, f"the wait is bounded: {took:.1f} s")
        self.assertEqual(self.follow(1, after=3).finish().names(), ["tool_result", "turn_completed"])
        self.assertEqual(self.server.read(self.conversation)["messages"][-1]["text"], "b")
        # What the lingering tool server sends or closes afterwards changes nothing.
        time.sleep(4.5)
        self.assertEqual(self.follow(1).finish().events, stream.events)


class ReconnectTests(EventCase):
    def test_a_listener_that_reconnects_gets_later_events_and_the_end_and_the_task_runs_once(self):
        text = f"say:one event:started {READY_STEP} hold:gate event:output event:result hold:end say:two final"
        first = self.send(text)
        self.ws.hold_pid("gate")
        last, _, _ = first.wait_for("tool_readiness")
        seen = list(first.events)
        first.drop()  # the page's connection is gone; the turn is not

        # One read, as a page makes when it opens a conversation: it names the turn to follow.
        read = self.server.read(self.conversation)
        self.assertEqual((read["running_turn"], read["messages"][-1]["status"]), (1, "running"))
        self.assertTrue(first.is_alive() is False and not first.ended)
        again = self.follow(1, after=last)
        late = self.follow(1)  # a page opened afresh asks for everything
        late.wait_for("tool_readiness")
        self.assertEqual(again.events, [], "nothing already seen is sent again")
        # Sending the request again is refused, and following never starts anything.
        refused = self.server.post(f"/v1/conversations/{self.conversation}/turns", {"text": text})
        self.assertEqual((refused.status_code, refused.json()["error"]["code"]), (409, "turn_in_progress"))

        self.ws.release("gate")
        again.wait_for("tool_result")
        self.ws.release("end")
        again.finish()
        late.finish()
        self.assertEqual(again.names()[-1], "turn_completed")
        self.assertEqual(sorted(again.names()), ["text", "tool_progress", "tool_result", "turn_completed"])
        self.assertTrue(all(number > last for number, _, _ in again.events))
        self.assertEqual([data["text"] for _, name, data in again.events if name == "text"], ["two"])
        # Together the two connections saw each event exactly once; the fresh listener saw the same, whole.
        self.assertEqual(sorted(seen + again.events, key=lambda event: event[0]), late.events)
        self.assertEqual([number for number, _, _ in late.events], list(range(1, len(late.events) + 1)))
        self.assertEqual([data["text"] for _, name, data in late.events if name == "text"], ["one", "two"])

        self.assertEqual(len(self.ws.invocations()), 1, "the task ran once")
        self.assertEqual([record["type"] for record in self.ws.records(self.conversation)], ["user", "launch", "end"])
        final = self.server.read(self.conversation)
        self.assertEqual((final["running_turn"], final["messages"][-1]["text"]), (None, "onetwo"))

    def test_an_ended_turn_can_still_be_followed_and_an_earlier_one_gives_its_saved_end(self):
        self.server.turn(self.conversation, "say:first final")
        whole = self.follow(1).finish()
        self.assertEqual(whole.names(), ["turn_started", "text", "turn_completed"])
        self.assertEqual(self.follow(1, after=2).finish().names(), ["turn_completed"])
        self.assertEqual(self.follow(1, after=3).finish().names(), [])
        self.assertEqual(self.follow(1, after=99).finish().names(), [])

        self.server.turn(self.conversation, "say:second stderr:boom exit:2")
        earlier = self.follow(1).finish()  # only the latest turn is kept in memory
        self.assertEqual([(number, name) for number, name, _ in earlier.events], [(None, "turn_completed")])
        self.assertEqual(earlier.events[0][2]["next_actor"], "user")
        failed = self.follow(2, after=2).finish()
        self.assertEqual(failed.names(), ["turn_failed"])
        self.assertEqual((failed.events[0][2]["error_code"], failed.events[0][2]["reason"]),
                         ("runtime_failed", "runtime failed"))
        self.assertEqual(len(self.ws.invocations()), 2)

    def test_a_turn_an_earlier_server_left_ends_as_interrupted(self):
        stream = self.send("say:a hold:left final")
        self.ws.hold_pid("left")
        stream.wait_for("text")
        self.server.kill()
        self.server = Server(self.ws).start()
        self.assertIsNone(self.server.read(self.conversation)["running_turn"])
        ended = self.follow(1).finish()
        self.assertEqual([(number, name) for number, name, _ in ended.events], [(None, "turn_interrupted")])
        self.assertEqual(ended.events[0][2]["reason"], "turn interrupted")
        self.assertEqual(len(self.ws.invocations()), 1)

    def test_requests_that_name_no_turn_are_refused(self):
        path = f"/v1/conversations/{self.conversation}/turns"
        for target, status, code in ((f"{path}/1/events", 404, "not_found"), (f"{path}/x/events", 400, "invalid_request"),
                                     (f"{path}/1/events?after=-1", 400, "invalid_request"),
                                     (f"{path}/1/other", 404, "not_found"),
                                     ("/v1/conversations/" + "0" * 32 + "/turns/1/events", 404, "not_found")):
            response = self.server.get(target)
            self.assertEqual((response.status_code, response.json()["error"]["code"]), (status, code), target)
        self.assertEqual(self.ws.invocations(), [])


if __name__ == "__main__":
    unittest.main()
