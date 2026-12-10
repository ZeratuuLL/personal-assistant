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
import uuid
from pathlib import Path

import httpx

REPO = Path(__file__).resolve().parents[3]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from packages.agent import procs  # noqa: E402
from packages.agent.context import NativeHistoryUnavailable, history_digest, private_segment  # noqa: E402
from packages.agent.runtimes.base import CatalogModel, Final, Launch, Native, NativeCapture, Text  # noqa: E402
from packages.domain_api.invoke import loader_definition  # noqa: E402
from stub_runtime import (BRIDGE_CONFIG, FIXTURE_STATE_SIGNATURE, RECOVERY_SLEEP, bridge_json,  # noqa: E402
                          bridge_message, bridge_request, fixture_state_block, write_bridge_json)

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
SYNTHETIC = (
    model("nova-large", "Nova Large", "nvl-20260115", ("low", "medium", "high", "max"), "medium"),
    model("nova-small", "Nova Small", "nvs-20260115", ("low", "high"), "low"),
    model("quill", "Quill Fast", "qf-3-turbo", ("high",), "high"),
    model("ember", "Ember Preview", "ember-0", None, None),
)


class FixedStubRuntime(StubRuntime):
    """A stand-in that declares its catalog outright: nothing is probed, installed or not."""

    def __init__(self, name: str, executable: str, models=None, efforts=None):
        super().__init__(name, executable)
        if efforts:
            self.efforts = tuple(efforts)
        self.models = [dict(entry) for entry in models] if models is not None else [
            model(id_, efforts=self.efforts, default_effort=self.efforts[0]) for id_ in KIT_MODEL_IDS]
        self.catalog = _declared(self.models)  # the name the server's catalog driver looks for


STUB_BRIDGE_PAIR = {"provider": "anthropic", "wire_format": "anthropic-native-v1"}
STUB_BRIDGE_SOURCE = "stub-fixture:"


