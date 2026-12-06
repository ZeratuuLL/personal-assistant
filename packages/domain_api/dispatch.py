"""The dispatcher: one typed request in, task data or a short error out.

Audience: the tool server and the reference decoder.

``dispatch(tool, arguments, sink, call_id)`` handles one tool call to its end::

    result = dispatch("weather", {"operation": "day", ...}, sink, host_call_id)

``begin`` returns the call instead, for a caller that must be able to stop it::

    call = begin(tool, arguments, sink, host_call_id)
    result = call.wait()         # in the calling thread; events reach the sink from here
    call.cancel()                # from any thread, when the caller goes away

Steps, in order. Nothing before step 4 starts a process or touches a credential.

1. **Validate** the request against the tool's definition (``validate``). A rejection is
   returned as it is.
2. **Map** it to the definition's private command (``Definition.command``).
3. **Confirm** the command: the existing command classifier must accept the words, and a
   read-classed operation must not map to a write-classed catalog command. The one
   allowed exception is a write command the mapping itself forces into a dry run
   (``--dry-run`` among its words). A command that is not confirmed is never started; the
   call ends as ``unknown_error`` and the reason goes to the private trace.
4. **Run** it once through the executor, with the definition's readiness markers and the
   operation's effect class. Progress, readiness and the outcome go to ``sink``.
5. **Shape the result** (``errors``): ``{"status": "ok", "data": ...}``, or
   ``{"status": "error", "error": CODE, "message": LINE}`` with ``partial`` data and write
   uncertainty kept. A write-classed call is marked ``uncertain`` when it ends as
   ``unknown_error``, when it was stopped, or when it fails with a code the tool's error
   table marks as uncertain; nothing is ever run again.

**Privacy.** The assistant's result carries no call identifier, path, standard error,
traceback or hint. For every call that does not end ``ok`` the original error, the
utility's standard error and what the dispatcher knew are filed in the private trace store
under the call identifier (``trace.record``), redacted there. Request values are not
filed, only the names of the fields that were sent.

``call_id`` is the host's identifier for the call when it has one; ``trace.call_id_for``
decides the identifier actually used, on the events and in the trace alike.
"""
import traceback

from . import definition as definition_module
from . import errors, execute, results, trace
from .validate import Request, validate

DRY_RUN_FLAG = "--dry-run"
WRITE_CLASS = "W"
_TRACE_OUTPUT_LIMIT = 20_000
_package_definitions: dict | None = None


def dispatch(tool, arguments, sink, call_id=None, *, definitions: dict | None = None, catalog=None) -> dict:
    """Handle one tool call and return its result. See the module text."""
    return begin(tool, arguments, sink, call_id, definitions=definitions, catalog=catalog).wait()


def begin(tool, arguments, sink, call_id=None, *, definitions: dict | None = None, catalog=None) -> "Dispatched":
    """Validate, map, confirm and start one tool call; return it running (or already settled).

    ``definitions`` maps tool names to loaded definitions and ``catalog`` is the command
    catalog; both default to the repository's own.
    """
    call_id = trace.call_id_for(call_id)
    try:
        request = validate(tool, arguments, definitions if definitions is not None else _definitions())
        if not isinstance(request, Request):
            return Dispatched(call_id, settled=request)
        return _start(request, sink, call_id, catalog)
    except Exception as error:  # a fault of ours, never the model's: say nothing about it
        trace.record(call_id, error, {"stage": "before start", "traceback": traceback.format_exc()})
        return Dispatched(call_id, settled=errors.error_summary(None, _NO_DEFINITION))


class Dispatched:
    """One tool call. ``wait`` returns the assistant's result; ``cancel`` stops the command."""

    def __init__(self, call_id: str, *, settled: dict | None = None, call=None, request: Request | None = None):
        self.call_id = call_id
        self._settled = settled
        self._call = call
        self._request = request

    def cancel(self) -> None:
        """Stop the command and let it settle. Safe from any thread and more than once."""
        if self._call is not None:
            self._call.cancel()

    def wait(self) -> dict:
        if self._settled is None:
            try:
                self._settled = _shape(self._request, self._call.wait(), self.call_id)
            except Exception as error:
                trace.record(self.call_id, error, {"stage": "after start", "traceback": traceback.format_exc()})
                self._settled = errors.error_summary(None, self._request.definition,
                                                     uncertain=self._request.effect == "write")
        return self._settled


def _definitions() -> dict:
    global _package_definitions
    if _package_definitions is None:
        _package_definitions = definition_module.load_all()
    return _package_definitions


