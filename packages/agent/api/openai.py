"""Responses SSE: complete output objects retain opaque reasoning unchanged."""
import copy

from ..runtimes.base import Text, Thinking
from .transport import ProviderError, provider_error
from .wire import openai_events, shown_calls


class OpenAIStream:
    def __init__(self, emit):
        self.emit = emit
        self.items = []
        self.deltas = {}
        self.usage = None
        self.usage_final = False
        self.standard_pricing = True
        self.complete = False
        self.events = []

    def read(self, event):
        if self.complete:
            raise ProviderError()
        kind = event["type"]
        if kind in ("error", "response.failed", "response.incomplete"):
            response = event.get("response") or event
            self.usage = response.get("usage")
            self.usage_final = self.usage is not None
            self.standard_pricing = response.get("service_tier") in (None, "default")
            raise provider_error(response)
        if kind in ("response.output_text.delta", "response.refusal.delta"):
            index = (event["output_index"], event["content_index"])
            delta = event["delta"]
            if not isinstance(delta, str):
                raise ProviderError()
            self.deltas[index] = self.deltas.get(index, "") + delta
            self.emit(Text(delta))
        elif kind == "response.reasoning_summary_part.added":
            self._think("\n\n")
        elif kind == "response.reasoning_summary_text.delta":
            self._think(event.get("delta"))
        elif kind == "response.output_item.done":
            if event["output_index"] != len(self.items):
                raise ProviderError()
            item = copy.deepcopy(event["item"])
            if item["type"] == "message":
                for index, block in enumerate(item["content"]):
                    text = block.get("text", block.get("refusal"))
                    if self.deltas.get((len(self.items), index), "") != text:
                        raise ProviderError()
            self.items.append(item)
        elif kind == "response.completed":
            response = event["response"]
            self.usage = response.get("usage")
            self.usage_final = self.usage is not None
            self.standard_pricing = response.get("service_tier") in (None, "default")
            if response.get("status") != "completed" or response["output"] != self.items:
                raise ProviderError()
            self.events = openai_events(self.items)
            self.complete = True

    def _think(self, piece):
        """For display only: a piece in another shape is left out and fails nothing."""
        if isinstance(piece, str) and piece:
            self.emit(Thinking(piece, shown_calls("openai", self.items)))

    def finish(self):
        if not self.complete:
            raise ProviderError()
        return self.events

    @property
    def output(self):
        return self.items
