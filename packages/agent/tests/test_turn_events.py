"""Task-tool events on a turn's stream, the end of a turn, and a stream that closes early.

The stand-in runtime plays the tool server too (``event:`` and ``linger:`` steps). No real
runtime, tool or provider runs. Run from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -v
"""
import json
import socket
import threading
import time
import types
import unittest
from unittest.mock import patch

from kit import Server, Workspace, pid_alive, wait_until

from packages.agent import runner

READY = "Sign in in the Chrome window that just opened."
READY_STEP = "event:readiness:" + READY.replace(" ", "_")


class EventTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.ws.install_stub("stub-one")
        self.server = Server(self.ws).start()
        self.addCleanup(self.server.stop)
        self.conversation = self.server.create()

    def runtime_ended(self) -> int:
        pid = wait_until(lambda: self.ws.invocations() and self.ws.invocations()[-1]["pid"], "the launch")
        wait_until(lambda: not pid_alive(pid), "the runtime to end")
        return pid

    def test_tool_events_arrive_before_the_turn_ends_and_a_result_at_the_exit_is_not_lost(self):
        stream = self.server.stream(self.conversation, f"event:started {READY_STEP} hold:ready event:result final")
        self.ws.hold_pid("ready")
        readiness = stream.wait_for("tool_readiness")
        self.assertEqual(readiness, {"turn": 1, "call_id": "stub-call", "message": READY})
        self.assertEqual(stream.names(), ["turn_started", "tool_progress", "tool_readiness"])  # still running
        self.ws.release("ready")  # the result is written as the runtime exits
        self.assertEqual(stream.finish().names()[3:], ["tool_result", "turn_completed"])
        self.assertEqual(stream.events[3][1], {"turn": 1, "call_id": "stub-call", "status": "completed"})

    def test_a_cancellation_accepted_while_the_turn_waits_for_late_events_is_never_a_completion(self):
        stream = self.server.stream(self.conversation, "event:started linger:4 final")
        self.runtime_ended()
        time.sleep(0.5)  # the turn is now waiting for its tool server's connection to close
        cancelled = self.server.post(f"/v1/conversations/{self.conversation}/cancel")
        self.assertEqual((cancelled.status_code, cancelled.json()), (200, {"cancelled": True}))
        self.assertEqual(stream.finish().names(), ["turn_started", "tool_progress", "tool_result", "turn_cancelled"])
        self.assertEqual(stream.events[2][1]["status"], "cancelled")
        end = self.ws.records(self.conversation)[-1]
        self.assertEqual((end["status"], "reply" in end), ("cancelled", False))
        late = self.server.post(f"/v1/conversations/{self.conversation}/cancel")  # decided once
        self.assertEqual((late.status_code, late.json()["error"]["code"]), (409, "not_running"))

    def test_a_call_whose_result_never_arrives_is_ended_as_lost_when_the_wait_runs_out(self):
        started = time.monotonic()
        stream = self.server.stream(self.conversation, "event:started linger:9 final").finish()
        self.assertEqual(stream.names(), ["turn_started", "tool_progress", "tool_result", "turn_completed"])
        self.assertEqual(stream.events[2][1], {"turn": 1, "call_id": "stub-call", "status": "lost"})
        self.assertTrue(4.5 <= time.monotonic() - started < 9, "the wait is bounded at five seconds")

    def test_a_stream_that_closes_before_the_turn_settles_stops_the_turn_as_interrupted(self):
        # The listener leaves while a tool call (a write, say) is outstanding: no result for it was seen.
        text = "say:part event:started hold:never say:rest final"
        body = json.dumps({"text": text}).encode("utf-8")
        listener = socket.create_connection(("127.0.0.1", self.server.port))
        listener.sendall(f"POST /v1/conversations/{self.conversation}/turns HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                         f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n".encode("ascii") + body)
        pid = self.ws.hold_pid("never")
        listener.close()
        wait_until(lambda: self.ws.records(self.conversation)[-1]["type"] == "end", "the turn to be stopped")
        end = self.ws.records(self.conversation)[-1]
        self.assertEqual((end["status"], end["reason"], end["next_actor"], "reply" in end),
                         ("interrupted", "turn interrupted", "agent", False))
        self.assertFalse(pid_alive(pid), "the runtime's process group was ended")
        # What the page shows comes from this read: interrupted, with no reply, and never completed.
        read = self.server.read(self.conversation)
        self.assertEqual([(message["role"], message["status"]) for message in read["messages"]], [("user", "interrupted")])
        time.sleep(0.5)
        self.assertEqual(len(self.ws.invocations()), 1, "nothing was sent again")
        self.assertEqual(self.ws.records(self.conversation)[-1], end)


