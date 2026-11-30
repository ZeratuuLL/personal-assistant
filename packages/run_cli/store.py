"""The device job store: one owner-only folder per command run through ``run_cli``.

Audience: ``jobs``, ``supervisor`` and ``diagnostics``. Standard library only, so the
supervisor process starts quickly.

Location: ``~/Library/Application Support/Personal Assistant/run-cli/``, or the folder named
by ``PA_RUN_CLI_HOME`` (tests). Folders are created 0700 and files 0600.

A job folder ``jobs/<job id>/`` holds:

- ``meta.json``: entry id, launcher, working directory, the launcher's diagnostic markers
  and the creation time. It never holds the command's arguments or payload.
- ``stdout``, ``stderr``: what the command wrote, appended by the command itself.
- ``exit.json``: written once by the supervisor when the command ends
  (``exit_code``, ``cancelled``, ``finished_at``).
- ``cancel``: present once a cancel was requested.
- ``lock``: held with ``flock`` by the supervisor while it lives, so a job whose supervisor
  died without an exit record can be told apart from a running one.
- ``supervisor.log``: the supervisor's own output, normally empty.

Finished jobs are kept ``RETENTION_SECONDS`` and removed on the next submission.
"""
import fcntl
import json
import os
import re
import secrets
import shutil
import time
from pathlib import Path

HOME_ENV = "PA_RUN_CLI_HOME"
DEFAULT_HOME = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "run-cli"
RETENTION_SECONDS = 24 * 60 * 60

_JOB_ID = re.compile(r"j-[0-9a-f]{12}")
_DIR_MODE = 0o700
_FILE_MODE = 0o600


def home() -> Path:
    override = os.environ.get(HOME_ENV)
    return Path(override) if override else DEFAULT_HOME


def jobs_dir() -> Path:
    return home() / "jobs"


def is_job_id(job) -> bool:
    return isinstance(job, str) and _JOB_ID.fullmatch(job) is not None


def job_dir(job: str) -> Path:
    return jobs_dir() / job


def exists(job) -> bool:
    """Whether ``job`` is a kept job. Anything that is not a job identifier is not."""
    return is_job_id(job) and (job_dir(job) / "meta.json").is_file()


def list_jobs() -> list[str]:
    try:
        names = sorted(os.listdir(jobs_dir()))
    except OSError:
        return []
    return [name for name in names if exists(name)]


def create_job(meta: dict) -> str:
    """Create a job folder holding ``meta`` (plus ``job`` and ``created_at``); return the job id."""
    _owner_only_dir(home(), parents=True)
    _owner_only_dir(jobs_dir())
    while True:
        job = "j-" + secrets.token_hex(6)
        try:
            os.mkdir(job_dir(job), _DIR_MODE)
            break
        except FileExistsError:
            continue
    os.chmod(job_dir(job), _DIR_MODE)
    write_json(job_dir(job) / "meta.json", {**meta, "job": job, "created_at": time.time()})
    return job


def remove_job(job: str) -> None:
    shutil.rmtree(job_dir(job), ignore_errors=True)


def read_meta(job: str) -> dict | None:
    return read_json(job_dir(job) / "meta.json")


def read_exit(job: str) -> dict | None:
    return read_json(job_dir(job) / "exit.json")


def write_exit(job_folder: Path, exit_code: int, cancelled: bool) -> None:
    write_json(Path(job_folder) / "exit.json",
               {"exit_code": int(exit_code), "cancelled": bool(cancelled), "finished_at": time.time()})


def request_cancel(job: str) -> None:
    os.close(open_owner_only(job_dir(job) / "cancel"))


def cancel_requested(job_folder: Path) -> bool:
    return (Path(job_folder) / "cancel").exists()


def read_stream(job: str, stream: str) -> bytes:
    """The bytes the command has written so far to ``stdout`` or ``stderr``."""
    try:
        return (job_dir(job) / stream).read_bytes()
    except OSError:
        return b""


def open_owner_only(path: Path, append: bool = True) -> int:
    """Open ``path`` for writing, creating it 0600; return the file descriptor."""
    flags = os.O_WRONLY | os.O_CREAT | (os.O_APPEND if append else os.O_TRUNC)
    return os.open(path, flags, _FILE_MODE)


def acquire_lock(job: str) -> int:
    """Take the job's lock and return its descriptor, to hand to the supervisor."""
    descriptor = open_owner_only(job_dir(job) / "lock")
    fcntl.flock(descriptor, fcntl.LOCK_EX)
    return descriptor


def supervisor_gone(job: str) -> bool:
    """Whether no supervisor holds the job's lock any more."""
    try:
        descriptor = os.open(job_dir(job) / "lock", os.O_WRONLY)
    except OSError:
        return True
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return False
    finally:
        os.close(descriptor)
    return True


def prune(now: float | None = None) -> None:
    """Remove every job that finished, or was abandoned, more than the retention time ago."""
    cutoff = (time.time() if now is None else now) - RETENTION_SECONDS
    for job in list_jobs():
        record = read_exit(job)
        if record is not None:
            ended = record.get("finished_at", 0)
        elif supervisor_gone(job):
            ended = (read_meta(job) or {}).get("created_at", 0)
        else:
            continue
        if ended < cutoff:
            remove_job(job)


def read_json(path: Path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def write_json(path: Path, document) -> None:
    """Write ``document`` to ``path`` (0600) so a reader sees the old file or the whole new one."""
    path = Path(path)
    partial = path.with_name(path.name + ".partial")
    descriptor = open_owner_only(partial, append=False)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(document, handle)
    os.replace(partial, path)


def _owner_only_dir(path: Path, parents: bool = False) -> None:
    if not path.is_dir():
        path.mkdir(mode=_DIR_MODE, parents=parents, exist_ok=True)
    os.chmod(path, _DIR_MODE)
