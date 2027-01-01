"""Model families, the price of a request, and changing model within one saved API chat."""
import shutil
import unittest
import uuid
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

from packages.agent import assistant_mode
from packages.agent.api import usage, wire
from packages.agent.api.models import MODELS
from packages.agent.api.transport import ProviderError
from packages.agent.model_catalog import Catalogs, _answer, _clean, _offered, family
from packages.agent.runtimes.base import CatalogModel
from packages.agent.server import _Reply, _model_name, _selection
from packages.agent.store import Store, turns


WORK = Path(__file__).resolve().parents[3] / ".dev" / "test-model-catalog"


class FamilyTests(unittest.TestCase):
    def test_family_follows_the_canonical_id_never_the_label(self):
        for model, resolved, expected in (("gpt-6.2-sol", None, "gpt"), ("gpt-6.3-astra", None, "gpt"),
                ("sonnet", "claude-sonnet-5-5", "claude"), ("opus", "claude-opus-5-5", "claude"),
                ("opus", "claude-opus-5-6", "claude"),
                ("gpt-6.4-example", None, "gpt"), ("sonnet", "custom-deployment", None), ("sonnet", None, None),
                ("o3", None, None), ("custom", None, None)):
            with self.subTest(model=model, resolved=resolved):
                row = _clean([CatalogModel(model, label="claude-sonnet-5-5", resolved_id=resolved)])[0]
                self.assertEqual((row["resolved_id"], row["family"]), (resolved, expected))


    def test_every_family_saved_by_an_earlier_release_is_still_recognized(self):
        # Saved chats carry these pairs; the runner refuses a turn when the family no longer matches.
        for model, expected in (("gpt-6.2-sol", "gpt"), ("claude-sonnet-5-5", "claude"), ("claude-opus-5-5", "claude"),
                ("claude-haiku-5-5", "claude"), ("claude-fable-5-2", "claude"), ("claude-fable-5-1", "claude"),
                ("claude-fable-5", "claude")):
            self.assertEqual(family(model), expected)

    def test_a_chat_saved_without_its_family_can_change_model_only_within_it(self):
        root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        store = Store(root)
        chat = store.create("codex-local", "gpt-6-sol", "medium", model_identity="gpt-6-sol")["id"]
        with self.assertRaisesRegex(ValueError, "model_family_fixed"):
            store.set_settings(chat, "opus", "high", model_family="claude", model_identity="claude-opus-5-5")
        self.assertEqual(store.meta(chat)["model"], "gpt-6-sol")
        store.set_settings(chat, "gpt-6.3-astra", "high", model_family="gpt", model_identity="gpt-6.3-astra")
        saved = store.meta(chat)
        self.assertEqual((saved["model"], saved["model_identity"], saved["model_family"]),
                         ("gpt-6.3-astra", "gpt-6.3-astra", "gpt"))
        # What a plain name stood for was never recorded here, so its family stays unknown.
        old = store.create("claude-code-local", "opus", "medium")["id"]
        with self.assertRaisesRegex(ValueError, "model_family_unknown"):
            store.set_settings(old, "sonnet", "high", model_family="claude", model_identity="claude-sonnet-5-5")