class SinkTests(unittest.TestCase):
    def test_a_drain_waits_for_an_accepted_connection_whose_reader_has_not_run_yet(self):
        sink, seen = runner.EventSink(), []
        token = sink.open(types.SimpleNamespace(tool_event=seen.append))
        read = sink._read
        sink._read = lambda connection: (time.sleep(0.6), read(connection))  # the reader is late
        host, port = sink.address.split(":")
        with socket.create_connection((host, int(port))) as writer:  # a start and a result, written and closed
            writer.sendall(('{"sink": 1, "token": "%s"}\n{"kind": "progress"}\n{"kind": "result"}\n' % token).encode())
        wait_until(lambda: sink._open, "the connection to be accepted")
        started = time.monotonic()
        sink.drain(token, lambda: False)
        self.assertEqual([event["kind"] for event in seen], ["progress", "result"])
        self.assertTrue(0.3 <= time.monotonic() - started < 5, "it waited for the reader, within the bound")

    def test_a_drain_waits_for_a_connection_that_has_not_been_accepted_yet(self):
        class LateAccept(runner.EventSink):
            def _accept(self):
                time.sleep(0.6)  # what connects meanwhile waits in the listener's backlog
                super()._accept()
        sink, seen = LateAccept(), []
        token = sink.open(types.SimpleNamespace(tool_event=seen.append))
        host, port = sink.address.split(":")
        with socket.create_connection((host, int(port))) as writer:  # a whole stream, before anything is accepted
            writer.sendall(('{"sink": 1, "token": "%s"}\n{"kind": "progress"}\n{"kind": "result"}\n' % token).encode())
        self.assertEqual(sink._open, {})
        started = time.monotonic()
        sink.drain(token, lambda: False)
        self.assertEqual([event["kind"] for event in seen], ["progress", "result"])
        self.assertTrue(0.5 <= time.monotonic() - started < 5, "it waited for the accept, within the bound")

    def test_invalid_hello_closes_without_dispatch_and_valid_hello_still_delivers(self):
        class ManualAcceptSink(runner.EventSink):
            def _accept(self):
                pass  # The test owns each accept and joins its reader.

        sink = ManualAcceptSink()
        turn = runner._Turn("fixture", 1)
        token = sink.open(turn)
        errors = []
        event = b'{"kind":"progress","stage":"started","call_id":"fixture-call"}\n'

        def send(hello):
            with socket.create_connection(sink._server.getsockname(), timeout=3) as writer:
                connection, _ = sink._server.accept()
                with connection:
                    connection.settimeout(3)
                    with sink._changed:
                        sink._open[connection] = None
                    reader = threading.Thread(target=sink._read, args=(connection,))
                    writer.sendall(hello + b"\n" + event)
                    writer.shutdown(socket.SHUT_WR)
                    reader.start()
                    reader.join(3)
                    self.assertFalse(reader.is_alive())
                    self.assertEqual(writer.recv(1), b"")
            with sink._changed:
                self.assertEqual(sink._open, {})

        with sink._server, patch.object(threading, "excepthook", side_effect=lambda error: errors.append(error.exc_type)):
            for hello in (b'{"token":', b'"not an object"', b'[]', b'null', b'{"sink":1,"token":"unknown"}'):
                with self.subTest(hello=hello):
                    send(hello)
                    self.assertTrue(turn.events.empty())
                    self.assertEqual(turn.calls, set())
                    self.assertIs(sink._turns[token], turn)
            send(json.dumps({"sink": 1, "token": token}).encode())
        self.assertEqual(errors, [])
        self.assertEqual(turn.events.get_nowait(), ("tool_progress", {"turn": 1, "call_id": "fixture-call"}))
        self.assertTrue(turn.events.empty())
        self.assertEqual(turn.calls, {"fixture-call"})

if __name__ == "__main__":
    unittest.main()
