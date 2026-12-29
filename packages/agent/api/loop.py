"""App-owned API loop; the shared runner owns settlement and public persistence.

Visible definitions accumulate from successful skill loads in this conversation.
The shared registry still admits any valid registered call, including pre-load.
"""
import copy
import threading

from .. import assistant_mode, credentials
from ..runtimes.base import AssistantMessage, Continuation, Final, ToolCall, ToolResult, Usage, tool_outcome
from . import usage, wire
from .anthropic import AnthropicStream
from .models import MODELS
from .openai import OpenAIStream
from .transport import ProviderError, SummaryRefused, Transport, check_cancel


class APIRuntime:
    reasoning_summary = None   # what an OpenAI request asks of the summary of its thinking

    def __init__(self, *, transport=None, registry=None, key_loader=None, models=None):
        self.transport = transport if transport is not None else Transport()
        self.registry = registry
        self.key_loader = key_loader if key_loader is not None else credentials.get_api_key
        self.models = tuple(m for m in (MODELS if models is None else models) if m.provider == self.provider)
        self.catalog = tuple(m.catalog() for m in self.models)
        self.efforts = tuple(dict.fromkeys(e for m in self.models for e in m.efforts))

    def bootstrap(self, continuation):
        """The instructions and first tools this turn starts from; ``wire.initial`` checks them against the saved ones."""
        return wire.bootstrap(self.provider, assistant_mode.text_with_skills())

    def _invoke(self, event, callbacks, cancel, registry):
        # Register before starting work; child launch checks stop at its ownership barrier.
        guard, active = threading.Lock(), []

        def abort():
            with guard:
                call = active[0] if active else None
            if call is not None:
                call.cancel()

        def own_child(identity):
            check_cancel(cancel)
            callbacks.on_child({**identity, "call_id": event.call_id})
            check_cancel(cancel)

        unregister = cancel.register(abort)
        try:
            check_cancel(cancel)
            call = registry.begin(event.name, event.arguments,
                                  lambda item: callbacks.tool_event({**item, "call_id": event.call_id}),
                                  event.call_id, on_child=own_child, location=callbacks.location)
            with guard:
                active.append(call)
            if cancel.cancelled:
                call.cancel()
            return call.wait()
        finally:
            unregister()

    def run(self, request, callbacks, cancel):
        total = None
        try:
            check_cancel(cancel)
            from ...domain_api.browser_installation import checked
            installation = checked(getattr(request, "browser_installation", None))
            key = self.key_loader(self.provider)  # Fresh read per turn, before any HTTP.
            registry = self.registry
            if registry is None:
                from ...domain_api.invoke import Registry
                registry = Registry(browser_installation=installation)
            elif installation is not None and installation != getattr(registry, "browser_installation", None):
                # An injected registry is only checked against an installation the request names.
                raise ValueError("registry installation mismatch")
            bootstrap = self.bootstrap(request.continuation)
            target = {"model": request.model, "protocol": self.history_wire_format,
                      "credential_binding": key.private_binding(self.provider)}
            public, native, state = wire.initial(
                self.provider, request.history, request.continuation, target=target, bootstrap=bootstrap,
                context_updates=request.context_updates)
            bootstrap = state["bootstrap"]
            seen = {entry["call_id"] for entry in public if entry["type"] == "tool_call"}
            model = next((m for m in self.models if m.id == request.model), None)
            if model is not None and request.effort not in model.efforts:
                raise ProviderError("model_or_effort_rejected")
            # A previously saved, now unlisted model can still run; its cost is unknown.
            allowance = model.max_output_tokens if model else 128_000

            def emit(event):
                check_cancel(cancel)
                callbacks.event(event)
                check_cancel(cancel)

            attempts = 0
            summary, partial = self.reasoning_summary, {}
            while True:
                check_cancel(cancel)
                payload = wire.payload(self.provider, request.model, request.effort, native, bootstrap, allowance,
                                       tools=wire.request_tools(self.provider, public), summary=summary)
                emit(Continuation(self.provider, copy.deepcopy(state)))
                check_cancel(cancel)
                parser = OpenAIStream(emit) if self.provider == "openai" else AnthropicStream(emit)
                attempts += 1
                # Durable before HTTP, including a crash while waiting for usage.
                # Counts are observed subtotals; absent categories remain absent.
                callbacks.event(Usage({**(copy.deepcopy(total) if total else {}),
                                       "requests": attempts, "cost_usd": None, "complete": False}))
                check_cancel(cancel)
                try:
                    self.transport.stream(self.provider, copy.deepcopy(payload), key, cancel, parser.read)
                    events = parser.finish()
                    if parser.usage is None:
                        raise ProviderError()
                except SummaryRefused:
                    if summary is None:
                        raise
                    # Ask again without it, once a turn. What the refused request cost is not known.
                    summary, partial = None, {"complete": False, "cost_usd": None}
                    continue
                finally:
                    if parser.usage is not None:
                        measured = usage.normalize(self.provider, parser.usage, model)
                        if not parser.usage_final or not parser.standard_pricing:
                            measured["cost_usd"] = None
                        measured["complete"] = parser.usage_final
                        total = usage.add(total, measured)
                        # Usage is evidence, permitted until driver completion
                        # even after Stop; it cannot continue the conversation.
                        callbacks.event(Usage({**copy.deepcopy(total), "requests": attempts, **partial}))
                # Validate all IDs before any side effect from this response.
                ids = [event.call_id for event in events if isinstance(event, ToolCall)]
                if len(set(ids)) != len(ids) or seen.intersection(ids):
                    raise ProviderError()
                seen.update(ids)
                state["responses"].append({"anchor": sum(e["type"] != "assistant" for e in public),
                                           "output": copy.deepcopy(parser.output),
                                           "output_digest": wire.digest(parser.output)})
                # Persist complete opaque output before dispatch. Cancellation
                # may leave proposed calls unexecuted, but cannot erase reasoning.
                callbacks.event(Continuation(self.provider, copy.deepcopy(state)))
                check_cancel(cancel)
                results = []
                for event in events:
                    check_cancel(cancel)
                    emit(event)
                    if isinstance(event, AssistantMessage):
                        public.append({"type": "assistant", "text": event.text})
                        continue
                    public.append({"type": "tool_call", "call_id": event.call_id,
                                   "name": event.name, "arguments": copy.deepcopy(event.arguments)})
                    result = self._invoke(event, callbacks, cancel, registry)
                    outcome = tool_outcome(result)
                    # The runner accepts one settled result for a pending call
                    # even after Stop, until this driver returns. Preserve facts
                    # and partial writes; this cannot publish a reply or continue.
                    callbacks.event(ToolResult(event.call_id, result, outcome))
                    check_cancel(cancel)
                    entry = {"type": "tool_result", "call_id": event.call_id,
                             "result": copy.deepcopy(result), "outcome": outcome}
                    public.append(entry)
                    results.append({"call_id": event.call_id, "text": wire.result_text(entry), "outcome": outcome})
                wire.append_output(self.provider, native, parser.output, results)
                if not results:
                    return Final(True)
                wire.offer_loaded_tools(self.provider, native, public)
        except credentials.CredentialError as error:
            code = error.code if error.code in ("api_key_required", "api_key_rejected") else "runtime_failed"
            return Final(False, code)
        except ProviderError as error:
            return Final(False, error.code)
        except Exception:
            # Transport/dispatcher/callback errors must not leak private exception text.
            return Final(False, "runtime_failed")


class OpenAIRuntime(APIRuntime):
    provider = "openai"
    name = "openai-api"
    reasoning_summary = "auto"
    history_wire_format = wire.PROTOCOLS["openai"]


class AnthropicRuntime(APIRuntime):
    provider = "anthropic"
    name = "anthropic-api"
    history_wire_format = wire.PROTOCOLS["anthropic"]