class NameTests(unittest.TestCase):
    def test_a_saved_model_is_shown_by_name_without_a_catalog(self):
        for runtime, model, identity, expected in (
                ("claude-code-local", "opus", "claude-opus-5-5", "Opus 5.5"),
                ("claude-code-local", "opus", None, "Opus"),
                ("claude-code-local", "claude-haiku-4-5-20251001", None, "Haiku 4.5"),
                ("claude-code-local", "claude-sonnet-5", "claude-sonnet-5", "Sonnet 5"),
                ("claude-code-local", "claude-sonnet-4-20250514", None, "Sonnet 4"),
                ("anthropic-api", "claude-opus-5-6", "claude-opus-5-6", "Claude Opus 5.6"),
                ("openai-api", "gpt-6.3-astra", "gpt-6.3-astra", "GPT-6.3-Astra"),
                ("codex-local", "gpt-5.6-luna", None, "GPT-5.6-Luna"),
                ("codex-local", "gpt-7", None, "GPT-7"),
                ("local-api", "qwen4-35b-a3b-q8", "qwen4-35b-a3b-q8", "Qwen4 35B-A3B Q8"),
                ("codex-local", "o3", None, "o3"), (None, None, None, None)):
            with self.subTest(runtime=runtime, model=model):
                self.assertEqual(_model_name(runtime, model, identity), expected)

    def test_a_catalog_names_a_model_as_a_saved_chat_does(self):
        for runtime, model, label, resolved, expected in (
                ("claude-code-local", "opus", "Opus", "claude-opus-5-5", "Opus 5.5"),
                ("codex-local", "gpt-6.1-terra", "GPT-6.1 Terra", None, "GPT-6.1-Terra"),
                ("anthropic-api", "claude-haiku-5-5", None, "claude-haiku-5-5", "Claude Haiku 5.5"),
                ("codex-local", "o3", "O3 mini", None, "O3 mini"), ("codex-local", "o3", None, None, "o3")):
            with self.subTest(runtime=runtime, model=model, label=label):
                self.assertEqual(_clean([CatalogModel(model, label=label, resolved_id=resolved)], runtime)[0]["label"], expected)

    def test_a_turn_keeps_the_model_its_plain_name_stood_for(self):
        root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        store = Store(root)
        chat = store.create("claude-code-local", "opus", "low", model_family="claude", model_identity="claude-opus-5-5")["id"]
        store.append(chat, 1, "user", text="hi", runtime="claude-code-local", model="opus", effort="low")
        store.set_settings(chat, "opus", "high", model_family="claude", model_identity="claude-opus-5-6")
        store.append(chat, 2, "user", text="hi", runtime="claude-code-local", model="opus", effort="high")
        unrecorded = {"turn": 3, "type": "user", "text": "hi", "model": "opus", "effort": "high"}
        self.assertEqual([_model_name("claude-code-local", turn["model"], turn["model_identity"])
                          for turn in turns([*store.records(chat), unrecorded])], ["Opus 5.5", "Opus 5.6", "Opus"])

    def test_an_earlier_turn_has_the_exact_model_its_cli_was_launched_with(self):
        for saved, argv, expected in (
                (None, ["claude", "-p", "--model", "claude-opus-5-5", "--effort", "high"], "claude-opus-5-5"),
                (None, ["claude", "-p", "--model", "opus", "--effort", "high"], None),
                (None, None, None),
                ("claude-opus-5-6", ["claude", "-p", "--model", "claude-opus-5-5"], "claude-opus-5-6")):
            with self.subTest(saved=saved, argv=argv):
                user = {"turn": 1, "type": "user", "model": "opus", "effort": "high"}
                launch = {"turn": 1, "type": "launch", "model": "opus", "effort": "high"}
                found = turns([user | ({"model_identity": saved} if saved else {}),
                               launch | ({"argv": argv} if argv else {})])
                self.assertEqual([(turn["model"], turn["model_identity"]) for turn in found], [("opus", expected)])


