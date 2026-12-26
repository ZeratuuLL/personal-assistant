"""Retention of a call's private files: the request trace and its sign-in evidence."""
import os
import time
import unittest

from packages.domain_api import request_trace


class PruneTest(unittest.TestCase):
    def test_sign_in_evidence_is_removed_with_the_trace_after_seven_days(self):
        folder = request_trace.directory()
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        now = time.time()
        for call, age_days in (("old-call", 8), ("new-call", 6)):
            for name in (f"{call}.jsonl", f"{call}.sign-in.jsonl"):
                (folder / name).write_text("{}\n")
                os.utime(folder / name, (now - age_days * 86400,) * 2)
        request_trace.prune(now)
        self.assertEqual(sorted(path.name for path in folder.glob("*-call*")), ["new-call.jsonl", "new-call.sign-in.jsonl"])


if __name__ == "__main__":
    unittest.main()
