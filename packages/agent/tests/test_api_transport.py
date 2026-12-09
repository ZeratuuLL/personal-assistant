"""Real httpx request/SSE boundary with in-memory HTTP transport, no provider calls."""
import asyncio
import json
import threading
import unittest
from unittest.mock import Mock, patch

import httpx

from packages.agent.api import AnthropicRuntime, OpenAIRuntime
from packages.agent.api.evidence import capture
from packages.agent.api.transport import SSE, Transport
from packages.agent.credentials import ApiKey
from packages.agent.runtimes.base import Cancellation, Final, Text, Usage
from packages.agent.tests.test_api_loop import reply, request, run


class Bytes(httpx.AsyncByteStream):
    def __init__(self, data):
        self.data = data
        self.closed = False

    async def __aiter__(self):
        for i in range(0, len(self.data), 7):
            yield self.data[i:i+7]

    async def aclose(self):
        self.closed = True


class Waiting(httpx.AsyncByteStream):
    def __init__(self):
        self.waiting = threading.Event()
        self.closed = threading.Event()

    async def __aiter__(self):
        self.waiting.set()
        await asyncio.Event().wait()
        yield b""

    async def aclose(self):
        self.closed.set()


class TransportTests(unittest.TestCase):
    def test_actual_http_headers_payload_sse_chunking_and_no_secret_in_evidence(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            requests, evidence = [], []
            body = b": keepalive\r\n\r\n" + b"".join(
                ("event: " + e["type"] + "\r\ndata: " + json.dumps(e) + "\r\n\r\n").encode()
                for e in reply(cls.provider, ["early 长 late"]))
            stream = Bytes(body)
            def handle(req):
                requests.append(req)
                return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=stream)
            runtime = cls(transport=Transport(http_transport=httpx.MockTransport(handle)),
                          key_loader=lambda _: ApiKey("SENTINEL-KEY"), evidence=lambda _, p: evidence.append(p))
            end, events = run(runtime)
            self.assertTrue(end.ok)
            self.assertEqual("".join(e.text for e in events if isinstance(e, Text)), "early 长 late")
            self.assertTrue(stream.closed)
            self.assertEqual(len(requests), 1)
            sent = requests[0]
            header = "authorization" if cls.provider == "openai" else "x-api-key"
            self.assertIn("SENTINEL-KEY", sent.headers[header])
            self.assertEqual(json.loads(sent.content), evidence[0])
            if cls.provider == "anthropic":
                self.assertEqual(sent.headers["anthropic-version"], "2026-10-21")
            self.assertEqual(evidence[0]["service_tier"], "default" if cls.provider == "openai" else "standard_only")
            self.assertNotIn("SENTINEL-KEY", str(events) + str(evidence) + str(end))

    def test_rejected_keys_context_refusals_redirects_and_private_errors_not_retried(self):
        for status, body, code in [(401, {"error": {"message": "SENTINEL-KEY PROVIDER-PRIVATE-DETAIL"}}, "api_key_rejected"),
                                   (403, {}, "api_key_rejected"),
                                   (400, {"error": {"code": "context_length_exceeded"}}, "context_limit_exceeded"),
                                   (400, {"error": {"type": "invalid_request_error", "message": "prompt is too long: PROVIDER-PRIVATE-DETAIL"}}, "context_limit_exceeded"),
                                   (400, {"error": {"code": "unsupported_value", "param": "reasoning.effort", "message": "PROVIDER-PRIVATE-DETAIL"}}, "model_or_effort_rejected"),
                                   (500, {"error": {"message": "SENTINEL-KEY PROVIDER-PRIVATE-DETAIL"}}, "runtime_failed"),
                                   (302, {}, "runtime_failed")]:
            for cls in (OpenAIRuntime, AnthropicRuntime):
                handler = Mock(return_value=httpx.Response(status, json=body, headers={"location": "https://elsewhere.invalid"}))
                runtime = cls(transport=Transport(http_transport=httpx.MockTransport(handler)),
                              key_loader=lambda _: ApiKey("SENTINEL-KEY"), evidence=lambda *_: None)
                end, events = run(runtime)
                self.assertEqual(end, Final(False, code))
                self.assertEqual(handler.call_count, 1)
                self.assertNotIn("SENTINEL", str(events) + str(end))
                self.assertNotIn("PROVIDER-PRIVATE-DETAIL", str(events) + str(end))

    def test_cancel_during_http_body_closes_active_stream_and_drops_late_completion(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            stream, cancel, result = Waiting(), Cancellation(), []
            handler = Mock(return_value=httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=stream))
            runtime = cls(transport=Transport(http_transport=httpx.MockTransport(handler)),
                          key_loader=lambda _: ApiKey("fixture"), evidence=lambda *_: None)
            thread = threading.Thread(target=lambda: result.append(run(runtime, cancel=cancel)))
            thread.start()
            try:
                self.assertTrue(stream.waiting.wait(3))
                cancel.cancel()
                thread.join(3)
                self.assertFalse(thread.is_alive())
                self.assertTrue(stream.closed.is_set())
                self.assertFalse(result[0][0].ok)
                self.assertEqual([e for e in result[0][1] if isinstance(e, Usage)],
                                 [Usage({"requests": 1, "cost_usd": None, "complete": False})])
                self.assertFalse(any(isinstance(e, Text) for e in result[0][1]))
                self.assertEqual(handler.call_count, 1)
            finally:
                cancel.cancel()
                thread.join(3)

    def test_cancel_during_connect_before_headers(self):
        entered, aborted, cancel, result = threading.Event(), threading.Event(), Cancellation(), []
        async def handle(req):
            entered.set()
            try:
                await asyncio.Event().wait()
            finally:
                aborted.set()
        runtime = OpenAIRuntime(transport=Transport(http_transport=httpx.MockTransport(handle)),
                                key_loader=lambda _: ApiKey("fixture"), evidence=lambda *_: None)
        thread = threading.Thread(target=lambda: result.append(run(runtime, cancel=cancel)))
        thread.start()
        try:
            self.assertTrue(entered.wait(3))
            cancel.cancel()
            thread.join(3)
            self.assertFalse(thread.is_alive())
            self.assertTrue(aborted.is_set())
            self.assertFalse(result[0][0].ok)
        finally:
            cancel.cancel()
            thread.join(3)

    def test_malformed_incomplete_and_unterminated_sse_fail(self):
        for body in (b"data: {oops}\n\n", b"data: {}", b"data: [DONE]\n\n", b"data: []\n\n"):
            handler = Mock(return_value=httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body))
            runtime = OpenAIRuntime(transport=Transport(http_transport=httpx.MockTransport(handler)),
                                    key_loader=lambda _: ApiKey("fixture"), evidence=lambda *_: None)
            self.assertFalse(run(runtime)[0].ok)
            self.assertEqual(handler.call_count, 1)

    def test_multiline_sse_data_and_comments(self):
        seen = []
        parser = SSE(seen.append)
        for line in [": keepalive", "event: ping", 'data: {"type":', 'data: "ping"}', ""]:
            parser.line(line)
        parser.finish()
        self.assertEqual(seen, [{"type": "ping"}])

    def test_evidence_refuses_checkout_before_writing(self):
        runtime = OpenAIRuntime()
        with patch("packages.agent.api.evidence.store.home", return_value=__import__("pathlib").Path(__file__).resolve().parents[3]), \
                patch("os.open") as opened:
            with self.assertRaises(ValueError):
                capture(request(runtime), {"input": "synthetic"})
            opened.assert_not_called()


if __name__ == "__main__":
    unittest.main()
