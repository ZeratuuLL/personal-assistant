"""The awaited executor and its events, against the existing fixture launchers."""
import ast
import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

from packages.domain_api import events, execute
from packages.run_cli import store as job_store
from packages.run_cli.tests.fixtures.exec.support import EXEC_DIR, FIXTURE_REPO, ExecTestCase

REPO_ROOT = Path(__file__).resolve().parents[3]
READY_LINE = "PA_READY sign in in the opened tab"
READY_MESSAGE = "Sign in in the Chrome window that just opened."
READINESS = [{"marker": READY_LINE, "streams": ["stdout", "stderr"], "message": READY_MESSAGE}]


def slow(seconds, *flags):
    return ["npm", "run", "fixture-npm", "--", "slow", "--seconds", str(seconds), *flags]


def emit(stdout="", stderr="", code=0):
    return ["bin/fixture-tool", "emit", "--stdout", stdout, "--stderr", stderr, "--exit", str(code)]


class ExecuteCase(ExecTestCase):
    def setUp(self):
        super().setUp()
        os.environ[execute.HOME_ENV] = str(self.scratch / "domain-api")
        self.seen = []

    def tearDown(self):
        for launch in self.launches():
            # Only this test's own slow fixture, by its exact process group, while it still leads its session.
            try:
                if launch["argv"][:1] == ["slow"] and os.getsid(launch["pid"]) == launch["sid"] == launch["pid"]:
                    os.killpg(launch["pid"], signal.SIGKILL)
            except OSError:
                pass
        super().tearDown()

    def start(self, words, payload=None, sink="record", **options):
        return execute.start(words, payload, self.seen.append if sink == "record" else sink,
                             catalog=self.catalog, **options)

    def run_call(self, words, payload=None, **options):
        return self.start(words, payload, **options).wait()

    def kinds(self):
        return [(event["kind"], event.get("stage") or event.get("status") or event.get("message"))
                for event in self.seen]

    @staticmethod
    def alive(pid: int) -> bool:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        return True


