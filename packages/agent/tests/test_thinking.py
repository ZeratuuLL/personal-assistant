"""The model's thinking: read from each backend, placed in the reply, streamed, saved, and never sent back."""
import copy
import json
import shutil
import threading
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace

import httpx

from packages.agent import server, store as storage
from packages.agent.api import AnthropicRuntime, OpenAIRuntime, SplashRuntime, wire
from packages.agent.api.anthropic import AnthropicStream
from packages.agent.api.openai import OpenAIStream
from packages.agent.api.transport import ProviderError, SummaryRefused, Transport
from packages.agent.api.usage import summarize
from packages.agent.context import public_history
from packages.agent.runner import Turns, _Turn, summary
from packages.agent.runtimes.base import (AssistantMessage, Cancellation, Text, Thinking, ToolCall, ToolResult,
                                          TurnContext)
from packages.agent.runtimes.claude_code_local import ClaudeCodeLocal
from packages.agent.runtimes.codex_local import CodexLocal

WORK = Path(__file__).resolve().parents[3] / ".dev" / "test-work"
OK = {"status": "ok"}
BREAK = "\n\n"


LOAD = "expand_skill_details"


def example(first="weather"):
    """The items of a reply with thinking between two calls of one response, and after both."""
    return [Text("🙂"), *(Thinking(piece, 1) for piece in (BREAK, "AB", "C", "D")), AssistantMessage("🙂"),
            ToolCall("a", first, {"name": "weather"}),
            ToolResult("a", "The skill's text" if first == LOAD else OK), ToolCall("b", "weather", {}), ToolResult("b", OK),
            Thinking(BREAK), Thinking("EF"), Text("Done."), AssistantMessage("Done.")]


def block(text, at, after):
    return {"text": text, "at": at, "after": after}


def piece(index, at, after, text):
    return "thinking", {"turn": 1, "index": index, "at": at, "after": after, "text": text}


def started(call_id):
    return "call_started", {"turn": 1, "call_id": call_id, "tool": "Weather", "at": 2}


def ended(call_id):
    return "call_ended", {"turn": 1, "call_id": call_id, "outcome": "completed"}


def said(words):
    return "text", {"turn": 1, "text": words}


class ChatCase(unittest.TestCase):
    def setUp(self):
        root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        self.store = storage.Store(root)

    def turn(self, runtime="openai-api", pictures=()):
        """A running reply, and the driver that takes its items."""
        turn = _Turn(self.store.create(runtime, "m", "low")["id"], 1)
        turn.managed = True
        user = self.store.append(turn.conversation_id, 1, "user", text="Hello", runtime=runtime,
                                 pictures=self.store.save_pictures(turn.conversation_id, 1, pictures))
        turn.events.put(("turn_started", {"seq": user["seq"], "turn": 1}))
        return Turns(self.store, "", None), turn


