"""Model catalog checks over HTTP: the server's own catalog driver against a fake
catalog, and the rule that a new model or effort must come from that catalog.

Each test starts the real server with the ``CATALOG`` stand-ins from ``kit``:
``stub-one`` declares the ``SYNTHETIC`` catalog outright, ``stub-probe`` and
``stub-probe-two`` are read by the server's catalog driver from
``stub_runtime.py --catalog`` (whose fixture a test rewrites to make it page,
hang, fail or lie), ``stub-missing`` is probed but not installed and ``stub-bare``
offers no catalog. No test reaches a real runtime, a login or a model.

    uv run --frozen python -m unittest discover -s packages/agent/tests -p "test_model_catalog.py" -v
"""
import json
import os
import threading
import time
import unittest
from contextlib import contextmanager

from kit import SYNTHETIC, Server, Workspace, legacy_conversation, pid_alive, terminal_chat, wait_until

# The driver's one deadline, shortened for the tests that wait for it; the name is the catalog module's own.
DEADLINE = 3.0
TUNING = {"DEADLINE_SECONDS": DEADLINE}
KEYS = {"OPENAI_API_KEY": "synthetic-openai-catalog-41c7", "ANTHROPIC_API_KEY": "synthetic-anthropic-catalog-9be2"}
# What a fake catalog process says that must never reach a response, the log or storage.
PRIVATE = {"account": "someone@example.test", "token": "sk-synthetic-catalog-7f3a"}
PRIVATE_STDERR = "fatal: token=sk-synthetic-catalog-7f3a for someone@example.test rejected"
PROBED = "stub-probe"


def ok(runtime: str, models) -> dict:
    return {"runtime": runtime, "status": "ok", "reason": None,
            "models": [{"family": None, **entry} for entry in models]}


