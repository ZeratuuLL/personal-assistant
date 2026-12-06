"""The awaited executor: run one approved command to its end and push events meanwhile.

Audience: the dispatcher and the tool server. The event format is in ``events``.

``run(words, payload, sink)`` starts the command once, without a shell, and returns its
terminal result when it ends. There is no job to ask about later: the caller waits on the
call. ``start`` returns a ``Call`` instead, for a caller that must be able to stop it::

    call = start(words, payload, sink, call_id=host_id, readiness=definition.readiness,
                 effect=request.effect)
    result = call.wait()        # in the calling thread; events reach the sink from here
    call.cancel()               # from any thread, when the caller goes away

``words`` are the command as the catalog knows it (``bin/NAME ...`` or
``npm run SCRIPT -- ...``). They are checked against the catalog here as well, and a
command the catalog refuses raises ``CommandRefused`` before anything is started. A
payload is written to the command's standard input as JSON.

**How the wait works.** The command runs under a small helper process (this module run
with ``-m``). The helper owns the command's output pipes and relays what it reads, and
then the exit status, as lines on its own standard output. ``Call.wait`` reads those
lines until the last one. Nothing re-reads a status record and nothing sleeps between
looks: the wait is on the process and its output.

**Results.** ``wait`` returns one of::

    {"status": "completed", "call_id": ID, "exit_code": N, "output": ..., "stderr": "..."}
    {"status": "cancelled", "call_id": ID, "exit_code": N, "output": ..., "uncertain": BOOL}
    {"status": "lost", "call_id": ID, "exit_code": null, "output": ..., "uncertain": BOOL}

``output`` is the command's standard output, as JSON when it is one JSON document and as
text otherwise; ``stderr`` is present when the command wrote any. A command that could not
be started is ``completed`` with exit code 127 and one line on ``stderr``. Whatever the
command reports is returned once and unchanged: the executor never queues, waits for a
free transport or tries again, so a busy flight transport comes back at once.

**Stop and settle.** A call is stopped when ``cancel`` is called, or when the caller's
process goes away (the helper sees its input close). The helper then:

1. interrupts the command's process group, so the utility starts no new business action,
   sign-in or prompt and runs its own cleanup;
2. lets cleanup and the settlement of an action already sent finish, sending terminate
   after ``TERMINATE_AFTER_SECONDS`` and kill after ``KILL_AFTER_SECONDS`` only if the
   group is still there;
3. records the stop under the application folder (``stopped_call``). For a write-classed
   call the record and the result say ``uncertain``: a write that was already sent may or
   may not have taken effect, and nothing here replays it.

The helper runs in its own session, so it outlives the caller for exactly this
settlement and then exits. The record holds no arguments and no output.
"""
import base64
import codecs
import hashlib
import json
import os
import queue
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

from . import events

TERMINATE_AFTER_SECONDS = 15
KILL_AFTER_SECONDS = 30
NOT_STARTED_EXIT_CODE = 127
NOT_STARTED_LINE = "The command could not be started.\n"
HOME_ENV = "PA_DOMAIN_API_HOME"
DEFAULT_HOME = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "domain-api"
RECORD_RETENTION_SECONDS = 24 * 60 * 60

_REPO_ROOT = Path(__file__).resolve().parents[2]
_OUTPUT_GRACE_SECONDS = 1.0
_helpers: list[subprocess.Popen] = []


class CommandRefused(ValueError):
    """The words are not a command the catalog approves. Nothing was started."""


def run(words, payload, sink, **options) -> dict:
    """Start the command once and return its terminal result when it ends. See ``start``."""
    return start(words, payload, sink, **options).wait()


