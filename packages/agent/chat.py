"""Terminal client: ``bin/agent chat``.

A text conversation with a running server, held entirely through the server's
HTTP interface on 127.0.0.1 (see ``server``). Nothing is stored or decided here:
the server validates the configuration, owns the transcript and reports each
turn's outcome.

- ``chat --runtime R --model M --effort E`` creates a conversation; each value
  not given is asked for once.
- ``chat --resume ID`` shows the saved messages and continues.
- ``--port P`` selects the server's port; the default is the one ``serve`` uses.

Each typed line is one message. Reply text is printed as it arrives, then the
input prompt returns. A turn that did not complete shows the server's reason,
such as ``[turn 3: login required]``; text shown before that line was not saved
as a reply. Saved turns show messages in order and reasons for incomplete turns.
The server still saves who owns the next turn, but that internal status is not
printed in the chat. Nothing is sent automatically after an incomplete turn.

Ctrl-D exits. Ctrl-C exits as well; closing the active stream interrupts
unfinished work. Its recorded outcome can be read later with ``--resume``.
"""
import argparse
import json
import os
import readline  # noqa: F401  line editing for input(); a plain terminal line stops at 1024 bytes
import shlex
import sys
import unicodedata
from pathlib import Path

import httpx

from .server import DEFAULT_PORT, HOST

AGENT = Path(__file__).resolve().parents[2] / "bin" / "agent"
PROMPT = "you> "
WORKING = "Agent is working..."
# Save and restore the cursor so the cue is visible without becoming reply text.
WORKING_CLEAR = "\x1b[0K"
FINALS = {"turn_completed": "completed", "turn_failed": "failed", "turn_cancelled": "cancelled"}
CONNECT_SECONDS = 5.0


class _Refused(Exception):
    """The server answered a request with an error."""


def _command(port: int, *words: str) -> str:
    return shlex.join([str(AGENT), *words, "--port", str(port)])


def _refusal(response: httpx.Response) -> str:
    error = response.json()["error"]
    return f"{error['message']} ({error['code']})"


def _body(response: httpx.Response, expected: int = 200) -> dict:
    if response.status_code != expected:
        raise _Refused(_refusal(response))
    return response.json()


def outcome_line(turn: int, status: str, reason: str | None = None) -> str:
    return f"[turn {turn}: {reason or status}]"


def _usage_line(label: str, usage: dict | None, *, conversation: bool = False) -> str:
    """Format saved server values only; never count, price or round in the client."""
    if usage is None:
        return f"[{label}: usage unavailable]"
    status = "usage" if usage["complete"] else (
        "observed usage subtotals; incomplete" if conversation else "observed usage; incomplete")
    fields = [status]
    for key, name in (("input_tokens", "uncached input"), ("cache_read_tokens", "cache read"),
                      ("cache_write_tokens", "cache write"), ("output_tokens", "output"),
                      ("requests", "requests")):
        if key in usage:
            fields.append(f"{name} {usage[key]}")
    if "reasoning_tokens" in usage:
        fields.append(f"reasoning {usage['reasoning_tokens']} (included in output)")
    cost = usage.get("cost_usd")
    fields.append(f"cost USD {cost}" if cost is not None else "cost unknown")
    return f"[{label}: {'; '.join(fields)}]"


def _conversation_usage(usage: dict) -> None:
    label = (f"conversation (reported turns {usage['reported_turns']}; "
             f"unreported turns {usage['unreported_turns']})")
    print(_usage_line(label, usage["totals"], conversation=True))


class _Reply:
    """Reply text as it comes, with an optional failure line."""

    def __init__(self):
        self.mid_line = False

    def text(self, piece: str) -> None:
        sys.stdout.write(piece)
        sys.stdout.flush()
        if piece:
            self.mid_line = not piece.endswith("\n")

    def end(self, line: str | None = None) -> None:
        if self.mid_line:
            print()
        if line is not None:
            print(line)


class _Activity:
    """A transient terminal cue at the end of the streamed reply."""

    def __init__(self):
        self.interactive = sys.stdout.isatty()
        self.visible = False
        self.column: int | None = 0

    def advance(self, piece: str) -> None:
        """Track enough cursor position to keep the cue on one terminal row."""
        for char in piece:
            if char in "\r\n":
                self.column = 0
            elif self.column is not None:
                if char == "\t" or ord(char) < 32:
                    self.column = None  # wait for a newline after unknown terminal control
                elif not unicodedata.combining(char) and unicodedata.category(char) != "Cf":
                    self.column += 2 if unicodedata.east_asian_width(char) in "WF" else 1

    def show(self) -> None:
        if not self.interactive or self.visible or self.column is None:
            return
        try:
            columns = os.get_terminal_size(sys.stdout.fileno()).columns or 80
        except OSError:
            columns = 80
        position = (self.column - 1) % columns + 1 if self.column else 0
        room = columns - position - 1  # leave one column so the cue cannot wrap
        if room < 1:
            return
        cue = WORKING if len(WORKING) <= room else (WORKING[:room].rstrip() if room >= 8 else "…")
        sys.stdout.write(f"\x1b7\x1b[2m{cue}\x1b[0m\x1b8")
        sys.stdout.flush()
        self.visible = True

    def clear(self) -> None:
        if self.visible:
            sys.stdout.write(WORKING_CLEAR)
            sys.stdout.flush()
            self.visible = False


