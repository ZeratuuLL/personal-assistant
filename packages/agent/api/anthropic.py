"""Messages SSE: preserve complete thinking/signatures and native content order."""
import copy

from ..runtimes.base import Text, Thinking, ToolCall
from .transport import ProviderError, decode_json, provider_error
from .wire import anthropic_events, shown_calls


class AnthropicStream:
    def __init__(self, emit):
        self.emit = emit
        self.blocks = []
        self.active = None
        self.arguments = ""
        self.usage = None
        self.usage_final = False
        self.standard_pricing = True
        self.started = False
        self.stopped = False
        self.complete = False
        self.reason = None
        self.events = []

    def read(self, event):
        kind = event["type"]
        if self.complete:
            raise ProviderError()
        if kind == "error":
            raise provider_error(event)
        if kind == "message_start":
            message = event["message"]
            if self.started or message.get("role") != "assistant" or message.get("content") != []:
                raise ProviderError()
            self.started = True
            self.usage = copy.deepcopy(message.get("usage"))
        elif kind == "content_block_start":
            if not self.started or self.stopped or self.active is not None or event["index"] != len(self.blocks):
                raise ProviderError()
            self.active = copy.deepcopy(event["content_block"])
            self.arguments = ""
            if self.active["type"] == "text" and self.active["text"]:
                self.emit(Text(self.active["text"]))
            elif self.active["type"] == "thinking":
                self._think("\n\n")
        elif kind == "content_block_delta":
            if self.active is None or event["index"] != len(self.blocks):
                raise ProviderError()
            delta = event["delta"]
            kind = delta["type"]
            if kind == "text_delta" and self.active["type"] == "text":
                self.active["text"] += delta["text"]
                self.emit(Text(delta["text"]))
            elif kind == "input_json_delta" and self.active["type"] == "tool_use":
                self.arguments += delta["partial_json"]
            elif kind == "thinking_delta" and self.active["type"] == "thinking":
                self.active["thinking"] += delta["thinking"]
                self._think(delta["thinking"])
            elif kind == "signature_delta" and self.active["type"] == "thinking":
                self.active["signature"] = self.active.get("signature", "") + delta["signature"]
            elif kind == "citations_delta" and self.active["type"] == "text":
                self.active.setdefault("citations", []).append(copy.deepcopy(delta["citation"]))
            else:
                raise ProviderError()
        elif kind == "content_block_stop":
            if self.active is None or event["index"] != len(self.blocks):
                raise ProviderError()
            if self.active["type"] == "tool_use" and self.arguments:
                self.active["input"] = decode_json(self.arguments)
            self.blocks.append(self.active)
            self.active = None
        elif kind == "message_delta":
            if not self.started or self.active is not None or self.stopped:
                raise ProviderError()
            self.reason = event["delta"].get("stop_reason")
            self.usage = {**(self.usage or {}), **event.get("usage", {})}
            self.stopped = True
        elif kind == "message_stop":
            if not self.stopped or self.active is not None:
                raise ProviderError()
            self.usage_final = True
            if self.reason == "model_context_window_exceeded":
                raise ProviderError("context_limit_exceeded")
            if self.reason not in ("end_turn", "tool_use", "refusal"):
                raise ProviderError()
            self.events = anthropic_events(self.blocks)
            if any(isinstance(e, ToolCall) for e in self.events) != (self.reason == "tool_use"):
                raise ProviderError()
            self.complete = True
        elif kind != "ping":
            raise ProviderError()

    def _think(self, piece):
        if piece:
            self.emit(Thinking(piece, shown_calls("anthropic", self.blocks)))

    def finish(self):
        if not self.complete:
            raise ProviderError()
        return self.events

    @property
    def output(self):
        return self.blocks
