"""Model catalogs: which models, with which efforts, a runtime offers for a new selection.

A catalog is read from the runtime itself and never from a file another program
left behind. ``Catalogs.get(name)`` answers, for one runtime description::

    {"runtime": name, "status": "ok" | "unavailable" | "unsupported", "reason": ..., "models": [...]}

- ``ok``: ``models`` is the whole catalog, each ``{id, label, resolved_id, efforts,
  default_effort}``. ``efforts`` is null when the runtime did not say which efforts
  the model takes; nothing is filled in from another model or a runtime-wide list.
- ``unavailable``: the catalog could not be read, and ``reason`` is one of
  ``REASONS``. ``models`` is empty.
- ``unsupported``: the description offers no catalog at all. ``reason`` is null.

How a catalog is obtained belongs to the description (see ``runtimes.base``): a
``catalog_probe()`` that talks to the installed runtime, or a fixed ``catalog``
that a stand-in description declares. This module knows no vendor format. For a
probe it owns the process and its limits:

- the runtime starts in its own process group with the server's environment minus
  the API keys (``procs.clean_env``), so it uses its native login;
- one deadline (``DEADLINE_SECONDS``) covers the whole exchange, and output beyond
  ``MAX_OUTPUT_CHARS`` ends it;
- stdin stays open until the probe has its result; then the process group is
  ended, whatever the outcome, before the answer is returned;
- one probe per runtime runs at a time: requests arriving meanwhile wait for it
  and share its answer;
- an ``ok`` answer is kept in memory for ``FRESH_SECONDS`` and a failed one for
  ``FAILED_SECONDS``; ``refresh=True`` asks the runtime again.

Nothing read from a runtime is written to disk or to the log. A catalog entry is
checked before it is passed on (``_clean``), a catalog with a malformed entry is
refused whole, and a failure is reported only as one of the fixed ``REASONS``.
"""
import os
import queue
import shutil
import subprocess
import threading
import time
import unicodedata

from . import procs
from .runtimes.base import CATALOG_PROBE_REASONS, CatalogFailed, CatalogModel

REASONS = ("runtime_not_installed", "runtime_not_logged_in", "catalog_timeout", "catalog_failed")

DEADLINE_SECONDS = 15.0
FRESH_SECONDS = 600.0
FAILED_SECONDS = 30.0
MAX_OUTPUT_CHARS = 16 << 20   # everything a probe's process may print before it is given up
STDERR_KEPT_CHARS = 65536
MAX_MODELS = 500
MAX_ID_CHARS = 200
MAX_LABEL_CHARS = 200
MAX_EFFORTS = 32
MAX_EFFORT_CHARS = 40
REAP_SECONDS = 2.0

_OVERFLOW = object()


def _answer(runtime: str, status: str, reason: str | None = None, models: list[dict] | None = None) -> dict:
    return {"runtime": runtime, "status": status, "reason": reason, "models": models or []}


def _unavailable(runtime: str, reason: str) -> dict:
    return _answer(runtime, "unavailable", reason if reason in REASONS else "catalog_failed")


def _plain(char: str) -> bool:
    """Whether a character is visible text or an ordinary space."""
    return char == " " or unicodedata.category(char)[0] not in "CZ"


def _token(value, limit: int) -> str:
    """A value later given back to the runtime, exactly as it listed it; ``ValueError`` for anything
    but a bounded run of visible characters that cannot be taken for a command-line option."""
    if (not isinstance(value, str) or not 0 < len(value) <= limit or value != value.strip()
            or value.startswith("-") or not all(map(_plain, value))):
        raise ValueError("malformed catalog value")
    return value


def _shown(value, limit: int) -> str | None:
    """Text that is only displayed and searched: made plain and bounded, None when there is none."""
    if not isinstance(value, str):
        return None
    text = " ".join("".join(char if _plain(char) else " " for char in value).split())[:limit].strip()
    return text or None


