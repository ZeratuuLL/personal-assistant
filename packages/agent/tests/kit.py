"""Shared test kit: a real server subprocess driven only over HTTP.

Each ``Workspace`` is an ordinary folder under the repository's ignored
``.dev/agent-tests/`` holding the storage root (``PA_AGENT_HOME``), the stub's
record folder (``STUB_DIR``), a ``bin`` folder placed first on ``PATH`` and the
server log. ``install_stub`` puts ``stub_runtime.py`` on that ``PATH`` under any
executable name.

Run as a script, this module serves the neutral ``StubRuntime`` descriptions
instead of the real ones: ``python kit.py serve --port P``. ``Server(neutral=False)``
starts the ordinary command, for suites that test a real description against a
stub executable. ``Server(wide=True)`` serves ``WIDE`` instead, the same three
names with a longer effort list for ``stub-two``, so a check can tell one
runtime's efforts from another's. ``Server(args=[...])`` adds ``serve`` options
and ``Server(port=P)`` keeps one port across restarts.

``legacy_conversation`` writes a conversation exactly as the server saved it
before the web interface existed, with the stub session it resumes, and
``terminal_chat`` runs the terminal client with typed lines on its input.

``asked``, ``replied`` and ``saved_turn`` spell out what a read and a turn log must
hold for a turn's outcome, with the approved reasons written out in ``REASONS``
rather than taken from the server.
"""
import http.client
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import unittest
import uuid
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

import httpx

REPO = Path(__file__).resolve().parents[3]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from packages.agent.runtimes.base import CatalogModel, Final, Native, Text  # noqa: E402

WORK_ROOT = REPO / ".dev" / "agent-tests"
STUB_SCRIPT = Path(__file__).with_name("stub_runtime.py")
WAIT_SECONDS = 15.0

# The approved reason for a failed turn, by error code, and for a turn a stopped server left open.
REASONS = {"runtime_not_installed": "runtime not installed", "runtime_not_logged_in": "login required",
           "model_or_effort_rejected": "model or effort rejected", "effort_unsupported": "model or effort rejected",
           "runtime_failed": "runtime failed", "session_unavailable": "runtime session unavailable"}
INTERRUPTED = "turn interrupted"


def _outcome(status: str, error_code: str | None) -> dict:
    outcome = {"status": status}
    if error_code:
        outcome.update(error_code=error_code, reason=REASONS[error_code])
    elif status == "interrupted":
        outcome["reason"] = INTERRUPTED
    return outcome


def asked(turn: int, text: str, status: str = "completed", error_code: str | None = None) -> dict:
    """The user message a read holds for a turn with this outcome."""
    return {"turn": turn, "role": "user", "text": text, **_outcome(status, error_code)}


def replied(turn: int, text: str) -> dict:
    """The assistant message a read holds for a completed turn, and for no other."""
    return {"turn": turn, "role": "assistant", "text": text}


def saved_turn(text: str, status: str = "completed", error_code: str | None = None, reply: str | None = None,
               launched: bool = True) -> list[dict]:
    """The records one turn leaves, as ``Workspace.turn_log`` gives them; ``reply`` only for a completed turn."""
    end = {"type": "end", **_outcome(status, error_code), "next_actor": "user" if status == "completed" else "agent"}
    if status == "completed":
        end["reply"] = reply
    return [{"type": "user", "text": text, "next_actor": "agent"}, *([{"type": "launch"}] if launched else []), end]


class StubRuntime:
    """Neutral description for ``stub_runtime.py``; it mimics no vendor format."""
    efforts = ("low", "high")

    def __init__(self, name: str, executable: str):
        self.name, self.executable = name, executable

    def argv(self, model, effort, native):
        resume = ["--resume", native["session"]] if native else []
        return ["--model", model, "--effort", effort, *resume]

    def parse(self, line):
        data = json.loads(line)
        if "session" in data:
            return [Native({"session": data["session"]})]
        if "text" in data:
            return [Text(data["text"])]
        return [Final(data["final"], data.get("error"))]

    def exit_error(self, exit_code, stderr):
        if "session not found" in stderr:
            return "session_unavailable"
        if "not logged in" in stderr:
            return "runtime_not_logged_in"
        return "runtime_failed"


