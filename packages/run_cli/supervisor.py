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
3. writes ``exit.json`` when the command itself ends. A command that could not be started
   is recorded as exit code 127 with one line on ``stderr``; one ended by a signal as
   128 plus the signal number;
4. after a cancel, stays until the command's process group is empty or the kill has been
   sent, so processes the command started cannot outlive the escalation. Without a
   cancel, processes the command left behind are not touched.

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

    cancel_at, steps = _watch(child, job_folder, spec["terminate_after"], spec["kill_after"])
    code = child.returncode
    store.write_exit(job_folder, code if code >= 0 else 128 - code, cancelled=cancel_at is not None)
    _finish_group(child.pid, cancel_at, steps)


def _watch(child, job_folder: Path, terminate_after: float, kill_after: float):
    """Wait for the command itself to end, escalating once a cancel is requested.

    Returns when the cancel was seen (``None`` when it never was) and the signals not yet
    sent, as (seconds after the cancel, signal).
    """
    steps = []
    cancel_at = None
    while child.poll() is None:
        if cancel_at is None and store.cancel_requested(job_folder):
            cancel_at = time.monotonic()
            steps = [(0, signal.SIGINT), (terminate_after, signal.SIGTERM), (kill_after, signal.SIGKILL)]
        while steps and time.monotonic() - cancel_at >= steps[0][0]:
            _signal_group(child.pid, steps.pop(0)[1])
        time.sleep(_POLL_SECONDS)
    return cancel_at, steps


def _finish_group(group: int, cancel_at, steps: list) -> None:
    """After a cancelled command has ended, keep escalating while its process group has members.

    The exit record is already written, so the job reads as Cancelled meanwhile. The
    remaining signals go out at their original times; this returns as soon as the group is
    empty, or right after the kill is sent, whichever comes first.
    """
    while steps and _signal_group(group, 0):
        if time.monotonic() - cancel_at >= steps[0][0]:
            _signal_group(group, steps.pop(0)[1])
        else:
            time.sleep(_POLL_SECONDS)


def _signal_group(group: int, signal_number: int) -> bool:
    """Signal the process group (0 only probes it); return whether it still has a member."""
    try:
        os.killpg(group, signal_number)
    except ProcessLookupError:
        return False
    except OSError:
        pass
    return True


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
