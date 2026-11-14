"""Runtime child processes: launch, identity and group termination.

Every child is the leader of its own process group, so the group can be ended as
a unit. A child is identified by its PID, group ID and start time at full
precision; a restarted server signals a recorded group only when all of them
still match (see ``owned``), and otherwise signals nothing.
"""
import ctypes
import ctypes.util
import os
import signal
import subprocess
import sys
import time

# Never passed to a runtime: the runtimes use their own saved logins.
STRIPPED_ENV = ("OPENAI_API_KEY", "ANTHROPIC_API_KEY")

TERM_WAIT_SECONDS = 3.0
_IDENTITY_KEYS = ("pid", "pgid", "start_sec", "start_usec")


def clean_env(env) -> dict:
    return {key: value for key, value in env.items() if key not in STRIPPED_ENV}


class _BsdInfo(ctypes.Structure):
    """macOS ``struct proc_bsdinfo`` (``<sys/proc_info.h>``)."""
    _fields_ = [(name, ctypes.c_uint32) for name in (
        "pbi_flags", "pbi_status", "pbi_xstatus", "pbi_pid", "pbi_ppid", "pbi_uid", "pbi_gid",
        "pbi_ruid", "pbi_rgid", "pbi_svuid", "pbi_svgid", "rfu_1")] + [
        ("pbi_comm", ctypes.c_char * 16), ("pbi_name", ctypes.c_char * 32),
        ("pbi_nfiles", ctypes.c_uint32), ("pbi_pgid", ctypes.c_uint32), ("pbi_pjobc", ctypes.c_uint32),
        ("e_tdev", ctypes.c_uint32), ("e_tpgid", ctypes.c_uint32), ("pbi_nice", ctypes.c_int32),
        ("pbi_start_tvsec", ctypes.c_uint64), ("pbi_start_tvusec", ctypes.c_uint64)]


_PROC_PIDTBSDINFO = 3
_libproc = None


def identity(pid: int) -> dict | None:
    """``{pid, pgid, start_sec, start_usec}`` of a live process, or None when it cannot be read."""
    global _libproc
    if sys.platform != "darwin":
        return None
    if _libproc is None:
        _libproc = ctypes.CDLL(ctypes.util.find_library("proc") or "/usr/lib/libproc.dylib")
    info = _BsdInfo()
    size = ctypes.sizeof(info)
    if _libproc.proc_pidinfo(int(pid), _PROC_PIDTBSDINFO, ctypes.c_uint64(0), ctypes.byref(info), size) != size:
        return None
    if info.pbi_pid != pid:
        return None
    return {"pid": int(info.pbi_pid), "pgid": int(info.pbi_pgid),
            "start_sec": int(info.pbi_start_tvsec), "start_usec": int(info.pbi_start_tvusec)}


def owned(child) -> bool:
    """Whether the recorded ``child`` is still the same running process in the same group."""
    if not isinstance(child, dict) or set(child) != set(_IDENTITY_KEYS):
        return False
    if not all(type(child[key]) is int for key in _IDENTITY_KEYS) or child["pid"] <= 1 or child["pgid"] <= 1:
        return False
    return identity(child["pid"]) == child


def spawn(argv, cwd, env) -> subprocess.Popen:
    """Start ``argv`` as the leader of a new process group with text pipes."""
    return subprocess.Popen(argv, cwd=cwd, env=env, process_group=0,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, encoding="utf-8", errors="replace", bufsize=1)


def _signal_group(pgid: int, sig) -> None:
    try:
        os.killpg(pgid, sig)
    except (ProcessLookupError, PermissionError):
        pass  # already gone, or only an unreaped leader remains


def terminate(proc: subprocess.Popen) -> None:
    """End the group of a child this process started and still holds."""
    _signal_group(proc.pid, signal.SIGTERM)
    try:
        proc.wait(timeout=TERM_WAIT_SECONDS)
    except subprocess.TimeoutExpired:
        _signal_group(proc.pid, signal.SIGKILL)


def terminate_owned(child) -> bool:
    """End the group of a child left by an earlier server, only while ``owned`` holds."""
    if not owned(child):
        return False
    _signal_group(child["pgid"], signal.SIGTERM)
    deadline = time.monotonic() + TERM_WAIT_SECONDS
    while owned(child) and time.monotonic() < deadline:
        time.sleep(0.05)
    if owned(child):
        _signal_group(child["pgid"], signal.SIGKILL)
    return True