class OfferTests(unittest.TestCase):
    def test_minimum_version_compares_numbers_and_judges_an_alias_by_what_it_resolves_to(self):
        for model, resolved, expected in (
                ("gpt-6.3-astra", None, True), ("gpt-6.4-example", None, True), ("gpt-6.10-sol", None, True), ("gpt-7", None, True),
                ("gpt-6.2-sol", None, True), ("gpt-6.1-sol", None, False), ("gpt-6-luna", None, False), ("gpt-5.6-luna", None, False),
                ("opus", "claude-opus-5-5", True), ("claude-sonnet-5", None, True),
                ("claude-opus-10-1", None, True), ("opus", "claude-opus-4-8", False),
                ("claude-haiku-4-5-20251001", None, False), ("claude-sonnet-4-20250514", None, False),
                ("opus", None, False), ("gpt-oss-120b", None, False), ("custom", None, False)):
            with self.subTest(model=model, resolved=resolved):
                rows = _clean([CatalogModel(model, label="Opus 5.6", resolved_id=resolved)])
                self.assertEqual(_offered(rows[0]), expected)
                answer = _answer("codex-local", "ok", models=rows)
                self.assertEqual((answer["models"], answer["older"]), (rows, []) if expected else ([], rows))

    def test_an_older_model_is_accepted_only_for_the_chat_already_on_it(self):
        runtime = SimpleNamespace(name="codex-local", catalog=tuple(
            CatalogModel(model, efforts=("low", "high")) for model in ("gpt-6.3-astra", "gpt-6-sol", "gpt-6-astra")))
        catalogs = Catalogs({"codex-local": runtime}.get, ".")
        body = {"model": "gpt-6-sol", "effort": "high"}
        self.assertEqual(_selection(catalogs, runtime, body, "gpt-6-sol"),
                         {**body, "model_family": "gpt", "model_identity": "gpt-6-sol"})
        for current, effort, code in ((None, "high", "model_not_in_catalog"), ("gpt-6-astra", "high", "model_not_in_catalog"),
                                      ("gpt-6-sol", "max", "effort_invalid")):
            with self.subTest(current=current, effort=effort), self.assertRaises(_Reply) as refused:
                _selection(catalogs, runtime, {"model": "gpt-6-sol", "effort": effort}, current)
            self.assertEqual(refused.exception.code, code)


class DefaultEffortTests(unittest.TestCase):
    def test_medium_or_the_middle_level_is_preselected(self):
        for efforts, expected in (
                (("low", "medium", "high", "xhigh", "max"), "medium"), (("none", "minimal", "low", "medium"), "medium"),
                (("none", "low", "high", "xhigh"), "high"),   # "none" is not a level
                (("low", "high"), "high"),                    # two in the middle
                (("none", "low", "high"), "high"), (("low",), "low"), (("none",), None), ((), None), (None, None)):
            with self.subTest(efforts=efforts):
                self.assertEqual(_clean([CatalogModel("a-model", efforts=efforts)])[0]["default_effort"], expected)


class CostTests(unittest.TestCase):
    def cost(self, model_id, raw):
        model = next(model for model in MODELS if model.id == model_id)
        return Decimal(usage.normalize(model.provider, raw, model)["cost_usd"])

    def test_claude_long_prompt_prices_follow_the_model_and_count_cached_input(self):
        def raw(ordinary):
            return {"input_tokens": ordinary, "cache_read_input_tokens": 60_000, "output_tokens": 1_000,
                    "cache_creation_input_tokens": 10_000, "cache_creation": {"ephemeral_5m_input_tokens": 10_000}}
        # Haiku 5.5, exactly 100,000 input tokens: .10 input, .01 read, .125 write, .50 output per million.
        self.assertEqual(self.cost("claude-haiku-5-5", raw(30_000)), Decimal("0.00535"))
        # One token more: .50, .05, .625 and 2.50 for the whole request.
        self.assertEqual(self.cost("claude-haiku-5-5", raw(30_001)), Decimal("0.0267505"))
        # Opus 5.6 has one price at any length: 4, .20, 5 and 20.
        self.assertEqual(self.cost("claude-opus-5-6", raw(30_001)), Decimal("0.202004"))

    def test_openai_long_prompt_prices(self):
        def raw(total):
            return {"input_tokens": total, "output_tokens": 1_000, "input_tokens_details": {
                "cached_tokens": 200_000, "cache_write_tokens": 2_000,
                "cache_write_tokens_details": {"ttl_30m_tokens": 2_000, "ttl_12h_tokens": 0}}}
        # Astra at 272,000: 8, .40, 10 and 40; above it: 16, .80, 20 and 60.
        self.assertEqual(self.cost("gpt-6.3-astra", raw(272_000)), Decimal("0.70"))
        self.assertEqual(self.cost("gpt-6.3-astra", raw(272_001)), Decimal("1.380016"))


