"""Shared set-up for tests that start fixture launchers: a fixture repository, no real utility.

Each test gets its own folder under the worktree's ignored ``.dev/run-cli-tests/``; ``out``
is where the fixture launchers record their starts. A stand-in ``npm`` is put first on
``PATH``, and ``self.catalog`` is the fixture catalog with the fixture repository as its root.
"""
import itertools
import json
import os
import shutil
import signal
import time
import unittest
from pathlib import Path

from packages.run_cli import catalog

EXEC_DIR = Path(__file__).resolve().parent
FIXTURE_REPO = EXEC_DIR / "repo"
SCRATCH_ROOT = EXEC_DIR.parents[4] / ".dev" / "run-cli-tests"
_counter = itertools.count()


class ExecTestCase(unittest.TestCase):
    def setUp(self):
        self.scratch = SCRATCH_ROOT / f"{os.getpid()}-{next(_counter)}"
        self.out = self.scratch / "out"
        self.out.mkdir(parents=True)
        self._environment = dict(os.environ)
        os.environ["PA_FIXTURE_OUT"] = str(self.out)
        os.environ["PATH"] = f"{EXEC_DIR / 'path'}{os.pathsep}{os.environ['PATH']}"
        self.catalog = catalog.load(EXEC_DIR / "catalog", repo_root=FIXTURE_REPO)

    def tearDown(self):
        for launch in self.launches():
            # Only this test's own slow fixture, by its exact process group, while it still leads its session.
            try:
                if launch["argv"][:1] == ["slow"] and os.getsid(launch["pid"]) == launch["sid"] == launch["pid"]:
                    os.killpg(launch["pid"], signal.SIGKILL)
            except OSError:
                pass
        os.environ.clear()
        os.environ.update(self._environment)
        shutil.rmtree(self.scratch, ignore_errors=True)

    def launches(self) -> list[dict]:
        return self._lines("launches.jsonl")

    def npm_calls(self) -> list[list[str]]:
        return self._lines("npm.jsonl")

    def _lines(self, name: str) -> list:
        try:
            text = (self.out / name).read_text(encoding="utf-8")
        except OSError:
            return []
        return [json.loads(line) for line in text.splitlines()]

    def wait_until(self, condition, seconds: float = 5.0) -> bool:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if condition():
                return True
            time.sleep(0.02)
        return bool(condition())
