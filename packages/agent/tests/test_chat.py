"""Terminal client checks: ``chat`` in a pseudo-terminal against the real server.

Each test starts the neutral stub server from ``kit`` on a free port and runs
``chat`` with the same ``--port`` on a pseudo-terminal, typing into it and reading
what it displays. Run from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -v
"""
import codecs
import os
import pty
import re
import shlex
import signal
import subprocess
import sys
import threading
import unittest
from pathlib import Path

import httpx

from kit import REPO, WAIT_SECONDS, Server, Workspace, free_port, wait_until

OUTCOME = re.compile(r"\[turn (\d+): (\w+)(?: \((\w+)\))?(, partial)?\]")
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


def shown_messages(display: str) -> list[tuple]:
    """``(turn, role, text, status, partial, error_code)`` for each saved message a resumed chat displayed."""
    messages, user, reply = [], None, []
    for line in display.splitlines():
        outcome = OUTCOME.fullmatch(line)
        if line.startswith("you> "):
            user, reply = line[len("you> "):], []
        elif outcome and user is not None:
            turn = int(outcome[1])
            messages += [(turn, "user", user, None, False, None),
                         (turn, "assistant", "\n".join(reply), outcome[2], bool(outcome[4]), outcome[3])]
            user = None
        elif user is not None:
            reply.append(line)
    return messages


def read_messages(read: dict) -> list[tuple]:
    return [(m["turn"], m["role"], m["text"], m["status"], m["partial"], m.get("error_code"))
            for m in read["messages"]]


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

    def new_chat(self, server: Server) -> tuple[Terminal, str]:
        """A chat on a new stub-one conversation, at its first prompt, and the conversation's ID."""
        known = {c["id"] for c in server.get("/v1/conversations").json()["conversations"]}
        terminal = self.chat("--port", server.port, "--runtime", "stub-one", "--model", "model-x", "--effort", "low")
        terminal.expect("\nyou> ")
        [conversation] = {c["id"] for c in server.get("/v1/conversations").json()["conversations"]} - known
        return terminal, conversation


class ConversationTests(ChatCase):
    def test_create_chat_exit_and_resume_matching_the_http_read(self):
        server = self.serve()
        first = self.chat("--port", server.port, "--runtime", "stub-one", "--model", "model-x", "--effort", "high")
        opening = first.expect("\nyou> ")
        [saved] = server.get("/v1/conversations").json()["conversations"]
        conversation = saved["id"]
        self.assertEqual((saved["runtime"], saved["model"], saved["effort"]), ("stub-one", "model-x", "high"))
        self.assertIn(f"Conversation {conversation} (runtime stub-one, model model-x, effort high)\n", opening)

        # One line is one message; the reply and exactly one outcome line follow.
        first.type("say:hel say:lo final")
        self.assertEqual(first.expect("you> "), "say:hel say:lo final\nhello\n[turn 1: completed]\nyou> ")

        # Reply text is displayed as it arrives: the first piece is up while the runtime is still working.
        first.type("say:early hold:mid say:late final")
        first.expect("final\n")
        first.expect("early")
        self.ws.hold_pid("mid")
        self.assertNotIn("[turn 2", first.shown)
        self.ws.release("mid")
        self.assertEqual(first.expect("you> "), "late\n[turn 2: completed]\nyou> ")

        first.type("say:part stderr:boom exit:2")
        self.assertEqual(first.expect("you> "), "say:part stderr:boom exit:2\npart\n[turn 3: failed (runtime_failed)"
                                                " - The runtime ended without completing the turn.]\nyou> ")

        first.key(b"\x04")  # Ctrl-D
        self.assertEqual(first.exit_code(), 0)
        resume = first.expect(f"chat --resume {conversation} --port {server.port}\n")
        self.assertIn("Resume with: ", resume)
        self.assertEqual(first.shown.count("[turn "), 3)
        first.close()

        # Turns sent over HTTP: one completed, one cancelled with partial text, one still running.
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
        self.assertEqual([m["status"] for m in read["messages"] if m["role"] == "assistant"],
                         ["completed", "completed", "failed", "completed", "cancelled", "running"])
        second = self.chat("--port", server.port, "--resume", conversation)
        display = second.expect("[turn 6: running, partial]\nyou> ")
        self.assertIn(f"Conversation {conversation} (runtime stub-one, model model-x, effort high)\n", display)
        self.assertEqual(shown_messages(display), read_messages(read))
        self.assertIn("you> say:kept hold:c say:lost final\nkept\n[turn 5: cancelled, partial]\n", display)
        self.assertIn("\npart\n[turn 3: failed (runtime_failed), partial]\n", display)

        # The server refuses a message for a busy conversation; the chat says so and goes on.
        second.type("say:no final")
        self.assertEqual(second.expect("you> "), "say:no final\n[not sent: This conversation already has a turn"
                                                 " in progress. (turn_in_progress)]\nyou> ")
        self.ws.release("busy")
        wait_until(lambda: server.read(conversation)["messages"][-1]["status"] == "completed", "the open turn")

        # The resumed chat continues the same runtime session: six turns came before this one.
        second.type("count say:again final")
        self.assertEqual(second.expect("you> "), "count say:again final\nturns=6again\n[turn 7: completed]\nyou> ")
        second.key(b"\x04")
        self.assertEqual(second.exit_code(), 0)

        final = server.read(conversation)["messages"]
        self.assertEqual(len(final), 14)
        self.assertEqual((final[-2]["text"], final[-1]["text"], final[-1]["status"]),
                         ("count say:again final", "turns=6again", "completed"))
        self.assertEqual(list(self.chat_home.iterdir()), [])  # the client keeps nothing of its own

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
        asked.expect("\nok\n[turn 1: completed]\nyou> ")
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
        terminal.expect("\n" + "长" * 1500 + "\n[turn 1: completed]\nyou> ")
        self.assertEqual(server.read(conversation)["messages"][0]["text"], message)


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
        reply = wait_until(lambda: (m := server.read(conversation)["messages"][-1])["status"] != "running" and m,
                           "the turn to finish")
        self.assertEqual((reply["text"], reply["status"], reply["partial"]), ("beforeafter", "completed", False))

    def test_server_stopping_mid_turn_then_gone(self):
        server = self.serve()
        terminal, conversation = self.new_chat(server)
        terminal.type("say:before hold:stop say:after final")
        terminal.expect("final\n")
        terminal.expect("before")
        self.ws.hold_pid("stop")
        server.stop()
        terminal.expect("\n[no outcome: the server ended the stream before the turn finished]\nyou> ")
        terminal.type("say:x final")
        terminal.expect(NO_SERVER.format(port=server.port))
        self.assertEqual(terminal.exit_code(), 1)
        terminal.close()

        restarted = self.serve()
        resumed = self.chat("--port", restarted.port, "--resume", conversation)
        display = resumed.expect("[turn 1: interrupted, partial]\nyou> ")
        self.assertEqual(shown_messages(display), read_messages(restarted.read(conversation)))
        self.assertIn("you> say:before hold:stop say:after final\nbefore\n[turn 1: interrupted, partial]\n", display)
        resumed.key(b"\x04")
        self.assertEqual(resumed.exit_code(), 0)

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
