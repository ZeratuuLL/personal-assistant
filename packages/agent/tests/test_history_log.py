"""A crash-tail repair preserves committed history and archives incomplete bytes."""
import base64
import json
import unittest

from kit import Workspace
from packages.agent.store import Store


class LogBoundaryTests(unittest.TestCase):
    def test_reopen_archives_only_incomplete_tail_before_next_append(self):
        ws = Workspace()
        self.addCleanup(ws.remove)
        store = Store(ws.home)
        cid = store.create("codex-local", "fixture", "high")["id"]
        user = store.append(cid, 1, "user", text="original")
        log = store.conversations / cid / "turns.jsonl"
        before = log.read_bytes()
        tail = b'{"seq":2,"turn":1,"type":"tool_call","arguments":'
        with log.open("ab") as writer:
            writer.write(tail)
        reopened = Store(ws.home)
        self.assertEqual(reopened.records(cid), [user])
        self.assertEqual(log.read_bytes(), before)
        [archive] = list((log.parent / "incomplete-records").glob("*.json"))
        evidence = json.loads(archive.read_text())
        self.assertEqual(base64.b64decode(evidence["fragment_base64"]), tail)
        self.assertEqual(evidence["offset"], len(before))
        self.assertEqual(reopened.append(cid, 1, "end", status="interrupted")["seq"], 2)