class _BridgeLaunch:
    """Verify child frames against this launch before recording evidence or acknowledging a call."""

    def __init__(self, runtime, model, services, snapshot, config):
        self.runtime, self.model, self.services, self.snapshot = runtime, model, services, snapshot
        self.config = config
        self.prefix = bridge_request(config["history"], config["user"], config["tools"])
        self.session = self.state = self.pending = None
        self.sequences, self.index, self.finals = [], 0, 0
        self.valid = True

    def inspect(self):
        return self.services.inspect_snapshot(**STUB_BRIDGE_PAIR)

    def capture(self, frame, current, public, *, keep_state=False):
        response = {"content": frame["output"]}
        if frame["kind"] == "final":
            response.update(fixture_final=frame["final"], fixture_error=frame["error"])
        anchor = sum(entry["type"] != "assistant" for entry in self.config["history"] + current.current_exchange)
        sequence = self.services.append_segment(
            **STUB_BRIDGE_PAIR, source_id=f"{STUB_BRIDGE_SOURCE}{self.config['nonce']}:{frame['index']}",
            compatible_runtimes=(self.runtime,), required_runtimes=(self.runtime,) if keep_state else (),
            response={"anchor": anchor, "public": public, "output": frame["output"]}, complete=True,
            capture=NativeCapture(model=self.model, projected_prefix=frame["prefix"], source_response=response))
        self.sequences.append(sequence)

    def receive(self, frame):
        # An exception leaves the capture incomplete even if the fixture had previously emitted Final.
        was_valid, self.valid = self.valid, False
        if not was_valid or frame["index"] != self.index + 1:
            raise NativeHistoryUnavailable()
        kind, output = frame["kind"], frame["output"]
        session = frame["session"]
        if uuid.UUID(hex=session).hex != session:
            raise NativeHistoryUnavailable()

        if kind == "result":
            result = frame["terminal"]
            if self.pending != result["call_id"]:
                raise NativeHistoryUnavailable()
            self.prefix["messages"].append(bridge_message(result))
        if bridge_json(frame["prefix"]) != bridge_json(self.prefix):
            raise NativeHistoryUnavailable()

        current = self.inspect()
        public, events, ack = [], [], False
        if kind == "accepted":
            if (self.index != 0 or output or self.config["session"] not in (None, session)
                    or bridge_json(frame["accepted_state"]) != bridge_json(self.config["state"])):
                raise NativeHistoryUnavailable()
            self.session = session
            events = [Native({"session": session}, input_accepted=True,
                             history_covered_through_turn=self.snapshot.history_through_turn)]
            ack = True
        elif session != self.session:
            raise NativeHistoryUnavailable()
        elif kind == "state":
            [block] = output
            checkpoint = json.loads(block["thinking"])
            if (block["type"] != "thinking" or block["signature"] != FIXTURE_STATE_SIGNATURE
                    or checkpoint["session"] != session):
                raise NativeHistoryUnavailable()
            self.state = checkpoint["state"]
        elif kind == "text":
            [block] = output
            if block["type"] != "text" or not isinstance(block["text"], str):
                raise NativeHistoryUnavailable()
            entry = {"type": "assistant", "text": block["text"]}
            public, events = [entry], [Text(entry["text"])]
        elif kind == "call":
            [block] = output
            if (self.pending is not None or block["type"] != "tool_use" or block["name"] != "expand_skill_details"
                    or block["input"] != {"name": "weather"} or block["id"] != f"{self.config['nonce']}-{frame['index']}"):
                raise NativeHistoryUnavailable()
            public = [{"type": "tool_call", "call_id": block["id"], "name": block["name"], "arguments": block["input"]}]
            self.pending, ack = block["id"], True
        elif kind == "result":
            if (output or not any(bridge_json(entry) == bridge_json({"turn": self.config["turn"], **result})
                                  for entry in current.current_exchange)):
                raise NativeHistoryUnavailable()
            self.pending = None
        elif kind == "final":
            if output or type(frame["final"]) is not bool:
                raise NativeHistoryUnavailable()
            self.finals += 1
            events = [Final(frame["final"], frame["error"])]
        else:
            raise NativeHistoryUnavailable()

        self.capture(frame, current, public, keep_state=kind == "state")
        if public:
            self.prefix["messages"].append(bridge_message(public[0]))
        if ack:
            write_bridge_json(Path(self.config["ack"]), [self.config["nonce"], frame["index"]])
        self.index, self.valid = frame["index"], True
        return events

    def finish(self):
        current = self.inspect()
        file_state = None
        if self.session is not None:
            saved = Path(os.environ["STUB_DIR"]) / "sessions" / f"{self.session}.json"
            if saved.exists():
                file_state = json.loads(saved.read_text())
        # A stopped child without a terminal frame leaves source evidence for later
        # reconciliation, but this fixture cannot attest the entire turn yet.
        complete = (self.valid and self.finals == 1 and self.pending is None and self.state is not None
                    and bridge_json(file_state) == bridge_json(self.state))
        self.services.finish_capture(source_id=STUB_BRIDGE_SOURCE + self.config["nonce"], complete=complete,
                                     segment_sequences=tuple(self.sequences), through_seq=current.sequence)