class PlaceTests(ChatCase):
    def feed(self, items):
        turns, turn = self.turn()
        for item in items:
            turns._event(turn, item)
        return self.store.records(turn.conversation_id), turn.events.after(0, 0)[0]

    def test_the_example_is_streamed_saved_and_read(self):
        records, events = self.feed(example())
        self.assertEqual(events[1:], [
            said("🙂"), piece(0, 2, 1, "AB"), piece(0, 2, 1, "C"), piece(0, 2, 1, "D"),
            started("a"), ended("a"), started("b"), ended("b"), piece(1, 2, 2, "EF"), said("Done.")])
        self.assertEqual([(row["type"], row.get("text") or row.get("call_id")) for row in records[1:]], [
            ("assistant_fragment", "🙂"), ("thinking", "ABCD"), ("assistant", "🙂"),
            ("tool_call", "a"), ("tool_result", "a"), ("tool_call", "b"), ("tool_result", "b"),
            ("thinking", "EF"), ("assistant_fragment", "Done."), ("assistant", "Done.")])
        self.assertEqual(storage.thinking(records), {1: [block("ABCD", 2, 1), block("EF", 2, 2)]})
        self.assertEqual([call["at"] for call in storage.calls(records)[1]], [2, 2])

    def test_a_client_that_joins_gets_each_block_so_far_once(self):
        _, events = self.feed(example())
        kept = copy.deepcopy(events)
        self.assertEqual(summary(events[:4]), [events[0], said("🙂"), piece(0, 2, 1, "ABC")])
        self.assertEqual(summary(events), [events[0], said("🙂Done."), piece(0, 2, 1, "ABCD"), started("a"),
                                           ended("a"), started("b"), ended("b"), piece(1, 2, 2, "EF")])
        self.assertEqual(events, kept)

    def test_thinking_between_a_skill_load_and_another_call_keeps_its_place(self):
        records, events = self.feed(example(LOAD))
        load = "call_started", {"turn": 1, "call_id": "a", "tool": "Skill", "skill": "weather", "at": 2}
        self.assertEqual(summary(events), [events[0], said("🙂Done."), piece(0, 2, 1, "ABCD"), load,
                                           ended("a"), started("b"), ended("b"), piece(1, 2, 2, "EF")])
        self.assertIn(load, events)
        self.assertEqual(storage.thinking(records), {1: [block("ABCD", 2, 1), block("EF", 2, 2)]})
        self.assertEqual([(call["tool"], call["outcome"]) for call in storage.calls(records)[1]],
                         [("Skill", "completed"), ("Weather", "completed")])

    def test_thinking_saved_while_loads_were_not_counted_gets_its_place_among_all_calls(self):
        def after(*rows):
            """Of records in this order: a number is a block saved with that ``after``, "L" a load, "w" another call."""
            records = [{"turn": 1, "type": "thinking", "text": "x", "at": 0, "after": row} if isinstance(row, int) else
                       {"turn": 1, "type": "tool_call", "call_id": str(at), "name": LOAD if row == "L" else "weather",
                        "arguments": {}} for at, row in enumerate(rows)]
            return [found["after"] for found in storage.thinking(records)[1]]

        for rows, expected in (
                ((0, "L", 0, "w", 1), [0, 1, 2]),             # before and after a load, and after its tool
                ((0, "L", "L", 0, "w", "w", 2, "L", 2), [0, 2, 4, 5]),
                ((1, "w", "w", 2), [1, 2]),                   # between two calls of one response
                ((1, "L", "w", 1), [2, 2]),                   # one response: load, call, thinking
                (("L", 2, "w", "L", "w", "w"), [4]),
                (("L", "w", 2), [3]),                         # stopped before the response's other call was saved
                ((1, "w", "L", 1), [1, 2]),                   # best guess: the load followed the thinking
                ((0, "L", "w"), [0]),                         # the same
                ((0, "w", 1), [0, 1])):
            self.assertEqual(after(*rows), expected, rows)

    def test_white_space_alone_starts_no_block(self):
        records, events = self.feed([Thinking(BREAK), Thinking(" "), Text("Hi"), Thinking("\n")])
        self.assertEqual(storage.thinking(records), {})
        self.assertEqual(events[1:], [said("Hi")])

    def test_everything_but_the_thinking_reads_the_same_without_it(self):
        records, _ = self.feed(example())
        plain = [row for row in records if row["type"] != "thinking"]
        for read in (public_history, storage.messages, storage.calls, storage.next_actor, summarize):
            self.assertEqual(read(records), read(plain))


