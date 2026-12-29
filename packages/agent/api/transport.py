"""One cancellable HTTP exchange. No retries, redirects, ambient auth or logging."""
import asyncio
import json

import httpx

from ..credentials import ApiKeyRejected

ENDPOINTS = {"openai": "https://api.openai.com/v1/responses",
             "anthropic": "https://api.anthropic.com/v1/messages"}
# For what wire sends: thinking.block_binding, and tools defined in a message.
ANTHROPIC_BETA = "thinking-binding-controls-2026-08-01,inline-tools-2026-09-15"


class ProviderError(Exception):
    def __init__(self, code="runtime_failed"):
        self.code = code
        super().__init__(code)


class Stopped(ProviderError):
    pass


class SummaryRefused(ProviderError):
    """OpenAI does not give this organization reasoning summaries; it answered nothing."""


def check_cancel(cancel):
    if cancel.cancelled:
        raise Stopped()


def provider_error(document):
    """Classify a refusal without copying its message or private identifiers."""
    error = document.get("error") or document
    code = error.get("code") or error.get("type")
    if code in ("context_length_exceeded", "context_window_exceeded", "prompt_too_long"):
        return ProviderError("context_limit_exceeded")
    # Anthropic uses invalid_request_error for this documented refusal.
    message = error.get("message", "")
    if code == "invalid_request_error" and isinstance(message, str) and (
            message.startswith("prompt is too long") or message.startswith("input length and `max_tokens` exceed context limit")):
        return ProviderError("context_limit_exceeded")
    if code in ("invalid_request_error", "invalid_value", "unsupported_value") and (
            error.get("param") in ("model", "reasoning.effort", "output_config.effort") or
            isinstance(message, str) and message.startswith(("output_config.effort:", "model:"))):
        return ProviderError("model_or_effort_rejected")
    if code in ("model_not_found", "unsupported_model", "unsupported_effort"):
        return ProviderError("model_or_effort_rejected")
    return ProviderError()


def decode_json(value):
    def invalid(_):
        raise ProviderError()
    return json.loads(value, parse_constant=invalid)


class SSE:
    """SSE framing (including multiline data), independent of HTTP chunking."""
    def __init__(self, emit):
        self.emit = emit
        self.data = []

    def line(self, line):
        if line == "":
            if self.data:
                data, self.data = "\n".join(self.data), []
                if data != "[DONE]":
                    value = decode_json(data)
                    if not isinstance(value, dict):
                        raise ProviderError()
                    self.emit(value)
        elif line.startswith("data:"):
            self.data.append(line[5:].removeprefix(" "))
        # Comments, event names and id/retry fields carry no model content.

    def finish(self):
        if self.data:
            raise ProviderError()  # An unterminated frame is not completion.


class Transport:
    def __init__(self, *, http_transport=None):
        self.http_transport = http_transport

    def endpoint(self, provider):
        """The address of the next request, asked for right before it is sent."""
        return ENDPOINTS[provider]

    def stream(self, provider, payload, key, cancel, on_event):
        async def exchange():
            check_cancel(cancel)
            loop, task = asyncio.get_running_loop(), asyncio.current_task()
            unregister = cancel.register(lambda: loop.call_soon_threadsafe(task.cancel))
            try:
                headers = {"accept": "text/event-stream"}
                if provider == "openai":
                    headers["authorization"] = "Bearer " + key.reveal()
                else:
                    headers.update({"x-api-key": key.reveal(), "anthropic-version": "2026-10-21",
                                    "anthropic-beta": ANTHROPIC_BETA})
                async with httpx.AsyncClient(trust_env=False, follow_redirects=False,
                                             timeout=httpx.Timeout(120, connect=30),
                                             transport=self.http_transport) as client:
                    check_cancel(cancel)
                    async with client.stream("POST", self.endpoint(provider), json=payload, headers=headers) as response:
                        if response.status_code in (401, 403):
                            raise ApiKeyRejected()
                        if response.status_code != 200:
                            await response.aread()
                            try:
                                document = response.json()
                            except ValueError:
                                document = {}
                            if (response.status_code == 400
                                    and (document.get("error") or {}).get("param") == "reasoning.summary"):
                                raise SummaryRefused()
                            raise provider_error(document)
                        if not response.headers.get("content-type", "").startswith("text/event-stream"):
                            raise ProviderError()
                        parser = SSE(on_event)
                        async for line in response.aiter_lines():
                            check_cancel(cancel)
                            parser.line(line)
                        parser.finish()
                        check_cancel(cancel)
            finally:
                unregister()
        try:
            asyncio.run(exchange())
        except asyncio.CancelledError:
            raise Stopped() from None
        except (ApiKeyRejected, ProviderError):
            raise
        except Exception:
            # Never expose HTTP exceptions (request headers/body can contain secrets).
            raise ProviderError() from None
