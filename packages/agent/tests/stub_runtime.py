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
- ``event:KIND``    act as a tool server: write one task-tool event of the call ``stub-call`` to the turn's
                    sink. ``KIND`` is ``started``, ``readiness:WORDS`` (underscores as spaces) or ``result``
- ``linger:N``      a tool server that outlives the runtime: a child keeps the sink connection, silent, for N
                    seconds after this process has exited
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
from pathlib import Path

KEY_NAMES = ("OPENAI_API_KEY", "ANTHROPIC_API_KEY")


def emit(**line) -> None:
    print(json.dumps(line), flush=True)


BRIDGE_CONFIG = "PA_STUB_BRIDGE_CONFIG"
RECOVERY_SLEEP = ("/bin/sleep", "300")
FIXTURE_STATE_SIGNATURE = "synthetic-stub-session-v1"


def bridge_json(value) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))


def fixture_state_block(session: str, state: dict) -> dict:
    return {"type": "thinking", "signature": FIXTURE_STATE_SIGNATURE,
            "thinking": bridge_json({"session": session, "state": state})}


def write_bridge_json(path: Path, value) -> None:
    pending = path.with_name(path.name + ".new")
    fd = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as stream:
        stream.write(bridge_json(value))
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(pending, path)


def bridge_message(entry: dict) -> dict:
    kind = entry["type"]
    if kind in ("user", "assistant"):
        return {"role": kind, "content": entry["text"]}
    if kind == "tool_call":
        return {"role": "assistant", "content": [{"type": "tool_use", "id": entry["call_id"],
                "name": entry["name"], "input": entry["arguments"]}]}
    if kind == "tool_result":
        outcome = entry["outcome"]
        value = entry["result"] if outcome == "completed" else {"result": entry["result"], "outcome": outcome}
        return {"role": "user", "content": [{"type": "tool_result", "tool_use_id": entry["call_id"],
                "content": value if isinstance(value, str) else bridge_json(value),
                "is_error": outcome != "completed"}]}
    if kind == "turn_end":
        return {"role": "user", "content": [{"type": "text", "text": bridge_json({"fixture_turn_end": entry})}]}
    raise ValueError("unknown fixture history entry")


def bridge_request(history: list[dict], prompt: str, tools: list[dict]) -> dict:
    # Consume the entries as history. Only the separate current prompt runs the fixture script.
    messages, turn, ended, pending = [], 0, True, set()
    for entry in history:
        kind = entry["type"]
        if kind == "user":
            if not ended or entry["turn"] != turn + 1:
                raise ValueError("misordered fixture user input")
            turn, ended = entry["turn"], False
        elif ended or entry["turn"] != turn:
            raise ValueError("entry outside its fixture turn")
        elif kind == "tool_call":
            if entry["call_id"] in pending:
                raise ValueError("duplicate fixture call")
            pending.add(entry["call_id"])
        elif kind == "tool_result":
            pending.remove(entry["call_id"])
        elif kind == "turn_end":
            if pending:
                raise ValueError("fixture turn has unsettled calls")
            ended = True
        messages.append(bridge_message(entry))
    if not ended:
        raise ValueError("fixture history is not finalized")
    messages.append({"role": "user", "content": prompt})
    return {"system": "Deterministic history fixture.", "tools": tools, "messages": messages}


class BridgeChild:
    """The child consumes the request and reports its actual response frames."""

    def __init__(self, config: dict, prompt: str, session: str, resumed: bool, state: dict):
        expected_session = config["session"] if resumed else None
        if (config["user"] != prompt or config["session"] != expected_session
                or resumed and session != expected_session or bridge_json(state) != bridge_json(config["state"])):
            raise ValueError("fixture current input or saved state mismatch")
        self.config, self.session, self.index = config, session, 0
        self.prefix = bridge_request(config["history"], prompt, config["tools"])
        self.frame("accepted", [], accepted_state=state, wait=True)

    def frame(self, kind: str, output: list[dict], *, wait=False, **facts) -> None:
        self.index += 1
        emit(bridge={"nonce": self.config["nonce"], "index": self.index, "session": self.session,
                     "kind": kind, "prefix": self.prefix, "output": output, **facts})
        if wait:
            deadline = time.monotonic() + 5
            ack = Path(self.config["ack"])
            while time.monotonic() < deadline:
                if ack.exists() and json.loads(ack.read_text()) == [self.config["nonce"], self.index]:
                    return
                time.sleep(0.01)
            raise ValueError("fixture frame was not durably acknowledged")

    def checkpoint(self, saved: Path, state: dict) -> None:
        write_bridge_json(saved, state)
        persisted = json.loads(saved.read_text())
        self.frame("state", [fixture_state_block(self.session, persisted)])

    def text(self, text: str) -> None:
        self.frame("text", [{"type": "text", "text": text}])
        self.prefix["messages"].append(bridge_message({"type": "assistant", "text": text}))

    def final(self, ok: bool, error: str | None = None) -> None:
        self.frame("final", [], final=ok, error=error)

    def load_weather(self) -> None:
        sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
        from packages.domain_api.invocation_channel import Client, binding_for

        call = {"type": "tool_call", "call_id": f"{self.config['nonce']}-{self.index + 1}",
                "name": "expand_skill_details", "arguments": {"name": "weather"}}
        message = bridge_message(call)
        self.frame("call", message["content"], wait=True)
        self.prefix["messages"].append(message)
        client = Client.from_environment()
        if client is None:
            raise ValueError("fixture invocation channel unavailable")
        reply = client.exchange("invoke", binding_for(client.scope, call["call_id"]),
                                name=call["name"], arguments=call["arguments"])
        result = {"type": "tool_result", "call_id": call["call_id"], "result": reply["result"],
                  "outcome": reply["outcome"]}
        self.prefix["messages"].append(bridge_message(result))
        self.frame("result", [], terminal=result)


