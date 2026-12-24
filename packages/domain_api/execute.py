"""The awaited executor: run one definition-built command to its end and push events meanwhile.

``start(words, payload, sink)`` starts the command once, without a shell, and returns a
``Call``: ``wait()`` blocks until the command ends and returns its result; ``cancel()``,
from any thread, interrupts the command's process group, then terminates and kills what
is left of it. ``run`` is ``start(...).wait()``.

``words`` come from a tool definition: ``bin/NAME ARGS`` runs ``ROOT/bin/NAME ARGS`` and
``npm run SCRIPT -- ARGS`` runs with ``--silent``. A payload is written to standard input
as JSON and the input is then closed. The result is::

    {"status": "completed" | "cancelled", "call_id": ID, "exit_code": N, "output": ..., "stderr": "..."}

``output`` is standard output, as JSON when it is one JSON document. A cancelled call
also says ``uncertain``: true for a write-classed call, whose effect may already be sent.
Nothing is retried, and nothing outlives the calling process to settle a call.
"""
import codecs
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
REPO_ROOT = Path(__file__).resolve().parents[2]
_OUTPUT_GRACE_SECONDS = 1.0
# API credentials belong to the API transport, never to a utility or native child.
STRIPPED_ENV = frozenset({"OPENAI_API_KEY", "ANTHROPIC_API_KEY"})
# A private bootstrap waits for durable runner ownership. EOF (parent loss) exits
# without running the utility; exec preserves the PID and OS process start time.
_LAUNCH_BARRIER = """import os, signal, sys
fd = int(sys.argv[1])
signal.signal(signal.SIGINT, signal.SIG_DFL)
signal.signal(signal.SIGTERM, signal.SIG_DFL)
ready = os.read(fd, 1)
os.close(fd)
if ready != b'1':
    sys.exit(125)
os.execvpe(sys.argv[2], sys.argv[2:], os.environ)
"""


def clean_env(env) -> dict:
    return {key: value for key, value in env.items() if key not in STRIPPED_ENV}