class AwaitedCallTest(ExecuteCase):
    def test_readiness_reaches_the_sink_before_the_result(self):
        alive_at_readiness = []

        def sink(event):
            self.seen.append(event)
            if event["kind"] == "readiness":
                alive_at_readiness.append(self.alive(self.launches()[0]["pid"]))

        result = self.run_call(slow(0.5), sink=sink, readiness=READINESS, call_id="host-call-1")
        self.assertEqual(result, {"status": "completed", "call_id": "host-call-1", "exit_code": 0,
                                  "output": READY_LINE + '\n{"probe":true}\n'})
        kinds = self.kinds()
        self.assertEqual(kinds[0], ("progress", "started"))
        self.assertEqual(kinds[-1], ("result", "completed"))
        self.assertEqual(kinds.count(("readiness", READY_MESSAGE)), 1)
        self.assertLess(kinds.index(("readiness", READY_MESSAGE)), len(kinds) - 1)
        self.assertEqual(alive_at_readiness, [True])
        self.assertEqual([event["sequence"] for event in self.seen], list(range(1, len(self.seen) + 1)))
        self.assertEqual({event["call_id"] for event in self.seen}, {"host-call-1"})
        self.assertEqual({event["version"] for event in self.seen}, {1})
        self.assertEqual(self.seen[-1]["exit_code"], 0)
        for event in self.seen:
            self.assertEqual(events.loads(events.dumps(event)), event)
            self.assertNotIn("PA_READY", events.dumps(event))  # no event carries the command's text
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(self.npm_calls(), [["run", "--silent", "fixture-npm", "--", "slow", "--seconds", "0.5"]])

    def test_marker_on_an_undeclared_stream_or_undeclared_text_is_not_readiness(self):
        self.run_call(emit(stdout="Diagnostic: x\n" + READY_LINE),
                      readiness=[{"marker": READY_LINE, "streams": ["stderr"], "message": READY_MESSAGE}])
        self.assertNotIn("readiness", [event["kind"] for event in self.seen])
        self.seen.clear()
        self.run_call(emit(stderr="note\nplease " + READY_LINE + " now"), readiness=READINESS)  # no final line break
        self.assertEqual([event["message"] for event in self.seen if event["kind"] == "readiness"], [READY_MESSAGE])

    def test_one_launch_per_call_and_the_result_is_returned_unchanged(self):
        result = self.run_call(emit('{"status":"busy","code":"PROFILE_BUSY"}', "PROFILE_BUSY: try later\n", 75))
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["exit_code"], 75)  # a busy answer comes straight back; nothing waits or retries
        self.assertEqual(result["output"], {"status": "busy", "code": "PROFILE_BUSY"})
        self.assertEqual(result["stderr"], "PROFILE_BUSY: try later\n")
        self.assertRegex(result["call_id"], r"^c-[0-9a-f]{32}$")
        self.assertNotIn("uncertain", result)
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(self.kinds()[-1], ("result", "completed"))
        self.assertEqual(self.seen[-1]["exit_code"], 75)

    def test_words_and_payload_are_delivered_as_given(self):
        words = ["bin/fixture-tool", "record", "a b; $(touch x) 'q' 東京", "--name", "x=y", "--flag"]
        self.assertEqual(self.run_call(words)["output"], {"probe": True})
        payload = {"id": "x", "note": "a b; $(touch x) 'q' \"d\" 東京", "big": "y" * 300_000}
        self.run_call(["./bin/fixture-tool", "call", "tool", "--arguments-file", "-"], payload)
        first, second = self.launches()
        self.assertEqual(first["argv"], words[1:])
        self.assertEqual(first["stdin"], "")
        self.assertEqual(os.path.realpath(first["cwd"]), os.path.realpath(FIXTURE_REPO))
        self.assertEqual(json.loads(second["stdin"]), payload)
        self.assertEqual(second["argv"], ["call", "tool", "--arguments-file", "-"])

    def test_standard_input_ends_so_a_command_that_reads_it_all_can_proceed(self):
        # The fixture reads standard input to its end before it answers. With a payload the
        # pipe is closed after the document; without one the input is empty from the start.
        started = time.monotonic()
        with_payload = self.run_call(["bin/fixture-tool", "call", "tool", "--arguments-file", "-"], {"id": "x"})
        without = self.run_call(["bin/fixture-tool", "record", "v"])
        ignored = self.run_call(["bin/fixture-tool", "record", "v"], {"not": "wanted"})  # no payload option
        self.assertLess(time.monotonic() - started, 20)
        self.assertEqual([result["output"] for result in (with_payload, without, ignored)], [{"probe": True}] * 3)
        self.assertEqual([launch["stdin"] for launch in self.launches()], ['{"id": "x"}', "", ""])

    def test_large_output_and_text_output(self):
        text = "line é\n" * 60_000
        result = self.run_call(emit(text, "warn\n"))
        self.assertEqual(result["output"], text)
        self.assertEqual(result["stderr"], "warn\n")

    def test_refused_words_start_nothing(self):
        for words in (["bin/fixture-tool", "nope"], ["sh", "-c", "touch x"], ["bin/fixture-tool", "record", "--bogus"],
                      ["npm", "run", "fixture-npm", "record"], [], ["bin/unknown"]):
            with self.subTest(words=words):
                with self.assertRaises(execute.CommandRefused):
                    self.start(words)
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.seen, [])

    def test_command_that_cannot_be_started(self):
        result = self.run_call(["bin/missing-tool", "run"])
        self.assertEqual((result["status"], result["exit_code"], result["output"]), ("completed", 127, ""))
        self.assertEqual(result["stderr"], "The command could not be started.\n")
        self.assertEqual(self.kinds(), [("result", "completed")])

    def test_a_missing_or_broken_sink_changes_nothing(self):
        def broken(event):
            raise RuntimeError("display is gone")

        self.assertEqual(self.run_call(emit("ok"), sink=None)["output"], "ok")
        self.assertEqual(self.run_call(emit("ok"), sink=broken)["output"], "ok")
        self.assertEqual(len(self.launches()), 2)

    def test_the_wait_uses_no_job_record(self):
        self.run_call(slow(0.2), readiness=READINESS)
        self.assertEqual(job_store.list_jobs(), [])
        self.assertFalse(job_store.home().exists())
        self.assertFalse(execute.home().exists())  # a call that was not stopped leaves nothing behind
        tree = ast.parse((Path(execute.__file__)).read_text(encoding="utf-8"))
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom):
                imported.update(f"{node.module}.{alias.name}" for alias in node.names)
            elif isinstance(node, ast.Import):
                imported.update(alias.name for alias in node.names)
        for name in imported:
            for timed in ("jobs", "store", "supervisor", "backend"):
                self.assertNotIn(f"run_cli.{timed}", name)
                self.assertFalse(name.endswith(f"run_cli.{timed}"))


