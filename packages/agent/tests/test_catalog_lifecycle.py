"""Catalog probe lifecycle: one deadline for reads and writes, and no process left behind.

The real driver (``model_catalog.Catalogs``) runs in this process against a
stand-in executable written into the test's workspace. Each stand-in records its
process ids, so a test can tell whether the driver ended the whole process group,
and every recorded process is killed when the test ends, whatever happened. Run
from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -p test_catalog_lifecycle.py -f -v
"""
import os
import signal
import sys
import threading
import time
import unittest

from kit import Workspace, pid_alive, wait_until

from packages.agent import model_catalog, procs
from packages.agent.runtimes.codex_local import CodexCatalog

# The stand-in runtime: ``fake MODE RECORD_DIR`` after any arguments the probe gives.
FAKE = r'''
import json, os, signal, subprocess, sys, time
mode, out = sys.argv[-2], sys.argv[-1]

def note(name, value):
    with open(os.path.join(out, name + ".tmp"), "w") as handle:
        handle.write(str(value))
    os.replace(os.path.join(out, name + ".tmp"), os.path.join(out, name))

note("leader.pid", os.getpid())
if mode.startswith("stubborn_child"):
    # A child in the leader's own process group that ignores SIGTERM and holds none of its pipes.
    child = ("import os, signal, sys, time\n"
             "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
             "open(sys.argv[1] + '.tmp', 'w').write(str(os.getpid()))\n"
             "os.replace(sys.argv[1] + '.tmp', sys.argv[1])\n"
             "time.sleep(300)\n")
    subprocess.Popen([sys.executable, "-c", child, os.path.join(out, "child.pid")], stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    while not os.path.exists(os.path.join(out, "child.pid")):
        time.sleep(0.01)
    if mode == "stubborn_child_leader_exits":
        sys.exit(3)
    time.sleep(300)  # stubborn_child_leader_hangs: answers nothing, ends only when signalled

MODEL = {"model": "syn-model", "displayName": "Syn", "supportedReasoningEfforts": [{"reasoningEffort": "low"}]}
for raw in sys.stdin:
    message = json.loads(raw)
    if message.get("method") == "initialize":
        print(json.dumps({"id": message["id"], "result": {}}), flush=True)
    elif message.get("method") == "model/list":
        if mode == "huge_cursor_then_deaf":
            # A valid page whose cursor is far larger than a pipe holds; the follow-up request is never read.
            print(json.dumps({"id": message["id"], "result": {"data": [MODEL], "nextCursor": "c" * (1 << 20)}}), flush=True)
            note("deaf", "")
            time.sleep(300)
        print(json.dumps({"id": message["id"], "result": {"data": [MODEL], "nextCursor": None}}), flush=True)
'''


class SilentProbe:
    """A probe that asks once and never gets a result; it records how the driver said the output ended."""

    def __init__(self, arguments: list[str], seen: dict):
        self.arguments, self.seen = arguments, seen

    def argv(self):
        return self.arguments

    def open(self):
        return ["list"]

    def read(self, line):
        return []

    def result(self):
        return None

    def failure(self, exit_code, stderr):
        self.seen["failure"] = exit_code
        return "catalog_failed"


class CodexProbe(CodexCatalog):
    """The real Codex probe, started with the stand-in's extra arguments."""

    def __init__(self, arguments: list[str]):
        super().__init__()
        self.arguments = arguments

    def argv(self):
        return [*super().argv(), *self.arguments]


class LifecycleCase(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.addCleanup(self.kill_recorded)
        self.records = self.ws.root / "records"
        self.records.mkdir()
        script = self.ws.root / "fake_runtime.py"
        script.write_text(FAKE)
        self.fake = self.ws.bin / "fake-runtime"
        self.fake.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}" "$@"\n')
        self.fake.chmod(0o755)
        self.seen: dict = {}

    def kill_recorded(self):
        for record in self.records.glob("*.pid"):
            try:
                os.kill(int(record.read_text()), signal.SIGKILL)
            except (ProcessLookupError, ValueError):
                pass

    def pid(self, name: str) -> int:
        return int((self.records / f"{name}.pid").read_text())

    def ask(self, mode: str, deadline: float, codex: bool = False, patience: float = 12.0):
        """One catalog read in a thread; returns the answer and how long it took, or fails if it is still blocked."""
        arguments = [mode, str(self.records)]
        test = self

        class Description:
            name, executable, efforts = "fake", str(self.fake), ("low",)

            def catalog_probe(self):
                return CodexProbe(arguments) if codex else SilentProbe(arguments, test.seen)

        catalogs = model_catalog.Catalogs({"fake": Description()}.get, str(self.ws.root), deadline=deadline)
        self.addCleanup(catalogs.shutdown)
        answers = []
        started = time.monotonic()
        asking = threading.Thread(target=lambda: answers.append(catalogs.get("fake")), daemon=True)
        asking.start()
        asking.join(patience)
        took = time.monotonic() - started
        self.assertFalse(asking.is_alive(), f"the catalog read was still blocked {took:.1f}s after a {deadline}s deadline")
        return answers[0], took

    def assert_gone(self, name: str):
        # The driver has already ended the group; this only allows for the kernel clearing the entry away.
        pid = self.pid(name)
        wait_until(lambda: not pid_alive(pid), f"the stand-in's {name} process to be gone", timeout=1.0)


class WriteDeadlineTests(LifecycleCase):
    def test_a_request_the_runtime_never_reads_ends_at_the_deadline(self):
        answer, took = self.ask("huge_cursor_then_deaf", deadline=1.0, codex=True, patience=4.0)
        self.assertTrue((self.records / "deaf").exists())  # the page was read and the oversized follow-up attempted
        self.assertEqual(answer, {"runtime": "fake", "status": "unavailable", "reason": "catalog_timeout", "models": []})
        self.assertGreaterEqual(took, 0.9)
        self.assertLess(took, 2.5)
        self.assert_gone("leader")

    def test_the_same_exchange_completes_when_the_runtime_reads(self):
        answer, took = self.ask("answers", deadline=5.0, codex=True)
        self.assertEqual((answer["status"], [model["id"] for model in answer["models"]]), ("ok", ["syn-model"]))
        self.assertLess(took, 3.0)
        self.assert_gone("leader")


class GroupCleanupTests(LifecycleCase):
    def test_a_child_ignoring_sigterm_is_gone_after_a_timeout_whose_leader_exits_on_it(self):
        answer, took = self.ask("stubborn_child_leader_hangs", deadline=0.5)
        self.assertEqual((answer["status"], answer["reason"]), ("unavailable", "catalog_timeout"))
        # The leader ends at SIGTERM; the child outlasts it and is killed once the term wait is over.
        self.assertGreaterEqual(took, 0.5 + procs.TERM_WAIT_SECONDS - 0.2)
        self.assertLess(took, 0.5 + procs.TERM_WAIT_SECONDS + 3.0)
        self.assert_gone("leader")
        self.assert_gone("child")

    def test_a_child_ignoring_sigterm_is_gone_when_its_leader_exited_first(self):
        answer, took = self.ask("stubborn_child_leader_exits", deadline=8.0)
        self.assertEqual((answer["status"], answer["reason"]), ("unavailable", "catalog_failed"))
        self.assertEqual(self.seen, {"failure": 3})  # the leader's own exit code reaches the probe
        self.assertLess(took, procs.TERM_WAIT_SECONDS + 3.0)  # the output ended at once; no wait for the deadline
        self.assert_gone("leader")
        self.assert_gone("child")


if __name__ == "__main__":
    unittest.main()
