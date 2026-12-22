"""An isolated todo store: ``HOME`` is a working folder under ``.dev/``, never the person's own."""
import os
from pathlib import Path
import shutil
import unittest
from unittest.mock import patch
import uuid

from packages.todo.store import Store

REPO = Path(__file__).resolve().parents[3]
WORK_ROOT = REPO / ".dev" / "todo-tests"


class StoreCase(unittest.TestCase):
    def setUp(self):
        self.home = WORK_ROOT / uuid.uuid4().hex / "home"
        self.home.mkdir(parents=True, mode=0o700)
        self.addCleanup(shutil.rmtree, self.home.parent, ignore_errors=True)
        isolated = patch.dict(os.environ, {"HOME": str(self.home), "XDG_DATA_HOME": str(self.home / ".local/share")})
        isolated.start()
        self.addCleanup(isolated.stop)
        self.store = Store(id_factory=lambda: "99999999-9999-4999-8999-999999999999")