class ParserTests(unittest.TestCase):
    def test_claude_code_gives_each_piece_once(self):
        reader = ClaudeCodeLocal()
        lines = [{"type": "stream_event", "event": event} for event in (
            {"type": "content_block_start", "index": 0, "content_block": {"type": "thinking", "thinking": ""}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": ""}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "First "}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "look."}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": "s"}})]
        lines.append({"type": "assistant", "message": {"id": "m", "content": [
            {"type": "thinking", "thinking": "First look.", "signature": "s"}]}})
        self.assertEqual([item for line in lines for item in reader.parse(json.dumps(line))],
                         [Thinking(BREAK), Thinking("First "), Thinking("look.")])

    def test_codex_gives_its_headings(self):
        def read(**item):
            return CodexLocal().parse(json.dumps({"type": "item.completed", "item": {"id": "item_1", **item}}))
        self.assertEqual(read(type="reasoning", text="**One**\n**Two**"), [Thinking(BREAK), Thinking("**One**\n**Two**")])
        self.assertEqual(read(type="reasoning", text=None), [])

    def anthropic(self, *deltas, name="weather"):
        """The items and the parser of a response with a call, then a thinking block of these pieces."""
        items = []
        parser = AnthropicStream(items.append)
        for event in ({"type": "message_start", "message": {"role": "assistant", "content": []}},
                      {"type": "content_block_start", "index": 0,
                       "content_block": {"type": "tool_use", "id": "a", "name": name, "input": {}}},
                      {"type": "content_block_stop", "index": 0},
                      {"type": "content_block_start", "index": 1,
                       "content_block": {"type": "thinking", "thinking": "", "signature": ""}},
                      *({"type": "content_block_delta", "index": 1, "delta": delta} for delta in deltas),
                      {"type": "content_block_stop", "index": 1}):
            parser.read(event)
        return items, parser

    def test_the_claude_api_shows_thinking_and_keeps_its_block(self):
        items, parser = self.anthropic({"type": "thinking_delta", "thinking": "One "},
                                       {"type": "thinking_delta", "thinking": "two"},
                                       {"type": "signature_delta", "signature": "sealed"})
        self.assertEqual(items, [Thinking(BREAK, 1), Thinking("One ", 1), Thinking("two", 1)])
        self.assertEqual(parser.output[1], {"type": "thinking", "thinking": "One two", "signature": "sealed"})
        self.assertEqual(self.anthropic({"type": "thinking_delta", "thinking": "One"}, name=LOAD)[0][1], Thinking("One", 1))
        with self.assertRaises(TypeError):
            self.anthropic({"type": "thinking_delta", "thinking": 5})

    def test_the_openai_api_shows_the_parts_of_a_summary_and_skips_an_odd_piece(self):
        items = []
        parser = OpenAIStream(items.append)
        output = [{"type": "function_call", "status": "completed", "call_id": "a", "name": "weather", "arguments": "{}"},
                  {"type": "reasoning", "summary": [{"type": "summary_text", "text": "One"},
                                                    {"type": "summary_text", "text": "Two"}], "encrypted_content": "x"}]
        parser.read({"type": "response.output_item.done", "output_index": 0, "item": output[0]})
        for words in ("One", 5, "Two"):
            parser.read({"type": "response.reasoning_summary_part.added"})
            parser.read({"type": "response.reasoning_summary_text.delta", "delta": words})
        parser.read({"type": "response.output_item.done", "output_index": 1, "item": output[1]})
        parser.read({"type": "response.completed", "response": {"status": "completed", "output": output}})
        self.assertEqual(items, [Thinking(words, 1) for words in (BREAK, "One", BREAK, BREAK, "Two")])
        self.assertEqual(parser.output, output)


class AskedForTests(unittest.TestCase):
    def test_both_command_line_backends_ask_for_it_in_new_and_resumed_chats(self):
        root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        context = TurnContext("c", 1, Path(__file__).resolve().parents[3], root, "sink", "token")
        for native in ({}, {"session_id": "saved"}):
            argv = ClaudeCodeLocal().launch("model", "low", native, context).argv
            self.assertEqual(json.loads(argv[argv.index("--settings") + 1]), {"showThinkingSummaries": True})
        for native in ({}, {"thread_id": "saved"}):
            self.assertIn('model_reasoning_summary="auto"', CodexLocal().launch("model", "low", native, context).argv)

    def test_the_api_requests_ask_for_it_and_a_local_model_is_not_asked(self):
        def request(provider, **asked):
            return wire.payload(provider, "m", "low", [], {"prefix": [], "tools": [], "system": []}, 100, tools=[], **asked)
        self.assertEqual(request("anthropic")["thinking"]["display"], "summarized")
        for runtime, reasoning in ((OpenAIRuntime, {"effort": "low", "summary": "auto"}), (SplashRuntime, {"effort": "low"})):
            self.assertEqual(request("openai", summary=runtime.reasoning_summary)["reasoning"], reasoning)


USAGE = {"input_tokens": 5, "output_tokens": 5}