class ModelChangeTests(unittest.TestCase):
    bootstrap = {"system": "policy", "tools": []}
    output = [{"type": "thinking", "thinking": "", "signature": "private"}, {"type": "text", "text": "One"}]

    def resume(self, **changed):
        target = {"model": "claude-fable-5-2", "protocol": wire.PROTOCOLS["anthropic"], "credential_binding": "key"}
        saved = {"version": 5, "provider": "anthropic", "target": target, "bootstrap": self.bootstrap,
                 "context_updates": [{"turn": 1, "text": "clock 1"}],
                 "responses": [{"anchor": 1, "output": self.output, "output_digest": wire.digest(self.output)}]}
        history = [{"turn": 1, "type": "user", "text": "first"}, {"turn": 1, "type": "assistant", "text": "One"},
                   {"turn": 2, "type": "user", "text": "second"}]
        return wire.initial("anthropic", history, saved, target={**target, **changed}, bootstrap=self.bootstrap,
                            context_updates=[{"turn": 1, "text": "clock 1"}, {"turn": 2, "text": "clock 2"}])

    def test_another_model_continues_the_chat_with_its_reasoning_unchanged(self):
        _, native, state = self.resume(model="claude-opus-5-6")
        self.assertEqual(native[2], {"role": "assistant", "content": self.output})
        self.assertEqual(native[3], {"role": "user", "content": "second"})
        self.assertEqual(state["target"]["model"], "claude-opus-5-6")

    def test_a_loaded_skill_adds_its_tools_in_place_and_the_saved_chat_renders_the_same_request(self):
        clocks = [{"turn": 1, "text": "clock 1"}, {"turn": 2, "text": "clock 2"}]
        target = {"model": "claude-sonnet-5-6", "protocol": wire.PROTOCOLS["anthropic"], "credential_binding": "key"}
        load = [{"type": "thinking", "thinking": "", "signature": "private"},
                {"type": "tool_use", "id": "a", "name": "expand_skill_details", "input": {"name": "weather"}}]
        history = [{"turn": 1, "type": "user", "text": "Rain?"}]
        public, sent, state = wire.initial("anthropic", history, None, target=target, bootstrap=self.bootstrap,
                                           context_updates=clocks[:1])
        steps = [{"type": "tool_call", "call_id": "a", "name": "expand_skill_details", "arguments": {"name": "weather"}},
                 {"type": "tool_result", "call_id": "a", "result": "Weather skill", "outcome": "completed"}]
        wire.append_output("anthropic", sent, load, [{"call_id": "a", "text": "Weather skill", "outcome": "completed"}])
        wire.offer_loaded_tools("anthropic", sent, public + steps)
        self.assertEqual((sent[-1]["role"], [(block["type"], block["tool"]["definition"]["name"])
                                             for block in sent[-1]["content"]]), ("system", [("tool_addition", "weather")]))
        self.assertEqual(wire.request_tools("anthropic", public + steps), wire.request_tools("anthropic", public))

        state["responses"] = [{"anchor": 1, "output": load, "output_digest": wire.digest(load)},
                              {"anchor": 3, "output": self.output, "output_digest": wire.digest(self.output)}]
        history += [{"turn": 1, **step} for step in steps]
        history += [{"turn": 1, "type": "assistant", "text": "One"}, {"turn": 2, "type": "user", "text": "And later?"}]
        _, resumed, _ = wire.initial("anthropic", history, state, target=target, bootstrap=self.bootstrap,
                                     context_updates=clocks)
        self.assertEqual(resumed, sent + [{"role": "assistant", "content": self.output},
                                          {"role": "user", "content": "And later?"},
                                          {"role": "system", "content": "clock 2"}])

    def test_the_pinned_instructions_are_the_current_ones(self):
        """If this fails, move the pinned digest into the earlier ones and pin the new one (``wire``)."""
        for provider, (_, pinned) in wire.BOOTSTRAP_UPGRADES.items():
            current = wire.bootstrap(provider, assistant_mode.text_with_skills())
            self.assertEqual(wire.digest(current), pinned, provider)

    def test_another_key_still_cannot_continue_it(self):
        with self.assertRaises(ProviderError) as refused:
            self.resume(model="claude-opus-5-6", credential_binding="other")
        self.assertEqual(refused.exception.code, "session_unavailable")


if __name__ == "__main__":
    unittest.main()
