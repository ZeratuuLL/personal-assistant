"""Pure interrupted Responses evidence, independent expected text and source items."""
import base64
import copy
import hashlib
import json
import unittest
from unittest.mock import patch

from packages.agent.runtimes import codex_partial as codec
from packages.agent.runtimes.base import NativeCapture


def event(kind, **values):
    return {"type": kind, **values}


def encode(events, *, numbered=False):
    return b"".join(("event: "+value["type"]+"\ndata: "+json.dumps(
        {**value, **({"sequence_number": i} if numbered else {})}, ensure_ascii=False)+"\n\n").encode()
        for i, value in enumerate(events))


def created():
    return event("response.created", response={"id": "response-1", "model": "model",
        "status": "in_progress", "output": []})


def text_events(*, index=0, identity="message-1", text="answer /Users/example", refusal=False, done=False):
    field, kind = ("refusal", "refusal") if refusal else ("text", "output_text")
    part = {"type": kind, field: ""}
    item = {"id": identity, "type": "message", "role": "assistant", "status": "in_progress", "content": []}
    common = {"output_index": index, "item_id": identity, "content_index": 0}
    values = [event("response.output_item.added", output_index=index, item=item),
              event("response.content_part.added", **common, part=part),
              event("response."+kind+".delta", **common, delta=text[:3]),
              event("response."+kind+".delta", **common, delta=text[3:])]
    if done:
        complete_part = {"type": kind, field: text}
        values += [event("response."+kind+".done", **common, **{field: text}),
                   event("response.content_part.done", **common, part=complete_part),
                   event("response.output_item.done", output_index=index,
                         item={**item, "status": "completed", "content": [complete_part]})]
    return values


def reasoning_events(*, index=0, identity="reasoning-1", summary="Observed summary π", done=False):
    item = {"type": "reasoning", "id": identity, "summary": [], "encrypted_content": "incomplete-private"}
    common = {"output_index": index, "item_id": identity, "summary_index": 0}
    values = [event("response.output_item.added", output_index=index, item=item),
              event("response.reasoning_summary_part.added", **common, part={"type": "summary_text", "text": ""}),
              event("response.reasoning_summary_text.delta", **common, delta=summary)]
    if done:
        part = {"type": "summary_text", "text": summary}
        values += [event("response.reasoning_summary_text.done", **common, text=summary),
                   event("response.reasoning_summary_part.done", **common, part=part),
                   event("response.output_item.done", output_index=index,
                         item={**item, "summary": [part], "encrypted_content": "complete-private+/=", "content": None})]
    return values


def reference(sequence):
    return {"seq": sequence, "digest": str(sequence % 10)*64}


def generation(ordinal=1):
    # This fixture supplies a shape, not a source-authorized HistorySnapshot.
    snapshot = {"sequence": 5, "public_history": [], "current_exchange": [], "source_records": []}
    request = {"model": "model", "instructions": "original policy", "tools": [],
               "input": [{"role": "user", "content": "literal user"},
                         {"role": "developer", "content": "original clock"}], "stream": True, "store": False}
    return {"id": "12345678-1234-4234-9234-123456789012", "ordinal": ordinal,
            "scope": {"conversation_id": "conversation", "turn": 1, "launch_id": "launch"},
            "launch": reference(2), "request": request, "request_digest": codec.digest(request),
            "admission": {"sequence": 5, "digest": codec.digest(snapshot), "snapshot": snapshot},
            "prior_captures": [] if ordinal == 1 else [reference(4)], "account_binding": None,
            "origin_digest": "a"*64, "fragment_id": "allocated-fragment.sse",
            "context_updates": [{"turn": 1, "text": "original clock"}],
            "context_bindings": [{"turn": 1, "user_message_index": 0, "update_message_index": 1}]}


def observation(*, ordinal=1, events=None):
    raw = encode([created(), *text_events()] if events is None else events)
    return codec.make_observation(generation=generation(ordinal), raw=raw, request_admission=reference(6),
        closure={"reason": "stop", "stop": reference(7), "http_status": 200,
                 "admission_closed": True, "handler_ended": True, "admitted_request_count": ordinal})


