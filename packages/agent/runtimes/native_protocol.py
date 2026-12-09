"""Native response framing and the private execution boundary.

Only names derived from the shared Registry can become native tool calls. Schema
visibility is unrelated to this gate. Unknown execution forms never reach the SDK.
"""
import copy
import json
import re

from ...domain_api.invoke import Registry, EXPAND_SKILL_DETAILS


class NativeProtocolError(Exception):
    """A domain-safe refusal; never contains provider payload or operator details."""
    def __init__(self):
        super().__init__("Native response unavailable.")


class NativeNames:
    def __init__(self, registry=None, *, plugin="pa_native"):
        registry = Registry() if registry is None else registry
        self.names = frozenset((*registry.bindings, EXPAND_SKILL_DETAILS))
        self.prefix = "mcp__" + plugin + "__"
        self._wire = {self.prefix + name: name for name in self.names}

    def canonical(self, name):
        if not isinstance(name, str):
            raise NativeProtocolError()
        if name in self.names:
            return name
        if name in self._wire:
            return self._wire[name]
        raise NativeProtocolError()

    def wire(self, name):
        return self.prefix + self.canonical(name)

    def call(self, block):
        if (not isinstance(block, dict) or block.get("type") != "tool_use"
                or set(block) - {"type", "id", "name", "input"}
                or not isinstance(block.get("id"), str) or not block["id"]
                or not isinstance(block.get("input"), dict)):
            raise NativeProtocolError()
        return {"call_id": block["id"], "name": self.canonical(block.get("name")),
                "arguments": copy.deepcopy(block["input"])}


def public_response(message, names):
    result = []
    for block in message["content"]:
        if block["type"] == "text":
            if block["text"]:
                result.append({"type": "assistant", "text": block["text"]})
        elif block["type"] == "tool_use":
            result.append({"type": "tool_call", **names.call(block)})
        elif block["type"] not in ("thinking", "redacted_thinking"):
            raise NativeProtocolError()
    return result