class CatalogCase(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.addCleanup(self.end_left_processes)
        for name in ("stub-one", "stub-probe", "stub-probe-two", "stub-bare"):
            self.ws.install_stub(name)

    def end_left_processes(self):
        for marker in (*self.ws.stub_dir.glob("hold-*.pid"), *self.ws.stub_dir.glob("catalog-hang-*.pids")):
            for pid in marker.read_text().split():
                try:
                    os.kill(int(pid), 9)
                except ProcessLookupError:
                    pass

    def serve(self, **options) -> Server:
        server = Server(self.ws, runtimes="catalog", **options).start()
        self.addCleanup(server.stop)
        return server

    def state(self, server: Server, *conversations) -> tuple:
        """What a refusal must leave alone: saved bytes, turns launched and the list of conversations."""
        return [self.ws.saved(c) for c in conversations], len(self.ws.invocations()), server.listed()

    @contextmanager
    def unchanged(self, server: Server, *conversations):
        before = self.state(server, *conversations)
        yield
        self.assertEqual(self.state(server, *conversations), before)

    def assert_refused(self, response, status: int, code: str):
        self.assertEqual((response.status_code, response.json()["error"]["code"]), (status, code), response.text)

    def assert_unavailable(self, response, reason: str, runtime: str = PROBED):
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(set(body), {"runtime", "status", "reason", "models"})
        self.assertEqual((body["runtime"], body["status"], body["reason"]), (runtime, "unavailable", reason))
        self.assertFalse(body["models"])  # never part of a catalog
        for private in (*PRIVATE.values(), "token=", "fatal:"):
            self.assertNotIn(private, response.text)


class DriverTests(CatalogCase):
    def test_family_uses_exact_canonical_identity_never_display_or_id_prefix(self):
        from packages.agent.model_catalog import _clean
        from packages.agent.runtimes.base import CatalogModel
        for model, resolved, expected in (("gpt-6.2-sol", None, "gpt"),
                ("sonnet", "claude-sonnet-5-5", "claude"), ("opus", "claude-opus-5-5", "claude"),
                ("gpt-6.2-sol-custom", None, None), ("sonnet", "custom-deployment", None),
                ("o3", None, None), ("custom", None, None)):
            row = _clean([CatalogModel(model, label="claude-sonnet-5-5", resolved_id=resolved)])[0]
            self.assertEqual((row["resolved_id"], row["family"]), (resolved, expected))
        for resolved in (" claude-sonnet-5-5", "claude-sonnet-5-5\n", "claude-\x00sonnet-5-5", "", 1):
            with self.subTest(resolved=resolved), self.assertRaises(ValueError):
                _clean([CatalogModel("sonnet", resolved_id=resolved)])
        with self.assertRaises(ValueError):
            _clean([CatalogModel("gpt-6.2-sol", family="claude")])

    def test_a_probed_catalog_is_read_to_its_last_page_cached_and_refreshed(self):
        self.ws.catalog(PROBED, SYNTHETIC[:2], SYNTHETIC[2:3], SYNTHETIC[3:], extra=PRIVATE)
        server = self.serve(env=KEYS)
        listed = server.get("/v1/runtimes").json()["runtimes"]
        self.assertEqual({runtime["name"]: set(runtime) for runtime in listed},
                         {name: {"name", "efforts", "installed"} for name in (
                             "stub-one", "stub-probe", "stub-probe-two", "stub-missing", "stub-bare")})
        self.assertEqual(self.ws.catalog_starts(PROBED), [])  # listing runtimes reads no catalog

        first = server.models(PROBED)
        self.assertEqual((first.status_code, first.json()), (200, ok(PROBED, SYNTHETIC)))  # only the five fields
        self.assertEqual([request["cursor"] for request in self.ws.catalog_requests(PROBED)],
                         [None, "page-1", "page-2"])
        [start] = self.ws.catalog_starts(PROBED)
        self.assertEqual((start["argv"], start["api_key_env"]), (["--catalog"], {}))
        self.assertFalse(set(KEYS) & set(start["env_names"]))
        self.assertEqual(start["pgid"], start["pid"])  # leader of its own group, so the group can be ended
        wait_until(lambda: not pid_alive(start["pid"]), "the catalog process to be gone")

        # Served from memory until asked to read again, whatever the runtime would now say.
        self.ws.catalog(PROBED, SYNTHETIC[:1])
        self.assertEqual(server.models(PROBED).json(), first.json())
        self.assertEqual(len(self.ws.catalog_starts(PROBED)), 1)
        refreshed = server.models(PROBED, refresh=True)
        self.assertEqual((refreshed.status_code, refreshed.json()), (200, ok(PROBED, SYNTHETIC[:1])))
        self.assertEqual(server.models(PROBED).json(), refreshed.json())
        self.assertEqual(len(self.ws.catalog_starts(PROBED)), 2)

        # Reading a catalog is no turn: nothing was launched, created or kept.
        self.assertEqual((self.ws.invocations(), server.listed()), ([], []))
        server.stop()
        for path in [self.ws.log, *(p for p in self.ws.home.rglob("*") if p.is_file())]:
            content = path.read_bytes()
            for private in (*PRIVATE.values(), *KEYS.values()):
                self.assertNotIn(private.encode(), content, path)

    def test_a_failed_probe_gives_a_fixed_reason_no_partial_catalog_and_is_not_retried_until_asked(self):
        two_pages = (SYNTHETIC[:2], SYNTHETIC[2:])
        cases = [  # label, pages, stub options, reason
            ("a non-zero exit", two_pages, {"behavior": "exit", "status": 7, "stderr": PRIVATE_STDERR}, "catalog_failed"),
            ("not logged in", two_pages, {"behavior": "exit", "status": 1, "stderr": "error: not logged in"},
             "runtime_not_logged_in"),
            ("a line that is not JSON", two_pages, {"behavior": "malformed", "stderr": PRIVATE_STDERR}, "catalog_failed"),
            ("JSON with no model list", two_pages, {"behavior": "wrong_shape"}, "catalog_failed"),
            ("an exit after the first page", two_pages, {"behavior": "exit_after_first", "extra": PRIVATE}, "catalog_failed"),
        ]
        server = self.serve()
        self.assert_unavailable(server.models(PROBED), "catalog_failed")  # no fixture at all: the stub exits 4
        for label, pages, options, reason in cases:
            with self.subTest(label):
                self.ws.catalog(PROBED, *pages, **options)
                starts = len(self.ws.catalog_starts(PROBED))
                self.assert_unavailable(server.models(PROBED, refresh=True), reason)
                self.assertEqual(len(self.ws.catalog_starts(PROBED)), starts + 1)
                self.assert_unavailable(server.models(PROBED), reason)  # the failure is remembered for a while
                self.assertEqual(len(self.ws.catalog_starts(PROBED)), starts + 1)
        for start in self.ws.catalog_starts(PROBED):
            wait_until(lambda: not pid_alive(start["pid"]), "each failed catalog process to be gone")
        # The same runtime is fine again as soon as it answers properly.
        self.ws.catalog(PROBED, *two_pages)
        self.assertEqual(server.models(PROBED, refresh=True).json(), ok(PROBED, SYNTHETIC))
        self.assertEqual(self.ws.invocations(), [])
        self.assertNotIn(PRIVATE["token"], self.ws.log.read_text())

    def test_a_hung_probe_ends_at_the_deadline_with_its_whole_process_group(self):
        server = self.serve(tuning=TUNING)
        self.ws.catalog("stub-probe-two", SYNTHETIC)
        for label, pages, behavior in (("never answers", (SYNTHETIC,), "hang"),
                                       ("hangs after the first page", (SYNTHETIC[:2], SYNTHETIC[2:]), "hang_after_first")):
            with self.subTest(label):
                (self.ws.stub_dir / f"catalog-hang-{PROBED}.pids").unlink(missing_ok=True)
                self.ws.catalog(PROBED, *pages, behavior=behavior)
                answer = {}
                started = time.monotonic()
                waiting = threading.Thread(target=lambda: answer.update(response=server.models(PROBED, refresh=True),
                                                                        took=time.monotonic() - started), daemon=True)
                waiting.start()
                pids = self.ws.hang_pids(PROBED)  # the stub and its child, both ignoring a polite stop
                self.assertTrue(all(map(pid_alive, pids)))
                # Another runtime's catalog, declared or probed, does not wait behind the hung one.
                self.assertEqual(server.models("stub-one").json(), ok("stub-one", SYNTHETIC))
                self.assertEqual(server.models("stub-probe-two", refresh=True).json(), ok("stub-probe-two", SYNTHETIC))
                others_took = time.monotonic() - started
                waiting.join(DEADLINE + 15)
                self.assert_unavailable(answer["response"], "catalog_timeout")
                self.assertLess(others_took, answer["took"])
                self.assertGreaterEqual(answer["took"], DEADLINE * 0.9)
                self.assertLess(answer["took"], DEADLINE + 12)  # the deadline, then ending a group that ignores a polite stop
                wait_until(lambda: not any(map(pid_alive, pids)), "the hung stub and its child to be ended")
        self.assertEqual(server.get("/v1/runtimes").status_code, 200)

    def test_requests_arriving_together_share_one_probe_per_runtime(self):
        self.ws.catalog(PROBED, SYNTHETIC[:2], SYNTHETIC[2:], delay=0.6)
        self.ws.catalog("stub-probe-two", SYNTHETIC[:1], delay=0.6)
        server = self.serve()
        results, start = [], threading.Barrier(9)

        def ask(runtime, create):
            start.wait()
            results.append((runtime, create, server.post("/v1/conversations", {
                "runtime": runtime, "model": "nova-large", "effort": "max"}) if create else server.models(runtime)))
        threads = [threading.Thread(target=ask, args=args, daemon=True) for args in (
            *[(PROBED, False)] * 4, *[(PROBED, True)] * 2, *[("stub-probe-two", False)] * 3)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        self.assertEqual(len(results), 9)
        for runtime, create, response in results:
            if create:  # validating a new conversation waited for the same read
                self.assertEqual(response.status_code, 201, response.text)
            else:
                self.assertEqual(response.json(), ok(runtime, SYNTHETIC if runtime == PROBED else SYNTHETIC[:1]))
        self.assertEqual((len(self.ws.catalog_starts(PROBED)), len(self.ws.catalog_starts("stub-probe-two"))), (1, 1))
        self.assertEqual(len(self.ws.catalog_requests(PROBED)), 2)

    def test_a_declared_catalog_an_absent_runtime_and_a_runtime_without_one(self):
        server = self.serve()
        for refresh in (False, True):
            declared = server.models("stub-one", refresh=refresh)
            self.assertEqual((declared.status_code, declared.json()), (200, ok("stub-one", SYNTHETIC)))
            self.assert_unavailable(server.models("stub-missing", refresh=refresh), "runtime_not_installed", "stub-missing")
            bare = server.models("stub-bare", refresh=refresh)
            self.assertEqual(bare.status_code, 200, bare.text)
            self.assertEqual((bare.json()["runtime"], bare.json()["status"]), ("stub-bare", "unsupported"))
            self.assertFalse(bare.json()["models"])
            self.assertEqual(server.models("no-such-runtime", refresh=refresh).status_code, 404)
        self.assertEqual(self.ws.catalog_starts("stub-one") + self.ws.catalog_starts("stub-bare"), [])


class ValidationTests(CatalogCase):
    def test_saved_family_and_identity_come_only_from_catalog_and_lock_settings(self):
        models = [{**entry, "family": "fixture"} for entry in SYNTHETIC]
        self.ws.catalog(PROBED, models)
        server = self.serve()
        made = server.post("/v1/conversations", {"runtime": PROBED, "model": "nova-large", "effort": "medium",
                                              "model_family": "forged", "model_identity": "forged"})
        self.assertEqual(made.status_code, 201, made.text)
        conversation = made.json()["id"]
        meta = self.ws.meta(conversation)
        self.assertEqual((meta["model_family"], meta["model_identity"]), ("fixture", "nvl-20260115"))
        for value in (PROBED, "stub-one", None, ""):
            with self.unchanged(server, conversation):
                self.assert_refused(server.post(f"/v1/conversations/{conversation}/settings",
                    {"runtime": value, "model": "nova-large", "effort": "high"}), 400, "runtime_fixed")
        for family, code in (("other", "model_family_fixed"), (None, "model_family_unknown")):
            self.ws.catalog(PROBED, [{**models[1], "family": family}])
            server.models(PROBED, refresh=True)
            with self.unchanged(server, conversation):
                self.assert_refused(server.post(f"/v1/conversations/{conversation}/settings",
                    {"model": "nova-small", "effort": "high", "model_family": "fixture",
                     "model_identity": "nvl-20260115"}), 400, code)
        unknown = {**models[0], "family": None}
        self.ws.catalog(PROBED, [unknown])
        server.models(PROBED, refresh=True)
        conversation = server.create(PROBED, "nova-large", "medium")
        self.assertEqual(server.settings(conversation, "nova-large", "high").status_code, 200)
        self.ws.catalog(PROBED, [{**unknown, "resolved_id": "different-deployment"}])
        server.models(PROBED, refresh=True)
        with self.unchanged(server, conversation):
            self.assert_refused(server.settings(conversation, "nova-large", "medium"), 400, "model_family_unknown")

    # (model, effort, refusal) against SYNTHETIC; every effort named here is one the runtime itself lists.
    REFUSED = [
        ("nova-medium", "low", "model_not_in_catalog"),          # not listed
        ("Nova Large", "medium", "model_not_in_catalog"),        # a label is not an ID
        ("nvl-20260115", "medium", "model_not_in_catalog"),      # nor is a resolved ID
        ("NOVA-LARGE", "medium", "model_not_in_catalog"),        # nor another spelling
        ("nova", "low", "model_not_in_catalog"),                 # nor the start of one
        ("nova-small", "medium", "effort_invalid"),              # nova-large takes it; nova-small does not
        ("nova-small", "max", "effort_invalid"),
        ("quill", "low", "effort_invalid"),
        ("nova-large", "ultra", "effort_invalid"),               # no model takes it
        ("ember", "low", "effort_invalid"),                      # its efforts are unknown: nothing can be chosen
        ("ember", "", "effort_invalid"),
        ("", "low", "invalid_request"),
        ("   ", "low", "invalid_request"),
    ]
    # Nothing a caller adds turns the check off.
    BYPASSES = ({"validate": False}, {"force": True}, {"freeform": True}, {"catalog": False}, {"skip_catalog": True},
                {"allow_unlisted": True}, {"models": ["nova-medium"]}, {"efforts": ["medium", "max"]})

    def check_selections(self, server: Server, runtime: str):
        """Creation and settings on ``runtime``, whose catalog is SYNTHETIC, take only listed pairs."""
        conversation = server.create(runtime, "nova-large", "medium")
        self.assertEqual(server.turn(conversation, "remember:cobalt say:kept final").names()[-1], "turn_completed")
        native = self.ws.meta(conversation)["native"]
        with self.unchanged(server, conversation):
            for chosen, effort, code in self.REFUSED:
                with self.subTest(runtime=runtime, model=chosen, effort=effort):
                    body = {"model": chosen, "effort": effort}
                    self.assert_refused(server.post("/v1/conversations", {"runtime": runtime, **body}), 400, code)
                    self.assert_refused(server.post(f"/v1/conversations/{conversation}/settings", body), 400, code)
            for extra in self.BYPASSES:
                with self.subTest(runtime=runtime, bypass=extra):
                    for body, code in (({"model": "nova-medium", "effort": "low"}, "model_not_in_catalog"),
                                       ({"model": "nova-small", "effort": "max"}, "effort_invalid")):
                        body = {**body, **extra}
                        self.assert_refused(server.post("/v1/conversations", {"runtime": runtime, **body}), 400, code)
                        self.assert_refused(server.post(f"/v1/conversations/{conversation}/settings", body), 400, code)
            unlisted = {"model": "nova-medium", "effort": "low"}
            for target, body in (("/v1/conversations?validate=0&force=1", {"runtime": runtime, **unlisted}),
                                 (f"/v1/conversations/{conversation}/settings?catalog=off", unlisted)):
                refused = server.raw("POST", target, {"Content-Type": "application/json", "X-Skip-Catalog": "1"},
                                     json.dumps(body).encode())
                self.assertEqual((refused.status, refused.code()), (400, "model_not_in_catalog"), target)
        # Each listed pair is taken, and the next turn of the same native session runs with it.
        for chosen, effort in (("nova-small", "high"), ("quill", "high"), ("nova-large", "max")):
            with self.subTest(runtime=runtime, model=chosen, effort=effort):
                self.assertEqual(server.settings(conversation, chosen, effort).status_code, 200)
                self.assertEqual(server.turn(conversation, "recall final").text(), "cobalt")
                self.assertEqual(self.ws.invocations()[-1]["argv"],
                                 ["--model", chosen, "--effort", effort, "--resume", native["session"]])
                created = server.post("/v1/conversations", {"runtime": runtime, "model": chosen, "effort": effort})
                self.assertEqual(created.status_code, 201, created.text)

    def test_a_declared_catalog_decides_every_new_model_and_effort(self):
        self.check_selections(self.serve(), "stub-one")

    def test_a_probed_catalog_decides_every_new_model_and_effort(self):
        self.ws.catalog(PROBED, SYNTHETIC[:3], SYNTHETIC[3:])
        self.check_selections(self.serve(), PROBED)
        self.assertEqual(len(self.ws.catalog_starts(PROBED)), 1)  # read once, on the first selection

    def test_without_a_catalog_no_new_selection_is_taken_and_saved_chats_carry_on(self):
        self.ws.catalog(PROBED, SYNTHETIC)
        server = self.serve()
        conversation = server.create(PROBED, "nova-large", "medium")
        server.turn(conversation, "remember:cobalt say:kept final")
        native = self.ws.meta(conversation)["native"]
        outages = [("the runtime fails", {"behavior": "exit", "stderr": PRIVATE_STDERR}, "catalog_failed"),
                   ("the runtime is logged out", {"behavior": "exit", "status": 1, "stderr": "error: not logged in"},
                    "runtime_not_logged_in"),
                   ("the runtime lists nothing", {}, None)]
        for label, options, reason in outages:
            with self.subTest(label):
                self.ws.catalog(PROBED, *(() if reason is None else (SYNTHETIC,)), **options)
                read = server.models(PROBED, refresh=True)
                if reason:
                    self.assert_unavailable(read, reason)
                else:
                    self.assertEqual(read.json(), ok(PROBED, []))
                refusal = (503, "catalog_unavailable") if reason else (400, "model_not_in_catalog")
                with self.unchanged(server, conversation):
                    for extra in ({}, *self.BYPASSES):
                        body = {"model": "nova-small", "effort": "high", **extra}
                        self.assert_refused(server.post("/v1/conversations", {"runtime": PROBED, **body}), *refusal)
                        self.assert_refused(server.post(f"/v1/conversations/{conversation}/settings", body), *refusal)
                    # Keeping its model and changing only the effort is a new selection too.
                    self.assert_refused(server.settings(conversation, "nova-large", "high"), *refusal)
                # The saved chat sends as before, with what it was saved with, in the same native session.
                stream = server.turn(conversation, "recall final")
                self.assertEqual((stream.names()[-1], stream.text()), ("turn_completed", "cobalt"))
                self.assertEqual(self.ws.invocations()[-1]["argv"],
                                 ["--model", "nova-large", "--effort", "medium", "--resume", native["session"]])
        # Runtimes that never have a catalog refuse the same way; nothing is guessed from their effort list.
        with self.unchanged(server, conversation):
            for runtime in ("stub-bare", "stub-missing"):
                for effort in ("low", "high"):
                    self.assert_refused(server.post("/v1/conversations", {
                        "runtime": runtime, "model": "nova-large", "effort": effort}), 503, "catalog_unavailable")
        self.ws.catalog(PROBED, SYNTHETIC)
        self.assertEqual(server.models(PROBED, refresh=True).json(), ok(PROBED, SYNTHETIC))
        self.assertEqual(server.settings(conversation, "nova-small", "high").status_code, 200)


class SavedChoiceTests(CatalogCase):
    TURNS = [{"text": "Remember the word quartz. remember:quartz say:Noted. final", "status": "completed",
              "reply": "Noted.", "remember": ["quartz"]},
             {"text": "count say:two final", "status": "completed", "reply": "turns=1two"}]

    def test_a_saved_model_outside_the_catalog_keeps_running_and_is_never_rewritten(self):
        outside = legacy_conversation(self.ws, "stub-one", "retired-model", "high", self.TURNS)
        unknown = legacy_conversation(self.ws, "stub-one", "ember", "high", self.TURNS,
                                      created_at="2026-10-06T09:00:00.000000+00:00")
        server = self.serve()
        for saved, label in ((outside, "a model the catalog no longer lists"), (unknown, "a model of unknown efforts")):
            with self.subTest(label):
                conversation, session, name = saved["id"], saved["native"]["session"], saved["model"]
                before = self.ws.saved(conversation)
                # Looking at it, listing it and reading or refreshing its catalog rewrite nothing.
                self.assertEqual((server.read(conversation)["model"], server.read(conversation)["effort"]), (name, "high"))
                server.listed(), server.models("stub-one"), server.models("stub-one", refresh=True)
                self.assertEqual(self.ws.saved(conversation), before)
                # It continues unchanged: same model, effort and native session, and nothing saved but the turn.
                stream = server.turn(conversation, "recall count final")
                self.assertEqual((stream.names()[-1], stream.text()), ("turn_completed", "quartzturns=2"))
                self.assertEqual(self.ws.invocations()[-1]["argv"], ["--model", name, "--effort", "high", "--resume", session])
                self.assertEqual(self.ws.saved(conversation)[0], before[0])
                self.assertTrue(self.ws.saved(conversation)[1].startswith(before[1]))
                # Its effort cannot be changed while it keeps that model, by any spelling of the request.
                with self.unchanged(server, conversation):
                    for effort in ("low", "medium", "max"):
                        refused = server.settings(conversation, name, effort)
                        self.assertEqual(refused.status_code, 400, refused.text)
                        self.assertIn(refused.json()["error"]["code"], ("model_not_in_catalog", "effort_invalid"))
                # A legacy chat has no family evidence; a listed replacement cannot invent it.
                with self.unchanged(server, conversation):
                    self.assert_refused(server.settings(conversation, "nova-small", "low"), 400, "model_family_unknown")
                stream = server.turn(conversation, "recall final")
                self.assertEqual(stream.text(), "quartz")
                self.assertEqual(self.ws.invocations()[-1]["argv"], ["--model", name, "--effort", "high", "--resume", session])
                self.assertTrue(self.ws.saved(conversation)[1].startswith(before[1]))
                self.assertEqual([(turn["model"], turn["effort"]) for turn in server.read(conversation)["turns"]],
                                 [(name, "high")] * 4)
                with self.unchanged(server, conversation):
                    self.assert_refused(server.settings(conversation, "retired-model", "low"), 400, "model_not_in_catalog")


class TerminalTests(CatalogCase):
    def test_the_terminal_is_held_to_the_same_catalog(self):
        self.ws.catalog(PROBED, SYNTHETIC, behavior="exit", stderr=PRIVATE_STDERR)
        server = self.serve()
        refusals = [("stub-one", "nova-medium", "low", "model_not_in_catalog"), ("stub-one", "Nova Large", "medium", "model_not_in_catalog"),
                    ("stub-one", "nova-small", "max", "effort_invalid"), ("stub-one", "ember", "low", "effort_invalid"),
                    ("stub-bare", "nova-large", "low", "catalog_unavailable"), (PROBED, "nova-large", "medium", "catalog_unavailable")]
        with self.unchanged(server):
            for runtime, chosen, effort, code in refusals:
                with self.subTest(runtime=runtime, model=chosen, effort=effort):
                    refused = terminal_chat(server, "--runtime", runtime, "--model", chosen, "--effort", effort,
                                            lines=("say:never final",))
                    self.assertEqual(refused.returncode, 1, refused.stdout + refused.stderr)
                    self.assertIn(f"({code})", refused.stderr)
                    self.assertNotIn(PRIVATE["token"], refused.stdout + refused.stderr)
        started = terminal_chat(server, "--runtime", "stub-one", "--model", "nova-small", "--effort", "high",
                                lines=("remember:cobalt say:Noted. final",))
        self.assertEqual(started.returncode, 0, started.stderr)
        [item] = server.listed()
        self.assertEqual((item["model"], item["effort"]), ("nova-small", "high"))
        self.assertEqual(self.ws.invocations()[-1]["argv"], ["--model", "nova-small", "--effort", "high"])
        # Resuming sends with the saved choice; nothing is chosen again.
        resumed = terminal_chat(server, "--resume", item["id"], lines=("recall final",))
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        self.assertIn("cobalt", resumed.stdout)


if __name__ == "__main__":
    unittest.main()