def model(id_: str, label: str | None = None, resolved_id: str | None = None, efforts=("low", "high"),
          default_effort: str | None = "low") -> dict:
    """One catalog entry in the server's wording; ``efforts=None`` is a model whose efforts are unknown."""
    return {"id": id_, "label": label or id_, "resolved_id": resolved_id or id_,
            "efforts": None if efforts is None else list(efforts), "default_effort": default_effort}


# Every model name the suites written before catalogs create a conversation with. The neutral stand-ins
# declare exactly these, each with the runtime's own efforts, so those suites still choose a listed model.
KIT_MODEL_IDS = ("model-x", "model-y", "model-z", "m", "m2", "model-new", "model-old", "model-a", "model-a2",
                 "model-b", "model-b2", "model-c", "model-d", "model-m", "model-n", "model-o", "model-w",
                 "old-model", "new-model", "legacy-model", "upgraded-model", "term-model", "web-model",
                 *(f"model-{runtime}-{effort}" for runtime in ("stub-one", "stub-two") for effort in ("low", "high")))

# A small catalog with a different effort list per model, a label, an ID and a resolved ID that share
# no words, and one model whose efforts the runtime does not tell.
SYNTHETIC = tuple(dict(entry, family="fixture") for entry in (
    model("nova-large", "Nova Large", "nvl-20260115", ("low", "medium", "high", "max"), "medium"),
    model("nova-small", "Nova Small", "nvs-20260115", ("low", "high"), "low"),
    model("quill", "Quill Fast", "qf-3-turbo", ("high",), "high"),
    model("ember", "Ember Preview", "ember-0", None, None),
))
FIXTURE_FAMILIES = dict.fromkeys((*KIT_MODEL_IDS, *(entry["resolved_id"] for entry in SYNTHETIC), "nvb-1"), "fixture")
FIXTURE_FAMILIES["other-family-model"] = "other"


class FixedStubRuntime(StubRuntime):
    """A stand-in that declares its catalog outright: nothing is probed, installed or not."""

    def __init__(self, name: str, executable: str, models=None, efforts=None):
        super().__init__(name, executable)
        if efforts:
            self.efforts = tuple(efforts)
        self.models = [dict(entry) for entry in models] if models is not None else [
            model(id_, efforts=self.efforts, default_effort=self.efforts[0])
            for id_ in (*KIT_MODEL_IDS, "other-family-model", "unknown-family-model")]
        self.catalog = _declared(self.models)  # the name the server's catalog driver looks for


def _declared(entries) -> tuple[CatalogModel, ...]:
    """Server-worded entries as the runtime protocol's catalog models."""
    return tuple(CatalogModel(entry["id"], entry["label"], entry["resolved_id"],
                              None if entry["efforts"] is None else tuple(entry["efforts"]), entry["default_effort"],
                              family=entry.get("family", FIXTURE_FAMILIES.get(entry["resolved_id"])))
                 for entry in entries)


class _StubProbe:
    """One exchange with ``stub_runtime.py --catalog`` for the server's catalog driver (``CatalogProbe``)."""

    def __init__(self):
        self.found, self.complete = [], False

    def argv(self) -> list[str]:
        return ProbedStubRuntime.catalog_argv()

    def open(self) -> list[str]:
        return [ProbedStubRuntime.catalog_request(None)]

    def read(self, line: str) -> list[str]:
        page, more = ProbedStubRuntime.catalog_page(line)  # a line that is no page raises: the catalog failed
        self.found += page
        self.complete = more is None
        return [] if self.complete else [ProbedStubRuntime.catalog_request(more)]

    def result(self):
        return _declared(self.found) if self.complete else None  # never a catalog missing its later pages

    def failure(self, exit_code, stderr: str) -> str:
        return "runtime_not_logged_in" if "not logged in" in stderr else "catalog_failed"