def _start(request: Request, sink, call_id: str, catalog) -> Dispatched:
    from packages.run_cli import catalog as catalog_module
    from packages.run_cli.classify import Invocation, classify

    catalog = catalog if catalog is not None else catalog_module.load()
    command = request.definition.command(request.operation, request.arguments)
    invocation = classify(list(command.words), command.payload, catalog)
    refusal = None
    if not isinstance(invocation, Invocation):
        refusal = {"reason": "the command catalog refuses the mapped command", "classifier": invocation}
    elif (request.effect == "read" and invocation.command is not None
          and invocation.command.command_class == WRITE_CLASS and DRY_RUN_FLAG not in invocation.words):
        refusal = {"reason": "a read-classed operation maps to a write-classed command", "entry": invocation.entry_id}
    if refusal is not None:
        trace.record(call_id, "The mapped command was not confirmed and was not started.",
                     {**_context(request), **refusal})
        return Dispatched(call_id, settled=errors.error_summary(None, request.definition))
    call = execute.start(command.words, command.payload, sink, call_id=call_id,
                         readiness=request.definition.readiness, effect=request.effect, catalog=catalog)
    return Dispatched(call_id, call=call, request=request)


def _shape(request: Request, outcome: dict, call_id: str) -> dict:
    """The assistant's result for what the executor returned; failures are filed in the trace."""
    definition = request.definition
    printed, stderr = outcome.get("output"), outcome.get("stderr", "")
    # A prompt the command printed for a person was pushed as a readiness event while the
    # call ran. It is over now, so it is no part of the result. Without it, what is left
    # may be the one JSON document the command meant to print.
    output = errors.without_readiness(printed, definition)
    if output is not printed:
        output = execute.output_value(output.encode("utf-8"))
    # A failure the result reports inside one of its parts is shown like any error: the
    # table's line for a listed code, and unknown_error for anything unclassified. What the
    # utility reported there is read from the result as printed, and kept for the trace.
    reported = output
    unclassified = errors.unclassified_failures(reported, definition)
    output = errors.curated_failures(reported, definition)
    if outcome["status"] == "completed" and outcome["exit_code"] == 0:
        if unclassified:  # the call succeeded, but a part of it failed in a way only a maintainer may see
            trace.record(call_id, "A part of a successful result failed with an unclassified code.", {
                **_context(request), "outcome": "completed", "exit_code": 0, "returned": {"status": "ok"},
                "unclassified_failures": unclassified, "stderr": stderr[-_TRACE_OUTPUT_LIMIT:]})
        return {"status": "ok", "data": errors.clean(output)}

    is_write = request.effect == "write"
    if outcome["status"] == "completed":
        code = errors.detect_code(definition, reported, stderr)
        # A write may have been sent when the failure is unclassified, or when the tool's
        # table marks the code as one after which the outcome is not known.
        may_have_written = errors.is_catch_all(code, definition) or code in definition.uncertain_errors
        result = errors.error_summary(code, definition, partial=errors.partial_of(output, code, definition),
                                      uncertain=is_write and may_have_written,
                                      detail=errors.detect_detail(definition, code, stderr))
        original = _original_error(code, stderr, outcome["exit_code"], reported)
    elif outcome["status"] == "cancelled":
        code = None
        result = errors.stopped_summary(partial=errors.partial_of(output, None, definition), uncertain=is_write)
        original = "The call was stopped on request."
    else:  # the executor's helper went away without reporting
        code = None
        result = errors.error_summary(None, definition, partial=errors.partial_of(output, None, definition),
                                      uncertain=is_write)
        original = "The executor lost the command before it reported an exit status."

    trace.record(call_id, original, {
        **_context(request), "outcome": outcome["status"], "exit_code": outcome["exit_code"], "code": code,
        "returned": {key: result[key] for key in ("error", "uncertain") if key in result},
        "stderr": stderr[-_TRACE_OUTPUT_LIMIT:],
        "stdout": (printed if isinstance(printed, str) else results.dumps({"output": printed}))[-_TRACE_OUTPUT_LIMIT:],
        "stopped": execute.stopped_call(call_id),
        "unclassified_failures": unclassified,
    })
    return result


def _context(request: Request) -> dict:
    return {"tool": request.tool, "operation": request.operation, "effect": request.effect,
            "fields": sorted(request.arguments)}


def _original_error(code: str | None, stderr: str, exit_code, output=None) -> str:
    lines = [line for line in stderr.split("\n") if line.strip()]
    if code:
        lines = [line for line in lines if code in line] or lines
    if lines:
        return lines[-1]
    said = output.get("message") if isinstance(output, dict) else None
    if isinstance(said, str) and said:
        return f"{code}: {said}" if code else said
    return f"The command ended with exit status {exit_code} and no message."


class _NoDefinition:
    errors: dict = {}


_NO_DEFINITION = _NoDefinition()
