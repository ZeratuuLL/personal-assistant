"""Hold a device profile lock until the calling process closes its pipe.

No credentials pass through this helper. flock is released by the kernel on
exit, including SIGKILL; the PID is diagnostic metadata, never a stale-lock guess.
The stable lock file must not be unlinked while other processes may use it.
"""
import fcntl
import json
import os
import stat
import sys

try:
    fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, "r+") as lock:
        info = os.fstat(lock.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
            raise ValueError("Invalid lock")
        os.fchmod(lock.fileno(), 0o600)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("BUSY", flush=True)
            sys.exit(4)
        lock.seek(0)
        lock.truncate()
        json.dump({"version": 1, "ownerPid": int(sys.argv[2])}, lock)
        lock.flush()
        print("LOCKED", flush=True)
        sys.stdin.buffer.read()
except Exception:
    # Do not emit interpreter tracebacks or caller-controlled paths.
    print("ERROR", flush=True)
    sys.exit(12)