class ProbedStubRuntime(StubRuntime):
    """A stand-in whose catalog the server's own catalog driver reads from ``stub_runtime.py --catalog``.

    The stub's wire format is spelled out here once (``catalog_argv``, ``catalog_request``,
    ``catalog_page``); ``catalog_probe`` hands the driver a probe built on these three.
    """
    efforts = ("low", "medium", "high", "max")

    def catalog_probe(self) -> _StubProbe:
        return _StubProbe()

    @staticmethod
    def catalog_argv() -> list[str]:
        return ["--catalog"]

    @staticmethod
    def catalog_request(cursor: str | None) -> str:
        return json.dumps({"catalog": cursor})

    @staticmethod
    def catalog_page(line: str) -> tuple[list[dict], str | None]:
        """One answer line as ``(entries in the server's wording, next cursor)``; ``ValueError`` when it is not one."""
        data = json.loads(line)
        if not isinstance(data, dict) or not isinstance(data.get("models"), list):
            raise ValueError("not a catalog page")
        return [dict(model(entry["name"], entry.get("title"), entry.get("resolves_to"), entry.get("efforts"),
                           entry.get("default")), family=entry.get("family"))
                for entry in data["models"]], data.get("next")


NEUTRAL = (FixedStubRuntime("stub-one", "stub-one"), FixedStubRuntime("stub-two", "stub-two"),
           FixedStubRuntime("stub-missing", "stub-never-installed"))
# The neutral names again, ``stub-two`` and its models taking efforts that ``stub-one`` does not.
WIDE = (NEUTRAL[0], FixedStubRuntime("stub-two", "stub-two", efforts=("low", "medium", "high", "max")), NEUTRAL[2])
# For catalog checks: a declared catalog with a per-model effort matrix, two runtimes probed through the
# stub executable, one probed runtime that is not installed, and one that offers no catalog at all.
# The seeded app's catalog: SYNTHETIC, then an exact ID ("nova") listed after two IDs it is the start of,
# and ten look-alikes, so a typed query can match more models than a picker shows at once.
SEED_MODELS = (*SYNTHETIC, model("nova", "Nova Base", "nvb-1", ("low", "medium"), "low"),
               *(model(f"atlas-{n}", f"Atlas {n}", f"at-{n}00", ("low", "high"), "low") for n in range(1, 11)))
# ``stub-one`` declares it; ``stub-two`` is read from the stub by the server's catalog driver, so its
# fixture can be changed under a running page; ``stub-missing`` is probed and not installed.
SEED = (FixedStubRuntime("stub-one", "stub-one", SEED_MODELS, ("low", "medium", "high", "max")),
        ProbedStubRuntime("stub-two", "stub-two"), ProbedStubRuntime("stub-missing", "stub-never-installed"))
CATALOG = (FixedStubRuntime("stub-one", "stub-one", SYNTHETIC, ("low", "medium", "high", "max")),
           ProbedStubRuntime("stub-probe", "stub-probe"), ProbedStubRuntime("stub-probe-two", "stub-probe-two"),
           ProbedStubRuntime("stub-missing", "stub-never-installed"), StubRuntime("stub-bare", "stub-bare"))
class ManagedStubRuntime:
    """Synthetic managed driver for HTTP cancellation and crash recovery checks."""
    name, provider = "stub-managed", "fixture"
    efforts = ("low", "high")
    catalog = tuple(CatalogModel(name, efforts=("low", "high")) for name in KIT_MODEL_IDS)

    def run(self, request, callbacks, cancel):
        from packages.agent.runtimes.base import AssistantMessage, ToolCall, ToolResult
        from packages.domain_api import execute
        text = request.history[-1]["text"]
        if text.startswith("hold:"):
            marker = text.removeprefix("hold:")
            callbacks.event(ToolCall("owned", "fixture_task", {"marker": marker}))
            operation = execute.start(["bin/managed-task"], {"marker": marker}, callbacks.tool_event,
                                      root=Path(os.environ["STUB_DIR"]).parent, call_id="owned",
                                      effect="write", on_child=callbacks.on_child,
                                      terminate_after=0.1, kill_after=0.2)
            unregister = cancel.register(operation.cancel)
            try:
                result = operation.wait()
            finally:
                unregister()
            callbacks.event(ToolResult("owned", None, "uncertain" if cancel.cancelled else "completed"))
        if not cancel.cancelled:
            callbacks.event(Text("managed reply"))
            callbacks.event(AssistantMessage("managed reply"))
        return Final(True)


