"""Model catalogs: which models, with which efforts, a runtime offers for a new selection.

A catalog is read from the runtime itself and never from a file another program
left behind. ``Catalogs.get(name)`` answers, for one runtime description::

    {"runtime": name, "status": "ok" | "unavailable" | "unsupported", "reason": ...,
     "models": [...], "older": [...]}

- ``ok``: ``models`` is every listed model that meets ``MINIMUM_VERSIONS``, possibly none, and
  ``older`` the other listed ones, which only a chat already on one may keep. Each is
  ``{id, label, resolved_id, family, efforts, default_effort}``. ``label`` is the name a
  canonical ID states (``stated_name``), else the runtime's own label, else the ID. ``efforts``
  is null when the runtime did not say which efforts the model takes. ``default_effort`` is this app's
  choice, never the runtime's own (``_default_effort``), and null when no effort is known. ``family`` is
  what the canonical ID states, else null.
- ``unavailable``: the catalog could not be read, and ``reason`` is one of
  ``REASONS``. Both lists are empty.
- ``unsupported``: the description offers no catalog at all. ``reason`` is null.

How a catalog is obtained belongs to the description (see ``runtimes.base``): a
``catalog_probe()`` that talks to the installed runtime, or a fixed ``catalog``
that a managed API runtime or stand-in declares, independent of enrollment. This module knows no vendor format. For a
probe it owns the process and its limits:

- the runtime starts in its own process group with the server's environment minus
  the API keys (``procs.clean_env``), so it uses its native login;
- one deadline (``DEADLINE_SECONDS``) covers the whole exchange, what is written
  to the process as much as what is read from it, and output beyond
  ``MAX_OUTPUT_CHARS`` ends it;
- stdin stays open until the probe has its result; then every process in the
  group is ended, whatever the outcome and whether or not its leader is still
  there, before the answer is returned (``_end_group``);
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
import re
import select
import shutil
import signal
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

# The oldest version offered for a new selection, the same for every runtime. A saved chat keeps
# running on the older model it has.
MINIMUM_VERSIONS = {"claude": (5, 0), "gpt": (6, 2)}
# Family and version as a canonical ID states them: claude-opus-5-6, claude-haiku-4-5-20251001,
# gpt-6.3-astra. A missing second number is 0.
_CANONICAL = re.compile(r"(claude|gpt)-(?:[a-z]+-)?(\d{1,2})(?:[.-](\d{1,2}))?(?!\w)")
# The IDs that ``stated_name`` can read: those above with nothing but a date or plain words after the version.
_CLAUDE_NAME = re.compile(r"claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?")
_GPT_NAME = re.compile(r"gpt-\d{1,2}(?:\.\d{1,2})?(?:-[a-z]+)*")

_OVERFLOW = object()


def _answer(runtime: str, status: str, reason: str | None = None, models=()) -> dict:
    """An answer whose cleaned models are divided by ``MINIMUM_VERSIONS``."""
    return {"runtime": runtime, "status": status, "reason": reason,
            "models": [model for model in models if _offered(model)],
            "older": [model for model in models if not _offered(model)]}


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


def _parsed(model_id: str) -> tuple[str, tuple[int, int]] | None:
    stated = _CANONICAL.match(model_id)
    return (stated[1], (int(stated[2]), int(stated[3] or 0))) if stated else None


def family(model_id: str) -> str | None:
    """The family a canonical ID states, whatever its version; None for a plain name or another ID."""
    parsed = _parsed(model_id)
    return parsed[0] if parsed else None


def stated_name(model_id: str, runtime: str | None = None) -> str | None:
    """The name a canonical ID states: "Haiku 4.5" for claude-haiku-4-5-20251001, "GPT-6.3-Astra" for
    gpt-6.3-astra. The Anthropic API backend has "Claude" before it. None for any other ID."""
    if found := _CLAUDE_NAME.fullmatch(model_id):
        line, major, minor = found.groups()
        return ("Claude " if runtime == "anthropic-api" else "") + f"{line.capitalize()} {major}" + (
            f".{minor}" if minor else "")
    if _GPT_NAME.fullmatch(model_id):
        return "GPT-" + "-".join(word.capitalize() for word in model_id.split("-")[1:])
    return None


def _default_effort(efforts: list[str] | None) -> str | None:
    """Medium, or for a model without it the middle of its levels apart from "none", of two the higher.

    Every catalog lists a model's levels from low to high, and clients show them in that order.
    """
    if efforts and "medium" in efforts:
        return "medium"
    levels = [effort for effort in efforts or () if effort != "none"]
    return levels[len(levels) // 2] if levels else None


def _clean(models, runtime: str | None = None) -> list[dict]:
    """The catalog as passed on; ``ValueError`` or ``TypeError`` for a malformed one.

    An id or effort that is not a clean value refuses the whole catalog, because a
    partial one would silently hide choices. A repeated id keeps its first entry.
    """
    cleaned: dict[str, dict] = {}
    for model in models:
        if not isinstance(model, CatalogModel) or len(cleaned) >= MAX_MODELS:
            raise ValueError("malformed catalog")
        model_id = _token(model.id, MAX_ID_CHARS)
        resolved = None if model.resolved_id is None else _token(model.resolved_id, MAX_ID_CHARS)
        declared = model.family
        if declared is not None:
            declared = _token(declared, MAX_ID_CHARS)
        known = family(resolved or model_id)
        if known is not None and declared not in (None, known):
            raise ValueError("conflicting model family")
        efforts = model.efforts
        if efforts is not None:
            if isinstance(efforts, str) or len(efforts) > MAX_EFFORTS:
                raise ValueError("malformed catalog efforts")
            efforts = list(dict.fromkeys(_token(effort, MAX_EFFORT_CHARS) for effort in efforts))
        cleaned.setdefault(model_id, {
            "id": model_id,
            "label": stated_name(resolved or model_id, runtime) or _shown(model.label, MAX_LABEL_CHARS) or model_id,
            "resolved_id": resolved,
            "family": declared or known,
            "efforts": efforts,
            "default_effort": _default_effort(efforts),
        })
    return list(cleaned.values())


def _offered(model: dict) -> bool:
    """Whether a cleaned model is new enough for a new selection. An alias counts as what it resolves
    to, and an ID that states no version does not count: it cannot be shown to meet the minimum.
    A family its runtime declares and that has no minimum, such as the local models, always counts."""
    parsed = _parsed(model["resolved_id"] or model["id"])
    if parsed is None:
        return model["family"] is not None and model["family"] not in MINIMUM_VERSIONS
    return parsed[1] >= MINIMUM_VERSIONS[parsed[0]]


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


def _send(descriptor: int, lines, ends_at: float) -> bool:
    """Write lines to the process's stdin before the deadline; False when it ran out first.

    The descriptor is non-blocking and each wait for room in the pipe is bounded by
    the time left, so a process that stops reading cannot hold the exchange past its
    deadline however much there is to write. Output keeps being read meanwhile, by
    its own thread. A process that has closed its stdin is no failure here: the end
    of its output decides the answer.
    """
    pending = memoryview("".join(line + "\n" for line in lines).encode("utf-8", "replace"))
    while pending:
        left = ends_at - time.monotonic()
        if left <= 0:
            return False
        try:
            if not select.select([], [descriptor], [], left)[1]:
                return False
            pending = pending[os.write(descriptor, pending):]
        except BlockingIOError:
            continue
        except (OSError, ValueError):
            return True
    return True


def _signal_group(pgid: int, sig) -> bool:
    """Signal a process group; False when no process is left in it that could run."""
    try:
        os.killpg(pgid, sig)
    except (ProcessLookupError, PermissionError):  # gone, or only entries waiting to be cleared away
        return False
    return True


def _end_group(proc) -> int | None:
    """End every process in the probe's group and return the leader's exit code.

    ``procs.spawn`` makes the child the leader of its own group, so the group id is
    its pid. The whole group gets SIGTERM, and whatever is still there after
    ``procs.TERM_WAIT_SECONDS`` gets SIGKILL: a member that outlives the leader is
    ended like the leader itself. The group id cannot pass to another process while
    the leader is unreaped or a member lives, and nothing is signalled once the
    group is seen empty.
    """
    pgid = proc.pid
    _signal_group(pgid, signal.SIGTERM)
    for sig, patience in ((signal.SIGKILL, procs.TERM_WAIT_SECONDS), (None, REAP_SECONDS)):
        ends_at = time.monotonic() + patience
        while True:
            if proc.poll() is not None and not _signal_group(pgid, 0):
                return proc.returncode
            if time.monotonic() >= ends_at:
                break
            time.sleep(0.01)
        if sig is not None:
            _signal_group(pgid, sig)
    return proc.poll()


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
        ends_at = time.monotonic() + self.deadline
        runtime = self.lookup(name) if isinstance(name, str) else None
        if runtime is None:
            return None
        fixed = getattr(runtime, "catalog", None)
        if fixed is not None:
            try:
                return _answer(runtime.name, "ok", models=_clean(fixed, runtime.name))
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
            # Longer than the leading request can take: its deadline, then ending the group and its readers.
            flight.done.wait(max(0, ends_at - time.monotonic()) + procs.TERM_WAIT_SECONDS + 4 * REAP_SECONDS)
            return flight.answer or _unavailable(runtime.name, "catalog_timeout")
        answer = _unavailable(runtime.name, "catalog_failed")
        try:
            answer = self._probe(runtime, factory, ends_at)
            with self._guard:
                if self._closed:
                    answer = _unavailable(runtime.name, "catalog_failed")
        except Exception:
            answer = _unavailable(runtime.name, "catalog_failed")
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
            _end_group(proc)

    def _probe(self, runtime, factory, ends_at) -> dict:
        try:
            executable = shutil.which(runtime.executable)
            if not executable:
                return _unavailable(runtime.name, "runtime_not_installed")
            probe = factory()
            argv = [executable, *probe.argv()]
            if time.monotonic() >= ends_at:
                return _unavailable(runtime.name, "catalog_timeout")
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
        answer = None
        started = []
        try:
            for thread in threads:
                thread.start()
                started.append(thread)
            answer = self._exchange(runtime.name, probe, proc, lines, ends_at)
        except CatalogFailed as failure:
            answer = _unavailable(runtime.name, failure.reason if failure.reason in CATALOG_PROBE_REASONS
                                  else "catalog_failed")
        except Exception:
            answer = _unavailable(runtime.name, "catalog_failed")  # the probe could not read what it was given
        finally:
            exit_code = self._end(proc, started)
        if answer is None:
            # The output ended without a result. The process is over and its stderr read to the end,
            # so the description can now say why from how it ended.
            try:
                reason = probe.failure(exit_code, "".join(stderr_tail))
            except Exception:
                reason = "catalog_failed"
            answer = _unavailable(runtime.name, reason if reason in CATALOG_PROBE_REASONS else "catalog_failed")
        return answer

    def _exchange(self, name: str, probe, proc, lines: queue.Queue, ends_at: float) -> dict | None:
        """Talk to the process until the probe has its result; None when the output ended first.

        Reading and writing share the one deadline: nothing here waits on the process
        beyond ``ends_at``.
        """
        stdin = proc.stdin.fileno()
        os.set_blocking(stdin, False)
        outgoing = probe.open()
        while True:
            if not _send(stdin, outgoing, ends_at):
                return _unavailable(name, "catalog_timeout")
            models = probe.result()
            if models is not None:
                return _answer(name, "ok", models=_clean(models, name))
            left = ends_at - time.monotonic()
            if left <= 0:  # checked every round, so a process that keeps printing cannot outlast it
                return _unavailable(name, "catalog_timeout")
            try:
                line = lines.get(timeout=left)
            except queue.Empty:
                return _unavailable(name, "catalog_timeout")
            if line is _OVERFLOW:
                return _unavailable(name, "catalog_failed")
            if line is None:
                return None
            outgoing = probe.read(line.rstrip("\r\n"))

    def _end(self, proc, threads) -> int | None:
        """Close the exchange and end the whole process group before the answer goes out.

        Returns the leader's exit code. The leader is not reaped before this, so its
        group id stays its own while the group is signalled.
        """
        try:
            proc.stdin.close()  # nothing is buffered here: every write went straight to the descriptor
        except (OSError, ValueError):
            pass
        exit_code = _end_group(proc)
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
        return exit_code