def _spawn(argv, cwd, payload, on_child, call_id):
    # The child's request-trace records join the dispatcher's under the same call.
    options = dict(cwd=cwd, env={**clean_env(os.environ), "PA_TRACE_ID": call_id},
                   stdin=subprocess.DEVNULL if payload is None else subprocess.PIPE,
                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    if on_child is None:
        return subprocess.Popen(argv, preexec_fn=_default_signals, **options)
    read_fd, write_fd = os.pipe()
    process = None
    try:
        process = subprocess.Popen([sys.executable, "-I", "-S", "-c", _LAUNCH_BARRIER, str(read_fd), *argv],
                                   pass_fds=(read_fd,), **options)
        os.close(read_fd)
        read_fd = None
        on_child({"pid": process.pid, "pgid": process.pid, "call_id": call_id})
        os.write(write_fd, b"1")
        return process
    except BaseException:
        if process is not None:
            process.kill()
            process.wait()
            for pipe in (process.stdin, process.stdout, process.stderr):
                if pipe is not None:
                    pipe.close()
        raise
    finally:
        if read_fd is not None:
            os.close(read_fd)
        os.close(write_fd)


def run(words, payload, sink, **options) -> dict:
    return start(words, payload, sink, **options).wait()


def start(words, payload, sink, *, call_id: str | None = None, readiness=(), effect: str = "read", root=None,
          terminate_after: float = TERMINATE_AFTER_SECONDS, kill_after: float = KILL_AFTER_SECONDS, on_child=None) -> "Call":
    """Start the command and return its ``Call``. ``root`` is the repository the launchers live in."""
    return Call(command_argv(words, root or REPO_ROOT), str(root or REPO_ROOT), payload,
                events.Emitter(call_id or events.new_call_id(), sink), readiness, effect, (terminate_after, kill_after), on_child)


def command_argv(words, root) -> list[str]:
    """The argument vector for a definition's command words."""
    words = list(words)
    if words[:2] == ["npm", "run"] and len(words) > 2:
        return ["npm", "run", "--silent", *words[2:]]
    name = words[0].removeprefix("./") if words else ""
    if not name.startswith("bin/") or "/" in name[4:] or not name[4:]:
        raise ValueError("a command starts with bin/NAME or npm run SCRIPT")
    return [str(Path(root) / name), *words[1:]]


def output_value(data: bytes):
    """Standard output as the caller sees it: a JSON value when it is one JSON document, else text."""
    text = data.decode("utf-8", errors="replace")
    try:
        return json.loads(text, parse_constant=lambda name: (_ for _ in ()).throw(ValueError(name)))
    except ValueError:
        return text


class Call:
    """One running command."""

    def __init__(self, argv, cwd, payload, emitter, readiness, effect, escalation, on_child=None):
        self.call_id, self._emitter, self._effect, self._escalation = emitter.call_id, emitter, effect, escalation
        self._markers = {stream: [(item["marker"], item["message"]) for item in readiness if stream in item["streams"]]
                         for stream in ("stdout", "stderr")}
        self._items: queue.Queue = queue.Queue()
        self._cancelled, self._timers = False, []
        try:
            self._process = _spawn(argv, cwd, payload, on_child, self.call_id)
        except OSError:
            self._process = None
            return
        for name in ("stdout", "stderr"):
            threading.Thread(target=self._pump, args=(name,), daemon=True).start()
        threading.Thread(target=lambda: self._items.put(("exit", self._process.wait())), daemon=True).start()
        if payload is not None:
            threading.Thread(target=self._feed, args=(json.dumps(payload).encode("utf-8"),), daemon=True).start()

    def _pump(self, name: str) -> None:
        pipe = getattr(self._process, name)
        try:
            while chunk := os.read(pipe.fileno(), 65536):
                self._items.put((name, chunk))
        finally:
            pipe.close()
            self._items.put((name, None))

    def _feed(self, data: bytes) -> None:
        try:
            self._process.stdin.write(data)
        except OSError:
            pass
        finally:  # the command may read its input to the end before it does anything
            try:
                self._process.stdin.close()
            except OSError:
                pass

    def _signal(self, number: int) -> None:
        try:
            os.killpg(self._process.pid, number)
        except OSError:
            pass

    def cancel(self) -> None:
        """Stop the command: interrupt its process group now, terminate and kill it later if needed."""
        if self._process is None or self._cancelled or self._process.poll() is not None:
            return
        for delay, number in zip(self._escalation, (signal.SIGTERM, signal.SIGKILL)):
            timer = threading.Timer(delay, self._signal, (number,))
            timer.daemon = True
            timer.start()
            self._timers.append(timer)
        self._cancelled = True  # only now: ``wait`` never sees a cancelled call without its timers
        self._items.put(("stopping", None))
        self._signal(signal.SIGINT)

    def wait(self) -> dict:
        """Wait for the command to end, pushing events to the sink; return its result."""
        emit = self._emitter.emit
        if self._process is None:
            emit("result", status="completed", exit_code=NOT_STARTED_EXIT_CODE)
            return {"status": "completed", "call_id": self.call_id, "exit_code": NOT_STARTED_EXIT_CODE,
                    "output": "", "stderr": NOT_STARTED_LINE}
        emit("progress", stage="started")
        data = {"stdout": bytearray(), "stderr": bytearray()}
        lines = {name: _Lines(self._markers[name]) for name in data}
        open_streams, code, deadline = 2, None, None
        while open_streams or code is None:
            try:  # once the command has ended, what it wrote is normally already here
                kind, value = self._items.get(timeout=None if deadline is None else max(0, deadline - time.monotonic()))
            except queue.Empty:
                break
            if kind == "exit":
                code, deadline = value, time.monotonic() + _OUTPUT_GRACE_SECONDS
            elif kind == "stopping":
                emit("progress", stage="stopping", reason="cancelled")
            elif value is None:
                open_streams -= 1
            else:
                data[kind] += value
                emit("progress", stage="output", stream=kind)
                for message in lines[kind].feed(value):
                    emit("readiness", message=message)
        for name in data:
            for message in lines[name].feed(b"\n"):
                emit("readiness", message=message)
        try:  # the later signals are only for processes the command left behind in its group
            os.killpg(self._process.pid, 0)
        except OSError:
            for timer in self._timers:
                timer.cancel()
        status, code = "cancelled" if self._cancelled else "completed", code if code >= 0 else 128 - code
        result = {"status": status, "call_id": self.call_id, "exit_code": code, "output": output_value(bytes(data["stdout"]))}
        if data["stderr"]:
            result["stderr"] = data["stderr"].decode("utf-8", errors="replace")
        if self._cancelled:
            result["uncertain"] = self._effect == "write"
        emit("result", status=status, exit_code=code)
        for timer in self._timers:  # a group that outlived the command gets its later signals before this returns
            timer.join()
        return result


class _Lines:
    """Finds readiness markers in a stream, one complete line at a time."""

    def __init__(self, markers):
        self._markers, self._pending = markers, ""
        self._decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")

    def feed(self, chunk: bytes) -> list[str]:
        *complete, self._pending = (self._pending + self._decoder.decode(chunk)).split("\n")
        return [message for line in complete for marker, message in self._markers if marker in line]


def _default_signals() -> None:
    # The command must be able to handle an interrupt even when the caller ignored it.
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
