"""The awaited executor and its events, against the fixture launcher."""
import json
import os
import signal
import time

from packages.domain_api import events, execute

from .test_dispatch import FIXTURE_ROOT, DispatchCase

READY = "PA_READY sign in in the opened tab"
READINESS = [{"marker": READY, "streams": ["stdout", "stderr"], "message": "Sign in."}]
SLOW = ["npm", "run", "fixture-npm", "--", "slow", "--seconds"]


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


class ExecuteTest(DispatchCase):
    def start(self, words, payload=None, sink="record", **options):
        return execute.start(words, payload, self.seen.append if sink == "record" else sink, root=FIXTURE_ROOT, **options)

    def test_the_command_runs_once_without_a_shell_and_its_result_is_returned_unchanged(self):
        value = "a b; $(touch x) 'q' 東京"
        result = self.start(["bin/fixture-tool", "emit", "--stdout", '{"busy": true}', "--stderr", value, "--exit", "75"],
                            call_id="host-1").wait()
        self.assertEqual(result, {"status": "completed", "call_id": "host-1", "exit_code": 75,
                                  "output": {"busy": True}, "stderr": value})
        payload = {"note": value, "big": "y" * 300_000}
        self.start(["./bin/fixture-tool", "call", "tool", "--arguments-file", "-"], payload).wait()
        first, second = self.launches()
        self.assertEqual(first["argv"], ["emit", "--stdout", '{"busy": true}', "--stderr", value, "--exit", "75"])
        self.assertEqual((first["stdin"], json.loads(second["stdin"])), ("", payload))
        self.assertEqual(os.path.realpath(first["cwd"]), os.path.realpath(FIXTURE_ROOT))
        self.assertNotEqual(first["sid"], os.getsid(0))  # its own session, so the group can be stopped as one
        for words in (["sh", "-c", "touch x"], ["/bin/ls"], ["bin/../../bin/ls"], []):
            with self.assertRaises(ValueError):
                self.start(words)
        self.assertEqual(len(self.launches()), 2)

    def test_events_started_readiness_result_in_order(self):
        alive_at_readiness = []
        sink = lambda event: (self.seen.append(event), event["kind"] == "readiness"
                              and alive_at_readiness.append(alive(self.launches()[0]["pid"])))
        result = self.start([*SLOW, "0.4"], sink=sink, readiness=READINESS).wait()
        self.assertEqual(result["output"], READY + '\n{"probe":true}\n')
        kinds = [event["kind"] for event in self.seen]
        self.assertEqual((kinds[0], kinds[-1], kinds.count("readiness"), alive_at_readiness), ("progress", "result", 1, [True]))
        self.assertEqual([event["sequence"] for event in self.seen], list(range(1, len(self.seen) + 1)))
        for event in self.seen:
            self.assertNotIn("PA_READY", events.dumps(event))  # no event carries the command's text
        self.assertEqual(self.npm_calls(), [["run", "--silent", "fixture-npm", "--", "slow", "--seconds", "0.4"]])

    def test_a_missing_launcher_and_a_broken_sink(self):
        result = self.start(["bin/missing-tool", "run"]).wait()
        self.assertEqual((result["exit_code"], result["stderr"]), (127, "The command could not be started.\n"))
        broken = lambda event: (_ for _ in ()).throw(RuntimeError("display is gone"))
        self.assertEqual(self.start(["bin/fixture-tool", "emit", "--stdout", "ok"], sink=broken).wait()["output"], "ok")
        self.assertEqual(self.start(["bin/fixture-tool", "emit", "--stdout", "ok"], sink=None).wait()["output"], "ok")

    def test_cancelling_ends_the_process_group(self):
        def sink(event):
            self.seen.append(event)
            if event["kind"] == "readiness":
                stubborn.update(json.loads((self.out / "stubborn.json").read_text()), cancelled_at=time.monotonic())
                call.cancel()
            elif event["kind"] == "result":  # the result goes out at once, before the later signals
                stubborn.update(alive_at_result=alive(stubborn["pid"]), result_after=time.monotonic() - stubborn["cancelled_at"])

        stubborn = {}
        call = self.start([*SLOW, "30", "--stubborn-child"], sink=sink, readiness=READINESS, effect="write",
                          terminate_after=0.3, kill_after=0.8)
        self.addCleanup(lambda: stubborn and alive(stubborn["pid"]) and os.killpg(stubborn["pgid"], signal.SIGKILL))
        result = call.wait()
        returned_after = time.monotonic() - stubborn["cancelled_at"]
        self.assertTrue(stubborn["alive_at_result"])
        self.assertLess(stubborn["result_after"], 0.7)
        self.assertGreaterEqual(returned_after, 0.8)  # ``wait`` returns once the kill step has been sent
        self.assertEqual((result["status"], result["exit_code"], result["uncertain"]), ("cancelled", 130, True))
        self.assertTrue((self.out / "interrupted").exists())
        self.assertEqual([event.get("stage") or event.get("status") for event in self.seen][-2:], ["stopping", "cancelled"])
        self.assertFalse(alive(self.launches()[0]["pid"]))
        self.assertTrue(self.wait_until(lambda: not alive(stubborn["pid"])))  # a process it started is killed too
        call.cancel()  # after the end: nothing happens
        self.assertEqual(len(self.launches()), 1)
