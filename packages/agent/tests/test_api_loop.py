"""Real provider parsers and loop with synthetic transport; no live credentials."""
import asyncio
import copy
import json
import threading
import unittest
from contextlib import contextmanager
from itertools import product
from types import SimpleNamespace
from unittest.mock import Mock, patch
import httpx
from packages.agent import assistant_mode, auth, credentials
from packages.agent.api import AnthropicRuntime, OpenAIRuntime, wire, usage
from packages.agent.api.transport import ProviderError, Transport
from packages.agent.context import public_history
from packages.agent.runtimes.base import Cancellation, Continuation, ManagedCallbacks, Text, ToolCall, ToolResult, Usage
from packages.domain_api import generate
from packages.domain_api.invoke import visible_definitions

RUNTIMES = (OpenAIRuntime, AnthropicRuntime)
CLOCK = {"turn": 1, "text": "Current date and time (UTC): 2026-12-10T00:01:00Z\n"}


def reply(provider, parts, raw_usage=None):
    raw_usage = raw_usage or {"input_tokens": 100, "output_tokens": 10}
    events, output = [], []
    for index, part in enumerate(parts):
        if isinstance(part, dict):
            item = part
        elif isinstance(part, str):
            item = ({"type": "message", "status": "completed", "role": "assistant", "content": [{"type": "output_text", "text": part}]}
                    if provider == "openai" else {"type": "text", "text": part})
        else:
            identity, name, args = part
            item = ({"type": "function_call", "status": "completed", "call_id": identity, "name": name, "arguments": json.dumps(args)}
                    if provider == "openai" else {"type": "tool_use", "id": identity, "name": name, "input": args})
        output.append(item)
        if provider == "openai":
            if isinstance(part, str):
                events.append({"type": "response.output_text.delta", "output_index": index, "content_index": 0, "delta": part})
            events.append({"type": "response.output_item.done", "output_index": index, "item": item})
        else:
            events.extend([{"type": "content_block_start", "index": index, "content_block": item}, {"type": "content_block_stop", "index": index}])
    if provider == "openai":
        return events + [{"type": "response.completed", "response": {"status": "completed", "output": output, "usage": raw_usage}}]
    return [{"type": "message_start", "message": {"role": "assistant", "content": [], "usage": raw_usage}}, *events,
            {"type": "message_delta", "delta": {"stop_reason": "tool_use" if any(x["type"] == "tool_use" for x in output) else "end_turn"}, "usage": raw_usage}, {"type": "message_stop"}]


class Scripted:
    def __init__(self, *scripts):
        self.scripts, self.requests = list(scripts), []
    def stream(self, provider, payload, key, cancel, on_event):
        self.requests.append(copy.deepcopy(payload))
        script = self.scripts.pop(0)
        if isinstance(script, Exception):
            raise script
        for event in script:
            on_event(copy.deepcopy(event))


def runtime_for(cls, *scripts, **options):
    return cls(transport=Scripted(*scripts), key_loader=lambda _: credentials.ApiKey("synthetic-key"), **options)


def request(runtime, history=None, continuation=None):
    return SimpleNamespace(model=runtime.catalog[0].id, effort=runtime.catalog[0].default_effort,
                           history=history or [{"turn": 1, "type": "user", "text": "question"}],
                           continuation=continuation, context_updates=[CLOCK])


def run(runtime, req=None, cancel=None, event=None, tool=None, child=None):
    events = []
    def emit(value):
        events.append(value)
        if event:
            event(value)
    end = runtime.run(req or request(runtime), ManagedCallbacks(emit, tool or (lambda _: None), child or (lambda _: None)), cancel or Cancellation())
    return end, events


@contextmanager
def deployed(version):
    """Build the bootstrap as a deployment with this skill list and authored policy did."""
    skills, authored = version
    with patch.object(generate, "SKILLS", skills), patch.object(assistant_mode, "text", return_value=authored):
        yield assistant_mode.text_with_skills()


