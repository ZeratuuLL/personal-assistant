"""Terminal client checks: ``chat`` in a pseudo-terminal against the real server.

Each test starts the neutral stub server from ``kit`` on a free port and runs
``chat`` with the same ``--port`` on a pseudo-terminal, typing into it and reading
what it displays. Run from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -v
"""
import codecs
import os
import pty
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path

import httpx

from kit import REPO, WAIT_SECONDS, Server, Workspace, asked, free_port, pid_alive, replied, saved_turn, wait_until

HEADER = "Each line you type is one message. Ctrl-D exits.\n"
NO_OUTCOME = "\n[no outcome: the server ended the stream before the turn finished]\nyou> "
NO_SERVER = "No agent server is listening on http://127.0.0.1:{port}.\nStart one with: "


# Run first in the new session, then replaced by the command given as arguments. It makes the
# pseudo-terminal the controlling terminal, so Ctrl-C typed there signals the client, and restores the
# default action for that signal, which a test run started in the background would pass on as ignored.
FOREGROUND = ("import fcntl, os, signal, sys, termios; fcntl.ioctl(0, termios.TIOCSCTTY, 0); "
              "signal.signal(signal.SIGINT, signal.SIG_DFL); os.execv(sys.executable, [sys.executable, *sys.argv[1:]])")


class Terminal:
    """``chat`` on a pseudo-terminal that is its controlling terminal, as in a terminal window."""

    def __init__(self, home: Path, *args: str):
        self.master, self.slave = pty.openpty()
        self.proc = subprocess.Popen(
            [sys.executable, "-c", FOREGROUND, "-m", "packages.agent.cli", "chat", *args], cwd=REPO,
            env={**os.environ, "HOME": str(home), "TERM": "xterm-256color"},
            stdin=self.slave, stdout=self.slave, stderr=self.slave, start_new_session=True)
        self.shown = ""    # everything displayed so far, line ends as "\n"
        self.read_to = 0   # how much of it ``expect`` has passed
        # Read continuously: a client blocked on its own echo would stop reading what is typed.
        self.collector = threading.Thread(target=self._collect, daemon=True)
        self.collector.start()

    def _collect(self):
        decoder = codecs.getincrementaldecoder("utf-8")()
        while True:
            try:
                data = os.read(self.master, 65536)
            except OSError:
                return
            if not data:
                return
            self.shown += decoder.decode(data).replace("\r", "")

    def expect(self, text: str) -> str:
        """Wait for ``text`` after what was already passed; return what was displayed up to its end."""
        try:
            wait_until(lambda: text in self.shown[self.read_to:], "the terminal")
        except AssertionError:
            raise AssertionError(f"the terminal never showed {text!r} after:\n{self.shown[self.read_to:]}") from None
        end = self.shown.index(text, self.read_to) + len(text)
        passed, self.read_to = self.shown[self.read_to:end], end
        return passed

    def type(self, line: str) -> None:
        os.write(self.master, line.encode() + b"\r")

    def key(self, control: bytes) -> None:
        os.write(self.master, control)

    def exit_code(self) -> int:
        return self.proc.wait(timeout=WAIT_SECONDS)

    def close(self) -> None:
        if self.proc.poll() is None:
            self.proc.kill()
        self.proc.wait()
        if self.collector.is_alive():
            os.close(self.slave)  # the last open end of the terminal; the collector then reads end-of-file
            self.collector.join(WAIT_SECONDS)
            os.close(self.master)


def transcript(read: dict) -> str:
    """What a chat opened on an HTTP read displays after its header: the saved turns, who is next, the prompt.

    Each message is in order; a turn that did not complete shows its reason, or else its status, and no reply.
    """
    lines = []
    for message in read["messages"]:
        if message["role"] == "user":
            lines.append("you> " + message["text"])
            if message["status"] != "completed":
                lines.append(f"[turn {message['turn']}: {message.get('reason', message['status'])}]")
        else:
            lines += [message["text"], f"[turn {message['turn']}: completed]"]
    return "\n".join([*lines, f"[next turn: {read['next_actor']}]", "you> "])


