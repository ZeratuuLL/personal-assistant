"""Stand-in runtime executable for deterministic tests.

Invoked as ``<name> --model M --effort E [--resume SESSION]`` with the prompt on
stdin. It appends its arguments, its session and environment facts to
``$STUB_DIR/invocations.jsonl``, keeps its own session file under
``$STUB_DIR/sessions/`` and then plays the prompt as a script of space-separated
steps, printing one JSON line per output. A word that is no step is ignored, so a
prompt may carry ordinary text and a unique marker beside its steps:

- ``say:WORD``      reply text ``WORD``
- ``text:WORDS``    reply text ``WORDS``, underscores as spaces
- ``nl``            reply text of one line break
- ``echo``          reply text of the whole prompt, unchanged
- ``reply:NAME``    reply text of the file ``reply-NAME.txt`` in ``$STUB_DIR``, exactly as written
                    there, so a test can have a reply of several lines, spaces and any characters
- ``count``         reply text ``turns=N``, N being the earlier turns of this session
- ``remember:WORD`` keep ``WORD`` in this session's own file
- ``recall``        reply text of the words this session kept, comma-separated, or ``nothing``
- ``hold:NAME``     write ``hold-NAME.pid`` and wait for ``release-NAME`` in ``$STUB_DIR``
- ``event:KIND``    act as a tool server: write one task-tool event of the call ``stub-call`` to the
                    turn's event sink (``PA_EVENT_SINK``, after the line carrying ``PA_EVENT_TOKEN``).
                    ``KIND`` is ``started``, ``output``, ``stopping``, ``readiness:WORDS`` (underscores
                    as spaces), ``result`` (completed), ``junk`` (a line that is no event) or ``drop``
                    (close the connection). A second call is named ``event:KIND@NAME``
- ``late:KIND``     the same event, written by a tool server that outlives the runtime by a moment:
                    a child process keeps the sink connection, waits until this process has exited
                    and 0.3 s more, writes the event and exits. The child holds none of this
                    process's output pipes, so the turn's runtime is over when this process exits
- ``linger:SECONDS`` a tool server that stays connected and silent: the child keeps the sink connection
                    for SECONDS after this process has exited, then closes it having written nothing
- ``final``         the end-of-turn line for a successful turn
- ``fail:CODE``     the end-of-turn line for a failed turn
- ``stderr:MSG``    write MSG to stderr, underscores as spaces
- ``exit:N``        exit at once with status N

The session file is the stub's whole context: ``recall`` and ``count`` answer only
from the session the launch resumed, so a reply that needs an earlier turn shows
which native session was continued. A resumed session whose file is gone prints
``session not found`` and exits 3. Only the names of environment variables are
recorded, plus any values of ``OPENAI_API_KEY`` and ``ANTHROPIC_API_KEY``, so a
test can show that neither arrived.

Invoked as ``<name> --catalog`` it lists models instead and takes no prompt. It
appends one line per start to ``$STUB_DIR/catalog-invocations.jsonl`` (the same
environment facts, its PID and process group) and plays
``$STUB_DIR/catalog-<name>.json``:

    {"pages": [[MODEL, ...], ...], "behavior": null, "delay": 0, "stderr": "...", "extra": {...}}

Each request is one stdin line ``{"catalog": CURSOR}``, ``CURSOR`` null for the
first page, logged to ``catalog-requests.jsonl``. The answer is one line
``{"models": PAGE, "next": CURSOR-or-null}`` plus the ``extra`` fields, after
``delay`` seconds; it exits 0 when stdin closes. A ``MODEL`` is in the stub's own
wording, not the server's: ``{"name", "title", "resolves_to", "efforts", "default"}``.
``stderr`` is written at the start. ``behavior`` makes it misbehave:

- ``exit``              exit with ``status`` (default 7) before reading anything
- ``hang``              never answer: start a ``sleep`` child in its own group, write
                        both PIDs to ``catalog-hang-<name>.pids`` and ignore SIGTERM
- ``hang_after_first``  answer the first page, then hang the same way
- ``exit_after_first``  answer the first page, then exit 5
- ``malformed``         answer with a line that is not JSON
- ``wrong_shape``       answer with JSON that holds no model list

With no fixture file it prints ``no catalog fixture`` and exits 4.
"""
import json
import os
import signal
import socket
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

KEY_NAMES = ("OPENAI_API_KEY", "ANTHROPIC_API_KEY")


def emit(**line) -> None:
    print(json.dumps(line), flush=True)


class Sink:
    """The stub as a tool server: the turn's sink, the token line, then events in the fixed format."""

    def __init__(self):
        self.connection = None
        self.sequences: dict[str, int] = {}

    def send(self, step: str) -> None:
        kind, _, call_id = step.partition("@")
        kind, _, words = kind.partition(":")
        if kind == "drop":
            if self.connection:
                self.connection.close()
                self.connection = None
            return
        if self.connection is None:
            host, _, port = os.environ["PA_EVENT_SINK"].rpartition(":")
            self.connection = socket.create_connection((host, int(port)))
            self.write({"sink": 1, "token": os.environ["PA_EVENT_TOKEN"]})
        if kind == "junk":
            self.connection.sendall(b"not an event\n")
            return
        call_id = call_id or "stub-call"
        self.sequences[call_id] = self.sequences.get(call_id, 0) + 1
        fields = {"started": {"kind": "progress", "stage": "started"},
                  "output": {"kind": "progress", "stage": "output", "stream": "stdout"},
                  "stopping": {"kind": "progress", "stage": "stopping", "reason": "cancelled"},
                  "readiness": {"kind": "readiness", "message": words.replace("_", " ")},
                  "result": {"kind": "result", "status": "completed", "exit_code": 0}}[kind]
        self.write({"version": 1, "call_id": call_id, "sequence": self.sequences[call_id],
                    "time": datetime.now(timezone.utc).isoformat(timespec="milliseconds"), **fields})

    def write(self, line: dict) -> None:
        self.connection.sendall((json.dumps(line) + "\n").encode("utf-8"))

    def late(self, step: str, wait: float = 0.3) -> None:
        """Hand the connection to a child that writes ``step`` just after this process has exited."""
        if self.connection is None:
            raise SystemExit("late: needs an earlier event: step, which opens the connection")
        parent = os.getpid()
        sys.stdout.flush()
        if os.fork():
            return  # this process goes on; its own copy of the connection closes when it exits
        null = os.open(os.devnull, os.O_RDWR)
        for descriptor in (0, 1, 2):  # hold none of the runtime's pipes
            os.dup2(null, descriptor)
        while os.getppid() == parent:
            time.sleep(0.01)
        time.sleep(wait)
        try:
            if step:
                self.send(step)
            self.connection.close()
        finally:
            os._exit(0)