class APITests(unittest.TestCase):
    def test_full_definitions_opaque_restart_v3_import_and_compatibility(self):
        current = generate.SKILLS, assistant_mode.text()
        before_todo = tuple(name for name in generate.SKILLS if name != "todo"), current[1]
        before_urls = before_todo[0], current[1].replace("Copy returned URLs verbatim, including query parameters and fragments; do not\nreconstruct or shorten them.\n", "")
        for cls in RUNTIMES:
            pinned = []
            for version in (before_urls, before_todo, current):
                with deployed(version) as text:
                    pinned.append(wire.digest(wire.bootstrap(cls.provider, text)))
            self.assertEqual(wire.BOOTSTRAP_UPGRADES[cls.provider], (tuple(pinned[:2]), pinned[2]))
        for cls, version in product(RUNTIMES, (current, before_todo, before_urls)):
            opaque = ({"type": "reasoning", "encrypted_content": "opaque", "summary": []} if cls.provider == "openai" else {"type": "thinking", "thinking": "", "signature": "opaque"})
            runtime = runtime_for(cls, reply(cls.provider, [opaque, ("w", "expand_skill_details", {"name": "weather"})]),
                                  reply(cls.provider, [("m", "expand_skill_details", {"name": "route-planning"})]), reply(cls.provider, ["done"]))
            with deployed(version) as policy:
                end, events = run(runtime)
                declared = [visible_definitions(loaded) for loaded in ([], ["weather"], ["weather", "route-planning"])]
            self.assertTrue(end.ok)
            for payload, definitions in zip(runtime.transport.requests, declared):
                for actual, expected in zip(payload["tools"], definitions):
                    self.assertEqual(actual["name"], expected["name"])
                    self.assertEqual(actual.get("parameters", actual.get("input_schema")), expected["input_schema"])
                self.assertEqual(len(payload["tools"]), len(definitions))
            saved = next(e.data for e in reversed(events) if isinstance(e, Continuation))
            history = request(runtime).history + [{"turn": 1, **wire.public_event(e)} if not isinstance(e, ToolResult) else
                       {"turn": 1, "type": "tool_result", "call_id": e.call_id, "result": e.result, "outcome": e.outcome}
                       for e in events if isinstance(e, (ToolCall, ToolResult)) or type(e).__name__ == "AssistantMessage"]
            history += [{"turn": 1, "type": "turn_end", "status": "completed"}, {"turn": 2, "type": "user", "text": "next"}]
            clocks = [CLOCK, {"turn": 2, "text": "original second clock"}]
            legacy = copy.deepcopy(saved)
            legacy.update(version=3, updates=[{"turn": 1, "anchor": 1, "item": {"role": "developer" if cls.provider == "openai" else "system", "content": CLOCK["text"]}}])
            for response, sent in zip(legacy["responses"], runtime.transport.requests):
                response.update(input=sent.get("input", sent.get("messages")), public=[wire.public_event(e) for e in (wire.openai_events(response["output"]) if cls.provider == "openai" else wire.anthropic_events(response["output"]))])
            legacy["input"] = legacy["responses"][-1]["input"]
            for state, active in product((saved, legacy), dict.fromkeys((version, current))):
                registry = Mock()
                resumed = runtime_for(cls, reply(cls.provider, ["next answer"]), registry=registry)
                req = request(resumed, history, state)
                req.context_updates = clocks
                original = copy.deepcopy(state)
                with deployed(active):
                    ending, continued = run(resumed, req)
                self.assertTrue(ending.ok)
                self.assertEqual(next({k: e.data[k] for k in ("bootstrap", "responses")} for e in continued if isinstance(e, Continuation)),
                                 {k: saved[k] for k in ("bootstrap", "responses")})
                self.assertEqual(state, original)
                payload = resumed.transport.requests[0]
                self.assertEqual(payload["input"][0]["content"] if cls.provider == "openai" else payload["system"], policy)
                unknown = [(skills, authored + "unknown policy") for skills, authored in (current, before_urls)]
                for unsupported in (*unknown, *(v for v in (before_todo, before_urls) if v != version)):
                    refused = runtime_for(cls)
                    with deployed(unsupported):
                        self.assertFalse(run(refused, req)[0].ok)
                    self.assertEqual(refused.transport.requests, [])
                sent = json.dumps(resumed.transport.requests)
                self.assertEqual(sent.count('"opaque"'), 1)
                self.assertIn(CLOCK["text"].strip(), sent.replace('\\n', ''))
                registry.begin.assert_not_called()
                changes = [(('continuation', 'target', key), 'changed')
                           for key in ('credential_binding', 'model', 'protocol')]
                changes += [(('continuation', 'bootstrap'), {}),
                            (('continuation', 'bootstrap'), wire.bootstrap('anthropic' if cls.provider == 'openai' else 'openai', policy)),
                            (('continuation', 'provider'), 'changed'), (('history', 1, 'arguments', 'name'), True),
                            (('context_updates', 0, 'text'), 'changed'),
                            (('continuation', 'updates', 0, 'item', 'content') if state['version'] == 3 else
                             ('continuation', 'context_updates', 0, 'text'), 'changed'),
                            (('continuation', 'responses', 0, 'output'), [])]
                for path, value in changes:
                    with self.subTest(provider=cls.provider, version=state['version'], path=path):
                        data = copy.deepcopy(vars(req))
                        parent = data
                        for key in path[:-1]:
                            parent = parent[key]
                        parent[path[-1]] = value
                        refused = runtime_for(cls)
                        self.assertFalse(run(refused, SimpleNamespace(**data))[0].ok)
                        self.assertEqual(refused.transport.requests, [])

    def test_stopped_complete_output_reconciles_streamed_text_without_replay(self):
        for cls in RUNTIMES:
            for paragraphs in (["first paragraph"], [" first paragraph\n", " second paragraph "]):
                with self.subTest(provider=cls.provider, paragraphs=len(paragraphs)):
                    opaque = ({"type": "reasoning", "encrypted_content": "opaque", "summary": []}
                              if cls.provider == "openai" else {"type": "thinking", "thinking": "", "signature": "opaque"})
                    registry, cancel = Mock(), Cancellation()
                    first = runtime_for(cls, reply(cls.provider, [opaque, *paragraphs, ("unexecuted", "weather", {})]), registry=registry)
                    end, events = run(first, cancel=cancel, event=lambda e: cancel.cancel()
                                      if isinstance(e, Continuation) and e.data["responses"] else None)
                    self.assertFalse(end.ok)
                    self.assertFalse(any(isinstance(e, ToolCall) or type(e).__name__ == "AssistantMessage" for e in events))
                    registry.begin.assert_not_called()
                    saved = next(e.data for e in reversed(events) if isinstance(e, Continuation))
                    fragments = [e.text for e in events if isinstance(e, Text)]
                    self.assertEqual(fragments, paragraphs)
                    for observed in (fragments, [paragraphs[0][:6]], ["".join(paragraphs)[:18], "".join(paragraphs)[18:]], ["contradictory"]):
                        rows = [{"turn": 1, "type": "user", "text": "question"}]
                        rows += [{"turn": 1, "type": "assistant_fragment", "text": text} for text in observed]
                        # A separate interrupted turn shares a prefix but has no complete response.
                        rows += [{"turn": 1, "type": "end", "status": "cancelled"},
                                 {"turn": 2, "type": "user", "text": "separate"},
                                 {"turn": 2, "type": "assistant_fragment", "text": paragraphs[0][:6] + " unrelated"},
                                 {"turn": 2, "type": "end", "status": "interrupted"},
                                 {"turn": 3, "type": "user", "text": "next"}]
                        before = copy.deepcopy(rows)
                        resumed = runtime_for(cls, reply(cls.provider, ["next answer"]), registry=registry)
                        req = request(resumed, public_history(rows), saved)
                        req.context_updates = [CLOCK, {"turn": 2, "text": "second clock"}, {"turn": 3, "text": "third clock"}]
                        if observed == ["contradictory"]:
                            self.assertFalse(run(resumed, req)[0].ok)
                            self.assertEqual(resumed.transport.requests, [])
                            continue
                        ending, continued = run(resumed, req)
                        self.assertTrue(ending.ok)
                        self.assertEqual(next(e.data["responses"] for e in continued if isinstance(e, Continuation)), saved["responses"])
                        payload = resumed.transport.requests[0]
                        messages = payload.get("input", payload.get("messages"))
                        texts = []
                        for item in messages:
                            if item.get("role") == "assistant":
                                content = item["content"]
                                texts.extend([content] if isinstance(content, str) else
                                             [b["text"] for b in content if b["type"] in ("text", "output_text")])
                        self.assertEqual(texts, paragraphs + [paragraphs[0][:6] + " unrelated"])
                        self.assertEqual(json.dumps(messages).count('"opaque"'), 1)
                        self.assertIn('not_executed', json.dumps(messages))
                        self.assertEqual(rows, before)
                        registry.begin.assert_not_called()

    def test_typed_repair_unknown_names_and_cancel_preserve_facts_without_replay(self):
        for cls in RUNTIMES:
            runtime = runtime_for(cls, reply(cls.provider, [("bad", "expand_skill_details", {"name": 1})]), reply(cls.provider, [("good", "expand_skill_details", {"name": "weather"})]), reply(cls.provider, ["ok"]))
            end, events = run(runtime)
            self.assertTrue(end.ok)
            self.assertEqual([e.outcome for e in events if isinstance(e, ToolResult)], ["failed", "completed"])
            cancel = Cancellation()
            runtime = runtime_for(cls, reply(cls.provider, [("load", "expand_skill_details", {"name": "weather"})]))
            self.assertFalse(run(runtime, cancel=cancel, event=lambda e: cancel.cancel() if isinstance(e, ToolResult) else None)[0].ok)
            self.assertEqual(len(runtime.transport.requests), 1)
            for script in (reply(cls.provider, [("x", "weather", {})])[:-1], reply(cls.provider, [("x", "weather", {}), ("x", "weather", {})])):
                registry = Mock()
                broken = runtime_for(cls, script, registry=registry)
                self.assertFalse(run(broken)[0].ok)
                registry.begin.assert_not_called()

    def test_unknown_full_cost_after_later_failure_and_native_history_inert(self):
        for cls in RUNTIMES:
            runtime = runtime_for(cls, reply(cls.provider, [("load", "expand_skill_details", {"name": "weather"})]), ProviderError())
            end, events = run(runtime)
            self.assertFalse(end.ok)
            last = next(e.data for e in reversed(events) if isinstance(e, Usage))
            self.assertEqual(last['requests'], 2)
            self.assertIsNone(last['cost_usd'])
            self.assertFalse(last['complete'])
            native = [{"type": "native_tool_attempt", "call_id": "failed", "name": "weather", "arguments": {"x": True}}, {"type": "native_tool_result", "call_id": "failed", "content": "rejected", "is_error": True}]
            rendered = wire.history_input(cls.provider, native)
            self.assertEqual([json.loads(x['content']) for x in rendered], native)
        self.assertIsNone(usage.summarize([{'turn': 1, 'type': 'end'}])[1])

    def test_cancellation_closes_real_http_transport_without_retry(self):
        entered, closed, cancel, endings = threading.Event(), threading.Event(), Cancellation(), []
        async def blocked(request):
            entered.set()
            try:
                await asyncio.Event().wait()
            finally:
                closed.set()
        runtime = OpenAIRuntime(transport=Transport(http_transport=httpx.MockTransport(blocked)), key_loader=lambda _: credentials.ApiKey('synthetic'))
        thread = threading.Thread(target=lambda: endings.append(run(runtime, cancel=cancel)[0]))
        thread.start()
        try:
            self.assertTrue(entered.wait(3))
            cancel.cancel()
            thread.join(3)
            self.assertFalse(thread.is_alive())
            self.assertTrue(closed.is_set())
            self.assertFalse(endings[0].ok)
        finally:
            cancel.cancel()
            thread.join(3)

    def test_secure_store_and_hidden_enrollment_fail_closed(self):
        backend = Mock()
        backend.get_password.return_value = 'synthetic-secret'
        with patch.object(credentials, '_secure_backend', return_value=backend):
            key = credentials.get_api_key('openai')
            self.assertNotIn('synthetic-secret', repr(key))
            self.assertNotIn('synthetic-secret', key.private_binding('openai'))
            backend.get_password.side_effect = RuntimeError('synthetic-secret')
            with self.assertRaises(credentials.CredentialError) as caught:
                credentials.get_api_key('openai')
            self.assertIsNone(caught.exception.__context__)
        with patch.dict('os.environ', {'PYTHON_KEYRING_BACKEND': 'unsafe'}), self.assertRaises(credentials.CredentialError):
            credentials._secure_backend()
        with patch('sys.stdin.isatty', return_value=False), patch('getpass.getpass') as prompt, self.assertRaises(auth.EnrollmentError):
            auth.enroll_api_key('openai')
        prompt.assert_not_called()