class Sink:
    """The stub as a tool server: the turn's sink, the token line, then events."""
    connection = None

    def send(self, kind: str) -> None:
        if self.connection is None:
            host, _, port = os.environ["PA_EVENT_SINK"].rpartition(":")
            self.connection = socket.create_connection((host, int(port)))
            self.write({"sink": 1, "token": os.environ["PA_EVENT_TOKEN"]})
        kind, _, words = kind.partition(":")
        fields = {"started": {"kind": "progress", "stage": "started"}, "result": {"kind": "result", "status": "completed"},
                  "readiness": {"kind": "readiness", "message": words.replace("_", " ")}}[kind]
        self.write({"version": 1, "call_id": "stub-call", **fields})

    def write(self, line: dict) -> None:
        self.connection.sendall((json.dumps(line) + "\n").encode("utf-8"))

    def linger(self, seconds: float) -> None:
        parent = os.getpid()
        if os.fork():
            return
        for descriptor in (0, 1, 2):  # hold none of the runtime's pipes
            os.dup2(os.open(os.devnull, os.O_RDWR), descriptor)
        while os.getppid() == parent:
            time.sleep(0.01)
        time.sleep(seconds)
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


def managed_receipt(name: str) -> int:
    request = json.load(sys.stdin)
    history = request["history"]
    prior, active = history[:-1], history[-1]
    if (name != request["runtime"] or active["type"] != "user" or active["turn"] != request["turn"]
            or active["text"].startswith("hold:") or request["turn"] != (prior[-1]["turn"] + 1 if prior else 1)):
        return 3
    prefix = bridge_request(prior, active["text"], [])
    emit(request=request, projected_prefix=prefix, response={
        "content": [{"type": "text", "text": "managed reply"}], "stop_reason": "end_turn"})
    return 0


def recovery_sleeper(stub_dir: Path) -> int:
    """Observe the closed pre-input probe between receiving control and execing sleep."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
    from packages.agent import procs

    control = json.load(sys.stdin)
    if uuid.UUID(hex=control["conversation_id"]).hex != control["conversation_id"] or control["turn"] != 1:
        return 3
    child = procs.identity(os.getpid())
    if child is None or child["pid"] != child["pgid"]:
        return 3
    folder = stub_dir / "recovery-source"
    folder.mkdir(exist_ok=True, mode=0o700)
    write_bridge_json(folder / f"{control['conversation_id']}.json",
                      {"control": control, "child": child, "argv": list(RECOVERY_SLEEP), "entered_model": False})
    os.execv(RECOVERY_SLEEP[0], RECOVERY_SLEEP)


def main() -> int:
    name, args = sys.argv[1], sys.argv[2:]
    if args == ["--managed-receipt"]:
        return managed_receipt(name)
    stub_dir = Path(os.environ["STUB_DIR"])
    if args == ["--recovery-sleeper"]:
        return recovery_sleeper(stub_dir)
    if args[:1] == ["--catalog"]:
        return catalog(stub_dir, name, args)
    prompt = sys.stdin.read()
    bridge_path = os.environ.get(BRIDGE_CONFIG)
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
        if not bridge_path:
            emit(session=session)
    earlier, memory = context["turns"], list(context.get("memory", []))
    bridge = (BridgeChild(json.loads(Path(bridge_path).read_text()), prompt, session, resumed,
                          {"turns": earlier, "memory": memory}) if bridge_path else None)

    def save() -> None:
        state = {"turns": earlier + 1, "memory": memory}
        if bridge is None:
            saved.write_text(json.dumps(state))
        else:
            bridge.checkpoint(saved, state)

    def output(text: str) -> None:
        if bridge is None:
            emit(text=text)
        else:
            bridge.text(text)

    def finish(ok: bool, error: str | None = None) -> None:
        if bridge is not None:
            bridge.final(ok, error)
        elif error is None:
            emit(final=ok)
        else:
            emit(final=ok, error=error)

    save()
    sink = Sink()
    for step in prompt.split():
        kind, _, value = step.partition(":")
        if kind == "event":
            sink.send(value)
        elif kind == "linger":
            sink.linger(float(value))
        elif bridge is not None and step == "registry:weather":
            bridge.load_weather()
        elif kind == "say":
            output(value)
        elif kind == "text":
            output(value.replace("_", " "))
        elif step == "nl":
            output("\n")
        elif step == "echo":
            output(prompt)
        elif kind == "reply":
            output((stub_dir / f"reply-{Path(value).name}.txt").read_text(encoding="utf-8"))
        elif kind == "count":
            output(f"turns={earlier}")
        elif kind == "remember":
            memory.append(value)
            save()
        elif step == "recall":
            output(",".join(memory) or "nothing")
        elif kind == "hold":
            (stub_dir / f"hold-{value}.pid").write_text(str(os.getpid()))
            while not (stub_dir / f"release-{value}").exists():
                time.sleep(0.02)
        elif kind == "final":
            finish(True)
        elif kind == "fail":
            finish(False, value)
        elif kind == "stderr":
            print(value.replace("_", " "), file=sys.stderr, flush=True)
        elif kind == "exit":
            return int(value)
    return 0


if __name__ == "__main__":
    sys.exit(main())