def catalog(stub_dir: Path, name: str, args: list[str]) -> int:
    with open(stub_dir / "catalog-invocations.jsonl", "a", encoding="utf-8") as log:
        log.write(json.dumps({"name": name, "argv": args, "pid": os.getpid(), "pgid": os.getpgid(0),
                              "cwd": os.getcwd(), "env_names": sorted(os.environ),
                              "api_key_env": {key: os.environ[key] for key in KEY_NAMES if key in os.environ}}) + "\n")
    fixture_path = stub_dir / f"catalog-{name}.json"
    if not fixture_path.exists():
        print("no catalog fixture", file=sys.stderr)
        return 4
    fixture = json.loads(fixture_path.read_text())
    behavior, pages = fixture.get("behavior"), fixture.get("pages", [])
    if fixture.get("stderr"):
        print(fixture["stderr"], file=sys.stderr, flush=True)
    if behavior == "exit":
        return fixture.get("status", 7)
    for line in sys.stdin:
        cursor = json.loads(line).get("catalog")
        index = 0 if cursor is None else int(str(cursor).rpartition("-")[2])
        with open(stub_dir / "catalog-requests.jsonl", "a", encoding="utf-8") as log:
            log.write(json.dumps({"name": name, "pid": os.getpid(), "cursor": cursor}) + "\n")
        time.sleep(fixture.get("delay", 0))
        if behavior == "hang" or (behavior == "hang_after_first" and index):
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            child = subprocess.Popen(["sleep", "300"])  # stays in this process group
            (stub_dir / f"catalog-hang-{name}.pids").write_text(f"{os.getpid()} {child.pid}")
            while True:
                time.sleep(1)
        if behavior == "exit_after_first" and index:
            return 5
        if behavior == "malformed":
            print('{"models": [not json', flush=True)
        elif behavior == "wrong_shape":
            emit(models="none", next=None)
        else:
            more = f"page-{index + 1}" if index + 1 < len(pages) else None
            emit(models=pages[index] if index < len(pages) else [], next=more, **fixture.get("extra", {}))
    return 0


def main() -> int:
    stub_dir = Path(os.environ["STUB_DIR"])
    name, args = sys.argv[1], sys.argv[2:]
    if args[:1] == ["--catalog"]:
        return catalog(stub_dir, name, args)
    prompt = sys.stdin.read()
    resumed = "--resume" in args
    session = args[args.index("--resume") + 1] if resumed else uuid.uuid4().hex
    with open(stub_dir / "invocations.jsonl", "a", encoding="utf-8") as log:
        log.write(json.dumps({
            "name": name, "argv": args, "prompt": prompt, "session": session, "pid": os.getpid(),
            "cwd": os.getcwd(), "env_names": sorted(os.environ),
            "api_key_env": {key: os.environ[key] for key in KEY_NAMES if key in os.environ},
        }) + "\n")

    sessions = stub_dir / "sessions"
    sessions.mkdir(exist_ok=True)
    saved = sessions / f"{session}.json"
    if resumed:
        if not saved.exists():
            print("session not found", file=sys.stderr)
            return 3
        context = json.loads(saved.read_text())
    else:
        context = {"turns": 0}
        emit(session=session)
    earlier, memory = context["turns"], list(context.get("memory", []))

    def save() -> None:
        saved.write_text(json.dumps({"turns": earlier + 1, "memory": memory}))

    save()
    sink = Sink()
    for step in prompt.split():
        kind, _, value = step.partition(":")
        if kind == "event":
            sink.send(value)
        elif kind == "linger":
            sink.late("", float(value))
        elif kind == "late":
            sink.late(value)
        elif kind == "say":
            emit(text=value)
        elif kind == "text":
            emit(text=value.replace("_", " "))
        elif step == "nl":
            emit(text="\n")
        elif step == "echo":
            emit(text=prompt)
        elif kind == "reply":
            emit(text=(stub_dir / f"reply-{Path(value).name}.txt").read_text(encoding="utf-8"))
        elif kind == "count":
            emit(text=f"turns={earlier}")
        elif kind == "remember":
            memory.append(value)
            save()
        elif step == "recall":
            emit(text=",".join(memory) or "nothing")
        elif kind == "hold":
            (stub_dir / f"hold-{value}.pid").write_text(str(os.getpid()))
            while not (stub_dir / f"release-{value}").exists():
                time.sleep(0.02)
        elif kind == "final":
            emit(final=True)
        elif kind == "fail":
            emit(final=False, error=value)
        elif kind == "stderr":
            print(value.replace("_", " "), file=sys.stderr, flush=True)
        elif kind == "exit":
            return int(value)
    return 0


if __name__ == "__main__":
    sys.exit(main())