def _create(client: httpx.Client, args) -> dict:
    runtimes = _body(client.get("/v1/runtimes"))["runtimes"]
    runtime = args.runtime
    if runtime is None:
        print("Runtimes on this server:")
        for entry in runtimes:
            print(f"  {entry['name']}" + ("" if entry["installed"] else " (not installed)"))
        runtime = input("Runtime: ").strip()
    model = input("Model: ").strip() if args.model is None else args.model
    effort = args.effort
    if effort is None:
        efforts = next((entry["efforts"] for entry in runtimes if entry["name"] == runtime), [])
        effort = input(f"Effort ({', '.join(efforts)}): " if efforts else "Effort: ").strip()
    created = client.post("/v1/conversations", json={"runtime": runtime, "model": model, "effort": effort})
    return _body(created, 201)


def _show_saved(messages: list[dict], turns=()) -> None:
    by_turn = {turn["turn"]: turn for turn in turns}
    for message in messages:
        if message["role"] == "user":
            print(PROMPT + message["text"])
            if message["status"] != "completed":  # no reply was saved for this turn
                print(outcome_line(message["turn"], message["status"], message.get("reason")))
        else:
            reply = _Reply()
            reply.text(message["text"])
            reply.end()
        if message["role"] == "assistant" or message.get("status") != "completed":
            turn = by_turn.get(message["turn"], {})
            if "usage" in turn:
                print(_usage_line("turn " + str(message["turn"]), turn["usage"]))


def _events(response: httpx.Response):
    name = None
    for line in response.iter_lines():
        if line.startswith("event: "):
            name = line[len("event: "):]
        elif line.startswith("data: "):
            yield name, json.loads(line[len("data: "):])


def _turn(client: httpx.Client, conversation_id: str, text: str) -> bool:
    """Send one message; stream the reply and show a reason if it fails.

    Returns False when Ctrl-C ended the wait for the outcome.
    """
    activity = _Activity()
    activity.show()
    try:
        with client.stream("POST", f"/v1/conversations/{conversation_id}/turns", json={"text": text}) as response:
            if response.status_code != 200:
                response.read()
                activity.clear()
                print(f"[not sent: {_refusal(response)}]")
                return True
            reply = _Reply()
            try:
                for name, data in _events(response):
                    if name == "text" and data["text"]:
                        activity.clear()
                        reply.text(data["text"])
                        activity.advance(data["text"])
                        activity.show()
                    elif name in FINALS:
                        activity.clear()
                        reply.end(None if name == "turn_completed" else
                                  outcome_line(data["turn"], FINALS[name], data.get("reason")))
                        if "usage" in data:
                            print(_usage_line("turn " + str(data["turn"]), data["usage"]))
                        if "conversation_usage" in data:
                            _conversation_usage(data["conversation_usage"])
                        return True
            except KeyboardInterrupt:
                activity.clear()
                reply.end("[left before the outcome; closing the stream interrupts unfinished work]")
                return False
            activity.clear()
            reply.end("[no outcome: the server ended the stream before the turn finished]")
            return True
    finally:
        activity.clear()


def _chat(client: httpx.Client, args) -> int:
    try:
        conversation_id = _create(client, args)["id"] if args.resume is None else args.resume
    except EOFError:
        print()
        return 0
    conversation = _body(client.get(f"/v1/conversations/{conversation_id}"))
    print("New chat started." if args.resume is None else "Chat resumed.")
    _show_saved(conversation["messages"], conversation.get("turns", ()))
    if args.resume is not None and "usage" in conversation:
        _conversation_usage(conversation["usage"])
    code = 0
    try:
        while True:
            text = input(PROMPT)
            if text.strip() and not _turn(client, conversation["id"], text):
                code = 130
                break
    except EOFError:
        print()
    except KeyboardInterrupt:
        print()
        code = 130
    print(f"Resume with: {_command(args.port, 'chat', '--resume', conversation['id'])}")
    return code


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="bin/agent chat",
                                     description="Text conversation with a running agent server.")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT,
                        help=f"the server's port on {HOST} (default {DEFAULT_PORT})")
    parser.add_argument("--resume", metavar="ID", help="show a saved conversation and continue it")
    parser.add_argument("--runtime", help="runtime for a new conversation")
    parser.add_argument("--model", help="model for a new conversation")
    parser.add_argument("--effort", help="effort for a new conversation")
    args = parser.parse_args(argv)
    if args.resume is not None and (args.runtime, args.model, args.effort) != (None, None, None):
        parser.error("--resume continues a saved conversation with its saved settings; change them through the settings request before continuing.")
    url = f"http://{HOST}:{args.port}"
    try:
        with httpx.Client(base_url=url, trust_env=False,
                          timeout=httpx.Timeout(None, connect=CONNECT_SECONDS)) as client:
            return _chat(client, args)
    except httpx.ConnectError:
        print(f"No agent server is listening on {url}.\nStart one with: {_command(args.port, 'serve')}",
              file=sys.stderr)
        return 1
    except _Refused as refused:
        print(refused, file=sys.stderr)
        return 1
    except KeyboardInterrupt:  # Ctrl-C while choosing the configuration
        print()
        return 130