class StopAndSettleTest(ExecuteCase):
    def cancel_at_readiness(self, words, **options):
        """Start a call, cancel it when its readiness line arrives, and return (call, result)."""
        def sink(event):
            self.seen.append(event)
            if event["kind"] == "readiness":
                call.cancel()

        call = self.start(words, sink=sink, readiness=READINESS, **options)
        return call, call.wait()

    def test_cancel_interrupts_the_command_and_leaves_no_child(self):
        started = time.monotonic()
        call, result = self.cancel_at_readiness(slow(30))
        self.assertLess(time.monotonic() - started, 10)
        self.assertEqual(result, {"status": "cancelled", "call_id": call.call_id, "exit_code": 130,
                                  "output": READY_LINE + "\n", "uncertain": False})
        self.assertTrue((self.out / "interrupted").exists())
        (launch,) = self.launches()
        self.assertFalse(self.alive(launch["pid"]))
        kinds = self.kinds()
        self.assertEqual(kinds[-2:], [("progress", "stopping"), ("result", "cancelled")])
        self.assertEqual(self.seen[-2]["reason"], "cancelled")
        self.assertTrue(self.wait_until(lambda: execute.stopped_call(call.call_id) is not None))
        record = execute.stopped_call(call.call_id)
        self.assertEqual((record["reason"], record["effect"], record["uncertain"], record["exit_code"], record["signals"]),
                         ("cancelled", "read", False, 130, ["SIGINT"]))
        self.assertEqual(set(record), {"call_id", "effect", "reason", "uncertain", "exit_code", "signals",
                                       "started_at", "stop_requested_at", "ended_at"})
        call.cancel()  # after the end: nothing happens
        self.assertEqual(len(self.launches()), 1)

    def test_a_stopped_write_is_uncertain_and_recorded(self):
        call, result = self.cancel_at_readiness(slow(30), effect="write", call_id="host/call id 7")
        self.assertEqual((result["status"], result["uncertain"]), ("cancelled", True))
        self.assertTrue(self.wait_until(lambda: execute.stopped_call("host/call id 7") is not None))
        record = execute.stopped_call("host/call id 7")
        self.assertEqual((record["call_id"], record["effect"], record["uncertain"]), ("host/call id 7", "write", True))
        folder = execute.home() / "stopped-calls"
        self.assertEqual(os.stat(folder).st_mode & 0o777, 0o700)
        (path,) = folder.glob("*.json")
        self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
        self.assertNotIn("slow", path.read_text())  # no arguments and no output are kept
        self.assertNotIn("PA_READY", path.read_text())

    def test_cancel_from_another_thread(self):
        call = self.start(slow(30), readiness=READINESS)
        threading.Timer(0.4, call.cancel).start()
        result = call.wait()
        self.assertEqual((result["status"], result["exit_code"]), ("cancelled", 130))
        self.assertFalse(self.alive(self.launches()[0]["pid"]))

    def test_a_command_that_ignores_the_interrupt_is_terminated(self):
        call, result = self.cancel_at_readiness(slow(30, "--ignore-interrupt"), terminate_after=0.4, kill_after=20)
        self.assertEqual((result["status"], result["exit_code"]), ("cancelled", 128 + 15))
        self.assertFalse(self.alive(self.launches()[0]["pid"]))
        self.assertTrue(self.wait_until(lambda: execute.stopped_call(call.call_id) is not None))
        self.assertEqual(execute.stopped_call(call.call_id)["signals"], ["SIGINT", "SIGTERM"])

    def test_processes_the_command_started_do_not_outlive_the_stop(self):
        def sink(event):
            self.seen.append(event)
            if event["kind"] == "readiness":
                stubborn.update(json.loads((self.out / "stubborn.json").read_text()))
                call.cancel()

        stubborn = {}
        call = self.start(slow(30, "--stubborn-child"), sink=sink, readiness=READINESS,
                          terminate_after=0.3, kill_after=0.9)
        self.addCleanup(self.kill_group_of, stubborn)
        result = call.wait()
        self.assertEqual((result["status"], result["exit_code"]), ("cancelled", 130))  # the command itself settled
        self.assertEqual(stubborn["pgid"], self.launches()[0]["pid"])
        self.assertTrue(self.wait_until(lambda: not self.alive(stubborn["pid"])))
        self.assertTrue(self.wait_until(
            lambda: (execute.stopped_call(call.call_id) or {}).get("signals") == ["SIGINT", "SIGTERM", "SIGKILL"]))

    @staticmethod
    def kill_group_of(stubborn: dict) -> None:
        # Only this test's own group, and only while the recorded process is still in it.
        try:
            if stubborn and os.getpgid(stubborn["pid"]) == stubborn["pgid"]:
                os.killpg(stubborn["pgid"], signal.SIGKILL)
        except OSError:
            pass

    def test_when_the_caller_goes_away_the_command_is_stopped_and_recorded(self):
        script = (
            "import os, sys\n"
            "from packages.domain_api import execute\n"
            "from packages.run_cli import catalog\n"
            "def sink(event):\n"
            "    if event['kind'] == 'readiness':\n"
            "        os._exit(0)\n"  # the caller dies with the call still running
            "execute.run(['npm', 'run', 'fixture-npm', '--', 'slow', '--seconds', '30'], None, sink,\n"
            "            call_id='lost-call', effect='write', catalog=catalog.load(sys.argv[1], repo_root=sys.argv[2]),\n"
            "            readiness=[{'marker': 'PA_READY', 'streams': ['stdout'], 'message': 'Sign in.'}])\n")
        done = subprocess.run([sys.executable, "-c", script, str(EXEC_DIR / "catalog"), str(FIXTURE_REPO)],
                              cwd=REPO_ROOT, capture_output=True, text=True, timeout=30)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(self.wait_until(lambda: execute.stopped_call("lost-call") is not None))
        record = execute.stopped_call("lost-call")
        self.assertEqual((record["reason"], record["effect"], record["uncertain"], record["exit_code"], record["signals"]),
                         ("caller_lost", "write", True, 130, ["SIGINT"]))
        self.assertTrue((self.out / "interrupted").exists())
        (launch,) = self.launches()
        self.assertFalse(self.alive(launch["pid"]))


