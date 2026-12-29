"""An isolated todo store: ``HOME`` is a working folder under ``.dev/``, never the person's own."""
from contextlib import contextmanager
import errno
import os
from pathlib import Path
import shutil
import unittest
from unittest.mock import patch
import uuid

from packages.todo.store import Store

REPO = Path(__file__).resolve().parents[3]
WORK_ROOT = REPO / ".dev" / "todo-tests"


@contextmanager
def failing_check(path, call):
    """Let the ``call``-th existence check of ``path`` fail with an I/O error."""
    original, calls = os.lstat, 0

    def lstat(target, **options):
        nonlocal calls
        if target == path:
            calls += 1
            if calls == call:
                raise OSError(errno.EIO, "synthetic I/O error")
        return original(target, **options)
    with patch("os.lstat", side_effect=lstat):
        yield


class StoreCase(unittest.TestCase):
    def setUp(self):
        self.home = WORK_ROOT / uuid.uuid4().hex / "home"
        self.home.mkdir(parents=True, mode=0o700)
        self.addCleanup(shutil.rmtree, self.home.parent, ignore_errors=True)
        isolated = patch.dict(os.environ, {"HOME": str(self.home), "XDG_DATA_HOME": str(self.home / ".local/share")})
        isolated.start()
        self.addCleanup(isolated.stop)
        os.environ.pop("PA_AGENT_HOME", None)
        self.store = Store(id_factory=lambda: "99999999-9999-4999-8999-999999999999")

    def snapshots(self):
        """The saved bytes by file name, without the lock."""
        return {path.name: path.read_bytes() for path in self.store.root.glob("todos.json*")}
