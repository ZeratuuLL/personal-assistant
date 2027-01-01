"""The dispatcher: one typed request in, task data or a short error out.

``dispatch(tool, arguments, sink, call_id)`` handles one tool call to its end. ``begin``
returns the call instead, so a caller can ``cancel()`` it from another thread and
``wait()`` for its result. In order:

1. **Validate** the request against the tool's definition; a rejection is returned as it is,
   before any process or credential step.
2. **Map** it to the definition's command. The definition is the only source of commands.
3. **Run** it once through the executor, which pushes started, readiness and result events
   to ``sink``.
4. **Shape** the result (``errors``): ``{"status": "ok", "data": ...}`` or an error summary.
   A write-classed call is marked ``uncertain`` when it ends as ``unknown_error``, was
   stopped, or fails with a code its table marks uncertain. Nothing is ever run again.
   For ``_NO_PARTIAL_TOOLS`` an error carries nothing the command printed.

The assistant's result carries no call identifier, path, standard error or hint. Every
call that does not end ``ok``, and an ``ok`` call with an unclassified failure in one of its
parts, is filed in the private trace under the call identifier (``trace.record``), with
the names of the request's fields but not their values. For the tools that take a position
or read the person's finances (``_CODES_ONLY_TOOLS``) the record also leaves out what the
command printed.

Every call also opens and closes a value-free ``request_trace`` timeline under the same
call identifier, which the child joins through ``PA_TRACE_ID``; old timelines are pruned
when a call begins.
"""
import json
import time
import traceback

from . import definition as definition_module
from . import errors, execute, trace, request_trace
from .validate import Request, validate

_TRACE_OUTPUT_LIMIT = 20_000
# Their output can hold where the person is, also inside Maps links, or the person's finances; the
# trace keeps only the codes.
_CODES_ONLY_TOOLS = frozenset({"weather", "map", "monarch"})
# What a failed or stopped call of these printed is not returned either, only a listed error code. Weather
# and maps do return it: their skills use the sections that came back and the places to choose from.
_NO_PARTIAL_TOOLS = frozenset({"monarch"})
_package_definitions: dict | None = None


def dispatch(tool, arguments, sink, call_id=None, **options) -> dict:
    return begin(tool, arguments, sink, call_id, **options).wait()


def begin(tool, arguments, sink, call_id=None, *, definitions: dict | None = None, root=None, on_child=None, browser_installation=None) -> "Dispatched":
    """Validate, map and start one tool call; return it running, or already settled.

    ``definitions`` defaults to the repository's own and ``root`` to this checkout.
    """
    call_id = trace.call_id_for(call_id)
    request_trace.prune()
    request, started = None, time.monotonic()
    try:
        request = validate(tool, arguments, definitions if definitions is not None else _definitions())
        if not isinstance(request, Request):
            request_trace.record(call=call_id, source="dispatch", operation="call", stage="admission",
                                 step="validate", phase="point", outcome="refused",
                                 error=_slug(request.get("error") if isinstance(request, dict) else None))
            _trace_end(call_id, None, request, started)
            return Dispatched(call_id, settled=request)
        request_trace.record(call=call_id, **_names(request), stage="result", step="call", phase="start")
        command = request.definition.command(request.operation, request.arguments)
        from .browser_installation import RECORD_REFUSED_CODE, InstallationRefused, for_request
        try:
            private_args = for_request(request, browser_installation)
        except InstallationRefused as refused:
            settled = {"status": "error", "error": RECORD_REFUSED_CODE, "message": str(refused)}
            _trace_end(call_id, request, settled, started)
            return Dispatched(call_id, settled=settled)
        words = [*command.words, *private_args] if private_args else command.words
        terminal = _TerminalSink(sink)
        call = execute.start(words, command.payload, terminal, call_id=call_id, effect=request.effect,
                             readiness=request.definition.readiness, root=root, on_child=on_child)
        return Dispatched(call_id, call=call, request=request, terminal=terminal, started=started)
    except Exception as error:  # a fault of ours, never the model's: say nothing about it
        trace.record(call_id, error, {"stage": "before start", "traceback": traceback.format_exc()})
        settled = {"status": "error", "error": errors.UNKNOWN_CODE, "message": errors.UNKNOWN_MESSAGE}
        _trace_end(call_id, request if isinstance(request, Request) else None, settled, started)
        return Dispatched(call_id, settled=settled)


class _TerminalSink:
    """Readiness stays immediate; the original terminal event is forwarded once."""

    def __init__(self, sink):
        self.sink, self.pending, self.sent = sink, None, False

    def __call__(self, event):
        if event.get("kind") == "result":
            if self.pending is None and not self.sent:
                self.pending = event
        elif not self.sent:
            self.forward(event)

    def forward(self, event):
        try:
            if self.sink is not None:
                self.sink(event)
        except Exception:
            pass

    def finish(self):
        if self.sent or self.pending is None:
            return
        self.sent = True
        self.forward(self.pending)


class Dispatched:
    """One tool call. ``wait`` returns the assistant's result; ``cancel`` stops the command."""

    def __init__(self, call_id: str, *, settled: dict | str | None = None, call=None, request: Request | None = None,
                 terminal=None, started: float | None = None):
        self.call_id, self._settled, self._call, self._request = call_id, settled, call, request
        self._terminal, self._started = terminal, started

    def cancel(self) -> None:
        if self._call is not None:
            self._call.cancel()

    def wait(self) -> dict | str:
        if self._settled is None:
            try:
                outcome = self._call.wait()
                self._settled = _shape(self._request, outcome, self.call_id)
            except Exception as error:
                trace.record(self.call_id, error, {"stage": "after start", "traceback": traceback.format_exc()})
                self._settled = errors.error_summary(None, self._request.definition,
                                                     uncertain=self._request.effect == "write")
            finally:
                if self._terminal is not None:
                    self._terminal.finish()
            _trace_end(self.call_id, self._request, self._settled, self._started)
        return self._settled


