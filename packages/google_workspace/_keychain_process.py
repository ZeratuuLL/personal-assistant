"""Deadline-bounded private subprocess transport for a native keyring call."""
from __future__ import annotations

import errno
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

from .errors import GoogleError
from .transport import Deadline, MAX_OAUTH_RESPONSE, _parse_json

MAX_PROTOCOL_BYTES = MAX_OAUTH_RESPONSE + 4096
MAX_STDERR_BYTES = 8192
MAX_NATIVE_SECONDS = 30
# OS runtime and approved native secure-store connection settings only.
_ENV_KEYS = frozenset({"HOME", "SYSTEMROOT", "WINDIR", "LOCALAPPDATA", "APPDATA", "USERPROFILE",
                       "HOMEDRIVE", "HOMEPATH", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"})


def _error(code="KEYCHAIN_ERROR"):
    message = {
        "KEYCHAIN_TIMEOUT": "Secure credential storage did not respond within its deadline. Unlock the OS credential store and retry; existing selected credentials were preserved.",
        "KEYCHAIN_CANCELLED": "Secure credential access was cancelled. Existing selected credentials were preserved; retry when ready.",
    }.get(code, "Secure credential storage could not complete safely. Unlock the OS credential store and retry; any uncertain candidate has been preserved.")
    return GoogleError(code, message)


def _environment(environ=None):
    source = os.environ if environ is None else environ
    return {name: value for name, value in source.items() if name.upper() in _ENV_KEYS}


def _command():
    root = Path(__file__).resolve().parents[2]
    # -I ignores ambient Python paths and user site packages; the only added
    # import root is this fixed, repository-owned helper location.
    program = (
        "import sys; "
        f"sys.path.insert(0, {str(root)!r}); "
        "from packages.google_workspace._keychain_helper import main; "
        "raise SystemExit(main())"
    )
    return [sys.executable, "-I", "-B", "-X", "utf8", "-c", program]


def _kill_and_reap(process, ends):
    """Only the owned process/group; all waits fit the reserved allowance."""
    if os.name == "nt":
        # CREATE_NEW_PROCESS_GROUP does not give Windows a killpg primitive.
        # taskkill is fixed to the OS executable and this owned PID only.
        system_root = os.environ.get("SystemRoot") or os.environ.get("SYSTEMROOT")
        remaining = ends - time.monotonic()
        if system_root and remaining > 0:
            try:
                subprocess.run([str(Path(system_root) / "System32" / "taskkill.exe"), "/T", "/F", "/PID", str(process.pid)],
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               timeout=max(.001, remaining / 2), check=False)
            except (OSError, subprocess.TimeoutExpired):
                pass
    else:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except OSError:
            pass
    if process.poll() is None:
        try:
            process.kill()
        except OSError:
            pass
    remaining = max(0, ends - time.monotonic())
    try:
        process.wait(timeout=remaining)
    except subprocess.TimeoutExpired:
        return False
    return True


def _finish_pipes(process, ends):
    # SIGKILL delivery to descendants is asynchronous. EOF on their inherited
    # pipes confirms closure without waiting indefinitely for orphan reaping.
    pending = [stream for stream in (process.stdout, process.stderr) if not stream.closed]
    interrupted = False
    while pending and time.monotonic() < ends:
        for stream in pending[:]:
            try:
                chunk = os.read(stream.fileno(), 8192)
            except OSError as error:
                if _would_block(error):
                    continue
                chunk = b""
            if not chunk:
                pending.remove(stream)
        if pending:
            try:
                time.sleep(min(.005, max(0, ends - time.monotonic())))
            except KeyboardInterrupt:
                interrupted = True  # Finish owned-process teardown before returning cancellation.
    for stream in (process.stdin, process.stdout, process.stderr):
        stream.close()
    if interrupted:
        # The caller must see cancellation, not the error this teardown followed: a cancelled write
        # must not go on to credential cleanup.
        raise KeyboardInterrupt


def _would_block(error):
    return isinstance(error, BlockingIOError) or error.errno in {errno.EAGAIN, errno.EWOULDBLOCK} or getattr(error, "winerror", None) == 232


def run_helper(value: dict, deadline: Deadline) -> dict:
    """Run one helper; no timeout reset, retries, shell or disk credentials."""
    from .credentials import reject_ambient

    reject_ambient()
    budget = min(MAX_NATIVE_SECONDS, deadline.remaining())
    ends = time.monotonic() + budget
    active_ends = ends - min(2, budget / 3)
    try:
        request = json.dumps(value, separators=(",", ":")).encode()
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise _error() from None
    if len(request) > MAX_PROTOCOL_BYTES:
        raise _error()
    process = None
    try:
        with tempfile.TemporaryDirectory(prefix="pa-google-keychain-") as directory:
            # The child cannot discover checkout dotenv/config files in cwd.
            # TemporaryDirectory contains no payload or other credential file.
            deadline.check()
            if time.monotonic() >= active_ends:
                raise _error("KEYCHAIN_TIMEOUT")
            process = subprocess.Popen(
                _command(), cwd=directory, env=_environment(), stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0,
                close_fds=True, start_new_session=os.name != "nt",
                creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
            )
            streams = [process.stdin, process.stdout, process.stderr]
            for stream in streams:
                # Python 3.12 supports nonblocking pipe handles on Windows too.
                os.set_blocking(stream.fileno(), False)
            sent = 0
            output = bytearray()
            stderr_size = 0
            open_reads = {process.stdout: False, process.stderr: True}
            try:
                while True:
                    deadline.check()
                    if time.monotonic() >= active_ends:
                        raise _error("KEYCHAIN_TIMEOUT")
                    progressed = False
                    if not process.stdin.closed:
                        try:
                            count = os.write(process.stdin.fileno(), request[sent:sent + 4096])
                            sent += count
                            progressed = count > 0
                        except OSError as error:
                            if not _would_block(error):
                                raise _error() from None
                        if sent == len(request):
                            process.stdin.close()
                    for stream, is_stderr in tuple(open_reads.items()):
                        try:
                            chunk = os.read(stream.fileno(), 8192)
                        except OSError as error:
                            if _would_block(error):
                                continue
                            raise _error() from None
                        if not chunk:
                            stream.close()
                            del open_reads[stream]
                            progressed = True
                            continue
                        progressed = True
                        if is_stderr:
                            stderr_size += len(chunk)
                            if stderr_size > MAX_STDERR_BYTES:
                                raise _error()
                        else:
                            if len(output) + len(chunk) > MAX_PROTOCOL_BYTES:
                                raise _error()
                            output.extend(chunk)
                    status = process.poll()
                    if status is not None and not open_reads:
                        if status != 0 or not process.stdin.closed:
                            raise _error()
                        break
                    if not progressed:
                        time.sleep(min(.005, max(0, active_ends - time.monotonic())))
                try:
                    result = _parse_json(bytes(output))
                except (GoogleError, ValueError, UnicodeError, RecursionError):
                    raise _error() from None
                if not isinstance(result, dict):
                    raise _error()
                deadline.check()
                return result
            finally:
                # Reaping precedes closing parent pipe handles and reporting an
                # uncertain write. Descendants holding pipes cannot extend wait.
                if not _kill_and_reap(process, ends):
                    raise _error()
                _finish_pipes(process, ends)
    except KeyboardInterrupt:
        raise _error("KEYCHAIN_CANCELLED") from None
    except GoogleError:
        raise
    except (OSError, ValueError, UnicodeError, RecursionError):
        raise _error() from None
    finally:
        # Also cover failures between Popen and installing the inner cleanup.
        if process is not None:
            if process.poll() is None:
                _kill_and_reap(process, ends)
            for stream in (process.stdin, process.stdout, process.stderr):
                stream.close()
