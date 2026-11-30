"""Diagnostic reads: return a file only when a kept job printed its path as a diagnostic.

Audience: ``backend``.

Whether a path may be read depends on its provenance and on nothing else. A path counts
as printed when some kept job's output has, on a stream its launcher declares for that
marker, one of the launcher's diagnostic markers followed by the path running to the end
of the line. The markers are the ones stored with the job when it was submitted.

- A printed path returns Completed with exit code 0 and the file's content, as JSON when
  the file is one JSON document and as text otherwise.
- Any other path is REJ-P(``diagnostic``); deciding that reads only the job store.
- A printed path that can no longer be read returns Completed with exit code 1, empty
  output and one line on ``stderr``.

No size, link, ownership or modification-time condition is applied.
"""
from pathlib import Path

from . import jobs, results, store

UNREADABLE_EXIT_CODE = 1
UNREADABLE_LINE = "run_cli: the diagnostic file could not be read."


def read(path) -> dict:
    """The diagnostic-read result for ``path``."""
    if not isinstance(path, str) or not path:
        return results.invalid_parameter("diagnostic")
    working_directory = _printed_by(path)
    if working_directory is None:
        return results.invalid_parameter("diagnostic")
    try:
        data = (Path(working_directory) / path).read_bytes()
    except OSError:
        return results.completed(UNREADABLE_EXIT_CODE, "", UNREADABLE_LINE)
    return results.completed(0, jobs.output_value(data))


def printed_paths(job: str) -> set[str]:
    """Every path the job has printed as a diagnostic so far."""
    meta = store.read_meta(job) or {}
    found: set[str] = set()
    for stream in ("stdout", "stderr"):
        markers = [item["marker"] for item in meta.get("markers", ()) if stream in item["streams"]]
        if not markers:
            continue
        text = store.read_stream(job, stream).decode("utf-8", errors="replace")
        for line in text.splitlines():
            for marker in markers:
                start = line.find(marker)
                while start >= 0:
                    printed = line[start + len(marker):].strip()
                    if printed:
                        found.add(printed)
                    start = line.find(marker, start + 1)
    return found


def _printed_by(path: str) -> str | None:
    """The working directory of a kept job that printed ``path``, or ``None``."""
    for job in store.list_jobs():
        if path in printed_paths(job):
            return (store.read_meta(job) or {}).get("cwd") or "/"
    return None