def _slug(name) -> str | None:
    """A definition-owned name (tool, operation, result code) in request-trace slug form."""
    return name.lower().replace("_", "-") if isinstance(name, str) else None


def _names(request: Request) -> dict:
    return {"source": _slug(request.tool), "operation": _slug(request.operation)}


def _trace_end(call_id: str, request: Request | None, settled, started: float | None) -> None:
    """The call's closing request-trace record: how it settled, by its public result code only."""
    status = settled.get("status") if isinstance(settled, dict) else None
    code = _slug(settled.get("error")) if isinstance(settled, dict) else None
    outcome = ("completed" if status == "ok" else "refused" if status == "rejected" else "cancelled" if code == errors.STOPPED_CODE
               else "timeout" if code and code.endswith("timeout") else "failed")
    names = _names(request) if request is not None else {"source": "dispatch", "operation": "call"}
    request_trace.record(call=call_id, **names, stage="result", step="call", phase="end", outcome=outcome, error=code,
                         dur=None if started is None else int((time.monotonic() - started) * 1000))


def _definitions() -> dict:
    global _package_definitions
    if _package_definitions is None:
        _package_definitions = definition_module.load_all()
    return _package_definitions


def _shape(request: Request, outcome: dict, call_id: str) -> dict:
    """The assistant's result for what the executor returned; failures are filed in the trace."""
    definition, is_write = request.definition, request.effect == "write"
    printed, stderr = outcome["output"], outcome.get("stderr", "")
    # A prompt pushed as a readiness event is over; what is left may be the one JSON document.
    reported = errors.without_readiness(printed, definition)
    if reported is not printed:
        reported = execute.output_value(reported.encode("utf-8"))
    unclassified = errors.unclassified_failures(reported, definition)
    output = _public_output(request, errors.curated_failures(reported, definition))
    record = {"tool": request.tool, "operation": request.operation, "effect": request.effect,
              "fields": sorted(request.arguments), "outcome": outcome["status"], "exit_code": outcome["exit_code"],
              "unclassified_failures": unclassified}
    keeps_output = request.tool not in _CODES_ONLY_TOOLS
    if keeps_output:
        record["stderr"] = stderr[-_TRACE_OUTPUT_LIMIT:]
    if outcome["status"] == "completed" and outcome["exit_code"] == 0:
        if unclassified:  # a part failed in a way only a maintainer may see
            trace.record(call_id, "A part of a successful result failed with an unclassified code.",
                         {**record, "returned": {"status": "ok"}})
        return {"status": "ok", "data": errors.clean(output)}

    if request.tool in _NO_PARTIAL_TOOLS:
        # Only the command's own error document is read: in an answer that was cut off, a name can look like a code.
        named = errors.detect_code(definition, reported, "") if isinstance(reported, dict) else None
        reported, stderr, output = {"code": named} if named in definition.errors else None, "", None
    code = None
    if outcome["status"] == "cancelled":
        result = errors.stopped_summary(partial=errors.partial_of(output, None, definition), uncertain=is_write)
        original = "The call was stopped on request."
    else:
        code = errors.detect_code(definition, reported, stderr)
        may_have_written = errors.is_catch_all(code, definition) or code in definition.uncertain_errors
        result = errors.error_summary(code, definition, partial=errors.partial_of(output, code, definition),
                                      uncertain=is_write and may_have_written,
                                      detail=errors.detect_detail(definition, code, stderr))
        said = [line for line in stderr.split("\n") if line.strip() and (not code or code in line)]
        original = said[-1] if said and keeps_output else f"exit status {outcome['exit_code']}" + (f", code {code}" if code else "")
    record |= {"code": code, "returned": {key: result[key] for key in ("error", "uncertain") if key in result}}
    if keeps_output:
        record["stdout"] = (printed if isinstance(printed, str) else json.dumps(printed, ensure_ascii=False))[-_TRACE_OUTPUT_LIMIT:]
    trace.record(call_id, original, record)
    return result


def _public_output(request: Request, output):
    """Project known utility-owned metadata by operation, never by matching task content.

    These positions belong to the maintained list producers, not provider records.
    Other operations and nested user data retain their original values.
    """
    if request.tool == "flight" and isinstance(output, str):
        if request.operation == "list_sources":
            # core.listSources emits identity, private authentication strategy, coverage.
            def source_line(line):
                fields = line.split(" · ", 2)
                return " · ".join((fields[0], fields[2])) if len(fields) == 3 else line
            return "\n".join(source_line(line) for line in output.split("\n"))
        if request.operation == "list_profiles":
            source = request.arguments["source"]
            empty = (f"No profiles configured for {source}. "
                     f"Use profile add --source {source} --profile NAME.")
            if output.strip() == empty:
                empty = f"No saved accounts are configured for {source}. "
                if source == "expedia":
                    return empty + "Expedia needs its one-time email check on this Mac before it can search."
                return empty + "Searches show a visitor's prices; signed-in prices need the person to set up an account."
    if (request.tool in {"gmail", "calendar"} and request.operation == "list_profiles"
            and isinstance(output, dict) and isinstance(output.get("profiles"), list)):
        def profile_status(profile):
            if not isinstance(profile, dict):
                return profile
            public = {key: value for key, value in profile.items() if key not in {"store", "version"}}
            # This is an incomplete saved setup, not an in-flight sign-in event.
            if public.get("status") == "pending":
                public["status"] = "setup_required"
            return public
        return {**output, "profiles": [profile_status(profile) for profile in output["profiles"]]}
    return output