SETS = {"neutral": NEUTRAL, "wide": WIDE, "catalog": CATALOG, "seed": SEED, "managed": (*NEUTRAL, ManagedStubRuntime())}
SET_SETTING = "PA_AGENT_KIT_SET"
# JSON object of attributes to set on the server's catalog module before it serves, such as a shorter deadline.
CATALOG_TUNING_SETTING = "PA_AGENT_KIT_CATALOG_TUNING"


def stub_model(entry: dict) -> dict:
    """A catalog entry in ``stub_runtime.py``'s own wording, for a fixture page."""
    return {"name": entry["id"], "title": entry["label"], "resolves_to": entry["resolved_id"],
            "efforts": entry["efforts"], "default": entry["default_effort"],
            "family": entry.get("family", FIXTURE_FAMILIES.get(entry["resolved_id"]))}


def wait_until(predicate, what: str, timeout: float = WAIT_SECONDS):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.02)
    raise AssertionError(f"timed out waiting for {what}")


def pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Workspace:
    def __init__(self, root: Path | None = None):
        self.root = Path(root) if root else WORK_ROOT / uuid.uuid4().hex
        self.home, self.stub_dir, self.bin = self.root / "home", self.root / "stub", self.root / "bin"
        for folder in (self.stub_dir, self.bin):
            folder.mkdir(parents=True)
        self.log = self.root / "server.log"

    def install_stub(self, name: str, *, script: Path = STUB_SCRIPT, argument: str | None = None) -> Path:
        path = self.bin / name
        path.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}" "{argument or name}" "$@"\n')
        path.chmod(0o755)
        return path

    def invocations(self) -> list[dict]:
        path = self.stub_dir / "invocations.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def records(self, conversation_id: str) -> list[dict]:
        path = self.home / "conversations" / conversation_id / "turns.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()]

    def meta(self, conversation_id: str) -> dict:
        return json.loads((self.home / "conversations" / conversation_id / "meta.json").read_text())

    def saved(self, conversation_id: str) -> tuple[bytes, bytes]:
        """The exact bytes of a conversation's two files: metadata, then turn log."""
        folder = self.home / "conversations" / conversation_id
        return (folder / "meta.json").read_bytes(), (folder / "turns.jsonl").read_bytes()

    def session(self, native_session: str) -> dict:
        """The stub's own context for one of its sessions."""
        return json.loads((self.stub_dir / "sessions" / f"{native_session}.json").read_text())

    def turn_log(self, conversation_id: str, number: int) -> list[dict]:
        """One turn's saved records in order, without ``seq`` and ``turn``; a launch only as its type."""
        return [{"type": "launch"} if record["type"] == "launch" else
                {key: value for key, value in record.items() if key not in ("seq", "turn", "runtime", "model", "effort", "handoff", "imported")}
                for record in self.records(conversation_id)
                if record["turn"] == number and record["type"] not in ("stop", "assistant_fragment")]

    def catalog(self, name: str, *pages, **options) -> None:
        """Set what ``<name> --catalog`` answers from now on: pages of server-worded entries, plus stub options."""
        fixture = {"pages": [[stub_model(entry) for entry in page] for page in pages], **options}
        (self.stub_dir / f"catalog-{name}.json").write_text(json.dumps(fixture))

    def _lines(self, file: str, name: str) -> list[dict]:
        path = self.stub_dir / file
        lines = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
        return [line for line in lines if line["name"] == name]

    def catalog_starts(self, name: str) -> list[dict]:
        """One record per time the stub was started to list models for ``name``."""
        return self._lines("catalog-invocations.jsonl", name)

    def catalog_requests(self, name: str) -> list[dict]:
        return self._lines("catalog-requests.jsonl", name)

    def hang_pids(self, name: str) -> list[int]:
        """The hung catalog stub and its child, once it hangs."""
        path = self.stub_dir / f"catalog-hang-{name}.pids"
        return [int(pid) for pid in wait_until(lambda: path.exists() and path.read_text(), f"{name} to hang").split()]

    def hold_pid(self, name: str) -> int:
        path = self.stub_dir / f"hold-{name}.pid"
        return int(wait_until(lambda: path.exists() and path.read_text(), f"stub hold {name}"))

    def release(self, name: str) -> None:
        (self.stub_dir / f"release-{name}").touch()

    def remove(self) -> None:
        shutil.rmtree(self.root, ignore_errors=True)