def start(words, payload, sink, *, call_id: str | None = None, readiness=(), effect: str = "read",
          catalog=None, terminate_after: float = TERMINATE_AFTER_SECONDS,
          kill_after: float = KILL_AFTER_SECONDS) -> "Call":
    """Start the command and return its ``Call``.

    - ``sink``: a callable given each event, or ``None``.
    - ``call_id``: the host's identifier for this call; one is assigned when absent.
    - ``readiness``: the tool definition's readiness markers.
    - ``effect``: the operation's effect class, ``"read"`` or ``"write"``.
    - ``catalog``: the command catalog; the repository's own by default.

    Raises ``CommandRefused`` when the catalog does not approve the words.
    """
    from packages.run_cli import catalog as catalog_module
    from packages.run_cli.classify import Invocation, classify

    if effect not in ("read", "write"):
        raise ValueError("effect is read or write")
    catalog = catalog if catalog is not None else catalog_module.load()
    invocation = classify(list(words), payload, catalog)
    if not isinstance(invocation, Invocation):
        raise CommandRefused("the catalog does not approve this command")
    delivered = list(invocation.words)
    if invocation.launcher.kind == "bin":
        argv = [str(catalog.repo_root / "bin" / invocation.launcher.name), *delivered]
    else:
        argv = ["npm", "run", "--silent", invocation.launcher.name, *(["--", *delivered] if delivered else [])]

    emitter = events.Emitter(call_id if call_id is not None else events.new_call_id(), sink)
    spec = {"argv": argv, "cwd": str(catalog.repo_root), "call_id": emitter.call_id, "effect": effect,
            "payload": None if invocation.payload is None else json.dumps(invocation.payload),
            "terminate_after": terminate_after, "kill_after": kill_after}
    _helpers[:] = [helper for helper in _helpers if helper.poll() is None]
    try:
        helper = subprocess.Popen(
            [sys.executable, "-m", "packages.domain_api.execute"], cwd=str(_REPO_ROOT),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
        helper.stdin.write(json.dumps(spec).encode("utf-8") + b"\n")
        helper.stdin.flush()
    except OSError:
        return Call(None, emitter, readiness, effect)
    _helpers.append(helper)
    return Call(helper, emitter, readiness, effect)


class Call:
    """One running command. ``wait`` returns its result; ``cancel`` stops it."""

    def __init__(self, helper, emitter: events.Emitter, readiness, effect: str):
        self.call_id = emitter.call_id
        self._helper = helper
        self._emitter = emitter
        self._effect = effect
        self._markers = {stream: [(item["marker"], item["message"]) for item in readiness if stream in item["streams"]]
                         for stream in ("stdout", "stderr")}
        self._lock = threading.Lock()
        self._over = helper is None

    def cancel(self) -> None:
        """Stop the call and let it settle. Safe from any thread and more than once."""
        with self._lock:
            if self._over:
                return
            try:
                self._helper.stdin.write(b"cancel\n")
                self._helper.stdin.flush()
            except (OSError, ValueError):
                pass

    def wait(self) -> dict:
        """Wait for the command to end, pushing events to the sink; return the terminal result."""
        data = {"stdout": bytearray(), "stderr": bytearray()}
        lines = {name: _Lines(self._markers[name]) for name in data}
        status, code, started = "lost", None, True
        for raw in self._helper.stdout if self._helper is not None else ():
            try:
                frame = json.loads(raw)
            except ValueError:
                continue
            kind = frame.get("f")
            if kind == "started":
                self._emitter.progress("started")
            elif kind == "out":
                chunk = base64.b64decode(frame["d"])
                data[frame["s"]] += chunk
                self._emitter.progress("output", stream=frame["s"])
                for message in lines[frame["s"]].feed(chunk):
                    self._emitter.readiness(message)
            elif kind == "stopping":
                self._emitter.progress("stopping", reason="cancelled")
            elif kind == "not_started":
                started = False
            elif kind == "exit":
                status, code = ("cancelled" if frame.get("stopped") else "completed"), frame["code"]
                break
        with self._lock:
            self._over = True
            if self._helper is not None:
                for pipe in (self._helper.stdin, self._helper.stdout):
                    try:
                        pipe.close()
                    except OSError:
                        pass
        if self._helper is None:
            status, code, started = "completed", NOT_STARTED_EXIT_CODE, False
        elif status == "completed":
            try:  # the helper ends right after its last line; one that stopped a call stays to settle
                self._helper.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
        for name in data:
            for message in lines[name].finish():
                self._emitter.readiness(message)

        result = {"status": status, "call_id": self.call_id, "exit_code": code,
                  "output": output_value(bytes(data["stdout"]))}
        stderr = data["stderr"].decode("utf-8", errors="replace") + ("" if started else NOT_STARTED_LINE)
        if stderr:
            result["stderr"] = stderr
        if status != "completed":
            result["uncertain"] = self._effect == "write"
        self._emitter.result(status, code)
        return result


def output_value(data: bytes):
    """Standard output as the caller sees it: a JSON value when it is one JSON document, else text."""
    text = data.decode("utf-8", errors="replace")
    try:
        return json.loads(text, parse_constant=_not_json)
    except ValueError:
        return text


def home() -> Path:
    override = os.environ.get(HOME_ENV)
    return Path(override) if override else DEFAULT_HOME


def stopped_call(call_id: str) -> dict | None:
    """The record the helper kept for a call it stopped, or ``None``.

    ``reason`` is ``"cancelled"`` or ``"caller_lost"``; ``uncertain`` is true for a
    write-classed call. Records are kept for a day.
    """
    try:
        return json.loads(_record_path(call_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


class _Lines:
    """Finds readiness markers in a stream, one complete line at a time."""

    def __init__(self, markers):
        self._markers = markers
        self._decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        self._pending = ""

    def feed(self, chunk: bytes) -> list[str]:
        if not self._markers:
            return []
        *complete, self._pending = (self._pending + self._decoder.decode(chunk)).split("\n")
        return [message for line in complete for marker, message in self._markers if marker in line]

    def finish(self) -> list[str]:
        line, self._pending = self._pending, ""
        return [message for marker, message in self._markers if marker in line]


def _not_json(name):
    raise ValueError(f"{name} is not JSON")


def _record_path(call_id: str) -> Path:
    return home() / "stopped-calls" / (hashlib.sha256(call_id.encode("utf-8")).hexdigest()[:32] + ".json")


def _write_record(record: dict) -> None:
    path = _record_path(record["call_id"])
    for folder in (path.parent.parent, path.parent):
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(folder, 0o700)
    cutoff = time.time() - RECORD_RETENTION_SECONDS
    for old in path.parent.glob("*.json"):
        try:
            if old.stat().st_mtime < cutoff:
                old.unlink()
        except OSError:
            pass
    partial = path.with_name(path.name + ".partial")
    with os.fdopen(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as handle:
        json.dump(record, handle)
    os.replace(partial, path)


# The helper process: ``python -m packages.domain_api.execute``.
#
# Standard input: one JSON line describing the command, then nothing, or ``cancel``. End
# of input means the caller is gone. Standard output: one JSON line per frame.
#   {"f": "started"} | {"f": "not_started"}
#   {"f": "out", "s": "stdout" | "stderr", "d": BASE64}
#   {"f": "stopping"}
#   {"f": "exit", "code": N, "stopped": null | "cancelled" | "caller_lost"}

def _helper_main() -> int:
    spec = json.loads(sys.stdin.buffer.readline())
    write_lock = threading.Lock()

    def frame(**fields) -> None:
        with write_lock:
            try:
                sys.stdout.buffer.write(json.dumps(fields).encode("utf-8") + b"\n")
                sys.stdout.buffer.flush()
            except (OSError, ValueError):
                pass  # the caller is gone; the command still gets to settle

    started_at = time.time()
    payload = spec["payload"]
    try:
        child = subprocess.Popen(
            spec["argv"], cwd=spec["cwd"], bufsize=0,
            stdin=subprocess.DEVNULL if payload is None else subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            start_new_session=True, preexec_fn=_default_signals)
    except OSError:
        frame(f="not_started")
        frame(f="exit", code=NOT_STARTED_EXIT_CODE, stopped=None)
        return 0
    frame(f="started")

    control: queue.Queue = queue.Queue()

    def pump(pipe, name: str) -> None:
        while chunk := os.read(pipe.fileno(), 65536):
            frame(f="out", s=name, d=base64.b64encode(chunk).decode("ascii"))

    def watch_caller() -> None:
        for line in sys.stdin.buffer:
            if line.strip() == b"cancel":
                control.put("cancelled")
        control.put("caller_lost")

    def feed() -> None:
        # The command may read standard input to its end before it does anything else, so
        # the pipe is always closed, whether or not the whole payload could be written.
        try:
            child.stdin.write(payload.encode("utf-8"))
        except OSError:
            pass
        finally:
            try:
                child.stdin.close()
            except OSError:
                pass

    pumps = [threading.Thread(target=pump, args=(child.stdout, "stdout"), daemon=True),
             threading.Thread(target=pump, args=(child.stderr, "stderr"), daemon=True)]
    others = [threading.Thread(target=watch_caller, daemon=True),
              threading.Thread(target=lambda: (child.wait(), control.put("exit")), daemon=True)]
    if payload is not None:
        others.append(threading.Thread(target=feed, daemon=True))
    for thread in (*pumps, *others):
        thread.start()

    # Wait for the command to end. Once a stop is asked for, the waits are bounded by the
    # time of the next signal; nothing is looked up in between.
    reason, stop_at, steps, sent = None, None, [], []
    while True:
        try:
            wait = None if not steps else max(0.0, stop_at + steps[0][0] - time.monotonic())
            item = control.get(timeout=wait)
        except queue.Empty:
            _signal_group(child.pid, steps.pop(0)[1], sent)
            continue
        if item == "exit":
            break
        if reason is None:
            reason, stop_at, stop_time = item, time.monotonic(), time.time()
            steps = [(spec["terminate_after"], signal.SIGTERM), (spec["kill_after"], signal.SIGKILL)]
            frame(f="stopping")
            _signal_group(child.pid, signal.SIGINT, sent)
        elif item == "caller_lost":
            reason = item

    deadline = time.monotonic() + _OUTPUT_GRACE_SECONDS
    for thread in pumps:  # what the command wrote before it ended is normally already here
        thread.join(max(0.0, deadline - time.monotonic()))
    code = child.returncode
    code = code if code >= 0 else 128 - code
    frame(f="exit", code=code, stopped=reason)
    if reason is None:
        return 0

    def record() -> None:
        _write_record({"call_id": spec["call_id"], "effect": spec["effect"], "reason": reason,
                       "uncertain": spec["effect"] == "write", "exit_code": code, "signals": list(sent),
                       "started_at": started_at, "stop_requested_at": stop_time, "ended_at": time.time()})

    record()
    # Processes the command started may outlive it: they get the remaining signals at
    # their times, for as long as the group has a member.
    already = len(sent)
    for delay, number in steps:
        if not _signal_group(child.pid, 0, None):
            break
        time.sleep(max(0.0, stop_at + delay - time.monotonic()))
        _signal_group(child.pid, number, sent)
    if len(sent) != already:
        record()
    return 0


def _signal_group(group: int, number: int, sent: list | None) -> bool:
    """Signal the process group (0 only probes it); return whether it still had a member."""
    try:
        os.killpg(group, number)
    except ProcessLookupError:
        return False
    except OSError:
        return True
    if sent is not None:
        sent.append(signal.Signals(number).name)
    return True


def _default_signals() -> None:
    # The command must be able to handle an interrupt even when the caller ignored it.
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    signal.signal(signal.SIGTERM, signal.SIG_DFL)


if __name__ == "__main__":
    # Leave at once: a reader thread may still be blocked on standard input, and ordinary
    # interpreter shutdown would wait on it. Every frame is flushed as it is written.
    os._exit(_helper_main())