def _clean(models) -> list[dict]:
    """The catalog as passed on; ``ValueError`` or ``TypeError`` for a malformed one.

    An id or effort that is not a clean value refuses the whole catalog, because a
    partial one would silently hide choices. A repeated id keeps its first entry.
    """
    cleaned: dict[str, dict] = {}
    for model in models:
        if not isinstance(model, CatalogModel) or len(cleaned) >= MAX_MODELS:
            raise ValueError("malformed catalog")
        model_id = _token(model.id, MAX_ID_CHARS)
        efforts = model.efforts
        if efforts is not None:
            if isinstance(efforts, str) or len(efforts) > MAX_EFFORTS:
                raise ValueError("malformed catalog efforts")
            efforts = list(dict.fromkeys(_token(effort, MAX_EFFORT_CHARS) for effort in efforts))
        default = model.default_effort
        cleaned.setdefault(model_id, {
            "id": model_id,
            "label": _shown(model.label, MAX_LABEL_CHARS) or model_id,
            "resolved_id": _shown(model.resolved_id, MAX_ID_CHARS),
            "efforts": efforts,
            # A default the model does not list is not a choice, so it is not passed on.
            "default_effort": default if efforts and isinstance(default, str) and default in efforts else None,
        })
    return list(cleaned.values())


def _read_lines(stream, lines: queue.Queue) -> None:
    """Pass on stdout lines until the stream ends or the output limit is reached."""
    budget = MAX_OUTPUT_CHARS
    try:
        while budget > 0:
            line = stream.readline(budget)
            if not line:
                break
            budget -= len(line)
            lines.put(line)
        else:
            lines.put(_OVERFLOW)
    except (OSError, ValueError):
        pass  # the pipe was closed under the reader; the end marker says the rest
    finally:
        lines.put(None)


def _keep_tail(stream, tail: list[str]) -> None:
    kept = 0
    try:
        while line := stream.readline(STDERR_KEPT_CHARS):
            tail.append(line)
            kept += len(line)
            while kept > STDERR_KEPT_CHARS and len(tail) > 1:
                kept -= len(tail.pop(0))
    except (OSError, ValueError):
        pass


def _write(proc, lines) -> None:
    try:
        for line in lines:
            proc.stdin.write(line + "\n")
        proc.stdin.flush()
    except (OSError, ValueError):
        pass  # the process stopped reading; the end of its output decides the answer


class _Flight:
    def __init__(self):
        self.done = threading.Event()
        self.answer: dict | None = None