class Server:
    def __init__(self, workspace: Workspace, neutral: bool = True, env: dict | None = None,
                 home: Path | None = None, args: list[str] | None = None, wide: bool = False,
                 port: int | None = None, runtimes: str | None = None, tuning: dict | None = None):
        self.workspace, self.neutral, self.extra_env = workspace, neutral, dict(env or {})
        self.extra_env[SET_SETTING] = runtimes or ("wide" if wide else "neutral")
        if tuning:
            self.extra_env[CATALOG_TUNING_SETTING] = json.dumps(tuning)
        self.home = home or workspace.home
        self.args = list(args or [])
        self.fixed_port = port
        self.proc = None
        self.port = None
        self.client = httpx.Client(trust_env=False, timeout=WAIT_SECONDS)

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def launch(self) -> subprocess.Popen:
        """Start the server process without waiting for it to listen."""
        self.port = self.fixed_port or free_port()
        env = {**os.environ, **self.extra_env, "PA_AGENT_HOME": str(self.home),
               "STUB_DIR": str(self.workspace.stub_dir),
               "PATH": f"{self.workspace.bin}{os.pathsep}{os.environ['PATH']}"}
        entry = [str(Path(__file__).resolve())] if self.neutral else ["-m", "packages.agent.cli"]
        with open(self.workspace.log, "ab") as log:
            self.proc = subprocess.Popen([sys.executable, *entry, "serve", "--port", str(self.port), *self.args],
                                         cwd=REPO, env=env, stdout=log, stderr=log)
        return self.proc

    def start(self) -> "Server":
        self.launch()

        def listening():
            if self.proc.poll() is not None:
                raise AssertionError(f"server exited early:\n{self.workspace.log.read_text()}")
            try:
                return self.client.get(self.url + "/v1/runtimes").status_code == 200
            except httpx.TransportError:
                return False
        wait_until(listening, "the server to listen")
        return self

    def stop(self) -> None:
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            self.proc.wait(timeout=WAIT_SECONDS)

    def kill(self) -> None:
        self.proc.send_signal(signal.SIGKILL)
        self.proc.wait(timeout=WAIT_SECONDS)

    def get(self, path: str) -> httpx.Response:
        return self.client.get(self.url + path)

    def post(self, path: str, body=None, **kwargs) -> httpx.Response:
        return self.client.post(self.url + path, json={} if body is None else body, **kwargs)

    def raw(self, method: str, target: str, headers: dict | None = None, body: bytes | None = None,
            host: str | None = None) -> "RawResponse":
        """One request sent as written: ``target`` is not normalised and ``host`` is the Host header."""
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=WAIT_SECONDS)
        try:
            connection.putrequest(method, target, skip_host=True, skip_accept_encoding=True)
            connection.putheader("Host", f"127.0.0.1:{self.port}" if host is None else host)
            for name, value in (headers or {}).items():
                connection.putheader(name, value)
            if body is not None:
                connection.putheader("Content-Length", str(len(body)))
            connection.endheaders(body)
            response = connection.getresponse()
            return RawResponse(response.status, {name.lower(): value for name, value in response.getheaders()},
                               response.read())
        finally:
            connection.close()

    def settings(self, conversation_id: str, model: str, effort: str, **extra) -> httpx.Response:
        return self.post(f"/v1/conversations/{conversation_id}/settings",
                         {"model": model, "effort": effort, **extra})

    def models(self, runtime: str, refresh: bool = False, timeout: float = 4 * WAIT_SECONDS) -> httpx.Response:
        """A runtime's model catalog as served; ``refresh`` asks the server to read it again."""
        path = f"{self.url}/v1/runtimes/{runtime}/models"
        return self.client.post(path + "/refresh", json={}, timeout=timeout) if refresh else \
            self.client.get(path, timeout=timeout)

    def dismiss(self, conversation_id: str, turn: int) -> httpx.Response:
        return self.post(f"/v1/conversations/{conversation_id}/dismiss", {"turn": turn})

    def listed(self) -> list[dict]:
        response = self.get("/v1/conversations")
        assert response.status_code == 200, response.text
        return response.json()["conversations"]

    def create(self, runtime: str = "stub-one", model: str = "model-x", effort: str = "low") -> str:
        response = self.post("/v1/conversations", {"runtime": runtime, "model": model, "effort": effort})
        assert response.status_code == 201, response.text
        return response.json()["id"]

    def read(self, conversation_id: str) -> dict:
        response = self.get(f"/v1/conversations/{conversation_id}")
        assert response.status_code == 200, response.text
        return response.json()

    def stream(self, conversation_id: str, text: str) -> "Stream":
        stream = Stream(self.url, conversation_id, text)
        stream.start()
        return stream

    def turn(self, conversation_id: str, text: str) -> "Stream":
        """Send a turn and wait for its stream to end."""
        return self.stream(conversation_id, text).finish()


