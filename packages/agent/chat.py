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

Ctrl-C while a reply runs stops that turn, shows its saved outcome and returns to the
prompt; when the stop cannot be confirmed, the chat says so. At the prompt, Ctrl-C
and Ctrl-D exit. Closing the terminal stops nothing: the server finishes the reply,
and ``--resume`` shows it, or says that it is still running.
"""
import argparse
import json
import os
import readline  # noqa: F401  line editing for input(); a plain terminal line stops at 1024 bytes
import shlex
import sys
import time
import unicodedata
from functools import cache
from pathlib import Path

import httpx

from packages.domain_api.definition import load_all
from packages.domain_api.events import is_call_id

from .server import DEFAULT_PORT, HOST

AGENT = Path(__file__).resolve().parents[2] / "bin" / "agent"
PROMPT = "you> "
WORKING = "Agent is working..."
# Save and restore the cursor so the cue is visible without becoming reply text.
WORKING_CLEAR = "\x1b[0K"
FINALS = {"turn_completed": "completed", "turn_failed": "failed", "turn_cancelled": "cancelled"}
CONNECT_SECONDS = 5.0


@cache
def _readiness_messages() -> frozenset[str]:
    """Only authored tool notices, never arbitrary stream text, reach this display."""
    return frozenset(item["message"] for definition in load_all().values()
                     for item in definition.readiness
                     if item["message"].isprintable())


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


def _usage_line(label: str, usage: dict | None) -> str:
    """Show saved per-turn costs without repricing or presenting partial bills."""
    if usage is None:
        return f"[{label}: cost unknown; usage unavailable]"
    complete = usage.get("complete") is True
    cost = usage.get("cost_usd") if complete else None
    amount = f"cost USD {cost}" if cost is not None else "cost unknown"
    return (f"[{label}: {amount}; requests {usage.get('requests', 'unknown')}; "
            f"usage {'complete' if complete else 'incomplete'}]")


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
            if message["status"] == "running":
                print(f"[turn {message['turn']}: still running on the server; resume this chat later to see the reply]")
                continue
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


def _stop(client: httpx.Client, conversation_id: str, text: str, turn: int | None, seen: int) -> int | None:
    """Stop the turn this terminal sent and show how it was saved; nothing is sent again.

    Without ``turn``, Ctrl-C came before the server named it: it is the turn after ``seen`` with this text.
    """
    path = f"/v1/conversations/{conversation_id}"
    try:
        for _ in range(5):  # the message may still be on its way to the server
            if turn is not None:
                break
            time.sleep(0.2)
            turn = next((message["turn"] for message in _body(client.get(path))["messages"]
                         if message["role"] == "user" and message["turn"] > seen and message["text"] == text), None)
        if turn is None:
            print("[stop not confirmed: the server shows no turn for this message]")
            return None
        response = client.post(f"{path}/cancel", json={"turn": turn})
        if response.status_code != 200 and response.json()["error"]["code"] != "not_running":
            raise _Refused(_refusal(response))
        saved = _body(client.get(path))
    except (httpx.HTTPError, _Refused, KeyboardInterrupt) as error:
        why = f" ({error})" if str(error) else ""
        print(f"[stop not confirmed{why}; the reply may still be running on the server]")
        return turn
    message = next(message for message in saved["messages"] if message["turn"] == turn)
    if message["status"] == "completed":
        print(f"[turn {turn}: completed before the stop; resume this chat to see the whole reply]")
    else:
        print(outcome_line(turn, message["status"], message.get("reason")))
    print(_usage_line(f"turn {turn}", next(entry["usage"] for entry in saved["turns"] if entry["turn"] == turn)))
    return turn


def _turn(client: httpx.Client, conversation_id: str, text: str, seen: int) -> int | None:
    """Send one message; stream the reply and show a reason if it fails. Ctrl-C stops the turn.

    ``seen`` is the last turn this terminal knows of. Returns the new turn's number, None when it is not known.
    """
    activity, reply, turn = _Activity(), _Reply(), None
    activity.show()
    try:
        with client.stream("POST", f"/v1/conversations/{conversation_id}/turns", json={"text": text}) as response:
            if response.status_code != 200:
                response.read()
                activity.clear()
                print(f"[not sent: {_refusal(response)}]")
                return None
            settled: set[str] = set()
            for name, data in _events(response):
                if name == "turn_started":
                    if turn is None and isinstance(data, dict) and type(data.get("turn")) is int and data["turn"] > 0:
                        turn = data["turn"]
                elif name in ("tool_readiness", "tool_result"):
                    if not isinstance(data, dict) or type(data.get("turn")) is not int or data["turn"] != turn:
                        continue
                    call = data.get("call_id")
                    if not is_call_id(call) or not call.isprintable():
                        continue
                    if name == "tool_result":
                        if data.get("status") in ("completed", "cancelled", "failed", "lost"):
                            settled.add(call)
                        continue
                    message = data.get("message")
                    # Each readiness event prints, a repeat included: a command repeats its
                    # notice only when the person must act again (e.g. a covered sign-in tab).
                    if (call in settled or not isinstance(message, str) or
                            message not in _readiness_messages()):
                        continue
                    activity.clear()
                    reply.end()
                    reply.mid_line = False
                    print(message, flush=True)
                    activity.column = 0
                    activity.show()
                elif name == "text" and data["text"]:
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
                    return turn
            activity.clear()
            reply.end("[no outcome: the server ended the stream before the turn finished]")
            return turn
    except KeyboardInterrupt:
        activity.clear()
        print("\n[stopping...]")
        return _stop(client, conversation_id, text, turn, seen)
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
    seen = max((message["turn"] for message in conversation["messages"]), default=0)
    code = 0
    try:
        while True:
            text = input(PROMPT)
            if text.strip():
                seen = _turn(client, conversation["id"], text, seen) or seen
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
