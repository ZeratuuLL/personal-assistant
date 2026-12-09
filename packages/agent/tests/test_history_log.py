"""Committed JSONL boundaries under short writes, process loss and repair."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import sys
import threading
import unittest
import uuid
from unittest.mock import patch

from packages.agent.context import public_history
from packages.agent.runner import recover
from packages.agent.store import Store

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "history-log-tests"


class LogBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.root = ROOT / uuid.uuid4().hex
        self.store = Store(self.root)
        self.addCleanup(shutil.rmtree, self.root)
        self.cid = self.store.create("native", "model", "high")["id"]
        self.folder = self.root / "conversations" / self.cid
        self.path = self.folder / "turns.jsonl"

    def append(self, kind, **fields):
        return self.store.append(self.cid, 1, kind, **fields)

    def test_concurrent_reader_never_parses_a_paused_large_record(self):
        self.append("user", text="question", next_actor="agent")
        reader = Store(self.root)  # also exercises independent Store instances
        paused, release, reader_at_lock = threading.Event(), threading.Event(), threading.Event()
        real_write = os.write
        from packages.agent import store as store_module
        real_lock = store_module.fcntl.flock
        first = True

        def short_write(fd, data):
            nonlocal first
            if first:
                first = False
                written = real_write(fd, data[:24])
                paused.set()
                if not release.wait(10):
                    raise AssertionError("writer was not released")
                return written
            return real_write(fd, data)

        def observed_lock(fd, operation):
            if threading.current_thread().name.startswith("reader") and operation == store_module.fcntl.LOCK_EX:
                reader_at_lock.set()
            return real_lock(fd, operation)

        with patch("packages.agent.store.os.write", side_effect=short_write), patch(
                "packages.agent.store.fcntl.flock", side_effect=observed_lock):
            with ThreadPoolExecutor(max_workers=1, thread_name_prefix="writer") as writers, ThreadPoolExecutor(
                    max_workers=1, thread_name_prefix="reader") as readers:
                writing = writers.submit(self.append, "tool_result", call_id="large",
                                         result="x" * 600_000, outcome="completed")
                try:
                    self.assertTrue(paused.wait(5))
                    reading = readers.submit(reader.records, self.cid)
                    self.assertTrue(reader_at_lock.wait(5))
                    self.assertFalse(reading.done())
                finally:
                    release.set()
                appended = writing.result(timeout=5)
                read = reading.result(timeout=5)
        self.assertEqual(read[-1], appended)
        self.assertEqual(read[-1]["result"], "x" * 600_000)
        self.assertFalse((self.folder / "incomplete-records").exists())

    def test_killed_writer_tail_is_archived_before_recovery_and_next_append(self):
        self.append("user", text="perform requested work", next_actor="agent")
        self.append("launch", runtime="native", model="model", effort="high")
        self.append("tool_call", call_id="finished", name="read", arguments={})
        self.append("tool_result", call_id="finished", result={"full": "y" * 120_000}, outcome="completed")
        self.append("tool_call", call_id="uncertain-write", name="calendar_create", arguments={"summary": "once"})
        committed = self.store.records(self.cid)
        prefix = self.path.read_bytes()
        script = """
import os
from pathlib import Path
import signal
import sys
from unittest.mock import patch
from packages.agent.store import Store

store = Store(Path(sys.argv[1]))
real_write = os.write
def partial_then_wait(fd, data):
    written = real_write(fd, data[:24])
    os.fsync(fd)
    print("partial-record-written", flush=True)
    signal.pause()
    return written
with patch("packages.agent.store.os.write", side_effect=partial_then_wait):
    store.append(sys.argv[2], 1, "tool_result", call_id="uncertain-write",
                 result={"id": "remote-event", "full": "z" * 600000}, outcome="completed")
