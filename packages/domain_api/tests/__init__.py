"""Offline tests of the ``domain_api`` package.

Every dispatched call writes private trace files, so the whole package runs against a
test home under the application folder (outside checkouts and system temporary folders),
removed at exit. Tests that need their own home still set ``PA_TRACE_HOME`` themselves.
"""
import atexit
import os
import shutil
from pathlib import Path

_TEST_HOME = (Path.home() / "Library" / "Application Support" / "Personal Assistant" / "test-homes"
              / f"domain-api-package-{os.getpid()}")
if not os.environ.get("PA_TRACE_HOME"):
    os.environ["PA_TRACE_HOME"] = str(_TEST_HOME / "traces")
    atexit.register(shutil.rmtree, _TEST_HOME, True)