class AgentCase(unittest.TestCase):
    """Workspace and server ownership shared by agent integration fixtures."""

    stubs = ("stub-one", "stub-two")
    held_pid_files = ("hold-*.pid",)
    server_options = {}

    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.addCleanup(self.end_held_stubs)
        for name in self.stubs:
            self.ws.install_stub(name)

    def end_held_stubs(self):
        for pattern in self.held_pid_files:
            for marker in self.ws.stub_dir.glob(pattern):
                for pid in marker.read_text().split():
                    try:
                        os.kill(int(pid), signal.SIGKILL)
                    except ProcessLookupError:
                        pass

    def serve(self, **options) -> Server:
        server = Server(self.ws, **{**self.server_options, **options}).start()
        self.addCleanup(server.stop)
        return server

    def launches(self, conversation_id):
        return [record for record in self.ws.records(conversation_id) if record["type"] == "launch"]

    def state(self, server: Server, *conversations) -> tuple:
        """Saved bytes, launches and the list must survive a refused request unchanged."""
        return [self.ws.saved(c) for c in conversations], len(self.ws.invocations()), server.listed()

    @contextmanager
    def unchanged(self, server: Server, *conversations):
        before = self.state(server, *conversations)
        yield
        self.assertEqual(self.state(server, *conversations), before)

    def assert_refused(self, response, status: int, code: str):
        self.assertEqual((response.status_code, response.json()["error"]["code"]), (status, code), response.text)


def native_mode_text() -> str:
    """Independent policy oracle: authored text and skill declarations, never runtime formatting."""
    from packages.domain_api import generate
    return ((REPO / "packages/agent/assistant-mode.md").read_text(encoding="utf-8").rstrip("\n")
            + "\n\n## Skills\n\nUse `expand_skill_details` with a canonical `name` below to read its full instructions.\n\n"
            + "\n".join(f"- `{entry['id']}`: {entry['description']}" for entry in generate.skills_document()["skills"]) + "\n")


def native_print(event: dict, **values: str) -> None:
    line = json.dumps(event, separators=(",", ":"), ensure_ascii=False)
    for name, value in values.items():
        line = line.replace(f"<{name}>", value)
    sys.stdout.buffer.write(line.encode("utf-8") + b"\n")
    sys.stdout.buffer.flush()


def native_replay(run: dict, stderr: str = "", **values: str) -> int:
    text = run.get("stderr", stderr)
    for name, value in values.items():
        text = text.replace(f"<{name}>", value)
    sys.stderr.write(text)
    sys.stderr.flush()
    for event in run["stdout"]:
        native_print(event, **values)
    return run["exit"]


def said(*messages: str) -> str:
    """Expected native reply text, ending each whole message with a paragraph break."""
    return "".join(message + "\n\n" for message in messages)