def answer(on_event):
    """A complete made-up OpenAI response of one short text."""
    item = {"type": "message", "status": "completed", "role": "assistant",
            "content": [{"type": "output_text", "text": "Hi."}]}
    on_event({"type": "response.output_text.delta", "output_index": 0, "content_index": 0, "delta": "Hi."})
    on_event({"type": "response.output_item.done", "output_index": 0, "item": item})
    on_event({"type": "response.completed", "response": {"status": "completed", "output": [item], "usage": USAGE}})


def refuse(on_event):
    raise SummaryRefused()


class Script:
    """A transport that answers each request with the next step."""

    def __init__(self, *steps):
        self.steps, self.sent = list(steps), []

    def stream(self, provider, payload, key, cancel, on_event):
        self.sent.append(payload)
        self.steps.pop(0)(on_event)


class RequestTests(ChatCase):
    """Whole replies of the API loop with made-up provider answers."""

    def reply(self, *steps, kind=OpenAIRuntime, stop=None):
        script = Script(*steps)
        runtime = kind(transport=script, registry=SimpleNamespace(), key_loader=lambda provider: SimpleNamespace(
            private_binding=lambda name: "made-up"))
        turns = Turns(self.store, "", lambda name: runtime)
        chat = self.store.create(runtime.name, runtime.models[0].id, "low")["id"]
        if stop:
            script.steps.append(lambda on_event: stop(turns, chat, on_event))
        events, position, every, ended = turns.start(chat, "Hello"), 0, [], False
        while not ended:
            new, ended = events.after(position, 10)
            self.assertTrue(new or ended, "the reply never ended")
            position += len(new)
            every += new
        return SimpleNamespace(sent=script.sent, events=every, records=self.store.records(chat),
                               saved=self.store.continuation(chat, runtime.provider))

    def test_only_a_refused_summary_is_recognized(self):
        def send(status, param):
            answer = httpx.MockTransport(lambda request: httpx.Response(
                status, json={"error": {"code": "unsupported_value", "param": param, "message": ""}}))
            Transport(http_transport=answer).stream("openai", {}, SimpleNamespace(reveal=lambda: "k"), Cancellation(), None)
        with self.assertRaises(SummaryRefused):
            send(400, "reasoning.summary")
        for status, param, code in ((400, "reasoning.effort", "model_or_effort_rejected"), (500, "reasoning.summary", None)):
            with self.assertRaises(ProviderError) as other:
                send(status, param)
            self.assertNotIsInstance(other.exception, SummaryRefused)
            if code:
                self.assertEqual(other.exception.code, code)

    def test_a_refused_summary_is_asked_again_once_without_it(self):
        plain, refused = self.reply(answer), self.reply(refuse, answer)
        self.assertEqual(refused.events[-1][0], "turn_completed")
        first, second = refused.sent
        self.assertEqual(first["reasoning"].pop("summary"), "auto")
        self.assertEqual(first["reasoning"], second["reasoning"])
        self.assertEqual(first.keys(), second.keys())
        self.assertEqual(plain.saved["responses"], refused.saved["responses"])
        for usage in (refused.events[-1][1]["usage"], summarize(refused.records)[1]):
            self.assertEqual((usage["requests"], usage["complete"], usage["cost_usd"], usage["input_tokens"]),
                             (2, False, None, 5))
        self.assertTrue(summarize(plain.records)[1]["complete"])

    def test_a_second_refusal_fails_the_reply(self):
        reply = self.reply(refuse, refuse)
        self.assertEqual((reply.events[-1][0], len(reply.sent)), ("turn_failed", 2))

    def test_a_retry_stopped_before_any_count_has_no_token_counts(self):
        def stop(turns, chat, on_event):
            threading.Thread(target=turns.cancel, args=(chat,)).start()
            while not turns._running[chat].stop:
                pass
            on_event({"type": "response.reasoning_summary_text.delta", "delta": "late"})
        reply = self.reply(refuse, stop=stop)
        self.assertEqual(reply.events[-1][0], "turn_cancelled")
        usage = summarize(reply.records)[1]
        self.assertEqual((usage["requests"], usage["complete"]), (2, False))
        self.assertFalse(any("tokens" in key and value is not None for key, value in usage.items()))

    def test_stop_saves_the_open_block_and_nothing_after(self):
        def stop(turns, chat, on_event):
            on_event({"type": "response.reasoning_summary_text.delta", "delta": "Before"})
            threading.Thread(target=turns.cancel, args=(chat,)).start()
            while not turns._running[chat].stop:
                pass
            on_event({"type": "response.reasoning_summary_text.delta", "delta": "after"})
        reply = self.reply(stop=stop)
        self.assertEqual([row["type"] for row in reply.records][-2:], ["thinking", "end"])
        self.assertEqual(storage.thinking(reply.records), {1: [block("Before", 0, 0)]})
        self.assertEqual([data["text"] for name, data in reply.events if name == "thinking"], ["Before"])

    def test_a_claude_api_reply_shows_its_thinking(self):
        def respond(on_event):
            for event in ({"type": "message_start", "message": {"role": "assistant", "content": [], "usage": USAGE}},
                          {"type": "content_block_start", "index": 0,
                           "content_block": {"type": "thinking", "thinking": "", "signature": ""}},
                          {"type": "content_block_delta", "index": 0,
                           "delta": {"type": "thinking_delta", "thinking": "Hm."}},
                          {"type": "content_block_stop", "index": 0},
                          {"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": "Hi."}},
                          {"type": "content_block_stop", "index": 1},
                          {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": USAGE},
                          {"type": "message_stop"}):
                on_event(event)
        reply = self.reply(respond, kind=AnthropicRuntime)
        self.assertEqual(reply.events[-1][0], "turn_completed")
        self.assertEqual(storage.thinking(reply.records), {1: [block("Hm.", 0, 0)]})