class BridgeStubRuntime(FixedStubRuntime):
    """Opt-in bridge fixture; the existing neutral and legacy paths still use StubRuntime."""
    provider = STUB_BRIDGE_PAIR["provider"]
    history_wire_format = STUB_BRIDGE_PAIR["wire_format"]

    def __init__(self, name, executable):
        super().__init__(name, executable)
        self._bridge_launches = {}
        self._bridge_guard = threading.Lock()

    def launch(self, model, effort, native, context):
        services = context.native_services
        if services is None or services.inspect_snapshot is None:
            raise NativeHistoryUnavailable()
        snapshot = services.refresh_snapshot(**STUB_BRIDGE_PAIR)
        if not snapshot.complete:
            raise NativeHistoryUnavailable()
        [current] = snapshot.current_exchange
        session = native.get("session")
        state = {"turns": 0, "memory": []}
        if session is not None:
            state = None
            for segment in reversed(snapshot.private_segments):
                if segment["runtime"] != self.name or not segment["source_id"].startswith(STUB_BRIDGE_SOURCE):
                    continue
                [block] = segment["response"]["output"]
                checkpoint = json.loads(block["thinking"])
                if block["signature"] == FIXTURE_STATE_SIGNATURE and checkpoint["session"] == session:
                    state = checkpoint["state"]
                    break
            if state is None:
                raise NativeHistoryUnavailable()

        nonce = uuid.uuid4().hex
        folder = context.private_dir / "stub-bridge"
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        request, ack = folder / f"{nonce}.json", folder / f"{nonce}.ack"
        config = {"nonce": nonce, "ack": str(ack), "turn": context.turn, "history": snapshot.public_history,
                  "user": current["text"], "session": session, "state": state, "tools": [loader_definition()]}
        launch = _BridgeLaunch(self.name, model, services, snapshot, config)
        write_bridge_json(request, config)
        with self._bridge_guard:
            self._bridge_launches[nonce] = launch

        def close():
            try:
                launch.finish()
            finally:
                with self._bridge_guard:
                    self._bridge_launches.pop(nonce, None)

        return Launch(self.argv(model, effort, native), env={BRIDGE_CONFIG: str(request)},
                      files=(request, ack, ack.with_name(ack.name + ".new")), close=close)

    def parse(self, line):
        frame = json.loads(line)["bridge"]
        with self._bridge_guard:
            launch = self._bridge_launches.get(frame["nonce"])
        if launch is None:
            raise NativeHistoryUnavailable()
        return launch.receive(frame)


LEGACY_FIXTURE_SOURCE = STUB_BRIDGE_SOURCE + "legacy:"


def _legacy_source_dir(stub_dir, conversation_id):
    return Path(stub_dir) / "legacy-source" / conversation_id


def _legacy_observed_outcome(observation):
    if observation["launch"] is None:
        if observation["exec_error"] != "FileNotFoundError":
            raise NativeHistoryUnavailable()
        return {"status": "failed", "error_code": "runtime_not_installed"}
    code = observation["exit_code"]
    finals = [frame["final"] for frame in observation["frames"] if "final" in frame]
    if code == 0 and finals == [True]:
        return {"status": "completed"}
    if code == 2 and not finals:
        return {"status": "failed", "error_code": "runtime_failed"}
    if code == -signal.SIGTERM and observation["held"] and not finals:
        return {"status": "interrupted"}
    raise NativeHistoryUnavailable()


def _legacy_material(snapshot, runtime, turn, observed):
    outcome = _legacy_observed_outcome(observed)
    status = outcome["status"]
    raw = observed.get("frames", [])
    entries = [{"turn": turn, "type": "user", "text": observed["input"]}]
    public = []
    output = [{"type": "text", "text": frame["text"]} for frame in raw if "text" in frame]
    if status == "completed":
        public = [{"type": "assistant", "text": "".join(block["text"] for block in output)}]
        entries.extend({"turn": turn, **item} for item in public)
    entries.append({"turn": turn, "type": "turn_end", **outcome})
    if bridge_json(entries) != bridge_json([entry for entry in snapshot.public_history if entry["turn"] == turn]):
        raise NativeHistoryUnavailable()

    source_id = LEGACY_FIXTURE_SOURCE + history_digest(observed)
    launch = observed["launch"]
    refs = [record for record in snapshot.source_records if record["type"] == "launch" and record["turn"] == turn]
    if launch is None:
        if refs:
            raise NativeHistoryUnavailable()
        return source_id, []
    [ref] = refs
    if ref["digest"] != history_digest({"seq": ref["seq"], "turn": turn, "type": "launch", **launch}):
        raise NativeHistoryUnavailable()

    anchor = 1 + sum(entry["type"] != "assistant" for entry in snapshot.public_history if entry["turn"] < turn)
    prefix = bridge_request([], observed["input"], [])
    observed_response = {"content": output, "fixture_stdout": raw, "fixture_exit_code": observed["exit_code"]}
    checkpoint = fixture_state_block(observed["session"], observed["state"])
    captures = []
    for suffix, response, normalized, required in (
        ("response", observed_response, public, ()),
        ("state", {"content": [checkpoint]}, [], (runtime,)),
    ):
        segment = private_segment(
            **STUB_BRIDGE_PAIR, runtime=runtime, source_id=f"{source_id}:{suffix}",
            compatible_runtimes=(runtime,), required_runtimes=required, complete=True,
            response={"anchor": anchor, "public": normalized, "output": response["content"]})
        envelope = NativeCapture(model=launch["model"], projected_prefix=prefix, source_response=response)
        captures.append((segment, envelope))
    return source_id, captures