class ChatCase(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.addCleanup(self.end_held_stubs)
        self.ws.install_stub("stub-one")
        self.ws.install_stub("stub-two")
        self.chat_home = self.ws.root / "chat-home"
        self.chat_home.mkdir()

    def end_held_stubs(self):
        for marker in self.ws.stub_dir.glob("hold-*.pid"):
            try:
                os.kill(int(marker.read_text()), 9)
            except ProcessLookupError:
                pass

    def serve(self) -> Server:
        server = Server(self.ws).start()
        self.addCleanup(server.stop)
        return server

    def chat(self, *args) -> Terminal:
        terminal = Terminal(self.chat_home, *(str(arg) for arg in args))
        self.addCleanup(terminal.close)
        return terminal

    def new_chat(self, server: Server, runtime: str = "stub-one") -> tuple[Terminal, str]:
        """A chat on a new conversation, at its first prompt with the user next, and the conversation's ID."""
        known = {c["id"] for c in server.get("/v1/conversations").json()["conversations"]}
        terminal = self.chat("--port", server.port, "--runtime", runtime, "--model", "model-x", "--effort", "low")
        terminal.expect(HEADER + "[next turn: user]\nyou> ")
        [conversation] = {c["id"] for c in server.get("/v1/conversations").json()["conversations"]} - known
        return terminal, conversation

    def reopen(self, server: Server, conversation: str) -> Terminal:
        """A chat reopened by its saved ID, having displayed exactly what the server holds for it."""
        terminal = self.chat("--port", server.port, "--resume", conversation)
        terminal.expect(HEADER + transcript(server.read(conversation)))
        return terminal

    def leave(self, terminal: Terminal) -> None:
        terminal.key(b"\x04")  # Ctrl-D
        self.assertEqual(terminal.exit_code(), 0)


class ConversationTests(ChatCase):
    def test_create_chat_exit_and_resume_matching_the_http_read(self):
        server = self.serve()
        first = self.chat("--port", server.port, "--runtime", "stub-one", "--model", "model-x", "--effort", "high")
        opening = first.expect("\nyou> ")
        [saved] = server.get("/v1/conversations").json()["conversations"]
        conversation = saved["id"]
        self.assertEqual((saved["runtime"], saved["model"], saved["effort"]), ("stub-one", "model-x", "high"))
        # A new chat names its fixed settings and starts with the user next.
        self.assertIn(f"Conversation {conversation} (runtime stub-one, model model-x, effort high)\n{HEADER}"
                      "[next turn: user]\nyou> ", opening)

        # One line is one message; the reply, exactly one outcome line and who is next follow.
        first.type("say:hel say:lo final")
        self.assertEqual(first.expect("you> "),
                         "say:hel say:lo final\nhello\n[turn 1: completed]\n[next turn: user]\nyou> ")

        # Reply text is displayed as it arrives: the first piece is up while the runtime is still working.
        first.type("say:early hold:mid say:late final")
        first.expect("final\n")
        first.expect("early")
        self.ws.hold_pid("mid")
        self.assertNotIn("[turn 2", first.shown)
        self.ws.release("mid")
        self.assertEqual(first.expect("you> "), "late\n[turn 2: completed]\n[next turn: user]\nyou> ")

        # A failed turn: its text was displayed as it came, then the reason, and the agent is still next.
        first.type("say:part stderr:boom exit:2")
        self.assertEqual(first.expect("you> "), "say:part stderr:boom exit:2\npart\n[turn 3: runtime failed]\n"
                                                "[next turn: agent]\nyou> ")

        first.key(b"\x04")  # Ctrl-D
        self.assertEqual(first.exit_code(), 0)
        resume = first.expect(f"chat --resume {conversation} --port {server.port}\n")
        self.assertIn("Resume with: ", resume)
        self.assertEqual(first.shown.count("[turn "), 3)
        first.close()

        # Turns sent over HTTP: one completed, one cancelled after some text, one still running.
        self.assertEqual(server.turn(conversation, "say:http final").names()[-1], "turn_completed")
        cancelled = server.stream(conversation, "say:kept hold:c say:lost final")
        cancelled.wait_for("text")
        self.assertEqual(server.post(f"/v1/conversations/{conversation}/cancel").status_code, 200)
        cancelled.finish()
        with httpx.Client(trust_env=False, timeout=WAIT_SECONDS) as client, client.stream(
                "POST", f"{server.url}/v1/conversations/{conversation}/turns",
                json={"text": "say:open hold:busy say:rest final"}) as response:
            next(line for line in response.iter_lines() if line.startswith("data: ") and "open" in line)
        self.ws.hold_pid("busy")

        read = server.read(conversation)
        self.assertEqual([m["status"] for m in read["messages"] if m["role"] == "user"],
                         ["completed", "completed", "failed", "completed", "cancelled", "running"])
        # The reopened chat shows the read: replies for the completed turns only, in order.
        second = self.reopen(server, conversation)
        self.assertIn(f"Conversation {conversation} (runtime stub-one, model model-x, effort high)\n{HEADER}"
                      "you> say:hel say:lo final\nhello\n[turn 1: completed]\n"
                      "you> say:early hold:mid say:late final\nearlylate\n[turn 2: completed]\n"
                      "you> say:part stderr:boom exit:2\n[turn 3: runtime failed]\n"
                      "you> say:http final\nhttp\n[turn 4: completed]\n"
                      "you> say:kept hold:c say:lost final\n[turn 5: cancelled]\n"
                      "you> say:open hold:busy say:rest final\n[turn 6: running]\n"
                      "[next turn: agent]\nyou> ", second.shown)

        # The server refuses a message for a busy conversation; the chat says so and goes on.
        second.type("say:no final")
        self.assertEqual(second.expect("you> "), "say:no final\n[not sent: This conversation already has a turn"
                                                 " in progress. (turn_in_progress)]\nyou> ")
        self.ws.release("busy")
        wait_until(lambda: server.read(conversation)["next_actor"] == "user", "the open turn")

        # The resumed chat continues the same runtime session: six turns came before this one.
        second.type("count say:again final")
        self.assertEqual(second.expect("you> "),
                         "count say:again final\nturns=6again\n[turn 7: completed]\n[next turn: user]\nyou> ")
        self.leave(second)

        final = server.read(conversation)["messages"]
        self.assertEqual(len(final), 12)  # seven messages; the failed and the cancelled turn have no reply
        self.assertEqual(final[-3:], [replied(6, "openrest"), asked(7, "count say:again final"),
                                      replied(7, "turns=6again")])
        self.assertEqual(list(self.chat_home.iterdir()), [])  # the client keeps nothing of its own

    def test_a_reopened_chat_shows_the_earlier_messages_continues_and_names_who_is_next(self):
        server = self.serve()
        first, conversation = self.new_chat(server)
        first.type("say:one final")
        first.expect("\none\n[turn 1: completed]\n[next turn: user]\nyou> ")
        first.type("count say:two final")
        first.expect("\nturns=1two\n[turn 2: completed]\n[next turn: user]\nyou> ")
        self.leave(first)
        # After a completed turn the last saved record gives the next turn to the user.
        self.assertEqual(self.ws.records(conversation)[-1]["next_actor"], "user")
        self.assertEqual(server.read(conversation)["next_actor"], "user")

        second = self.reopen(server, conversation)
        self.assertIn(f"{HEADER}you> say:one final\none\n[turn 1: completed]\n"
                      "you> count say:two final\nturns=1two\n[turn 2: completed]\n[next turn: user]\nyou> ",
                      second.shown)
        self.assertEqual(len(self.ws.invocations()), 2)  # reopening sent nothing
        # A new message continues the same runtime session; left unanswered, it leaves the agent next.
        second.type("count say:part exit:2")
        self.assertEqual(second.expect("you> "), "count say:part exit:2\nturns=2part\n[turn 3: runtime failed]\n"
                                                 "[next turn: agent]\nyou> ")
        self.leave(second)
        self.assertEqual(self.ws.records(conversation)[-1]["next_actor"], "agent")
        self.assertEqual(server.read(conversation)["next_actor"], "agent")

        third = self.reopen(server, conversation)
        self.assertIn("\nturns=1two\n[turn 2: completed]\nyou> count say:part exit:2\n[turn 3: runtime failed]\n"
                      "[next turn: agent]\nyou> ", third.shown)
        time.sleep(0.3)
        self.assertEqual(len(self.ws.invocations()), 3)  # the unanswered message was not sent again
        third.type("count say:three final")
        self.assertEqual(third.expect("you> "), "count say:three final\nturns=3three\n[turn 4: completed]\n"
                                                "[next turn: user]\nyou> ")
        self.leave(third)
        self.assertEqual(self.ws.records(conversation)[-1]["next_actor"], "user")
        self.assertEqual(len(self.ws.invocations()), 4)  # one launch for each message typed

    def test_an_unknown_runtime_an_invalid_effort_and_a_settings_change_launch_nothing(self):
        server = self.serve()
        unknown = self.chat("--port", server.port, "--runtime", "no-such", "--model", "model-x", "--effort", "low")
        unknown.expect("Unknown runtime; see GET /v1/runtimes. (runtime_unknown)\n")
        self.assertEqual(unknown.exit_code(), 1)
        invalid = self.chat("--port", server.port, "--runtime", "stub-one", "--model", "model-x", "--effort", "medium")
        invalid.expect("Effort must be one of: low, high. (effort_invalid)\n")
        self.assertEqual(invalid.exit_code(), 1)
        self.assertEqual(server.get("/v1/conversations").json(), {"conversations": []})
        self.assertEqual(self.ws.invocations(), [])

        terminal, conversation = self.new_chat(server)
        terminal.type("say:hi final")
        terminal.expect("\nhi\n[turn 1: completed]\n[next turn: user]\nyou> ")
        self.leave(terminal)
        saved = server.read(conversation), self.ws.records(conversation)
        for setting, value in (("--runtime", "stub-two"), ("--model", "another"), ("--effort", "high")):
            with self.subTest(setting=setting):
                changed = self.chat("--port", server.port, "--resume", conversation, setting, value)
                changed.expect("--resume continues a saved conversation; its runtime, model and effort are fixed.\n")
                self.assertEqual(changed.exit_code(), 2)
                self.assertNotIn("you> ", changed.shown)
        self.assertEqual((server.read(conversation), self.ws.records(conversation)), saved)
        self.assertEqual(len(self.ws.invocations()), 1)  # only the one message that was typed

    def test_missing_choices_are_asked_once_and_the_server_decides(self):
        server = self.serve()
        asked = self.chat("--port", server.port)
        asked.expect("Runtimes on this server:\n  stub-one\n  stub-two\n  stub-missing (not installed)\nRuntime: ")
        asked.type("stub-two")
        asked.expect("Model: ")
        asked.type("model-y")
        asked.expect("Effort (low, high): ")
        asked.type("high")
        opening = asked.expect("\nyou> ")
        [saved] = server.get("/v1/conversations").json()["conversations"]
        self.assertEqual((saved["runtime"], saved["model"], saved["effort"]), ("stub-two", "model-y", "high"))
        self.assertIn(f"Conversation {saved['id']} (runtime stub-two, model model-y, effort high)\n", opening)
        asked.type("say:ok final")
        asked.expect("\nok\n[turn 1: completed]\n[next turn: user]\nyou> ")
        asked.key(b"\x04")
        self.assertEqual(asked.exit_code(), 0)

        # Only the missing value is asked for, and a value the server rejects is not asked for again.
        refused = self.chat("--port", server.port, "--runtime", "stub-one", "--model", "model-z")
        self.assertEqual(refused.expect("Effort (low, high): "), "Effort (low, high): ")
        refused.type("medium")
        refused.expect("Effort must be one of: low, high. (effort_invalid)\n")
        self.assertEqual(refused.exit_code(), 1)
        self.assertEqual(refused.shown.count("Effort ("), 1)

        unknown = self.chat("--port", server.port, "--resume", "0" * 32)
        unknown.expect("No such conversation. (not_found)\n")
        self.assertEqual(unknown.exit_code(), 1)
        self.assertEqual(len(server.get("/v1/conversations").json()["conversations"]), 1)

    def test_a_long_line_is_one_whole_message(self):
        server = self.serve()
        terminal, conversation = self.new_chat(server)
        message = "say:" + "长" * 1500 + " final"  # 4.5 kB; a plain terminal line stops at 1024 bytes
        terminal.type(message)
        terminal.expect("\n" + "长" * 1500 + "\n[turn 1: completed]\n[next turn: user]\nyou> ")
        self.assertEqual(server.read(conversation)["messages"][0]["text"], message)


class FailureTests(ChatCase):
    def test_each_live_failure_shows_its_reason_and_leaves_the_message_unanswered(self):
        server = self.serve()
        cases = [  # runtime, message, error code, approved reason, text displayed before the failure
            ("stub-missing", "say:never final", "runtime_not_installed", "runtime not installed", ""),
            ("stub-one", "say:part stderr:error:_not_logged_in exit:1", "runtime_not_logged_in", "login required",
             "part\n"),
            ("stub-one", "say:part fail:model_or_effort_rejected exit:1", "model_or_effort_rejected",
             "model or effort rejected", "part\n"),
            ("stub-two", "say:part fail:effort_unsupported exit:1", "effort_unsupported",
             "model or effort rejected", "part\n"),
            ("stub-one", "say:part stderr:boom exit:2", "runtime_failed", "runtime failed", "part\n"),
        ]
        for runtime, message, code, reason, displayed in cases:
            with self.subTest(reason=reason, code=code):
                before = len(self.ws.invocations())
                launches = 0 if runtime == "stub-missing" else 1  # a missing command is never launched
                terminal, conversation = self.new_chat(server, runtime)
                terminal.type(message)
                self.assertEqual(terminal.expect("you> "),
                                 f"{message}\n{displayed}[turn 1: {reason}]\n[next turn: agent]\nyou> ")
                self.leave(terminal)
                # Saved: the message and its outcome, and no reply, whatever was displayed before the failure.
                read = server.read(conversation)
                self.assertEqual((read["messages"], read["next_actor"]),
                                 ([asked(1, message, "failed", code)], "agent"))
                self.assertEqual(self.ws.turn_log(conversation, 1),
                                 saved_turn(message, "failed", code, launched=bool(launches)))

                # Reopened, the chat shows the message and the same reason, and nothing is sent again.
                reopened = self.reopen(server, conversation)
                self.assertIn(f"{HEADER}you> {message}\n[turn 1: {reason}]\n[next turn: agent]\nyou> ", reopened.shown)
                time.sleep(0.3)
                self.assertEqual(len(self.ws.invocations()), before + launches)
                # Only a new message typed here reaches the runtime, once.
                reopened.type("say:on final")
                reopened.expect("\non\n[turn 2: completed]\n[next turn: user]\nyou> " if launches else
                                f"\n[turn 2: {reason}]\n[next turn: agent]\nyou> ")
                self.leave(reopened)
                self.assertEqual(len(self.ws.invocations()), before + 2 * launches)

    def test_a_killed_server_leaves_the_turn_interrupted_and_the_agent_next(self):
        server = self.serve()
        terminal, conversation = self.new_chat(server)
        message = "say:before hold:crash say:after final"
        terminal.type(message)
        terminal.expect("final\n")
        terminal.expect("before")  # part of the reply was displayed before the server died
        pid = self.ws.hold_pid("crash")
        server.kill()
        terminal.expect(NO_OUTCOME)
        self.leave(terminal)

        restarted = self.serve()
        wait_until(lambda: not pid_alive(pid), "the interrupted runtime to be ended")
        reopened = self.reopen(restarted, conversation)
        self.assertIn(f"{HEADER}you> {message}\n[turn 1: turn interrupted]\n[next turn: agent]\nyou> ", reopened.shown)
        # Saved: the unanswered message, no reply, and the agent still next.
        read = restarted.read(conversation)
        self.assertEqual((read["messages"], read["next_actor"]), ([asked(1, message, "interrupted")], "agent"))
        self.assertEqual(self.ws.turn_log(conversation, 1), saved_turn(message, "interrupted"))
        self.assertEqual(self.ws.records(conversation)[-1]["next_actor"], "agent")
        self.ws.release("crash")
        time.sleep(0.3)
        self.assertEqual(len(self.ws.invocations()), 1)  # neither the restart nor the reopening sent it again

        reopened.type("count say:next final")
        self.assertEqual(reopened.expect("you> "), "count say:next final\nturns=1next\n[turn 2: completed]\n"
                                                   "[next turn: user]\nyou> ")
        self.leave(reopened)
        self.assertEqual(len(self.ws.invocations()), 2)

    def test_a_lost_runtime_session_still_shows_the_chat_and_fails_the_new_message(self):
        server = self.serve()
        first, conversation = self.new_chat(server)
        first.type("say:alpha final")
        first.expect("\nalpha\n[turn 1: completed]\n[next turn: user]\nyou> ")
        first.type("count say:beta final")
        first.expect("\nturns=1beta\n[turn 2: completed]\n[next turn: user]\nyou> ")
        self.leave(first)
        read_before = server.read(conversation)
        [session] = (self.ws.stub_dir / "sessions").glob("*.json")

        server.stop()
        server = self.serve()
        shutil.rmtree(self.ws.stub_dir / "sessions")  # the runtime's own record of the session is gone
        self.assertEqual(server.read(conversation), read_before)
        second = self.reopen(server, conversation)
        self.assertIn(f"{HEADER}you> say:alpha final\nalpha\n[turn 1: completed]\n"
                      "you> count say:beta final\nturns=1beta\n[turn 2: completed]\n[next turn: user]\nyou> ",
                      second.shown)
        self.assertEqual(len(self.ws.invocations()), 2)  # neither the restart nor the reopening launched anything
        for turn in (3, 4):  # the first failure does not turn the next message into a fresh session either
            second.type("say:fabricated final")
            self.assertEqual(second.expect("you> "), f"say:fabricated final\n[turn {turn}: runtime session unavailable]"
                                                     "\n[next turn: agent]\nyou> ")
            self.assertEqual(self.ws.invocations()[-1]["argv"][-2:], ["--resume", session.stem])
        self.leave(second)
        self.assertEqual(len(self.ws.invocations()), 4)  # one launch per message, each resuming the lost session
        self.assertEqual(list((self.ws.stub_dir / "sessions").glob("*")), [])  # and none started a session
        read = server.read(conversation)
        self.assertEqual(read["messages"], [*read_before["messages"],
                                            asked(3, "say:fabricated final", "failed", "session_unavailable"),
                                            asked(4, "say:fabricated final", "failed", "session_unavailable")])
        self.assertEqual(self.ws.turn_log(conversation, 4),
                         saved_turn("say:fabricated final", "failed", "session_unavailable"))


class LeavingTests(ChatCase):
    def test_ctrl_c_leaves_without_cancelling_the_turn(self):
        server = self.serve()
        terminal, conversation = self.new_chat(server)
        terminal.type("say:before hold:left say:after final")
        terminal.expect("final\n")
        terminal.expect("before")
        self.ws.hold_pid("left")
        terminal.key(b"\x03")  # Ctrl-C
        terminal.expect("\n[left before the outcome; the turn keeps running on the server]\n"
                        f"Resume with: {REPO / 'bin' / 'agent'} chat --resume {conversation} --port {server.port}\n")
        self.assertEqual(terminal.exit_code(), 130)
        self.assertEqual(server.read(conversation)["messages"][-1]["status"], "running")
        self.ws.release("left")
        wait_until(lambda: server.read(conversation)["next_actor"] == "user", "the turn to finish")
        self.assertEqual(server.read(conversation)["messages"][-1], replied(1, "beforeafter"))

    def test_server_stopping_mid_turn_then_gone(self):
        server = self.serve()
        terminal, conversation = self.new_chat(server)
        terminal.type("say:before hold:stop say:after final")
        terminal.expect("final\n")
        terminal.expect("before")
        self.ws.hold_pid("stop")
        server.stop()
        terminal.expect(NO_OUTCOME)
        terminal.type("say:x final")
        terminal.expect(NO_SERVER.format(port=server.port))
        self.assertEqual(terminal.exit_code(), 1)
        terminal.close()

        # A server stopped in the ordinary way saves the same outcome as one that was killed.
        restarted = self.serve()
        resumed = self.reopen(restarted, conversation)
        self.assertIn(f"{HEADER}you> say:before hold:stop say:after final\n[turn 1: turn interrupted]\n"
                      "[next turn: agent]\nyou> ", resumed.shown)
        self.assertEqual(self.ws.turn_log(conversation, 1),
                         saved_turn("say:before hold:stop say:after final", "interrupted"))
        self.leave(resumed)

    def test_no_server_names_the_address_and_a_serve_command_that_works(self):
        port = free_port()
        terminal = self.chat("--port", port, "--runtime", "stub-one", "--model", "model-x", "--effort", "low")
        terminal.expect(NO_SERVER.format(port=port))
        command = terminal.expect("\n").strip()
        self.assertEqual(terminal.exit_code(), 1)
        self.assertEqual(terminal.shown, NO_SERVER.format(port=port) + command + "\n")
        self.assertEqual(shlex.split(command), [str(REPO / "bin" / "agent"), "serve", "--port", str(port)])

        # The printed command, run from another folder, starts a server at the address the chat tried.
        with open(self.ws.log, "ab") as log:
            serving = subprocess.Popen(shlex.split(command), cwd=self.ws.root, stdout=log, stderr=log,
                                       start_new_session=True,
                                       env={**os.environ, "PA_AGENT_HOME": str(self.ws.home)})
        self.addCleanup(serving.wait, WAIT_SECONDS)
        self.addCleanup(os.killpg, serving.pid, signal.SIGTERM)

        def listening():
            try:
                return httpx.get(f"http://127.0.0.1:{port}/v1/runtimes", trust_env=False).status_code == 200
            except httpx.TransportError:
                return False
        wait_until(listening, "the printed serve command to listen")
        reached = self.chat("--port", port, "--resume", "0" * 32)
        reached.expect("No such conversation. (not_found)\n")
        self.assertEqual(reached.exit_code(), 1)


if __name__ == "__main__":
    unittest.main()
