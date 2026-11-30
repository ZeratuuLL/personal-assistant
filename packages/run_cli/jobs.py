"""Jobs: start a command under a supervisor, wait, report status, cancel.

Audience: ``backend``. Every command run through ``run_cli`` is a job in the device store
(``store``); a caller that gets its answer within the wait limit simply never sees the id.

- ``submit`` prunes expired jobs, creates the job folder and starts the detached
  supervisor (new session; standard input is a pipe that carries the job description and
  is closed, standard output and error go to the job's ``supervisor.log``). The command's
  arguments and payload travel through that pipe only and are never written to disk.
- ``wait`` polls for the exit record.
- ``result`` builds the Completed, Running or Cancelled result from what the store holds,
  so a repeated status request gives the same answer while the job is kept.
- ``cancel`` records the request (the supervisor then interrupts the command's process
  group and escalates), waits briefly and reports Cancelled.

A job whose supervisor died without an exit record is reported as Completed with exit
code 1 and one line on ``stderr``, rather than as running forever.
"""
import json
import os
import subprocess
import sys
import time
from dataclasses import dataclass

from . import WAIT_LIMIT_SECONDS, results, store
from .catalog import DEFAULT_REPO_ROOT

CANCEL_WAIT_SECONDS = 5
TERMINATE_AFTER_SECONDS = 15
KILL_AFTER_SECONDS = 30
ABANDONED_EXIT_CODE = 1
ABANDONED_LINE = "run_cli: the job stopped without recording an exit status."
NOT_STARTED_LINE = "run_cli: the command could not be started."
_POLL_SECONDS = 0.05

_supervisors: list[subprocess.Popen] = []


@dataclass(frozen=True)
class Timings:
    """The documented time limits, in seconds. Tests shorten them."""
    wait_limit: float = WAIT_LIMIT_SECONDS
    cancel_wait: float = CANCEL_WAIT_SECONDS
    terminate_after: float = TERMINATE_AFTER_SECONDS
    kill_after: float = KILL_AFTER_SECONDS


def submit(argv: list[str], cwd: str, payload: dict | None, meta: dict, timings: Timings = Timings()) -> str:
    """Start ``argv`` in ``cwd`` exactly once under a new supervisor; return the job id.

    ``payload``, when given, is written to the command's standard input as JSON.
    ``meta`` is stored with the job (entry id, launcher, diagnostic markers).
    Raises ``OSError`` when the supervisor cannot be started; the job is then removed.
    """
    store.prune()
    _supervisors[:] = [process for process in _supervisors if process.poll() is None]
    job = store.create_job({**meta, "cwd": str(cwd)})
    folder = store.job_dir(job)
    lock = store.acquire_lock(job)
    log = store.open_owner_only(folder / "supervisor.log")
    spec = {
        "job_dir": str(folder), "argv": list(argv), "cwd": str(cwd),
        "payload": None if payload is None else json.dumps(payload),
        "lock_fd": lock, "terminate_after": timings.terminate_after, "kill_after": timings.kill_after,
    }
    try:
        process = subprocess.Popen(
            [sys.executable, "-m", "packages.run_cli.supervisor"], cwd=str(DEFAULT_REPO_ROOT),
            stdin=subprocess.PIPE, stdout=log, stderr=log, start_new_session=True, pass_fds=(lock,))
    except OSError:
        store.remove_job(job)
        raise
    finally:
        os.close(log)
        os.close(lock)
    try:
        process.stdin.write(json.dumps(spec).encode("utf-8"))
        process.stdin.close()
    except OSError:
        pass  # the supervisor died at once; the job then reads as abandoned
    _supervisors.append(process)
    return job


def wait(job: str, seconds: float) -> bool:
    """Wait up to ``seconds`` for the job to end; return whether it has."""
    deadline = time.monotonic() + seconds
    while True:
        if _exit_record(job) is not None:
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(_POLL_SECONDS)


def result(job: str, through_job: bool) -> dict:
    """The job's current result. ``through_job`` adds the id to a Completed result."""
    record = _exit_record(job)
    output = output_value(store.read_stream(job, "stdout"))
    stderr = _text(store.read_stream(job, "stderr"))
    cancel_requested = store.cancel_requested(store.job_dir(job))
    if record is None:
        if cancel_requested:
            return results.cancelled(job, output, stderr)
        return results.running(job, output, stderr)
    if record.get("cancelled"):
        return results.cancelled(job, output, stderr)
    if record.get("abandoned"):
        if cancel_requested:
            return results.cancelled(job, output, stderr)
        stderr = stderr + ("" if not stderr or stderr.endswith("\n") else "\n") + ABANDONED_LINE
    return results.completed(record["exit_code"], output, stderr, job if through_job else None)


def status(job) -> dict:
    """Job status; an unknown job is REJ-P(``job``)."""
    if not store.exists(job):
        return results.invalid_parameter("job")
    return result(job, through_job=True)


def cancel(job, timings: Timings = Timings()) -> dict:
    """Job cancel; an unknown job is REJ-P(``job``). A job that already ended keeps its result."""
    if not store.exists(job):
        return results.invalid_parameter("job")
    if _exit_record(job) is None:
        store.request_cancel(job)
        wait(job, timings.cancel_wait)
    return result(job, through_job=True)


def output_value(data: bytes):
    """Standard output as the caller sees it: a JSON value when it is one JSON document, else text."""
    text = _text(data)
    try:
        return json.loads(text, parse_constant=_not_json)
    except ValueError:
        return text


def _exit_record(job: str) -> dict | None:
    record = store.read_exit(job)
    if record is None and store.supervisor_gone(job):
        # The supervisor may have written the record just before it released the lock.
        record = store.read_exit(job) or {"exit_code": ABANDONED_EXIT_CODE, "abandoned": True}
    return record


def _text(data: bytes) -> str:
    return data.decode("utf-8", errors="replace")


def _not_json(name):
    raise ValueError(f"{name} is not JSON")