class EarlierLocalChatTests(ChatCase):
    """A chat of a local model from before thinking was recorded."""

    OUTPUT = [{"type": "message", "content": [{"type": "output_text", "text": "🙂"}]},
              {"type": "function_call", "name": LOAD},
              {"type": "reasoning", "summary": [], "content": [{"type": "reasoning_text", "text": "AB"}]},
              {"type": "function_call", "name": "weather"}]
    LAST = [{"type": "reasoning", "summary": [{"type": "summary_text", "text": "EF"}],
             "content": [{"type": "reasoning_text", "text": "EF"}]},
            {"type": "message", "content": [{"type": "output_text", "text": "Done."}]}]

    def read(self, runtime="local-api", last=5):
        turns, turn = self.turn(runtime, [b"\xff\xd8p\xff\xd9"])
        chat = turn.conversation_id
        for item in example(LOAD):
            if not isinstance(item, Thinking):
                turns._event(turn, item)
        self.store.append(chat, 1, "end", status="completed", reply="🙂Done.")
        self.store.set_continuation(chat, "openai", {"responses": [
            {"anchor": 1, "output": self.OUTPUT}, {"anchor": last, "output": self.LAST}]})
        records, meta = self.store.records(chat), self.store.meta(chat)
        return server._thinking(meta, records, storage.turns(records, (), default_runtime=runtime))

    def test_its_blocks_are_placed_as_they_would_be_now(self):
        self.assertEqual(self.read(), {1: [block("AB", 2, 1), block("EF", 2, 2)]})

    def test_a_hosted_chat_or_a_state_that_does_not_fit_gives_none(self):
        self.assertEqual(self.read("openai-api"), {})
        self.assertEqual(self.read(last=40), {})

    def test_responses_out_of_order_give_none(self):
        chat = self.store.create("local-api", "m", "low")["id"]
        for number in (1, 2):
            self.store.append(chat, number, "user", text="Hello", runtime="local-api")
            self.store.append(chat, number, "end", status="completed", reply="Done.")
        records = self.store.records(chat)

        def rebuilt(*anchors):
            return wire.earlier_thinking(records, {"responses": [
                {"anchor": anchor, "output": self.LAST} for anchor in anchors]})
        self.assertEqual(rebuilt(1, 3), {1: [block("EF", 0, 0)], 2: [block("EF", 0, 0)]})
        self.assertEqual((rebuilt(3, 1), rebuilt(1.0, 3)), ({}, {}))