class NativeCase(AgentCase):
    stubs = ()
    server_options = {"neutral": False}

    def setUp(self):
        # Only fixture wrappers and system utilities may be launched.
        self.enterContext(patch.dict(os.environ, PATH="/usr/bin:/bin"))
        super().setUp()

    def native(self, conversation) -> dict:
        return self.ws.meta(conversation)["native"]

    def sessions(self) -> list[str]:
        return sorted(path.stem for path in (self.ws.stub_dir / "sessions").glob("*.json"))

    def _recorded(self, name: str) -> list[dict]:
        path = self.ws.stub_dir / name
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def catalog_starts(self) -> list[dict]:
        """One record per catalog probe, excluding user turns."""
        return self._recorded("catalog-starts.jsonl")

    def catalog_messages(self) -> list[dict]:
        return self._recorded("catalog-messages.jsonl")

    def check_lost_session(self, runtime, executable, session_key, assert_resume):
        server = self.serve()
        conversation = server.create(runtime, "model-x", "high")
        server.turn(conversation, "say:alpha final")
        self.assertEqual(server.turn(conversation, "count say:beta final").text(), said("turns=1", "beta"))
        session = self.native(conversation)[session_key]
        read_before = server.read(conversation)
        self.assertEqual([message["text"] for message in read_before["messages"]],
                         ["say:alpha final", said("alpha"), "count say:beta final", said("turns=1", "beta")])

        server.stop()
        shutil.rmtree(self.ws.stub_dir / "sessions")
        server = self.serve()
        self.assertEqual(server.read(conversation), read_before)
        invocation_count, launch_count = len(self.ws.invocations()), len(self.launches(conversation))
        prompt = "say:fabricated final"
        for offset in (1, 2):  # Each explicit send attempts the same saved session exactly once.
            lost = server.turn(conversation, prompt)
            self.assertEqual(lost.names(), ["turn_started", "turn_failed"])
            failure = lost.events[-1][1]
            self.assertEqual((failure["error_code"], failure["reason"], failure["next_actor"]),
                             ("session_unavailable", "runtime session unavailable", "agent"))
            invocations, launches = self.ws.invocations(), self.launches(conversation)
            self.assertEqual(len(invocations), invocation_count + offset)
            self.assertEqual(len(launches), launch_count + offset)
            self.assertEqual((launches[-1]["turn"], invocations[-1]["prompt"]), (2 + offset, prompt))
            assert_resume(invocations[-1], launches[-1], conversation, 2 + offset, session)
        self.assertEqual(self.sessions(), [])
        self.assertEqual(self.native(conversation), {session_key: session})
        read = server.read(conversation)
        self.assertEqual(read["messages"], [*read_before["messages"],
                                            asked(3, prompt, "failed", "session_unavailable"),
                                            asked(4, prompt, "failed", "session_unavailable")])
        self.assertEqual(read["next_actor"], "agent")

        executable.unlink()
        launched = len(self.ws.invocations())
        gone = server.turn(conversation, prompt)
        self.assertEqual((gone.names(), gone.events[-1][1]["error_code"]),
                         (["turn_started", "turn_failed"], "runtime_not_installed"))
        self.assertEqual(len(self.ws.invocations()), launched)


class RawResponse:
    def __init__(self, status: int, headers: dict, body: bytes):
        self.status, self.headers, self.body = status, headers, body

    def code(self) -> str | None:
        """The error code of a refusal, or None when the body is not one."""
        try:
            return json.loads(self.body)["error"]["code"]
        except (ValueError, KeyError, TypeError):
            return None


class Stream(threading.Thread):
    """One turn request; collects ``(event, data)`` pairs as they arrive."""

    def __init__(self, url: str, conversation_id: str, text: str):
        super().__init__(daemon=True)
        self.request = (f"{url}/v1/conversations/{conversation_id}/turns", {"text": text})
        self.status = None
        self.headers = None
        self.rejection = None
        self.events: list[tuple[str, dict]] = []
        self.broken = None

    def run(self) -> None:
        url, body = self.request
        try:
            with httpx.Client(trust_env=False, timeout=None) as client, \
                    client.stream("POST", url, json=body) as response:
                self.headers = {name.lower(): value for name, value in response.headers.items()}
                self.status = response.status_code
                if self.status != 200:
                    self.rejection = json.loads(response.read())
                    return
                name = None
                for line in response.iter_lines():
                    if line.startswith("event: "):
                        name = line[len("event: "):]
                    elif line.startswith("data: "):
                        self.events.append((name, json.loads(line[len("data: "):])))
        except httpx.TransportError as error:
            self.broken = error

    def names(self) -> list[str]:
        return [name for name, _ in self.events]

    def text(self) -> str:
        return "".join(data["text"] for name, data in self.events if name == "text")

    def wait_for(self, name: str) -> dict:
        return wait_until(lambda: next((data for event, data in self.events if event == name), None),
                          f"stream event {name}")

    def finish(self) -> "Stream":
        self.join(WAIT_SECONDS)
        assert not self.is_alive(), f"turn stream still open; events so far: {self.events}"
        return self