class CodexPrefixTests(unittest.TestCase):
    def decode(self, values):
        return codec.decode_prefix(encode(values), model="model")

    def test_completed_then_open_answer_preserves_only_real_separator(self):
        values = [created(), *text_events(text="first", done=True),
                  *text_events(index=1, identity="second", text="open suffix")]
        result = self.decode(values)
        self.assertEqual(result["public"], [{"type": "assistant", "text": "first\n\n"},
                                             {"type": "assistant", "text": "open suffix"}])
        self.assertEqual("".join(result["assistant_chunks"]), "first\n\nopen suffix")
        self.assertIsNone(result["items"][1]["done"])
        self.assertEqual(result["completed_reasoning"], [])

    def test_refusal_is_observed_answer_text_not_a_completed_response(self):
        result = self.decode([created(), *text_events(text="cannot complete", refusal=True)])
        self.assertEqual(result["public"], [{"type": "assistant", "text": "cannot complete"}])
        self.assertEqual("".join(result["assistant_chunks"]), "cannot complete")

    def test_open_summary_and_encrypted_content_never_become_replayable(self):
        result = self.decode([created(), *reasoning_events()])
        self.assertEqual(result["public"], [{"type": "assistant_observation", "kind": "reasoning_summary",
                                             "text": "Observed summary π", "status": "interrupted"}])
        self.assertEqual(result["assistant_chunks"], [])
        self.assertEqual(result["completed_reasoning"], [])
        self.assertEqual(result["items"][0]["added"]["encrypted_content"], "incomplete-private")
        self.assertIsNone(result["items"][0]["done"])

    def test_completed_reasoning_is_exact_done_source_before_partial_text(self):
        reasoning = reasoning_events(done=True)
        original = copy.deepcopy(reasoning[-1]["item"])
        values = [created(), *reasoning, *text_events(index=1, identity="answer", text="partial")]
        result = self.decode(values)
        self.assertEqual(result["completed_reasoning"], [original])
        self.assertIsNone(result["completed_reasoning"][0]["content"])
        self.assertEqual(result["public"], [
            {"type": "assistant_observation", "kind": "reasoning_summary", "text": "Observed summary π", "status": "interrupted"},
            {"type": "assistant", "text": "partial"}])
        self.assertEqual("".join(result["assistant_chunks"]), "partial")
        self.assertEqual(reasoning[-1]["item"], original)

    def test_multiple_summary_parts_keep_exact_order_without_invented_text(self):
        values = [created(), *reasoning_events(done=True)]
        done = values.pop()
        common = {"output_index": 0, "item_id": "reasoning-1", "summary_index": 1}
        values += [event("response.reasoning_summary_part.added", **common, part={"type": "summary_text", "text": "second "}),
                   event("response.reasoning_summary_text.delta", **common, delta="summary")]
        result = self.decode(values)
        self.assertEqual([p["text"] for p in result["public"]], ["Observed summary π", "second summary"])
        self.assertEqual(result["completed_reasoning"], [])
        self.assertNotIn(done["item"], result["completed_reasoning"])

    def test_numbered_crlf_and_unambiguous_sse_comments_preserve_observation(self):
        values = [created(), *text_events(text="雪")]
        raw = encode(values, numbered=True).replace(b"\n", b"\r\n")
        self.assertEqual(codec.decode_prefix(b": keepalive\r\n\r\n"+raw, model="model"), self.decode(values))

    def test_unicode_line_and_paragraph_separators_are_literal_json_text(self):
        for separator in ("\u2028", "\u2029"):
            text="one"+separator+"two"
            for newline in (b"\n",b"\r\n"):
                raw=encode([created(),*text_events(text=text)]).replace(b"\n",newline)
                self.assertIn(separator.encode(),raw)
                with self.subTest(separator=ord(separator),newline=newline):
                    observed=codec.decode_prefix(raw,model="model")
                    self.assertEqual(observed['public'],[{'type':'assistant','text':text}])
                    self.assertEqual(''.join(observed['assistant_chunks']),text)

    def test_response_start_metadata_must_not_signal_error_or_incompleteness(self):
        for kind in ('response.created','response.in_progress'):
            for field in ('error','incomplete_details'):
                for value in ({'code':'synthetic'},False,0,''):
                    start=created();start['type']=kind;start['response'][field]=value
                    values=([created()] if kind=='response.in_progress' else [])+[start,*text_events()]
                    with self.subTest(kind=kind,field=field,value=value),self.assertRaises(ValueError):
                        self.decode(values)
            for metadata in ({},{'error':None,'incomplete_details':None}):
                start=created();start['type']=kind;start['response'].update(metadata)
                values=([created()] if kind=='response.in_progress' else [])+[start,*text_events(text='valid')]
                with self.subTest(kind=kind,metadata=metadata):
                    self.assertEqual(self.decode(values)['public'],[{'type':'assistant','text':'valid'}])

    def test_out_of_order_indices_ids_sequences_and_final_items_refuse(self):
        original = [created(), *text_events(done=True)]
        mutations = []
        for index, key, value in ((1,"output_index",True),(1,"output_index",1),
                                  (3,"item_id","foreign"),(3,"content_index",1),
                                  (5,"text","different")):
            changed = copy.deepcopy(original);changed[index][key] = value;mutations.append(changed)
        changed = copy.deepcopy(original);changed[-1]["item"]["content"][0]["text"] = "changed";mutations.append(changed)
        mutations += [original[:3]+[original[2]], original[:5]+[original[5],original[3]],
                      original+[original[-1]], original+[original[1]]]
        for index, values in enumerate(mutations):
            with self.subTest(index=index), self.assertRaises(ValueError): self.decode(values)
        for value in (True, 3, -1):
            raw = encode(original, numbered=True).replace(b'"sequence_number": 1', ('"sequence_number": '+json.dumps(value)).encode())
            with self.subTest(sequence=value), self.assertRaises(ValueError): codec.decode_prefix(raw, model="model")

    def test_reasoning_done_must_match_observed_summary_and_closed_parts(self):
        original = [created(), *reasoning_events(done=True)]
        variants = []
        changed = copy.deepcopy(original);changed[-1]["item"]["summary"][0]["text"] = "hidden replacement";variants.append(changed)
        changed = copy.deepcopy(original);changed[-1]["item"]["id"] = "foreign";variants.append(changed)
        variants.append(original[:-2]+[original[-1]])
        variants.append(original[:3]+[original[-1]])
        for index, values in enumerate(variants):
            with self.subTest(index=index), self.assertRaises(ValueError): self.decode(values)

    def test_unknown_executable_completion_tail_and_duplicate_json_refuse(self):
        for kind in ("function_call", "custom_tool_call", "local_shell_call", "computer_call", "web_search_call"):
            values = [created(),event("response.output_item.added",output_index=0,
                item={"type":kind,"id":"call","name":"weather","arguments":"{}","call_id":"call"})]
            with self.subTest(kind=kind),self.assertRaises(ValueError):self.decode(values)
        raw = encode([created(), *text_events()])
        bad = [raw+b'data: {',raw+b'\n',raw+b'data: [DONE]\n\n',
               raw+encode([event("response.completed",response={})]),
               raw+encode([event("unknown")]), raw.replace(b'"output_index": 0',b'"output_index": 0, "output_index": 0'),
               raw.replace(b'"output_index": 0',b'"output_index": NaN'),raw.replace(b'"output_index": 0',b'"output_index": 1e999'),
               raw.replace(b'event: response.created',b'event: response.completed')]
        for index, value in enumerate(bad):
            with self.subTest(index=index),self.assertRaises(ValueError):codec.decode_prefix(value,model="model")

    def test_wrong_model_and_complete_item_without_response_start_refuse(self):
        with self.assertRaises(ValueError):codec.decode_prefix(encode([created(), *text_events()]), model="other")
        with self.assertRaises(ValueError):self.decode(text_events())