class Catalogs:
    def __init__(self, lookup, cwd: str, *, deadline: float | None = None, fresh: float | None = None,
                 failed: float | None = None, clock=time.monotonic):
        self.lookup = lookup            # runtime name -> description or None
        self.cwd = cwd                  # where a probed runtime starts: the same folder its turns run in
        self.deadline = DEADLINE_SECONDS if deadline is None else deadline
        self.fresh = FRESH_SECONDS if fresh is None else fresh
        self.failed = FAILED_SECONDS if failed is None else failed
        self.clock = clock              # times the cache only; the deadline always runs on real time
        self._guard = threading.Lock()
        self._cache: dict[str, tuple[float, dict]] = {}   # runtime name -> (kept until, answer)
        self._flights: dict[str, _Flight] = {}
        self._procs: set = set()
        self._closed = False

    def get(self, name: str, refresh: bool = False) -> dict | None:
        """The catalog answer for a runtime name; None when there is no such runtime.

        A kept answer is returned while it is fresh unless ``refresh`` is set. A probe
        already running for this runtime is joined either way, never doubled.
        """
        runtime = self.lookup(name) if isinstance(name, str) else None
        if runtime is None:
            return None
        fixed = getattr(runtime, "catalog", None)
        if fixed is not None:
            try:
                return _answer(runtime.name, "ok", models=_clean(fixed))
            except (ValueError, TypeError):
                return _unavailable(runtime.name, "catalog_failed")
        factory = getattr(runtime, "catalog_probe", None)
        if factory is None:
            return _answer(runtime.name, "unsupported")
        with self._guard:
            kept = self._cache.get(runtime.name)
            if kept and not refresh and self.clock() < kept[0]:
                return kept[1]
            flight = self._flights.get(runtime.name)
            leads = flight is None
            if leads:
                flight = self._flights[runtime.name] = _Flight()
        if not leads:
            flight.done.wait(self.deadline + procs.TERM_WAIT_SECONDS + 2 * REAP_SECONDS)
            return flight.answer or _unavailable(runtime.name, "catalog_timeout")
        answer = _unavailable(runtime.name, "catalog_failed")
        try:
            answer = self._probe(runtime, factory)
        finally:
            with self._guard:
                self._cache[runtime.name] = (
                    self.clock() + (self.fresh if answer["status"] == "ok" else self.failed), answer)
                del self._flights[runtime.name]
            flight.answer = answer
            flight.done.set()
        return answer

    def shutdown(self) -> None:
        """End every probe process still running; called once as the server stops."""
        with self._guard:
            self._closed = True
            running = list(self._procs)
        for proc in running:
            procs.terminate(proc)

    def _probe(self, runtime, factory) -> dict:
        executable = shutil.which(runtime.executable)
        if not executable:
            return _unavailable(runtime.name, "runtime_not_installed")
        ends_at = time.monotonic() + self.deadline
        try:
            probe = factory()
            argv = [executable, *probe.argv()]
            with self._guard:
                if self._closed:
                    return _unavailable(runtime.name, "catalog_failed")
                proc = procs.spawn(argv, self.cwd, procs.clean_env(os.environ))
                self._procs.add(proc)
        except Exception:
            return _unavailable(runtime.name, "catalog_failed")
        lines: queue.Queue = queue.Queue()
        stderr_tail: list[str] = []
        threads = [threading.Thread(target=_read_lines, args=(proc.stdout, lines), daemon=True),
                   threading.Thread(target=_keep_tail, args=(proc.stderr, stderr_tail), daemon=True)]
        for thread in threads:
            thread.start()
        try:
            return self._exchange(runtime.name, probe, proc, lines, stderr_tail, ends_at)
        except CatalogFailed as failure:
            return _unavailable(runtime.name, failure.reason if failure.reason in CATALOG_PROBE_REASONS
                                else "catalog_failed")
        except Exception:
            return _unavailable(runtime.name, "catalog_failed")  # the probe could not read what it was given
        finally:
            self._end(proc, threads)

    def _exchange(self, name: str, probe, proc, lines: queue.Queue, stderr_tail: list[str], ends_at: float) -> dict:
        _write(proc, probe.open())
        while True:
            models = probe.result()
            if models is not None:
                return _answer(name, "ok", models=_clean(models))
            left = ends_at - time.monotonic()
            if left <= 0:  # checked every round, so a process that keeps printing cannot outlast it
                return _unavailable(name, "catalog_timeout")
            try:
                line = lines.get(timeout=left)
            except queue.Empty:
                return _unavailable(name, "catalog_timeout")
            if line is _OVERFLOW:
                return _unavailable(name, "catalog_failed")
            if line is None:  # the output ended without a result; how the process ended names the reason
                try:
                    exit_code = proc.wait(timeout=max(0.0, min(REAP_SECONDS, ends_at - time.monotonic())))
                except subprocess.TimeoutExpired:
                    exit_code = None
                reason = probe.failure(exit_code, "".join(stderr_tail))
                return _unavailable(name, reason if reason in CATALOG_PROBE_REASONS else "catalog_failed")
            _write(proc, probe.read(line.rstrip("\r\n")))

    def _end(self, proc, threads) -> None:
        """Close the exchange and end the whole process group before the answer goes out."""
        try:
            proc.stdin.close()
        except (OSError, ValueError):
            pass
        procs.terminate(proc)
        try:
            proc.wait(timeout=REAP_SECONDS)
        except subprocess.TimeoutExpired:
            pass
        for thread, stream in zip(threads, (proc.stdout, proc.stderr)):
            thread.join(REAP_SECONDS)
            if thread.is_alive():
                continue  # something outside the group still holds the pipe; closing under a reader would block
            try:
                stream.close()
            except (OSError, ValueError):
                pass
        with self._guard:
            self._procs.discard(proc)