def legacy_conversation(workspace: Workspace, runtime: str, model: str, effort: str, turns: list[dict],
                        created_at: str = "2026-10-05T14:30:07.482913+00:00") -> dict:
    """Write a conversation as the server saved it before the web interface existed; return its metadata.

    Nothing here goes through the server, which must not be running on this storage: the files are the
    pre-upgrade format itself. ``meta.json`` holds ``id``, ``runtime``, ``model``, ``effort``,
    ``created_at`` and ``native`` and nothing else, and every ``launch`` record carries the one model and
    effort the conversation was created with, as each launch did then.

    Each turn is ``{"text", "status"}`` with ``reply`` for a completed turn, ``error_code`` for a failed
    one and ``remember`` for words the stub session keeps. Unless ``launched`` is false, a turn started
    the stub, so the matching session file under the stub folder counts it: a later ``recall`` or
    ``count`` in this conversation answers from that pre-upgrade context.
    """
    conversation_id, session = uuid.uuid4().hex, uuid.uuid4().hex
    executable = str(workspace.bin / runtime)
    records, memory, launches = [], [], 0

    def add(turn: int, type_: str, **fields) -> None:
        records.append({"seq": len(records) + 1, "turn": turn, "type": type_, **fields})

    for number, turn in enumerate(turns, 1):
        add(number, "user", text=turn["text"], next_actor="agent")
        if turn.get("launched", True):
            resume = ["--resume", session] if launches else []
            add(number, "launch", argv=[executable, "--model", model, "--effort", effort, *resume],
                model=model, effort=effort,
                child={"pid": 40000 + number, "pgid": 40000 + number, "start_sec": 1759674607 + 60 * number,
                       "start_usec": 250000 + number})
            launches += 1
            memory.extend(turn.get("remember", []))
        end = _outcome(turn["status"], turn.get("error_code"))
        if turn["status"] == "completed":
            end["reply"] = turn["reply"]
        add(number, "end", **end, next_actor="user" if turn["status"] == "completed" else "agent")

    meta = {"id": conversation_id, "runtime": runtime, "model": model, "effort": effort,
            "created_at": created_at, "native": {"session": session} if launches else {}}
    folder = workspace.home / "conversations" / conversation_id
    folder.mkdir(parents=True, mode=0o700)
    for path in (workspace.home, folder.parent, folder):
        path.chmod(0o700)
    log = "".join(json.dumps(record, ensure_ascii=False) + "\n" for record in records)
    for name, text in (("meta.json", json.dumps(meta)), ("turns.jsonl", log)):
        (folder / name).write_text(text, encoding="utf-8")
        (folder / name).chmod(0o600)
    if launches:
        sessions = workspace.stub_dir / "sessions"
        sessions.mkdir(exist_ok=True)
        (sessions / f"{session}.json").write_text(json.dumps({"turns": launches, "memory": memory}))
    return meta


def terminal_chat(server: Server, *args: str, lines: tuple[str, ...] = ()) -> subprocess.CompletedProcess:
    """Run the terminal client against ``server`` with ``lines`` typed, then end of input."""
    home = server.workspace.root / "chat-home"
    home.mkdir(exist_ok=True)
    return subprocess.run([sys.executable, "-m", "packages.agent.cli", "chat", "--port", str(server.port), *args],
                          cwd=REPO, env={**os.environ, "HOME": str(home)},
                          input="".join(f"{line}\n" for line in lines),
                          capture_output=True, text=True, timeout=4 * WAIT_SECONDS)


if __name__ == "__main__":
    from packages.agent import cli, runtimes
    runtimes.use(*SETS[os.environ.get(SET_SETTING, "neutral")])
    tuning = json.loads(os.environ.get(CATALOG_TUNING_SETTING, "{}"))
    if tuning:  # only a test shortens the catalog driver's deadline or cache times, and only by name
        from packages.agent import model_catalog
        for attribute, value in tuning.items():
            if not hasattr(model_catalog, attribute):
                raise SystemExit(f"model_catalog has no setting named {attribute}")
            setattr(model_catalog, attribute, value)
    sys.exit(cli.main(sys.argv[1:]))