class CodexReceiptTests(unittest.TestCase):
    def test_first_and_later_receipts_are_explicit_v2_inert_envelopes(self):
        for ordinal in (1, 2):
            original = generation(ordinal)
            receipt = codec.make_request_admission(generation=original,user=reference(1))
            self.assertEqual(codec.validate_request_admission(receipt), original)
            self.assertEqual(receipt["output"], [])
            container = NativeCapture(model="model", provider="openai", wire_format="openai-native-v1",
                projected_prefix={k:original["request"][k] for k in ("instructions","tools","input")},
                source_response=receipt, context_updates=original["context_updates"],context_bindings=original["context_bindings"])
            self.assertEqual(container.declared_pair, ("openai","openai-native-v1"))
            self.assertEqual(NativeCapture.from_dict(container.to_dict()).source_response,receipt)
            receipt["generation"]["request"]["input"][0]["content"] = "changed copy"
            self.assertEqual(original["request"]["input"][0]["content"],"literal user")

    def test_partial_roundtrip_recomputes_bytes_and_keeps_sources_unmodified(self):
        source = observation(ordinal=2,events=[created(),*reasoning_events()])
        original = copy.deepcopy(source)
        with patch("builtins.open",side_effect=AssertionError("pure codec cannot open files")):
            result=codec.validate_observation(source)
        self.assertEqual(result,source["observation"])
        self.assertEqual(source,original)
        self.assertEqual(source["output"],[])
        self.assertEqual(source["fragment"]["id"],source["generation"]["fragment_id"])
        self.assertEqual(result["completed_reasoning"],[])

    def test_closed_generation_schema_types_bindings_and_digests_refuse(self):
        mutations = [lambda g:g.update(ordinal=True),lambda g:g.update(id="not-uuid"),
            lambda g:g.update(origin_digest="https://origin.invalid"),lambda g:g.update(fragment_id="../escape.sse"),
            lambda g:g.update(account_binding="raw-account"),lambda g:g["scope"].update(turn=True),
            lambda g:g["scope"].update(extra="unexpected"),lambda g:g["launch"].update(seq=True),
            lambda g:g["admission"].update(sequence=True),lambda g:g["admission"]["snapshot"].update(sequence=True),
            lambda g:g["context_bindings"][0].update(turn=True),lambda g:g["context_bindings"][0].update(update_message_index=0),
            lambda g:g["context_updates"][0].update(text="new clock"),lambda g:g["request"].update(instructions="new policy"),
            lambda g:g["request"].update(stream=1),lambda g:g["request"].update(store=0),
            lambda g:g.update(prior_captures=[reference(4),reference(4)]),lambda g:g.update(prior_captures=[reference(8)])]
        for index, mutate in enumerate(mutations):
            source=codec.make_request_admission(generation=generation(),user=reference(1));mutate(source["generation"])
            with self.subTest(index=index),self.assertRaises(ValueError):codec.validate_request_admission(source)

    def test_changed_bytes_recomputed_hash_still_cannot_keep_old_observation(self):
        source=observation()
        original=base64.b64decode(source["fragment"]["data"])
        raw=original.replace(b'"delta": "ans"',b'"delta": "changed"')
        self.assertNotEqual(raw,original)
        source["fragment"].update(data=base64.b64encode(raw).decode(),bytes=len(raw),sha256=hashlib.sha256(raw).hexdigest())
        with self.assertRaises(ValueError):codec.validate_observation(source)

    def test_receipt_stop_version_and_incomplete_drain_mutations_refuse(self):
        mutations=[lambda s:s.update(version=True),lambda s:s.update(output=[{"type":"message"}]),
            lambda s:s["request_admission"].update(seq=5),lambda s:s["request_admission"].update(digest="bad"),
            lambda s:s["fragment"].update(id="another.sse"),lambda s:s["fragment"].update(bytes=True),
            lambda s:s["fragment"].update(data=s["fragment"]["data"]+"\n"),
            lambda s:s["closure"].update(handler_ended=False),lambda s:s["closure"].update(admission_closed=False),
            lambda s:s["closure"].update(http_status=True),lambda s:s["closure"].update(http_status=503),
            lambda s:s["closure"].update(admitted_request_count=True),lambda s:s["closure"].update(admitted_request_count=2),
            lambda s:s["closure"]["stop"].update(seq=6),lambda s:s["closure"].pop("stop"),
            lambda s:s["observation"]["items"][0].update(done={"invented":"completion"})]
        for index,mutate in enumerate(mutations):
            source=observation();mutate(source)
            with self.subTest(index=index),self.assertRaises(ValueError):codec.validate_observation(source)

    def test_well_formed_foreign_refs_remain_reader_authority_not_codec_claims(self):
        source=observation()
        source["request_admission"]["digest"]="f"*64
        source["closure"]["stop"]["digest"]="e"*64
        self.assertEqual(codec.validate_observation(source),source["observation"])
        # This explicitly demonstrates why actual Store references and a pure
        # independently reconstructed request must still be checked by W3/D2.

    def test_rehashed_invalid_request_option_types_are_not_authorized(self):
        for key,value in (("reasoning",False),("text",[]),("parallel_tool_calls",1),
                          ("max_output_tokens",True),("temperature",True),("top_p",False),
                          ("include",[False]),("tool_choice",{"type":"function","name":"weather"})):
            gen=generation();gen["request"][key]=value
            gen["request_digest"]=codec.digest(gen["request"])
            with self.subTest(key=key),self.assertRaises(ValueError):
                codec.make_request_admission(generation=gen,user=reference(1))

    def test_canonical_json_never_coerces_python_tuple_key_or_nonfinite_value(self):
        for value in ((1,2),{1:"coerced key"},float('nan'),float('inf')):
            with self.subTest(value_type=type(value).__name__),self.assertRaises(ValueError):codec.digest(value)


if __name__ == "__main__":
    unittest.main()
