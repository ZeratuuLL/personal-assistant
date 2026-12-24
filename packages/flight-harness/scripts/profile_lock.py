"""Hold a device profile lock until the calling process closes its pipe.

No credentials pass through this helper. flock is released by the kernel on
exit, including SIGKILL; the PID is diagnostic metadata, never a stale-lock guess.
The stable lock file must not be unlinked while other processes may use it.

Usage: profile_lock.py PATH PID [--wait-ms N] [--hold-ms N] [--yield-to PATH]
       [--refuse-if-held PATH] [--shared]

With no options it tries once and answers LOCKED or BUSY (the profile locks).
The options serve the Chrome front-tab turns (domain_api/front-turn.ts):
- --wait-ms: retry the non-blocking attempt every 100 ms until then, then BUSY.
  A closed pipe while waiting ends the wait quietly.
- --hold-ms: once held, release by exiting at that limit and answer EXPIRED.
- --yield-to: before each attempt, test that lock without blocking; while it is
  held, skip the attempt. Tested again once taken: held by then, the lock is
  given back and the wait goes on.
- --refuse-if-held: once held, test that lock without blocking; if it is held,
  release at once and answer HELD.
- --shared: take a shared lock (several holders), for a priority claim.
"""
import fcntl
import json
import os
import select
import stat
import sys
import time

STEP_SECONDS = 0.1


def opened(path):
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    lock = os.fdopen(fd, "r+")
    info = os.fstat(lock.fileno())
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
        lock.close()
        raise ValueError("Invalid lock")
    os.fchmod(lock.fileno(), 0o600)
    return lock


def held(path):
    """Whether another process holds the lock at `path` (tested without blocking)."""
    with opened(path) as probe:
        try:
            fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        fcntl.flock(probe, fcntl.LOCK_UN)
        return False


def options(words):
    known = {"--wait-ms": int, "--hold-ms": int, "--yield-to": str, "--refuse-if-held": str}
    values, index = {}, 0
    while index < len(words):
        word = words[index]
        if word == "--shared":
            values[word] = True
            index += 1
        elif word in known and index + 1 < len(words):
            values[word] = known[word](words[index + 1])
            index += 2
        else:
            raise ValueError("Invalid option")
    return values


def closed_within(seconds):
    """Waits up to `seconds` on the parent's pipe; True once it is closed."""
    ready, _, _ = select.select([sys.stdin.buffer], [], [], max(0, seconds))
    if not ready:
        return False
    return os.read(sys.stdin.buffer.fileno(), 4096) == b""


try:
    given = options(sys.argv[3:])
    mode = fcntl.LOCK_SH if given.get("--shared") else fcntl.LOCK_EX
    with opened(sys.argv[1]) as lock:
        end = time.monotonic() + given.get("--wait-ms", 0) / 1000
        while True:
            yielding = "--yield-to" in given and held(given["--yield-to"])
            if not yielding:
                try:
                    fcntl.flock(lock, mode | fcntl.LOCK_NB)
                except BlockingIOError:
                    pass
                else:
                    # A claim set between the test and the take still wins: give
                    # the lock back and keep waiting.
                    if "--yield-to" in given and held(given["--yield-to"]):
                        fcntl.flock(lock, fcntl.LOCK_UN)
                    else:
                        break
            if time.monotonic() >= end:
                print("BUSY", flush=True)
                sys.exit(4)
            if closed_within(min(STEP_SECONDS, end - time.monotonic())):
                sys.exit(5)
        if "--refuse-if-held" in given and held(given["--refuse-if-held"]):
            print("HELD", flush=True)
            sys.exit(6)
        if mode == fcntl.LOCK_EX:
            lock.seek(0)
            lock.truncate()
            json.dump({"version": 1, "ownerPid": int(sys.argv[2])}, lock)
            lock.flush()
        print("LOCKED", flush=True)
        if "--hold-ms" not in given:
            sys.stdin.buffer.read()
        else:
            limit = time.monotonic() + given["--hold-ms"] / 1000
            while not closed_within(limit - time.monotonic()):
                if time.monotonic() >= limit:
                    print("EXPIRED", flush=True)
                    break
except SystemExit:
    raise
except Exception:
    # Do not emit interpreter tracebacks or caller-controlled paths.
    print("ERROR", flush=True)
    sys.exit(12)
