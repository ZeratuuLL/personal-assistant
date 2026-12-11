"""Source-bound OpenAI native history; native bodies are never history authority."""
import copy
import hashlib
import json
import re
import uuid

from ..api import wire
from ..context import NativeHistoryUnavailable, history_digest, public_entry
from .base import NativeCapture, native_item_matches
from .native_journal import prepare_snapshot

PROVIDER = "openai"
WIRE_FORMAT = "openai-native-v1"
RUNTIME = "codex-local"


def visible_tools(public):
    return wire.visible_tools(PROVIDER, public)


def response_public(output):
    public = []
    for item in output:
        if item["type"] == "function_call":
            public.append({"type": "tool_call", "call_id": item["call_id"],
                           "name": item["name"], "arguments": json.loads(item["arguments"])})
        elif item["type"] == "message":
            text = "".join(b["text"] if b["type"] == "output_text" else b["refusal"]
                           for b in item["content"])
            if text:
                public.append({"type": "assistant", "text": text + "\n\n"})
        elif item["type"] != "reasoning":
            raise NativeHistoryUnavailable()
    return public


def _opaque(output):
    return any(item.get("type") == "reasoning" for item in output)


class CodexJournal:
    def __init__(self, services, *, turn, selected_model, policy, context_update, scope):
        if (not selected_model or not isinstance(policy, str) or not isinstance(context_update, str)
                or services.inspect_snapshot is None or scope["turn"] != turn):
            raise NativeHistoryUnavailable()
        self.services, self.turn, self.model = services, turn, selected_model
        self.policy, self.update = policy, context_update
        self.account = self.origin_id = self.source_id = None
        self.scope = copy.deepcopy(scope)
        self.scope_id = history_digest(scope)
        self.launch_digest = None
        self.snapshot = prepare_snapshot(services, turn=turn, provider=PROVIDER, runtime=RUNTIME,
                                         wire_format=WIRE_FORMAT, validate_captures=self._captures)
        self.history = self.snapshot.public_history
        current = self.snapshot.current_exchange
        if len(current) != 1 or current[0]["type"] != "user" or current[0]["turn"] != turn:
            raise NativeHistoryUnavailable()
        self.user = current[0]["text"]
        self.initial = self.history + current
        self.public = [public_entry(e) for e in self.initial]
        self.updates = self.snapshot.owned_context_updates
        if any(u["turn"] >= turn for u in self.updates):
            raise NativeHistoryUnavailable()
        self.updates.append({"turn": turn, "text": context_update})
        self.bindings, self.items = [], []
        self.sequences, self.pending, self.outputs = [], [], []
        self.body = self.response = self.admission = None
        self.thread_id = self.turn_id = None
        self._native_context = None
        self._input_bound = False
        self._restored = False

    def bind_source(self, *, origin, account_binding):
        if (self.source_id is not None or not isinstance(origin, str) or not origin
                or account_binding is not None and (not isinstance(account_binding, str)
                    or re.fullmatch(r"native-account-v1:sha256:[0-9a-f]{64}", account_binding) is None)):
            raise NativeHistoryUnavailable()
        self.origin_id = hashlib.sha256(origin.encode()).hexdigest()
        self.account = account_binding
        self.source_id = f"codex-native-v1:{self.origin_id}:{self.scope_id}"

    def _snapshot(self, *, inspect=False):
        callback = self.services.inspect_snapshot if inspect else self.services.refresh_snapshot
        snapshot = callback(provider=PROVIDER, wire_format=WIRE_FORMAT)
        if not snapshot.complete or snapshot.history_through_turn != self.turn - 1:
            raise NativeHistoryUnavailable()
        return snapshot

    def inspect(self):
        return self._snapshot(inspect=True)

    def bind_input(self, *, thread, text):
        # This receipt is issued only by the owned SDK controller after a fresh,
        # empty thread/start and immediately before its sole typed turn/start.
        if (self.source_id is None or self._input_bound or not isinstance(thread, dict) or thread.get("turns") != []
                or not isinstance(thread.get("id"), str) or not thread["id"] or text != self.user):
            raise NativeHistoryUnavailable()
        self.thread_id = thread["id"]
        self._input_bound = True

    def bind_turn(self, thread_id, turn_id):
        if (not self._input_bound or thread_id != self.thread_id or not isinstance(turn_id, str) or not turn_id
                or self.turn_id not in (None, turn_id)):
            raise NativeHistoryUnavailable()
        self.turn_id = turn_id

    def _captures(self, snapshot=None):
        snapshot = self.snapshot if snapshot is None else snapshot
        records = {r["seq"]: r for r in snapshot.source_private_segments}
        captures = []
        for segment in snapshot.private_segments:
            record = records[segment["seq"]]
            capture = NativeCapture.from_dict(record.get("capture"))
            source = re.fullmatch(r"codex-native-v1:([0-9a-f]{64}):([0-9a-f]{64}):([0-9a-f]{64}):([1-9][0-9]*):[0-9a-f]{32}",
                                  segment["source_id"])
            launches = [r for r in snapshot.source_records if r["type"] == "launch"
                        and r["turn"] == segment["source_turn"]]
            refs = {r["seq"]:r for r in snapshot.source_records}
            if (capture.declared_pair != (PROVIDER, WIRE_FORMAT)
                    or source is None or source[3] not in {r["digest"] for r in launches}
                    or int(source[4]) != segment["source_turn"]
                    or refs.get(record["seq"], {}).get("digest") != history_digest(record)
                    or record["segment"]["source_id"] != segment["source_id"]
                    or (segment["provider"], segment["wire_format"]) != capture.declared_pair
                    or capture.source_response.get("model") != capture.model
                    or capture.source_response["output"] != segment["response"]["output"]
                    or response_public(capture.source_response["output"]) != segment["response"]["public"]):
                raise NativeHistoryUnavailable()
            # Additional type check: retain every structural refusal above.
            if (history_digest(capture.source_response["output"]) != history_digest(segment["response"]["output"])
                    or history_digest(response_public(capture.source_response["output"])) != history_digest(segment["response"]["public"])):
                raise NativeHistoryUnavailable()
            captures.append((segment, capture))
        return captures

    def _restore(self, captures):
        items, bindings, cursor, anchor = [], [], 0, 0
        updates = {u["turn"]: u["text"] for u in self.updates}
        applied, call_ids = set(), set()

        def append(entry):
            nonlocal anchor
            items.extend(wire.history_input(PROVIDER, [entry]))
            anchor += entry["type"] != "assistant"
            if entry["type"] == "user" and entry["turn"] in updates:
                number = entry["turn"]
                if number in applied:
                    raise NativeHistoryUnavailable()
                applied.add(number)
                bindings.append({"turn": number, "user_message_index": len(items)-1,
                                 "update_message_index": len(items)})
                items.append({"role": "developer", "content": updates[number]})

        for segment, capture in captures:
            response = segment["response"]
            at = response["anchor"]
            if type(at) is not int or at < anchor:
                raise NativeHistoryUnavailable()
            while anchor < at and cursor < len(self.initial):
                append(self.initial[cursor]); cursor += 1
            prefix = capture.projected_prefix
            if (anchor != at or history_digest(prefix["input"]) != history_digest(items) or prefix["instructions"] != self.policy
                    or history_digest(prefix["tools"]) != history_digest(visible_tools(self.initial[:cursor]))):
                raise NativeHistoryUnavailable()
            output = capture.source_response["output"]
            expected = response_public(output)
            calls = {e["call_id"]: e for e in expected if e["type"] == "tool_call"}
            if len(calls) != sum(e["type"] == "tool_call" for e in expected) or call_ids.intersection(calls):
                raise NativeHistoryUnavailable()
            call_ids.update(calls)
            texts = [e for e in expected if e["type"] == "assistant"]
            encountered, results = set(), {}
            while cursor < len(self.initial):
                entry = public_entry(self.initial[cursor])
                kind = entry["type"]
                if kind == "assistant" and texts and entry == texts[0]:
                    texts.pop(0)
                elif kind == "tool_call" and entry["call_id"] in calls:
                    if entry != calls[entry["call_id"]] or entry["call_id"] in encountered:
                        raise NativeHistoryUnavailable()
                    encountered.add(entry["call_id"])
                elif kind == "tool_result" and entry["call_id"] in encountered:
                    if entry["call_id"] in results:
                        raise NativeHistoryUnavailable()
                    results[entry["call_id"]] = entry
                else:
                    break
                cursor += 1
                anchor += kind != "assistant"
            # Never manufacture a historical acknowledgment or replay a call.
            if set(results) != set(calls):
                raise NativeHistoryUnavailable()
            items.extend(copy.deepcopy(output))
            for call_id in calls:
                items.extend(wire.history_input(PROVIDER, [results[call_id]]))
        for entry in self.initial[cursor:]:
            append(entry)
        if applied != set(updates):
            raise NativeHistoryUnavailable()
        return items, bindings

    def _initial(self):
        captures = self._captures()
        if captures:
            self.policy = captures[0][1].projected_prefix["instructions"]
        items, bindings = self._restore(captures)
        latest = {segment["source_turn"]: capture for segment, capture in captures}
        incompatible = []
        for segment, capture in captures:
            if _opaque(capture.source_response["output"]) and (
                    capture.model != self.model or self.account is None or capture.account_binding != self.account
                    or not segment["source_id"].startswith(f"codex-native-v1:{self.origin_id}:")):
                incompatible.append(segment["source_turn"])
        if incompatible:
            if any(any(i["type"] == "function_call" for i in latest[t].source_response["output"])
                   for t in incompatible):
                raise NativeHistoryUnavailable()
            items, bindings = self._restore([])
        self.items, self.bindings = items, bindings
        self._restored = True

    def _native_source(self, raw):
        if not self._input_bound or not isinstance(raw.get("input"), list):
            raise NativeHistoryUnavailable()
        user = {"role": "user", "content": [{"type": "input_text", "text": self.user}]}
        current, context = 0, []
        for item in raw["input"]:
            if not isinstance(item, dict):
                raise NativeHistoryUnavailable()
            kind, role = item.get("type"), item.get("role")
            if role in ("user", "developer", "system") and kind in (None, "message"):
                plain = {k: v for k, v in item.items() if k not in ("id", "type", "status")}
                if plain == user:
                    current += 1
                else:
                    context.append(item)
            elif kind == "additional_tools" and role == "developer":
                context.append(item)
            elif kind in ("reasoning", "function_call", "message"):
                if not any(native_item_matches(original, item) for original in self.outputs):
                    raise NativeHistoryUnavailable()
            elif kind == "function_call_output":
                # Results must come from the durable shared ledger, not native text.
                if (set(item)-{"type", "id", "call_id", "output"}
                        or "id" in item and not isinstance(item["id"], str)
                        or not any(original == {k:v for k,v in item.items() if k != "id"} for original in self.items
                           if original.get("type") == "function_call_output")):
                    raise NativeHistoryUnavailable()
            else:
                raise NativeHistoryUnavailable()
        if current != 1:
            raise NativeHistoryUnavailable()
        # The only native user input on this new, empty SDK thread is the bound
        # submission. Its startup harness is retained privately as an immutable
        # observation; later unexplained additions are refused, never text-filtered.
        if self._native_context is None:
            if self.outputs:
                raise NativeHistoryUnavailable()
            self._native_context = copy.deepcopy(context)
        elif context != self._native_context:
            raise NativeHistoryUnavailable()

    def assemble(self, raw):
        if self.source_id is None:
            raise NativeHistoryUnavailable()
        snapshot = self._snapshot()
        if history_digest(snapshot.public_history) != history_digest(self.history) or raw.get("model") != self.model:
            raise NativeHistoryUnavailable()
        launches = [r for r in snapshot.source_records if r["type"] == "launch" and r["turn"] == self.turn]
        if len(launches) != 1 or self.launch_digest not in (None, launches[0]["digest"]):
            raise NativeHistoryUnavailable()
        if self.launch_digest is None:
            self.launch_digest = launches[0]["digest"]
            self.source_id += f":{self.launch_digest}:{self.turn}"
        if not self._restored:
            self._initial()
        elif self.response is None:
            raise NativeHistoryUnavailable()
        if self.response is not None:
            public = self.public + response_public(self.response["output"])
            items = self.items + copy.deepcopy(self.response["output"])
            for call in self.pending:
                matches = [e for e in snapshot.current_exchange if e["type"] == "tool_call" and e["call_id"] == call["call_id"]]
                results = [e for e in snapshot.current_exchange if e["type"] == "tool_result" and e["call_id"] == call["call_id"]]
                if (len(matches) != 1 or public_entry(matches[0]) != {"type": "tool_call", **call}
                        or len(results) != 1):
                    raise NativeHistoryUnavailable()
                result = public_entry(results[0]); public.append(result)
                items.extend(wire.history_input(PROVIDER, [result]))
            if not self.pending:
                raise NativeHistoryUnavailable()
            self.public, self.items = public, items
        self._native_source(raw)
        allowed = {"model", "input", "instructions", "tools", "stream", "store", "reasoning", "text",
                   "parallel_tool_calls", "tool_choice", "include", "max_output_tokens", "temperature", "top_p",
                   "client_metadata", "prompt_cache_key"}
        if set(raw)-allowed or raw.get("tool_choice", "auto") != "auto":
            raise NativeHistoryUnavailable()
        body = {k: copy.deepcopy(v) for k, v in raw.items() if k not in ("client_metadata", "prompt_cache_key")}
        body.update(model=self.model, instructions=self.policy, tools=visible_tools(self.public),
                    input=copy.deepcopy(self.items), stream=True, store=False)
        if self.body is not None and body["input"][:len(self.body["input"])] != self.body["input"]:
            raise NativeHistoryUnavailable()
        self.body, self.response, self.pending = body, None, []
        self.admission = snapshot
        return copy.deepcopy(body)

    def admit(self):
        snapshot = self._snapshot()
        if self.admission is None or snapshot.digest != self.admission.digest:
            raise NativeHistoryUnavailable()

    def capture(self, response):
        if (self.source_id is None or self.admission is None or self.body is None or self.response is not None
                or response.get("model") != self.model or response.get("status") != "completed"):
            raise NativeHistoryUnavailable()
        public = response_public(response["output"])
        capture = NativeCapture(model=self.model, provider=PROVIDER, wire_format=WIRE_FORMAT,
            projected_prefix={k: copy.deepcopy(self.body[k]) for k in ("instructions", "tools", "input")},
            source_response=response, context_updates=tuple(self.updates), context_bindings=tuple(self.bindings),
            account_binding=self.account)
        seq = self.services.append_segment(provider=PROVIDER, wire_format=WIRE_FORMAT,
            source_id=self.source_id+":"+uuid.uuid4().hex, compatible_runtimes=(RUNTIME,), required_runtimes=(RUNTIME,),
            response={"anchor": sum(e["type"] != "assistant" for e in self.history+self.admission.current_exchange),
                      "public": public, "output": response["output"]}, complete=True, capture=capture)
        self.sequences.append(seq)
        self.response = copy.deepcopy(response)
        self.outputs.extend(copy.deepcopy(response["output"]))
        self.pending = [{k: e[k] for k in ("call_id", "name", "arguments")} for e in public if e["type"] == "tool_call"]

    def finish(self, *, complete):
        if self.source_id is None:
            return
        snapshot = self.inspect()
        self.services.finish_capture(source_id=self.source_id, complete=complete,
            segment_sequences=tuple(self.sequences), through_seq=snapshot.sequence)