class LegacySourceBridgeStubRuntime(BridgeStubRuntime):
    """Resume an opt-in legacy fixture only from its independently observed session."""

    def launch(self, model, effort, native, context):
        services = context.native_services
        if services is None:
            raise NativeHistoryUnavailable()
        snapshot = services.refresh_snapshot(**STUB_BRIDGE_PAIR)
        if not snapshot.complete:
            try:
                source_path = _legacy_source_dir(os.environ["STUB_DIR"], context.conversation_id) / "observed.json"
                source = json.loads(source_path.read_text())
                if (source["conversation_id"] != context.conversation_id or source["runtime"] != self.name
                        or not native.get("session") or native["session"] != source["session"]):
                    raise NativeHistoryUnavailable()
                turns = [turn for turn in range(1, context.turn)
                         if f"turn:{turn}:capture_evidence_missing" in snapshot.issues]
                if set(snapshot.issues) != {f"turn:{turn}:capture_evidence_missing" for turn in turns}:
                    raise NativeHistoryUnavailable()

                # Check the entire missing prefix before making any evidence writes.
                plans = []
                for turn in turns:
                    observed = source["turns"][turn - 1]
                    if observed["turn"] != turn or observed.get("session") != source["session"]:
                        raise NativeHistoryUnavailable()
                    source_id, captures = _legacy_material(snapshot, self.name, turn, observed)
                    saved = [record for record in snapshot.source_private_segments if record["source_turn"] == turn]
                    by_source = {record["segment"]["source_id"]: record for record in saved}
                    if (len(by_source) != len(saved)
                            or set(by_source) - {segment["source_id"] for segment, _ in captures}):
                        raise NativeHistoryUnavailable()
                    for segment, capture in captures:
                        existing = by_source.get(segment["source_id"])
                        if existing is not None and (bridge_json(existing["segment"]) != bridge_json(segment)
                                or bridge_json(existing["capture"]) != bridge_json(capture.to_dict())):
                            raise NativeHistoryUnavailable()
                    plans.append((turn, source_id, captures, by_source))
            except (IndexError, OSError, ValueError, KeyError, TypeError) as error:
                raise NativeHistoryUnavailable() from error

            for turn, source_id, captures, by_source in plans:
                sequences = []
                for segment, capture in captures:
                    existing = by_source.get(segment["source_id"])
                    fields = {key: value for key, value in segment.items() if key != "runtime"}
                    sequences.append(existing["seq"] if existing is not None else
                                     services.append_segment(source_turn=turn, capture=capture, **fields))
                services.attest_history(target_turn=turn, source_id=source_id,
                                        complete=True, segment_sequences=tuple(sequences))
        return super().launch(model, effort, native, context)