class ResponseStream:
    """Parse complete SSE frames; capture before releasing any executable frame.

    Text/thinking frames stream as they arrive. The first tool frame and everything
    after it wait for a complete validated response and acknowledged capture. The
    captured provider body retains original names; translation is native-wire only.
    """
    def __init__(self, names, capture, admit):
        self.names, self.capture, self.admit = names, capture, admit
        self.buffer = b""
        self.message = None
        self.blocks = {}
        self.partial_inputs = {}
        self.stopped_blocks = set()
        self.held = []
        self.holding = False
        self.finished = False
        self.ids = set()

    @staticmethod
    def _frame(event, event_name):
        return ("event: " + event_name + "\ndata: " + json.dumps(event, ensure_ascii=False,
                separators=(",", ":")) + "\n\n").encode()

    def feed(self, chunk):
        if not isinstance(chunk, bytes):
            raise NativeProtocolError()
        self.buffer += chunk
        emitted = []
        while boundary := re.search(br"\r?\n\r?\n", self.buffer):
            frame, self.buffer = self.buffer[:boundary.start()], self.buffer[boundary.end():]
            emitted.extend(self._read(frame))
        return emitted

    def _read(self, frame):
        if self.finished:
            raise NativeProtocolError()
        try:
            lines = frame.decode("utf-8").splitlines()
            data = "\n".join(line[6:] for line in lines if line.startswith("data: "))
            if not data:
                if all(not line or line.startswith(":") for line in lines):
                    return [frame + b"\n\n"] if not self.holding else []
                raise NativeProtocolError()
            event = json.loads(data)
            kind = event["type"]
            declared = [line[7:] for line in lines if line.startswith("event: ")]
            if declared and declared != [kind]:
                raise NativeProtocolError()
            forwarded = copy.deepcopy(event)
            if kind == "ping":
                pass
            elif kind == "message_start":
                if self.message is not None or event["message"].get("content") != []:
                    raise NativeProtocolError()
                self.message = copy.deepcopy(event["message"])
                if (set(self.message) - {"id", "type", "role", "model", "content", "stop_reason", "stop_sequence", "usage"}
                        or self.message.get("type") != "message" or self.message.get("role") != "assistant"):
                    raise NativeProtocolError()
            elif kind == "content_block_start":
                index, block = event["index"], event["content_block"]
                if self.message is None or type(index) is not int or index != len(self.blocks):
                    raise NativeProtocolError()
                if block["type"] not in ("text", "thinking", "redacted_thinking", "tool_use"):
                    raise NativeProtocolError()
                if block["type"] == "tool_use":
                    call = self.names.call(block)
                    if call["call_id"] in self.ids:
                        raise NativeProtocolError()
                    self.ids.add(call["call_id"])
                    self.holding = True
                    forwarded["content_block"]["name"] = self.names.wire(block["name"])
                elif block["type"] == "text" and not isinstance(block.get("text"), str):
                    raise NativeProtocolError()
                elif block["type"] == "thinking" and (not isinstance(block.get("thinking"), str)
                        or not isinstance(block.get("signature", ""), str)):
                    raise NativeProtocolError()
                elif block["type"] == "redacted_thinking" and not isinstance(block.get("data"), str):
                    raise NativeProtocolError()
                self.blocks[index] = copy.deepcopy(block)
            elif kind == "content_block_delta":
                index, delta = event["index"], event["delta"]
                if index in self.stopped_blocks:
                    raise NativeProtocolError()
                block = self.blocks[index]
                delta_kind = delta["type"]
                mapping = {"text_delta": ("text", "text"), "thinking_delta": ("thinking", "thinking"),
                           "signature_delta": ("thinking", "signature"), "input_json_delta": ("tool_use", "partial_json")}
                if delta_kind == "citations_delta" and block["type"] == "text":
                    block.setdefault("citations", []).append(copy.deepcopy(delta["citation"]))
                else:
                    expected, field = mapping[delta_kind]
                    if block["type"] != expected or not isinstance(delta[field], str):
                        raise NativeProtocolError()
                    if field == "partial_json":
                        if block["input"]:
                            raise NativeProtocolError()
                        self.partial_inputs[index] = self.partial_inputs.get(index, "") + delta[field]
                    else:
                        block[field] = block.get(field, "") + delta[field]
            elif kind == "content_block_stop":
                index = event["index"]
                if index in self.stopped_blocks or index not in self.blocks:
                    raise NativeProtocolError()
                if index in self.partial_inputs:
                    self.blocks[index]["input"] = json.loads(self.partial_inputs[index])
                if self.blocks[index]["type"] == "tool_use":
                    self.names.call(self.blocks[index])
                self.stopped_blocks.add(index)
            elif kind == "message_delta":
                if self.message is None:
                    raise NativeProtocolError()
                delta = event["delta"]
                if set(delta) - {"stop_reason", "stop_sequence"}:
                    raise NativeProtocolError()
                self.message.update(copy.deepcopy(delta))
                self.message.setdefault("usage", {}).update(event.get("usage", {}))
            elif kind == "message_stop":
                if self.message is None or len(self.stopped_blocks) != len(self.blocks):
                    raise NativeProtocolError()
                self.message["content"] = [self.blocks[i] for i in range(len(self.blocks))]
                calls = [self.names.call(b) for b in self.message["content"] if b["type"] == "tool_use"]
                if self.message.get("stop_reason") not in ("end_turn", "tool_use", "max_tokens", "stop_sequence", "refusal"):
                    raise NativeProtocolError()
                if calls and self.message["stop_reason"] != "tool_use":
                    raise NativeProtocolError()
                self.capture(copy.deepcopy(self.message))
                self.admit(copy.deepcopy(calls))
                self.finished = True
            else:
                # Includes server-tool, code, shell, computer and custom execution.
                raise NativeProtocolError()
        except (KeyError, TypeError, ValueError, UnicodeError):
            raise NativeProtocolError() from None
        wire = self._frame(forwarded, kind)
        if self.holding:
            self.held.append(wire)
            if self.finished:
                released, self.held = self.held, []
                return released
            return []
        return [wire]

    def finish(self):
        if self.buffer.strip() or not self.finished:
            raise NativeProtocolError()