"""
        writer = subprocess.Popen([sys.executable, "-c", script, str(self.root), self.cid],
                                  cwd=Path(__file__).resolve().parents[3],
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            self.assertTrue(select.select([writer.stdout], [], [], 10)[0], "child did not reach short write")
            self.assertEqual(writer.stdout.readline().strip(), "partial-record-written")
            damaged = self.path.read_bytes()
            self.assertEqual(damaged[:len(prefix)], prefix)
            self.assertEqual(len(damaged) - len(prefix), 24)
            writer.kill()
            writer.wait(timeout=5)
        finally:
            if writer.poll() is None:
                writer.kill()
                writer.wait(timeout=5)
            writer.stdout.close()
            writer.stderr.close()

        reopened = Store(self.root)
        with patch("packages.agent.runner.procs.spawn", side_effect=AssertionError("must not replay")):
            recover(reopened)
        repaired = reopened.records(self.cid)
        self.assertEqual(repaired[:len(committed)], committed)
        self.assertEqual(repaired[-2]["call_id"], "uncertain-write")
        self.assertEqual(repaired[-2]["outcome"], "uncertain")
        self.assertEqual(repaired[-1]["status"], "interrupted")
        self.assertEqual(len([r for r in repaired if r["type"] == "launch"]), 1)
        self.assertEqual(len([r for r in repaired if r["type"] == "tool_call"]), 2)
        self.assertEqual(next(r for r in public_history(repaired)
                              if r["type"] == "tool_result" and r["call_id"] == "finished")["result"],
                         {"full": "y" * 120_000})
        archives = list((self.folder / "incomplete-records").glob("*.json"))
        self.assertEqual(len(archives), 1)
        evidence = json.loads(archives[0].read_text())
        self.assertEqual(evidence["source"], "turns.jsonl")
        self.assertEqual(evidence["offset"], len(prefix))
        self.assertEqual(evidence["source_size"], len(damaged))
        self.assertEqual(evidence["prefix_sha256"], hashlib.sha256(prefix).hexdigest())
        tail = damaged[len(prefix):]
        self.assertEqual(base64.b64decode(evidence["fragment_base64"]), tail)
        self.assertEqual(evidence["fragment_sha256"], hashlib.sha256(tail).hexdigest())
        self.assertEqual(archives[0].stat().st_mode & 0o777, 0o600)
        self.assertEqual(archives[0].parent.stat().st_mode & 0o777, 0o700)
        # The earlier Store must not reuse a cached sequence after another Store repaired/appended.
        next_record = self.store.append(self.cid, 2, "user", text="new request", next_actor="agent")
        self.assertEqual(next_record["seq"], repaired[-1]["seq"] + 1)
        self.assertEqual(Store(self.root).records(self.cid), [*repaired, next_record])
        self.assertEqual(len(list((self.folder / "incomplete-records").glob("*.json"))), 1)

    def test_failed_append_is_repaired_before_a_later_append_in_the_same_store(self):
        self.append("user", text="original", next_actor="agent")
        prefix = self.path.read_bytes()
        real_write = os.write
        writes = 0

        def fail_mid_write(fd, data):
            nonlocal writes
            writes += 1
            if writes == 1:
                return real_write(fd, data[:24])
            raise OSError("synthetic disk write failure")

        with patch("packages.agent.store.os.write", side_effect=fail_mid_write):
            with self.assertRaises(OSError):
                self.append("tool_result", call_id="uncertain", result="z" * 600_000, outcome="completed")
        next_record = self.append("end", status="interrupted", next_actor="agent")
        self.assertEqual(next_record["seq"], 2)
        self.assertTrue(self.path.read_bytes().startswith(prefix))
        self.assertEqual(len(Store(self.root).records(self.cid)), 2)
        self.assertEqual(len(list((self.folder / "incomplete-records").glob("*.json"))), 1)

    def test_archive_failure_cannot_discard_fragment_or_append_over_it(self):
        self.append("user", text="keep", next_actor="agent")
        with self.path.open("ab") as handle:
            handle.write(b'{"seq":2,"turn":1,"type":"tool_result","result":"partial')
        damaged = self.path.read_bytes()
        with patch("packages.agent.store._write_private", side_effect=OSError("archive unavailable")):
            with self.assertRaises(OSError):
                self.append("end", status="interrupted", next_actor="agent")
        self.assertEqual(self.path.read_bytes(), damaged)

    def test_complete_legacy_final_record_without_newline_is_preserved(self):
        record = self.append("user", text="complete Unicode 雪", next_actor="agent")
        self.path.write_bytes(self.path.read_bytes().removesuffix(b"\n"))
        self.assertEqual(Store(self.root).records(self.cid), [record])
        self.assertTrue(self.path.read_bytes().endswith(b"\n"))
        self.assertFalse((self.folder / "incomplete-records").exists())
        self.append("end", status="interrupted", next_actor="agent")
        self.assertEqual(len(self.store.records(self.cid)), 2)

    def test_newline_terminated_corruption_is_not_silently_repaired(self):
        self.append("user", text="keep", next_actor="agent")
        with self.path.open("ab") as handle:
            handle.write(b'{"broken":\n')
        damaged = self.path.read_bytes()
        with self.assertRaises(json.JSONDecodeError):
            self.store.records(self.cid)
        self.assertEqual(self.path.read_bytes(), damaged)
        self.assertFalse((self.folder / "incomplete-records").exists())


if __name__ == "__main__":
    unittest.main()
