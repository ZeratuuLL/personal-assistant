"""Core service checks over HTTP against the neutral stub runtime.

Each test starts the real server as a subprocess on a free port with its storage
under ``.dev/agent-tests/``. Run from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -v
"""
import base64
import json
import os
import shutil
import stat
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

from kit import REPO, Server, Workspace, asked, pid_alive, replied, saved_turn, wait_until

from packages.agent import procs, store

FINALS = {"turn_completed", "turn_failed", "turn_cancelled"}


class CoreCase(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.addCleanup(self.end_held_stubs)
        self.ws.install_stub("stub-one")
        self.ws.install_stub("stub-two")

    def end_held_stubs(self):
        for marker in self.ws.stub_dir.glob("hold-*.pid"):
            try:
                os.kill(int(marker.read_text()), 9)
            except ProcessLookupError:
                pass

    def serve(self, **options) -> Server:
        server = Server(self.ws, **options).start()
        self.addCleanup(server.stop)
        return server

    def launches(self, conversation_id):
        return [record for record in self.ws.records(conversation_id) if record["type"] == "launch"]

    def assert_one_final(self, stream):
        self.assertEqual(stream.names()[0], "turn_started")
        self.assertEqual([name in FINALS for name in stream.names()].count(True), 1, stream.names())
        self.assertIn(stream.names()[-1], FINALS)


class CreationTests(CoreCase):
    def test_creation_rules_and_fixed_configuration(self):
        server = self.serve()
        listed = {runtime["name"]: runtime for runtime in server.get("/v1/runtimes").json()["runtimes"]}
        self.assertEqual({name: runtime["installed"] for name, runtime in listed.items()},
                         {"stub-one": True, "stub-two": True, "stub-missing": False})
        self.assertEqual(listed["stub-one"]["efforts"], ["low", "high"])

        created = []
        for runtime in ("stub-one", "stub-two"):
            for effort in ("low", "high"):
                model = f"model-{runtime}-{effort}"
                conversation = server.create(runtime, model, effort)
                created.append(conversation)
                read = server.read(conversation)
                self.assertEqual((read["runtime"], read["model"], read["effort"]), (runtime, model, effort))
                self.assertEqual((read["messages"], read["next_actor"]), ([], "user"))  # a new chat is the user's turn
                stream = server.turn(conversation, "say:hi final")
                self.assertEqual(stream.names(), ["turn_started", "text", "turn_completed"])
                [launch] = self.launches(conversation)
                self.assertEqual(launch["argv"][1:], ["--model", model, "--effort", effort])
                self.assertEqual((launch["model"], launch["effort"]), (model, effort))
                invocation = self.ws.invocations()[-1]
                self.assertEqual((invocation["name"], invocation["argv"]),
                                 (runtime, ["--model", model, "--effort", effort]))
        self.assertEqual(len(set(created)), 4)

        target = created[0]
        records_before = self.ws.records(target)
        for field, value in (("runtime", "stub-two"), ("model", "another"), ("effort", "high")):
            response = server.post(f"/v1/conversations/{target}/turns", {"text": "say:x final", field: value})
            self.assertEqual((response.status_code, response.json()["error"]["code"]), (400, "config_immutable"))
        unknown = server.post("/v1/conversations", {"runtime": "no-such", "model": "m", "effort": "low"})
        self.assertEqual((unknown.status_code, unknown.json()["error"]["code"]), (400, "runtime_unknown"))
        invalid = server.post("/v1/conversations", {"runtime": "stub-one", "model": "m", "effort": "medium"})
        self.assertEqual((invalid.status_code, invalid.json()["error"]["code"]), (400, "effort_invalid"))
        missing = server.get("/v1/conversations/" + "0" * 32)
        self.assertEqual(missing.status_code, 404)

        self.assertEqual(len(self.ws.invocations()), 4)
        self.assertEqual(self.ws.records(target), records_before)
        self.assertEqual(len(server.get("/v1/conversations").json()["conversations"]), 4)
        read = server.read(target)
        self.assertEqual((read["runtime"], read["effort"]), ("stub-one", "low"))


class StorageTests(CoreCase):
    def assert_owner_only(self, root: Path):
        seen = 0
        for path in [root, *root.rglob("*")]:
            mode = stat.S_IMODE(path.lstat().st_mode)
            self.assertEqual(mode, 0o700 if path.is_dir() else 0o600, f"{path}: {oct(mode)}")
            seen += 1
        return seen

    def test_transcript_survives_restart_lost_session_and_lost_runtime(self):
        server = self.serve()
        conversation = server.create("stub-one")
        first = server.turn(conversation, "say:alpha final")
        second = server.turn(conversation, "count say:beta final")
        self.assertEqual(second.text(), "turns=1beta")
        self.assertIn("--resume", self.launches(conversation)[1]["argv"])
        self.assertNotIn("--resume", self.launches(conversation)[0]["argv"])
        other = server.create("stub-two", "model-y", "high")
        server.turn(other, "say:gamma final")

        read_before = server.read(conversation)
        list_before = server.get("/v1/conversations").json()
        self.assertEqual(read_before["messages"], [asked(1, "say:alpha final"), replied(1, first.text()),
                                                   asked(2, "count say:beta final"), replied(2, second.text())])
        self.assertEqual(read_before["next_actor"], "user")
        # conversations/, two conversation folders with two files each, and server.lock
        self.assertGreaterEqual(self.assert_owner_only(self.ws.home), 8)

        server.stop()
        server = self.serve()
        self.assertEqual(server.read(conversation), read_before)
        self.assertEqual(server.get("/v1/conversations").json(), list_before)

        # The runtime's own session data is gone: an explicit error, no fresh session, no reply.
        shutil.rmtree(self.ws.stub_dir / "sessions")
        lost = server.turn(conversation, "say:fabricated final")
        self.assertEqual(lost.names(), ["turn_started", "turn_failed"])
        failure = lost.events[-1][1]
        self.assertEqual((failure["error_code"], failure["reason"], failure["next_actor"]),
                         ("session_unavailable", "runtime session unavailable", "agent"))
        self.assertIn("--resume", self.ws.invocations()[-1]["argv"])
        self.assertEqual(list((self.ws.stub_dir / "sessions").glob("*")), [])

        # The runtime itself is gone as well.
        server.stop()
        (self.ws.bin / "stub-one").unlink()
        server = self.serve()
        launched = len(self.ws.invocations())
        self.assertEqual(server.read(conversation)["messages"][:4], read_before["messages"])
        gone = server.turn(conversation, "say:fabricated final")
        self.assertEqual(gone.names(), ["turn_started", "turn_failed"])
        failure = gone.events[-1][1]
        self.assertEqual((failure["error_code"], failure["reason"], failure["next_actor"]),
                         ("runtime_not_installed", "runtime not installed", "agent"))
        self.assertEqual(len(self.ws.invocations()), launched)
        # Both unanswered messages are saved with their reasons, and neither has a reply.
        read = server.read(conversation)
        self.assertEqual(read["messages"][4:], [asked(3, "say:fabricated final", "failed", "session_unavailable"),
                                                asked(4, "say:fabricated final", "failed", "runtime_not_installed")])
        self.assertEqual(read["next_actor"], "agent")
        self.assertEqual(self.ws.turn_log(conversation, 3),
                         saved_turn("say:fabricated final", "failed", "session_unavailable"))
        expected = saved_turn("say:fabricated final", "failed", "runtime_not_installed", launched=False)
        expected[-1]["pre_launch"] = True
        self.assertEqual(self.ws.turn_log(conversation, 4), expected)
        self.assert_owner_only(self.ws.home)

    def test_reopen_archives_only_incomplete_tail_before_next_append(self):
        ledger = store.Store(self.ws.home)
        cid = ledger.create("codex-local", "fixture", "high")["id"]
        user = ledger.append(cid, 1, "user", text="original")
        log = ledger.conversations / cid / "turns.jsonl"
        before = log.read_bytes()
        tail = b'{"seq":2,"turn":1,"type":"tool_call","arguments":'
        with log.open("ab") as writer:
            writer.write(tail)
        reopened = store.Store(self.ws.home)
        self.assertEqual(reopened.records(cid), [user])
        self.assertEqual(log.read_bytes(), before)
        [archive] = list((log.parent / "incomplete-records").glob("*.json"))
        evidence = json.loads(archive.read_text())
        self.assertEqual(base64.b64decode(evidence["fragment_base64"]), tail)
        self.assertEqual(evidence["offset"], len(before))
        self.assertEqual(reopened.append(cid, 1, "end", status="interrupted")["seq"], 2)
        self.assertEqual(json.loads(archive.read_text()), evidence)

    def test_storage_setting_selects_the_location(self):
        with patch.dict(os.environ):
            os.environ.pop("PA_AGENT_HOME", None)
            self.assertEqual(store.home(),
                             Path.home() / "Library" / "Application Support" / "Personal Assistant" / "agent")
        server = self.serve()
        original = server.create("stub-one")
        server.turn(original, "say:here final")
        server.stop()

        elsewhere = self.ws.root / "elsewhere"
        moved = self.serve(home=elsewhere)
        self.assertEqual(moved.get("/v1/conversations").json(), {"conversations": []})
        conversation = moved.create("stub-two", "model-z", "high")
        stream = moved.turn(conversation, "say:there final")
        self.assertEqual(moved.read(conversation)["messages"][-1]["text"], stream.text())
        self.assertEqual([entry.name for entry in (elsewhere / "conversations").iterdir()], [conversation])
        self.assertEqual([entry.name for entry in (self.ws.home / "conversations").iterdir()], [original])
        self.assertGreaterEqual(self.assert_owner_only(elsewhere), 5)

    def test_one_server_per_storage_root(self):
        self.serve()
        second = Server(self.ws)
        self.assertEqual(second.launch().wait(timeout=15), 1)
        self.assertIn("already using", self.ws.log.read_text())


class LifecycleTests(CoreCase):
    def test_simultaneous_turns_busy_rejection_and_cancel(self):
        server = self.serve()
        a, b = server.create("stub-one"), server.create("stub-two")
        stream_a = server.stream(a, "say:a1 hold:a say:a2 final")
        stream_b = server.stream(b, "say:b1 hold:b say:b2 final")
        pids = self.ws.hold_pid("a"), self.ws.hold_pid("b")
        stream_a.wait_for("text"), stream_b.wait_for("text")
        self.assertTrue(all(map(pid_alive, pids)))  # both are waiting at the same time
        # While a turn runs its text is delivered but not saved: the message is unanswered so far.
        running = server.read(a)
        self.assertEqual((running["messages"], running["next_actor"]),
                         ([asked(1, "say:a1 hold:a say:a2 final", "running")], "agent"))
        self.assertEqual(self.ws.turn_log(a, 1), [
            {"type": "user", "text": "say:a1 hold:a say:a2 final", "next_actor": "agent"}, {"type": "launch"}])
        self.ws.release("a"), self.ws.release("b")
        for stream, text in ((stream_a.finish(), "a1a2"), (stream_b.finish(), "b1b2")):
            self.assertEqual(stream.names(), ["turn_started", "text", "text", "turn_completed"])
            self.assertEqual(stream.text(), text)
            self.assertLess(stream.events[0][1]["seq"], stream.events[-1][1]["seq"])
            self.assertEqual(stream.events[-1][1]["next_actor"], "user")
        self.assertEqual(server.read(a)["messages"][-1], replied(1, "a1a2"))
        self.assertEqual(server.read(b)["messages"][-1], replied(1, "b1b2"))

        held = server.stream(a, "say:c1 hold:c say:c2 final")
        held.wait_for("text")
        pid = self.ws.hold_pid("c")
        records_before = self.ws.records(a)
        busy = server.post(f"/v1/conversations/{a}/turns", {"text": "say:no final"})
        self.assertEqual((busy.status_code, busy.json()["error"]["code"]), (409, "turn_in_progress"))
        self.assertEqual(self.ws.records(a), records_before)
        self.assertEqual(len(self.ws.invocations()), 3)

        self.assertEqual(server.post(f"/v1/conversations/{a}/cancel").status_code, 200)
        saved = server.read(a)  # already final when the cancel request returns
        # "c1" was delivered before the cancel; the saved turn keeps the message and no reply.
        self.assertEqual(held.text(), "c1")
        self.assertEqual((saved["messages"][2:], saved["next_actor"]),
                         ([asked(2, "say:c1 hold:c say:c2 final", "cancelled")], "agent"))
        self.assertEqual(self.ws.turn_log(a, 2), saved_turn("say:c1 hold:c say:c2 final", "cancelled"))
        wait_until(lambda: not pid_alive(pid), "the cancelled stub to be gone")
        self.assertEqual(held.finish().names(), ["turn_started", "text", "turn_cancelled"])
        self.assertEqual(held.events[-1][1]["next_actor"], "agent")
        self.ws.release("c")
        time.sleep(0.3)
        self.assertEqual(server.read(a), saved)
        again = server.post(f"/v1/conversations/{a}/cancel")
        self.assertEqual((again.status_code, again.json()["error"]["code"]), (409, "not_running"))

        after = server.turn(a, "count say:d final")
        self.assertEqual(after.names()[-1], "turn_completed")
        self.assertEqual(after.text(), "turns=2d")

    def test_only_one_explicit_final_with_a_clean_exit_completes(self):
        server = self.serve()
        cases = [  # prompt, runtime, final event, error code, text delivered
            ("say:ok final", "stub-one", "turn_completed", None, "ok"),
            ("say:p", "stub-one", "turn_failed", "runtime_failed", "p"),
            ("say:p final exit:1", "stub-one", "turn_failed", "runtime_failed", "p"),
            ("say:p final final", "stub-two", "turn_failed", "runtime_failed", "p"),
            ("say:p final fail:model_or_effort_rejected", "stub-one", "turn_failed", "runtime_failed", "p"),
            ("fail:not_a_known_code", "stub-one", "turn_failed", "runtime_failed", ""),
            ("fail:model_or_effort_rejected exit:1", "stub-two", "turn_failed", "model_or_effort_rejected", ""),
            ("say:p fail:effort_unsupported exit:1", "stub-two", "turn_failed", "effort_unsupported", "p"),
            ("stderr:error:_not_logged_in exit:1", "stub-one", "turn_failed", "runtime_not_logged_in", ""),
            ("say:part stderr:boom exit:2", "stub-one", "turn_failed", "runtime_failed", "part"),
            ("say:never final", "stub-missing", "turn_failed", "runtime_not_installed", ""),
        ]
        for prompt, runtime, final, code, text in cases:
            with self.subTest(prompt=prompt, runtime=runtime):
                conversation = server.create(runtime)
                stream = server.turn(conversation, prompt)
                self.assert_one_final(stream)
                self.assertEqual((stream.names()[-1], stream.events[-1][1].get("error_code")), (final, code))
                self.assertEqual(stream.text(), text)
                # Only the completed turn saves what was delivered; a failed one keeps the message alone.
                read = server.read(conversation)
                launched = runtime != "stub-missing"
                if final == "turn_completed":
                    self.assertEqual((read["messages"], read["next_actor"]),
                                     ([asked(1, prompt), replied(1, text)], "user"))
                    self.assertEqual(self.ws.turn_log(conversation, 1), saved_turn(prompt, reply=text))
                else:
                    self.assertEqual((read["messages"], read["next_actor"]),
                                     ([asked(1, prompt, "failed", code)], "agent"))
                    expected = saved_turn(prompt, "failed", code, launched=launched)
                    if runtime == "stub-missing":
                        expected[-1]["pre_launch"] = True
                    self.assertEqual(self.ws.turn_log(conversation, 1), expected)
                    self.assertEqual(stream.events[-1][1]["reason"], read["messages"][0]["reason"])
                self.assertEqual(len(self.ws.records(conversation)), 3 if launched else 2)
        self.assertEqual(len(self.ws.invocations()), len(cases) - 1)  # one launch per request, none retried

    def test_client_disconnect_does_not_cancel(self):
        server = self.serve()
        conversation = server.create()
        with httpx.Client(trust_env=False, timeout=15) as client, client.stream(
                "POST", f"{server.url}/v1/conversations/{conversation}/turns",
                json={"text": "say:one hold:gone say:two final"}) as response:
            for line in response.iter_lines():
                if line.startswith("data: ") and "one" in line:
                    break
        self.ws.hold_pid("gone")
        self.ws.release("gone")
        wait_until(lambda: server.read(conversation)["next_actor"] == "user", "the abandoned turn to finish")
        self.assertEqual(server.read(conversation)["messages"],
                         [asked(1, "say:one hold:gone say:two final"), replied(1, "onetwo")])


class ManagedLifecycleTests(CoreCase):
    def test_managed_catalog_and_effort_change_keep_the_saved_backend(self):
        server = self.serve(runtimes="managed")
        listed = server.get("/v1/runtimes").json()["runtimes"]
        self.assertTrue(next(row for row in listed if row["name"] == "stub-managed")["installed"])
        self.assertEqual(server.get("/v1/runtimes/stub-managed/models").json()["status"], "ok")
        cid = server.create("stub-managed", "model-x", "low")
        self.assertEqual(server.turn(cid, "first question").names()[-1], "turn_completed")
        saved = self.ws.saved(cid)
        result = server.post(f"/v1/conversations/{cid}/settings",
                             {"runtime": "stub-one", "model": "model-x", "effort": "high"})
        self.assertEqual((result.status_code, result.json()["error"]["code"]), (400, "runtime_fixed"))
        self.assertEqual(self.ws.saved(cid), saved)
        self.assertEqual(server.settings(cid, "model-x", "high").status_code, 200)
        self.assertEqual(self.ws.saved(cid)[1], saved[1])
        server.stop()
        server = self.serve(runtimes="managed")
        self.assertEqual(server.turn(cid, "second question").names()[-1], "turn_completed")
        self.assertEqual([(row["runtime"], row["model"], row["effort"]) for row in self.launches(cid)],
                         [("stub-managed", "model-x", "low"), ("stub-managed", "model-x", "high")])
        self.assertEqual(len(server.read(cid)["messages"]), 4)

    def test_managed_interruption_settles_the_owned_utility_without_replay(self):
        utility = self.ws.bin / "managed-task"
        utility.write_text(f'#!{sys.executable}\n' + """import json, os, sys, time
from pathlib import Path
root = Path(os.environ["STUB_DIR"])
marker = json.load(sys.stdin)["marker"]
(root / ("hold-" + marker + ".pid")).write_text(str(os.getpid()))
while not (root / ("release-" + marker)).exists():
    time.sleep(.01)
(root / ("effect-" + marker)).write_text("done")
""")
        utility.chmod(0o700)
        for interruption in ("disconnect", "stop", "kill"):
            with self.subTest(interruption=interruption):
                server = self.serve(runtimes="managed")
                conversation = server.create("stub-managed")
                prompt = "hold:" + interruption
                if interruption == "disconnect":
                    url = server.url + f"/v1/conversations/{conversation}/turns"
                    with httpx.Client(trust_env=False, timeout=5) as client, client.stream(
                            "POST", url, json={"text": prompt}) as response:
                        self.assertEqual(response.status_code, 200)
                        next(line for line in response.iter_lines() if line == "event: tool_progress")
                else:
                    stream = server.stream(conversation, prompt)
                    stream.wait_for("tool_progress")
                pid = self.ws.hold_pid(interruption)
                child = next(r["child"] for r in self.ws.records(conversation) if r["type"] == "child")
                self.assertEqual(child["pid"], pid)
                if interruption != "disconnect":
                    getattr(server, interruption)()
                    stream.finish()
                    server = self.serve(runtimes="managed")
                wait_until(lambda: not pid_alive(pid), "owned utility exit")
                wait_until(lambda: server.read(conversation)["messages"][0]["status"] == "interrupted",
                           "saved interruption")
                records = self.ws.records(conversation)
                self.assertEqual(records[-1]["status"], "interrupted")
                self.assertNotIn("reply", records[-1])
                self.assertEqual(records[-2]["outcome"], "uncertain")
                effect = self.ws.stub_dir / ("effect-" + interruption)
                self.assertFalse(effect.exists())
                self.assertEqual(server.turn(conversation, "next").names()[-1], "turn_completed")
                after = self.ws.records(conversation)
                self.assertEqual(after[:len(records)], records)
                self.assertEqual([r["type"] for r in after if r["type"] in ("tool_call", "tool_result")],
                                 ["tool_call", "tool_result"])
                self.assertFalse(effect.exists())
                server.stop()


class RecoveryTests(CoreCase):
    def test_restart_ends_the_owned_child_and_saves_the_turn_as_interrupted(self):
        server = self.serve()
        conversation = server.create()
        stream = server.stream(conversation, "say:before hold:crash say:after final")
        stream.wait_for("text")
        pid = self.ws.hold_pid("crash")
        child = self.launches(conversation)[0]["child"]
        self.assertEqual((child["pid"], child["pgid"]), (pid, pid))  # leader of its own group
        self.assertEqual(procs.identity(pid), child)

        server.kill()
        stream.finish()
        self.assertFalse(FINALS & set(stream.names()))  # the killed server sent no final event
        self.assertTrue(pid_alive(pid))

        server = self.serve()
        wait_until(lambda: not pid_alive(pid), "the owned stub to be ended")
        # "before" reached the client, but the crash left the message unanswered and the agent next.
        self.assertEqual(stream.text(), "before")
        prompt = "say:before hold:crash say:after final"
        read = server.read(conversation)
        self.assertEqual((read["messages"], read["next_actor"]), ([asked(1, prompt, "interrupted")], "agent"))
        self.assertEqual(self.ws.turn_log(conversation, 1), saved_turn(prompt, "interrupted"))
        self.ws.release("crash")
        time.sleep(0.3)
        self.assertEqual(server.read(conversation), read)
        self.assertEqual(len(self.ws.invocations()), 1)  # never resent

        after = server.turn(conversation, "count say:next final")
        self.assertEqual((after.names()[-1], after.text()), ("turn_completed", "turns=1next"))
        read = server.read(conversation)
        self.assertEqual((read["messages"], read["next_actor"]), (
            [asked(1, prompt, "interrupted"), asked(2, "count say:next final"), replied(2, "turns=1next")], "user"))

    def test_restart_signals_nothing_without_a_matching_identity(self):
        sleeper = subprocess.Popen(["sleep", "300"], process_group=0)
        self.addCleanup(sleeper.wait)
        self.addCleanup(sleeper.kill)
        real = wait_until(lambda: procs.identity(sleeper.pid), "the sleeper's identity")
        self.assertEqual(real["pgid"], sleeper.pid)
        cases = [("wrong start time", {**real, "start_usec": real["start_usec"] ^ 1}, True),
                 ("wrong group", {**real, "pgid": real["pgid"] + 1}, True),
                 ("no child recorded", None, True),
                 ("exact identity", real, False)]  # shows the check above is what spared the sleeper
        server = self.serve()
        for label, child, survives in cases:
            with self.subTest(label):
                conversation = server.create()
                server.stop()
                launch = {"seq": 2, "turn": 1, "type": "launch", "argv": ["stub-one"], "model": "model-x",
                          "effort": "low", **({"child": child} if child else {})}
                with open(self.ws.home / "conversations" / conversation / "turns.jsonl", "a") as log:
                    for record in ({"seq": 1, "turn": 1, "type": "user", "text": "say:left hold:x",
                                    "next_actor": "agent"}, launch):
                        log.write(json.dumps(record) + "\n")
                server = self.serve()
                if survives:
                    self.assertIsNone(sleeper.poll())
                else:
                    self.assertIsNotNone(sleeper.wait(timeout=15))
                read = server.read(conversation)
                self.assertEqual((read["messages"], read["next_actor"]),
                                 ([asked(1, "say:left hold:x", "interrupted")], "agent"))
                self.assertEqual(self.ws.turn_log(conversation, 1), saved_turn("say:left hold:x", "interrupted"))
                self.assertEqual(self.ws.invocations(), [])
        self.assertEqual(server.turn(conversation, "say:on final").names()[-1], "turn_completed")


class BoundaryTests(CoreCase):
    def test_keys_are_stripped_and_the_listener_is_loopback_only(self):
        secrets = {"OPENAI_API_KEY": "synthetic-openai-7f3a91", "ANTHROPIC_API_KEY": "synthetic-anthropic-c02e55"}
        server = self.serve(env=secrets)
        for runtime in ("stub-one", "stub-two"):
            conversation = server.create(runtime)
            self.assertEqual(server.turn(conversation, "say:hi final").names()[-1], "turn_completed")
            self.assertEqual(server.turn(conversation, "say:hi stderr:boom exit:1").names()[-1], "turn_failed")
        invocations = self.ws.invocations()
        self.assertEqual(len(invocations), 4)
        for invocation in invocations:
            self.assertEqual(invocation["api_key_env"], {})
            self.assertFalse(set(secrets) & set(invocation["env_names"]))
            self.assertIn("STUB_DIR", invocation["env_names"])
            self.assertEqual(Path(invocation["cwd"]), REPO)  # runtimes work in the skill checkout

        listeners = subprocess.run(["lsof", "-nP", "-a", "-p", str(server.proc.pid), "-iTCP", "-sTCP:LISTEN"],
                                   capture_output=True, text=True).stdout.splitlines()[1:]
        addresses = [line.split()[-2] for line in listeners]  # the HTTP interface and the task-tool event sink
        self.assertTrue(len(addresses) == 2 and f"127.0.0.1:{server.port}" in addresses, addresses)
        self.assertTrue(all(address.startswith("127.0.0.1:") for address in addresses), addresses)

        foreign = server.client.get(server.url + "/v1/conversations", headers={"Host": "example.com"})
        self.assertEqual((foreign.status_code, foreign.json()["error"]["code"]), (403, "host_not_allowed"))
        form = server.client.post(server.url + "/v1/conversations", content=json.dumps(
            {"runtime": "stub-one", "model": "m", "effort": "low"}), headers={"Content-Type": "text/plain"})
        self.assertEqual((form.status_code, form.json()["error"]["code"]), (415, "content_type_invalid"))
        self.assertEqual(len(server.get("/v1/conversations").json()["conversations"]), 2)

        server.stop()
        written = [path for path in self.ws.root.rglob("*") if path.is_file()]
        self.assertIn(self.ws.log, written)
        for path in written:
            content = path.read_bytes()
            for value in secrets.values():
                self.assertNotIn(value.encode(), content, path)


if __name__ == "__main__":
    unittest.main()