class EventFormatTest(ExecuteCase):
    def test_emitter_and_round_trip(self):
        emitter = events.Emitter("call-1", self.seen.append)
        emitter.progress("started")
        emitter.progress("output", stream="stderr")
        emitter.readiness("Sign in.")
        emitter.progress("stopping", reason="cancelled")
        emitter.result("cancelled", 130)
        self.assertEqual([event["sequence"] for event in self.seen], [1, 2, 3, 4, 5])
        first = self.seen[0]
        self.assertEqual(set(first), {"version", "call_id", "sequence", "time", "kind", "stage"})
        self.assertRegex(first["time"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+00:00$")
        self.assertEqual(self.seen[2], {**self.seen[2], "kind": "readiness", "message": "Sign in."})
        self.assertEqual(self.seen[4], {**self.seen[4], "kind": "result", "status": "cancelled", "exit_code": 130})
        line = events.dumps(self.seen[2])
        self.assertNotIn("\n", line)
        self.assertEqual(events.loads(line), self.seen[2])
        self.assertEqual(events.loads(events.dumps({**first, "extra": 1}))["extra"], 1)  # unknown fields pass

    def test_malformed_events_are_refused(self):
        good = events.Emitter("call-1").result("lost", None)
        bad = [None, {}, {**good, "version": 2}, {**good, "call_id": ""}, {**good, "call_id": "x" * 201},
               {**good, "sequence": 0}, {**good, "sequence": True}, {**good, "time": 5}, {**good, "kind": "log"},
               {**good, "status": "running"}, {**good, "exit_code": "0"},
               {**good, "kind": "progress", "stage": "output"}, {**good, "kind": "progress", "stage": "stopping"},
               {**good, "kind": "readiness", "message": ""}]
        for event in bad:
            with self.subTest(event=event):
                with self.assertRaises(ValueError):
                    events.check(event)
        with self.assertRaises(ValueError):
            events.loads("not json")
        with self.assertRaises(ValueError):
            events.Emitter("")
        self.assertRegex(events.new_call_id(), r"^c-[0-9a-f]{32}$")
