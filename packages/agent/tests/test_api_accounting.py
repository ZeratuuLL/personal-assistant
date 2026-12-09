"""The actual runner persists unknown totals before an interrupted generation."""
import copy
import threading
import unittest

from packages.agent.api import AnthropicRuntime, OpenAIRuntime
from packages.agent.api.usage import summarize
from packages.agent.credentials import ApiKey
from packages.agent.runner import Turns
from packages.agent.store import Store
from packages.agent.tests.kit import REPO, Workspace
from packages.agent.tests.test_api_loop import reply


class InterruptedSecondRequest:
    def __init__(self, provider, partial):
        self.provider, self.partial = provider, partial
        self.entered, self.release = threading.Event(), threading.Event()
        self.requests = []

    def stream(self, provider, payload, key, cancel, on_event):
        self.requests.append(copy.deepcopy(payload))
        if len(self.requests) == 1:
            for event in reply(provider, [("load", "expand_skill_details", {"name": "weather"})]):
                on_event(event)
            return
        if len(self.requests) > 2:
            raise AssertionError("interrupted generation was retried")
        unregister = cancel.register(self.release.set)
        try:
            self.entered.set()
            if not self.release.wait(5):
                raise AssertionError("fixture generation not released")
            if self.partial:
                # The provider reports observed input/output but never final usage.
                for event in reply(provider, ["unfinished"])[0:1]:
                    on_event(event)
        finally:
            unregister()


class InterruptedAccountingTests(unittest.TestCase):
    def test_second_request_cancel_or_incomplete_never_saves_first_positive_subtotal_as_total(self):
        for cls in (OpenAIRuntime, AnthropicRuntime):
            for outcome in ("cancelled", "incomplete", "partial", "cancelled_partial"):
                with self.subTest(provider=cls.provider, outcome=outcome):
                    ws = Workspace()
                    self.addCleanup(ws.remove)
                    store = Store(ws.home)
                    transport = InterruptedSecondRequest(cls.provider, partial="partial" in outcome)
                    runtime = cls(transport=transport, key_loader=lambda _: ApiKey("fixture-key"), evidence=lambda *_: None)
                    driver = Turns(store, str(REPO), lambda _: runtime)
                    self.addCleanup(driver.shutdown)
                    model = runtime.catalog[0]
                    cid = store.create(runtime.name, model.id, model.default_effort)["id"]
                    stream = driver.start(cid, "question")
                    try:
                        self.assertTrue(transport.entered.wait(5))
                        snapshots = [r["data"] for r in store.records(cid) if r["type"] == "usage"]
                        first = next(v for v in snapshots if v.get("complete"))
                        self.assertGreater(float(first["cost_usd"]), 0)
                        # This record is durable before request 2 begins, so even
                        # process loss cannot leave the positive subtotal as final.
                        pending = snapshots[-1]
                        self.assertEqual(pending["requests"], 2)
                        self.assertFalse(pending["complete"])
                        self.assertIsNone(pending["cost_usd"])
                        self.assertEqual(pending["input_tokens"], first["input_tokens"])
                        self.assertEqual(pending["output_tokens"], first["output_tokens"])
                        self.assertNotIn("input_tokens", snapshots[0])
                        self.assertNotIn("output_tokens", snapshots[0])
                        if outcome.startswith("cancelled"):
                            driver.cancel(cid)
                        transport.release.set()
                        events = []
                        while (event := stream.get(timeout=5)) is not None:
                            events.append(event)
                        self.assertEqual(events[-1][0], "turn_cancelled" if outcome.startswith("cancelled") else "turn_failed")
                        reopened = Store(ws.home).records(cid)
                        final = [r["data"] for r in reopened if r["type"] == "usage"][-1]
                        self.assertFalse(final["complete"])
                        self.assertIsNone(final["cost_usd"])
                        self.assertEqual(final["requests"], 2)
                        projected = summarize(reopened)
                        self.assertEqual(projected["turns"][1], final)
                        self.assertEqual(projected["conversation"], {"reported_turns": 1,
                            "unreported_turns": 0, "totals": final})
                        self.assertEqual(final["input_tokens"], 200 if "partial" in outcome and cls.provider == "anthropic" else 100)
                        self.assertEqual(final["output_tokens"], 11 if "partial" in outcome and cls.provider == "anthropic" else 10)
                        self.assertEqual(len(transport.requests), 2)
                        self.assertNotIn("reply", reopened[-1])
                    finally:
                        transport.release.set()
                        driver.shutdown()


if __name__ == "__main__":
    unittest.main()
