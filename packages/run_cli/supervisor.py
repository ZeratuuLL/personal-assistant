"""The supervisor: a detached process that runs one command and records how it ended.

Audience: ``jobs``, which starts it as ``python -m packages.run_cli.supervisor``.

``jobs`` starts the supervisor in a new session with all three standard streams
redirected, so it outlives the request that started it and holds none of the caller's
pipes. Its standard input carries one JSON object and is then closed::

    {"job_dir": PATH, "argv": [...], "cwd": PATH, "payload": TEXT or null,
     "lock_fd": N, "terminate_after": SECONDS, "kill_after": SECONDS}

The supervisor then:

1. starts ``argv`` once, in ``cwd``, as the leader of its own session and process group,
   with standard output and error appended straight to the job's ``stdout`` and ``stderr``
   files. Standard input is ``payload`` when there is one and empty otherwise;
2. watches for the job's ``cancel`` file. When it appears the group gets an interrupt,
   then a terminate ``terminate_after`` seconds later, then a kill at ``kill_after``;
3. writes ``exit.json`` when the command ends. A command that could not be started is
   recorded as exit code 127 with one line on ``stderr``; one ended by a signal as
   128 plus the signal number.

``lock_fd`` is the job's lock, already held; keeping it open marks the supervisor alive.
"""
import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

from . import store

NOT_STARTED_EXIT_CODE = 127
NOT_STARTED_LINE = "run_cli: the launcher could not be started.\n"
_POLL_SECONDS = 0.05


def main() -> int:
    spec = json.loads(sys.stdin.buffer.read())
    run(spec)
    return 0


def run(spec: dict) -> None:
    job_folder = Path(spec["job_dir"])
    payload = spec.get("payload")
    stdout = store.open_owner_only(job_folder / "stdout")
    stderr = store.open_owner_only(job_folder / "stderr")
    try:
        child = subprocess.Popen(
            spec["argv"], cwd=spec["cwd"],
            stdin=subprocess.DEVNULL if payload is None else subprocess.PIPE,
            stdout=stdout, stderr=stderr,
            start_new_session=True, preexec_fn=_default_signals)
    except OSError:
        os.write(stderr, NOT_STARTED_LINE.encode())
        store.write_exit(job_folder, NOT_STARTED_EXIT_CODE, cancelled=False)
        return
    finally:
        os.close(stdout)
        os.close(stderr)
    if payload is not None:
        threading.Thread(target=_feed, args=(child.stdin, payload.encode("utf-8")), daemon=True).start()

    cancelled = _watch(child, job_folder, spec["terminate_after"], spec["kill_after"])
    code = child.returncode
    store.write_exit(job_folder, code if code >= 0 else 128 - code, cancelled=cancelled)


def _watch(child, job_folder: Path, terminate_after: float, kill_after: float) -> bool:
    """Wait for the command to end, escalating once a cancel is requested; return whether one was."""
    steps = []  # the signals still to send, as (seconds after the cancel, signal)
    cancel_at = None
    while child.poll() is None:
        if cancel_at is None and store.cancel_requested(job_folder):
            cancel_at = time.monotonic()
            steps = [(0, signal.SIGINT), (terminate_after, signal.SIGTERM), (kill_after, signal.SIGKILL)]
        while steps and time.monotonic() - cancel_at >= steps[0][0]:
            _signal_group(child.pid, steps.pop(0)[1])
        time.sleep(_POLL_SECONDS)
    return cancel_at is not None


def _signal_group(group: int, signal_number: int) -> None:
    try:
        os.killpg(group, signal_number)
    except OSError:
        pass


def _default_signals() -> None:
    # The command must be able to handle an interrupt even when the caller ignored it.
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    signal.signal(signal.SIGTERM, signal.SIG_DFL)


def _feed(pipe, data: bytes) -> None:
    try:
        pipe.write(data)
        pipe.close()
    except OSError:
        pass


if __name__ == "__main__":
    sys.exit(main())
