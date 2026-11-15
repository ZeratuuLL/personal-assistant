"""Terminal client: ``bin/agent chat``.

A text conversation with a running server, held entirely through the server's
HTTP interface on 127.0.0.1 (see ``server``). Nothing is stored or decided here:
the server validates the configuration, owns the transcript and reports each
turn's outcome.

- ``chat --runtime R --model M --effort E`` creates a conversation; each value
  not given is asked for once.
- ``chat --resume ID`` shows the saved messages and continues.
- ``--port P`` selects the server's port; the default is the one ``serve`` uses.

Each typed line is one message. Reply text is printed as it arrives, and every
turn ends with one outcome line: ``[turn 2: completed]``, or the server's reason
for a turn that did not complete, such as ``[turn 3: login required]``. Text shown
before such a line was not saved as a reply. Saved turns are shown in the same
form: each message, then its turn's outcome, with a reply only for a completed turn.

``[next turn: user]`` or ``[next turn: agent]`` follows the saved turns on opening
a chat and each outcome after that: the owner of the next turn as the server saved
it. ``agent`` means the last message has no reply. Nothing is sent again for it;
only a line typed here is a message.

Ctrl-D exits. Ctrl-C exits as well; it does not cancel a turn in progress, which
can be read later with ``--resume``.
"""
import argparse
import json
import readline  # noqa: F401  line editing for input(); a plain terminal line stops at 1024 bytes
import shlex
import sys
from pathlib import Path

import httpx

from .server import DEFAULT_PORT, HOST

AGENT = Path(__file__).resolve().parents[2] / "bin" / "agent"
PROMPT = "you> "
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


def next_line(actor: str) -> str:
    return f"[next turn: {actor}]"


class _Reply:
    """Reply text as it comes, then a closing line of its own."""

    def __init__(self):
        self.mid_line = False

    def text(self, piece: str) -> None:
        sys.stdout.write(piece)
        sys.stdout.flush()
        if piece:
            self.mid_line = not piece.endswith("\n")

    def end(self, line: str) -> None:
        print(("\n" if self.mid_line else "") + line)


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


def _show_saved(messages: list[dict]) -> None:
    for message in messages:
        if message["role"] == "user":
            print(PROMPT + message["text"])
            if message["status"] != "completed":  # no reply was saved for this turn
                print(outcome_line(message["turn"], message["status"], message.get("reason")))
        else:
            reply = _Reply()
            reply.text(message["text"])
            reply.end(outcome_line(message["turn"], "completed"))


def _events(response: httpx.Response):
    name = None
    for line in response.iter_lines():
        if line.startswith("event: "):
            name = line[len("event: "):]
        elif line.startswith("data: "):
            yield name, json.loads(line[len("data: "):])


def _turn(client: httpx.Client, conversation_id: str, text: str) -> bool:
    """Send one message; print the reply text as it arrives, then the outcome and who is next.

    Returns False when Ctrl-C ended the wait for the outcome.
    """
    with client.stream("POST", f"/v1/conversations/{conversation_id}/turns", json={"text": text}) as response:
        if response.status_code != 200:
            response.read()
            print(f"[not sent: {_refusal(response)}]")
            return True
        reply = _Reply()
        try:
            for name, data in _events(response):
                if name == "text":
                    reply.text(data["text"])
                elif name in FINALS:
                    reply.end(outcome_line(data["turn"], FINALS[name], data.get("reason")))
                    print(next_line(data["next_actor"]))
                    return True
        except KeyboardInterrupt:
            reply.end("[left before the outcome; the turn keeps running on the server]")
            return False
        reply.end("[no outcome: the server ended the stream before the turn finished]")
        return True


def _chat(client: httpx.Client, args) -> int:
    try:
        conversation_id = _create(client, args)["id"] if args.resume is None else args.resume
    except EOFError:
        print()
        return 0
    conversation = _body(client.get(f"/v1/conversations/{conversation_id}"))
    print(f"Conversation {conversation['id']} (runtime {conversation['runtime']}, "
          f"model {conversation['model']}, effort {conversation['effort']})")
    print("Each line you type is one message. Ctrl-D exits.")
    _show_saved(conversation["messages"])
    print(next_line(conversation["next_actor"]))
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
        parser.error("--resume continues a saved conversation; its runtime, model and effort are fixed.")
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