def _declared(entries) -> tuple[CatalogModel, ...]:
    """Server-worded entries as the runtime protocol's catalog models."""
    return tuple(CatalogModel(entry["id"], entry["label"], entry["resolved_id"],
                              None if entry["efforts"] is None else tuple(entry["efforts"]), entry["default_effort"])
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
        return [model(entry["name"], entry.get("title"), entry.get("resolves_to"), entry.get("efforts"),
                      entry.get("default")) for entry in data["models"]], data.get("next")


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


MANAGED_FIXTURE_SOURCE = "stub-managed-fixture:"
MANAGED_FIXTURE_COMPATIBLE = ("stub-one", "stub-two")


def _managed_receipt_path(conversation_id, turn):
    return Path(os.environ["STUB_DIR"]) / "managed-receipts" / conversation_id / f"{turn}.json"


class ManagedSourceStubRuntime(ManagedStubRuntime):
    """Produce the settings fixture's response and receipt in a separate child."""

    def run(self, request, callbacks, cancel):
        from packages.agent.runtimes.base import AssistantMessage

        if request.continuation is not None or cancel.cancelled:
            raise NativeHistoryUnavailable()
        sent = {key: getattr(request, key) for key in
                ("conversation_id", "turn", "runtime", "model", "effort", "history")}
        child = subprocess.run([sys.executable, str(STUB_SCRIPT), self.name, "--managed-receipt"],
                               input=bridge_json(sent), capture_output=True, encoding="utf-8",
                               cwd=REPO, env={"PYTHONDONTWRITEBYTECODE": "1"}, timeout=5)
        if child.returncode != 0 or cancel.cancelled:
            raise NativeHistoryUnavailable()
        received = json.loads(child.stdout)
        if bridge_json(received["request"]) != bridge_json(sent):
            raise NativeHistoryUnavailable()
        response = received["response"]
        [block] = response["content"]
        if response["stop_reason"] != "end_turn" or block["type"] != "text" or not isinstance(block["text"], str):
            raise NativeHistoryUnavailable()
        path = _managed_receipt_path(request.conversation_id, request.turn)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        if path.exists():
            raise NativeHistoryUnavailable()
        write_bridge_json(path, received)
        callbacks.event(Text(block["text"]))
        callbacks.event(AssistantMessage(block["text"]))
        return Final(True)


def _reconcile_managed_receipt(context, snapshot, turn):
    """Check independent child I/O against this conversation's settled managed exchange."""
    receipt = json.loads(_managed_receipt_path(context.conversation_id, turn).read_text())
    request, response, prefix = (receipt[key] for key in ("request", "response", "projected_prefix"))
    prior = [entry for entry in snapshot.public_history if entry["turn"] < turn]
    [user, reply, end] = [entry for entry in snapshot.public_history if entry["turn"] == turn]
    [launch] = [record for record in snapshot.source_records if record["type"] == "launch" and record["turn"] == turn]
    settings = {key: request[key] for key in ("runtime", "model", "effort")}
    if (request["conversation_id"] != context.conversation_id or request["turn"] != turn
            or request["runtime"] != ManagedSourceStubRuntime.name
            or launch["digest"] != history_digest({"seq": launch["seq"], "turn": turn, "type": "launch", **settings})
            or user["type"] != "user" or reply["type"] != "assistant"
            or end != {"turn": turn, "type": "turn_end", "status": "completed"}
            or bridge_json(request["history"]) != bridge_json([*prior, user])
            or bridge_json(prefix) != bridge_json(bridge_request(prior, user["text"], []))
            or bridge_json(response) != bridge_json(
                {"content": [{"type": "text", "text": reply["text"]}], "stop_reason": "end_turn"})):
        raise NativeHistoryUnavailable()
    source_id = MANAGED_FIXTURE_SOURCE + history_digest(receipt)
    capture = NativeCapture(model=request["model"], projected_prefix=prefix, source_response=response)
    normalized = {"anchor": sum(entry["type"] != "assistant" for entry in request["history"]),
                  "public": [{"type": "assistant", "text": response["content"][0]["text"]}],
                  "output": response["content"]}
    sequence = None
    existing = [record for record in snapshot.source_private_segments if record["source_turn"] == turn]
    if existing:
        # A restart between capture and attestation may reuse only the exact receipt.
        [record] = existing
        original_runtime = record["segment"]["runtime"]
        if original_runtime not in MANAGED_FIXTURE_COMPATIBLE:
            raise NativeHistoryUnavailable()
        segment = private_segment(**STUB_BRIDGE_PAIR, runtime=original_runtime, source_id=source_id,
                                  compatible_runtimes=MANAGED_FIXTURE_COMPATIBLE, required_runtimes=(),
                                  response=normalized, complete=True)
        if (bridge_json(record["capture"]) != bridge_json(capture.to_dict())
                or bridge_json(record["segment"]) != bridge_json(segment)):
            raise NativeHistoryUnavailable()
        sequence = record["seq"]
    return source_id, sequence, capture, normalized


class ManagedHistoryBridgeStubRuntime(BridgeStubRuntime):
    """Opt-in reader of the managed fixture's independent source receipts."""

    def launch(self, model, effort, native, context):
        services = context.native_services
        if services is None:
            raise NativeHistoryUnavailable()
        snapshot = services.refresh_snapshot(**STUB_BRIDGE_PAIR)
        if not snapshot.complete:
            turns = [turn for turn in range(1, context.turn)
                     if f"turn:{turn}:capture_evidence_missing" in snapshot.issues]
            if set(snapshot.issues) != {f"turn:{turn}:capture_evidence_missing" for turn in turns}:
                raise NativeHistoryUnavailable()
            try:
                receipts = [_reconcile_managed_receipt(context, snapshot, turn) for turn in turns]
            except (OSError, ValueError, KeyError, TypeError) as error:
                raise NativeHistoryUnavailable() from error
            for turn, (source_id, sequence, capture, normalized) in zip(turns, receipts):
                if sequence is None:
                    sequence = services.append_segment(
                        **STUB_BRIDGE_PAIR, source_id=source_id, source_turn=turn, capture=capture, response=normalized,
                        compatible_runtimes=MANAGED_FIXTURE_COMPATIBLE, required_runtimes=(), complete=True)
                services.attest_history(target_turn=turn, source_id=source_id,
                                        complete=True, segment_sequences=(sequence,))
        return super().launch(model, effort, native, context)


RECOVERY_FIXTURE_SOURCE = "stub-fixture:recovery-pre-input:"


class RecoverySourceBridgeStubRuntime(BridgeStubRuntime):
    """Reconcile only the independently observed, closed pre-input recovery probe."""

    def launch(self, model, effort, native, context):
        services = context.native_services
        if services is None:
            raise NativeHistoryUnavailable()
        snapshot = services.refresh_snapshot(**STUB_BRIDGE_PAIR)
        if not snapshot.complete:
            if native or context.turn != 2 or snapshot.issues != ("turn:1:capture_evidence_missing",):
                raise NativeHistoryUnavailable()
            try:
                path = Path(os.environ["STUB_DIR"]) / "recovery-source" / f"{context.conversation_id}.json"
                receipt = json.loads(path.read_text())
                control = receipt["control"]
                child = receipt["child"]
                [launch] = [record for record in snapshot.source_records
                            if record["turn"] == 1 and record["type"] == "launch"]
                expected_launch = {"seq": launch["seq"], "turn": 1, "type": "launch",
                                   "argv": list(RECOVERY_SLEEP), "model": control["model"],
                                   "effort": control["effort"], "child": child}
                expected_history = [{"turn": 1, "type": "user", "text": control["user"]},
                                    {"turn": 1, "type": "turn_end", "status": "interrupted"}]
                if (control["conversation_id"] != context.conversation_id or control["turn"] != 1
                        or receipt["entered_model"] is not False or receipt["argv"] != list(RECOVERY_SLEEP)
                        or procs.owned(child) or launch["digest"] != history_digest(expected_launch)
                        or bridge_json(snapshot.public_history) != bridge_json(expected_history)
                        or snapshot.source_private_segments):
                    raise NativeHistoryUnavailable()
            except (OSError, KeyError, ValueError, TypeError) as error:
                raise NativeHistoryUnavailable() from error
            services.attest_history(target_turn=1, source_id=RECOVERY_FIXTURE_SOURCE + history_digest(receipt),
                                    complete=True, segment_sequences=())
        return super().launch(model, effort, native, context)


def recovery_fixture_sleeper(workspace, conversation_id, user, model, effort):
    """Start the foreign probe, which records its pre-input phase and execs sleep."""
    control = {"conversation_id": conversation_id, "turn": 1, "user": user, "model": model, "effort": effort}
    process = subprocess.Popen([sys.executable, str(STUB_SCRIPT), "stub-one", "--recovery-sleeper"],
                               cwd=REPO, env={"STUB_DIR": str(workspace.stub_dir), "PYTHONDONTWRITEBYTECODE": "1"},
                               stdin=subprocess.PIPE, encoding="utf-8", process_group=0)
    try:
        with process.stdin as stream:
            stream.write(bridge_json(control))

        def sleeping():
            if process.poll() is not None:
                raise AssertionError("recovery fixture exited before entering sleep")
            command = subprocess.run(["/bin/ps", "-p", str(process.pid), "-o", "comm="],
                                     capture_output=True, text=True, timeout=1).stdout.strip()
            return Path(command).name == Path(RECOVERY_SLEEP[0]).name

        wait_until(sleeping, "the recovery fixture to exec sleep", timeout=5)
    except BaseException:
        process.kill()
        process.wait()
        raise
    return process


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
BRIDGE = (BridgeStubRuntime("stub-one", "stub-one"), BridgeStubRuntime("stub-two", "stub-two"), NEUTRAL[2])
BRIDGE_MANAGED = (*(ManagedHistoryBridgeStubRuntime(name, name) for name in MANAGED_FIXTURE_COMPATIBLE),
                  NEUTRAL[2], ManagedSourceStubRuntime())
BRIDGE_LEGACY = (LegacySourceBridgeStubRuntime("stub-one", "stub-one"), *BRIDGE[1:])
BRIDGE_RECOVERY = (RecoverySourceBridgeStubRuntime("stub-one", "stub-one"), *BRIDGE[1:])
SETS = {"neutral": NEUTRAL, "wide": WIDE, "catalog": CATALOG, "seed": SEED,
        "managed": (*NEUTRAL, ManagedStubRuntime()), "bridge": BRIDGE, "bridge-managed": BRIDGE_MANAGED,
        "bridge-legacy": BRIDGE_LEGACY, "bridge-recovery": BRIDGE_RECOVERY}
SET_SETTING = "PA_AGENT_KIT_SET"
# JSON object of attributes to set on the server's catalog module before it serves, such as a shorter deadline.
CATALOG_TUNING_SETTING = "PA_AGENT_KIT_CATALOG_TUNING"


def stub_model(entry: dict) -> dict:
    """A catalog entry in ``stub_runtime.py``'s own wording, for a fixture page."""
    return {"name": entry["id"], "title": entry["label"], "resolves_to": entry["resolved_id"],
            "efforts": entry["efforts"], "default": entry["default_effort"]}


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

    def install_stub(self, name: str) -> Path:
        path = self.bin / name
        path.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{STUB_SCRIPT}" "{name}" "$@"\n')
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
        """Outcome projection; selection, stop intent and capture proof use raw-record checks."""
        return [{"type": "launch"} if record["type"] == "launch" else
                {key: value for key, value in record.items() if key not in ("seq", "turn", "runtime", "model", "effort", "history_evidence")}
                for record in self.records(conversation_id)
                if record["turn"] == number and record["type"] not in ("stop", "admission_seal")]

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


def _run_legacy_fixture(argv, prompt, source_dir, *, hold=None):
    env = {"STUB_DIR": str(source_dir), "PYTHONDONTWRITEBYTECODE": "1"}
    with subprocess.Popen(argv, cwd=REPO, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, encoding="utf-8", process_group=0) as proc:
        try:
            child = wait_until(lambda: procs.identity(proc.pid), "legacy fixture identity", timeout=5)
            if hold is None:
                stdout, _ = proc.communicate(prompt, timeout=5)
            else:
                proc.stdin.write(prompt)
                proc.stdin.close()
                proc.stdin = None
                marker = source_dir / f"hold-{hold}.pid"
                wait_until(lambda: marker.exists() and marker.read_text() == str(proc.pid) and proc.poll() is None,
                           "legacy fixture to reach its hold", timeout=5)
                proc.terminate()
                stdout, _ = proc.communicate(timeout=5)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
    return child, proc.returncode, [json.loads(line) for line in stdout.splitlines()]


def _observe_legacy_fixture(workspace, conversation_id, runtime, model, effort, turns):
    """Generate independent synthetic vendor source before seeding any old app records."""
    folder = _legacy_source_dir(workspace.stub_dir, conversation_id)
    folder.mkdir(parents=True, mode=0o700)
    observed, session = [], None
    env = {"STUB_DIR": str(folder), "PYTHONDONTWRITEBYTECODE": "1"}
    executable = str(workspace.bin / runtime)
    for number, turn in enumerate(turns, 1):
        prompt = turn["text"]
        if any(word.partition(":")[0] in ("event", "linger", "registry", "reply") for word in prompt.split()):
            raise ValueError("legacy fixture cannot author tool or external response history")
        argv = [executable, "--model", model, "--effort", effort]
        if session is not None:
            argv.extend(("--resume", session))
        entry = {"turn": number, "input": prompt, "session": session}
        if turn.get("launched", True):
            hold = None
            if turn["status"] == "interrupted":
                [hold] = [part.removeprefix("hold:") for part in prompt.split() if part.startswith("hold:")]
                if not hold or Path(hold).name != hold:
                    raise ValueError("invalid legacy fixture hold")
            child, exit_code, frames = _run_legacy_fixture(argv, prompt, folder, hold=hold)
            invocations = [json.loads(line) for line in (folder / "invocations.jsonl").read_text().splitlines()]
            last = invocations[-1]
            if last["argv"] != argv[1:] or last["name"] != runtime or last["pid"] != child["pid"]:
                raise ValueError("legacy fixture invocation did not match its owned child")
            if session is not None and last["session"] != session:
                raise ValueError("legacy fixture changed its resumed session")
            session = last["session"]
            state = json.loads((folder / "sessions" / f"{session}.json").read_text())
            entry.update(input=last["prompt"], session=session, launch={
                "argv": argv, "model": model, "effort": effort, "child": child},
                exit_code=exit_code, held=hold is not None, frames=frames, state=state)
        else:
            argv[0] = str(workspace.bin / "stub-never-installed")
            try:
                subprocess.run(argv, input=prompt, capture_output=True, encoding="utf-8",
                               cwd=REPO, env=env, check=True, timeout=5)
            except FileNotFoundError as error:
                if error.filename != argv[0]:
                    raise
                entry.update(launch=None, exec_error="FileNotFoundError")
            else:
                raise ValueError("the missing legacy fixture unexpectedly started")
        if _legacy_observed_outcome(entry)["status"] != turn["status"]:
            raise ValueError("legacy fixture source ended differently from the archived outcome")
        observed.append(entry)

    sessions = workspace.stub_dir / "sessions"
    sessions.mkdir(exist_ok=True, mode=0o700)
    write_bridge_json(sessions / f"{session}.json", json.loads((folder / "sessions" / f"{session}.json").read_text()))
    write_bridge_json(folder / "observed.json", {"conversation_id": conversation_id, "runtime": runtime,
                                               "session": session, "turns": observed})
    return session, observed


def legacy_conversation(workspace: Workspace, runtime: str, model: str, effort: str, turns: list[dict],
                        created_at: str = "2026-10-05T14:30:07.482913+00:00", *, observed_source=False) -> dict:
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
    observed = None
    if observed_source:
        session, observed = _observe_legacy_fixture(workspace, conversation_id, runtime, model, effort, turns)
    executable = str(workspace.bin / runtime)
    records, memory, launches = [], [], 0

    def add(turn: int, type_: str, **fields) -> None:
        records.append({"seq": len(records) + 1, "turn": turn, "type": type_, **fields})

    for number, turn in enumerate(turns, 1):
        add(number, "user", text=turn["text"], next_actor="agent")
        if turn.get("launched", True):
            if observed is None:
                resume = ["--resume", session] if launches else []
                add(number, "launch", argv=[executable, "--model", model, "--effort", effort, *resume],
                    model=model, effort=effort,
                    child={"pid": 40000 + number, "pgid": 40000 + number, "start_sec": 1759674607 + 60 * number,
                           "start_usec": 250000 + number})
                memory.extend(turn.get("remember", []))
            else:
                add(number, "launch", **observed[number - 1]["launch"])
            launches += 1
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
    if launches and observed is None:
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
