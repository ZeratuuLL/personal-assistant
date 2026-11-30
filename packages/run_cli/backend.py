"""The backend callable: one request in, one model-facing result out.

Audience: the executable (``cli``), the future decoder, and the acceptance tooling.

``handle(request)`` accepts exactly four request shapes::

    {"command": TEXT}  or  {"command": TEXT, "payload": OBJECT}   run one command line
    {"job": ID}                                                   job status
    {"job": ID, "cancel": true}                                   job cancel
    {"diagnostic": PATH}                                          diagnostic read

Anything else is an unsupported command. ``handle_words(words, payload)`` takes words a
shell has already split; it skips only the command-line form check.

A command request is classified first (``classify``; nothing is started for a rejection).
A valid one is started exactly once, in the catalog's repository root with the inherited
environment:

- a ``bin`` launcher as ``REPO/bin/NAME ARGS``;
- an ``npm`` launcher as ``npm run --silent SCRIPT -- ARGS`` (no ``--`` without arguments).

The arguments are the request's own words, unchanged. A payload is written to the
command's standard input as JSON; other commands get an empty standard input. The call
waits up to the wait limit and returns Completed, or Running with the job id.

``Backend`` binds a catalog and time limits; the module-level functions use the
repository's own catalog and the documented limits.
"""
from . import catalog as catalog_module
from . import diagnostics, jobs, results
from .classify import Invocation, classify, classify_text
from .supervisor import NOT_STARTED_EXIT_CODE


class Backend:
    def __init__(self, catalog: catalog_module.Catalog | None = None, timings: jobs.Timings | None = None):
        self._catalog = catalog
        self.timings = timings or jobs.Timings()

    @property
    def catalog(self) -> catalog_module.Catalog:
        if self._catalog is None:
            self._catalog = catalog_module.load()
        return self._catalog

    def handle(self, request) -> dict:
        if not isinstance(request, dict):
            return results.unsupported_command()
        keys = set(request)
        if "command" in keys and keys <= {"command", "payload"}:
            return self._run(classify_text(request["command"], request.get("payload"), self.catalog))
        if keys == {"job"}:
            return jobs.status(request["job"])
        if keys == {"job", "cancel"} and request["cancel"] is True:
            return jobs.cancel(request["job"], self.timings)
        if keys == {"diagnostic"}:
            return diagnostics.read(request["diagnostic"])
        return results.unsupported_command()

    def handle_words(self, words, payload=None) -> dict:
        return self._run(classify(words, payload, self.catalog))

    def _run(self, classified) -> dict:
        if not isinstance(classified, Invocation):
            return classified
        meta = {
            "entry_id": classified.entry_id,
            "launcher": {"kind": classified.launcher.kind, "name": classified.launcher.name},
            "markers": [{"marker": item.marker, "streams": list(item.streams)}
                        for item in classified.file.diagnostics],
        }
        try:
            job = jobs.submit(command_argv(classified, self.catalog), str(self.catalog.repo_root),
                              classified.payload, meta, self.timings)
        except OSError:
            return results.completed(NOT_STARTED_EXIT_CODE, "", jobs.NOT_STARTED_LINE)
        jobs.wait(job, self.timings.wait_limit)
        return jobs.result(job, through_job=False)


def command_argv(invocation: Invocation, catalog: catalog_module.Catalog) -> list[str]:
    """The argument vector that starts a valid request's launcher."""
    words = list(invocation.words)
    if invocation.launcher.kind == "bin":
        return [str(catalog.repo_root / "bin" / invocation.launcher.name), *words]
    return ["npm", "run", "--silent", invocation.launcher.name, *(["--", *words] if words else [])]


_default = Backend()


def handle(request) -> dict:
    """Handle one request against the repository's catalog."""
    return _default.handle(request)


def handle_words(words, payload=None) -> dict:
    """Handle one already-split command against the repository's catalog."""
    return _default.handle_words(words, payload)
