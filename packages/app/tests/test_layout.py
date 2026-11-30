"""Layout checks: the browser app's files live in ``packages/app`` and are found there.

``packages/app`` owns the page, its style sheet, its script and the Markdown parser
(``web/``) and says where they are (``WEB_DIR``); it imports nothing of the agent
package. The agent server serves those files from that folder. This repository is
used as a checkout, not as an installed package, so "moved" is checked the way it
is used: a plain copy of the two package folders, placed outside this checkout, is
started as its own server and must serve its own files, never this checkout's.

    uv run --frozen python -m unittest discover -s packages/app/tests -v

Nothing here starts a turn, reaches a runtime or a provider, or touches the default
storage folder: the copied server gets an empty storage folder of its own.
"""
import ast
import hashlib
import http.client
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
APP = REPO / "packages" / "app"
AGENT = REPO / "packages" / "agent"
# The five files as they were in packages/agent/web/ at commit 92d3cdc, by git blob ID
# (``git ls-tree 92d3cdc packages/agent/web/``). A file that is changed on purpose gets its new ID here.
MOVED = {
    "app.css": "c555043307a35de1cef473f3397ec446babd9b53",
    "app.js": "1cb71443dbdf378b2f5246ace5b52b844ab4b381",
    "commonmark.LICENSE": "e946ca8f4fa45df243e6ad569d896f59934d418f",
    "commonmark.min.js": "42bff6b3818516fd8cc2512343f34e418cad60f3",
    "index.html": "fd79b1caf10da8e2dc84362cb41c6faca1277499",
}
# What the page asks for, and the content type each must come with (the server sends ``nosniff``).
REFERENCED = {"ui/app.css": "text/css", "ui/commonmark.min.js": "javascript", "ui/app.js": "javascript"}
WAIT_SECONDS = 20.0

# Run in a fresh interpreter: import the app package alone, note what it pulled in, then the server.
PROBE = """
import json, sys
sys.path.insert(0, {root!r})
import packages.app as app
pulled_in = sorted(name for name in sys.modules if name.startswith("packages.agent"))
import packages.agent.server as server
print(json.dumps({{
    "app": app.__file__, "web": str(app.WEB_DIR), "agent_modules_after_app_alone": pulled_in,
    "server": server.__file__, "server_web": str(getattr(server, "WEB_DIR", app.WEB_DIR)),
    "server_checkout": str(getattr(server, "SKILL_CHECKOUT", "")),
}}))
"""


def blob_id(data: bytes) -> str:
    """The git blob ID of ``data``: the same bytes always give the same ID."""
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def clean_env(**extra: str) -> dict:
    env = {key: value for key, value in os.environ.items() if key != "PYTHONPATH"}
    return {**env, "PYTHONDONTWRITEBYTECODE": "1", **extra}


def probe(root: Path, cwd: Path) -> dict:
    """Where a fresh interpreter, given only ``root`` to import from, finds the app and the server."""
    done = subprocess.run([sys.executable, "-c", PROBE.format(root=str(root))], cwd=cwd, env=clean_env(),
                          capture_output=True, text=True, timeout=60)
    if done.returncode != 0:
        raise AssertionError(f"importing from {root} failed:\n{done.stderr}")
    return json.loads(done.stdout)


def get(port: int, target: str) -> tuple[int, str, bytes]:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=WAIT_SECONDS)
    try:
        connection.request("GET", target)
        response = connection.getresponse()
        return response.status, response.getheader("Content-Type") or "", response.read()
    finally:
        connection.close()


class AppPackageTests(unittest.TestCase):
    def test_the_app_package_finds_its_files_beside_itself_and_needs_nothing_of_the_agent(self):
        with tempfile.TemporaryDirectory(prefix="pa-app-elsewhere-") as elsewhere:
            facts = probe(REPO, Path(elsewhere))  # started in another folder: nothing may depend on the current one
        self.assertEqual(Path(facts["app"]).resolve(), (APP / "__init__.py").resolve())
        self.assertEqual(Path(facts["web"]).resolve(), (APP / "web").resolve())  # beside the module that names it
        self.assertEqual(facts["agent_modules_after_app_alone"], [], "importing packages.app imported the agent")
        self.assertEqual(Path(facts["server_web"]).resolve(), (APP / "web").resolve())  # the server uses the app's folder
        # And in the source itself: the app package has no import that names the agent, absolute or relative.
        named = []
        for node in ast.walk(ast.parse((APP / "__init__.py").read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                named += [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                named += [f"{'.' * node.level}{node.module or ''}", *(alias.name for alias in node.names)]
        self.assertEqual([name for name in named if "agent" in name], [])

    def test_the_five_files_were_moved_whole_and_left_no_copy_behind(self):
        web = APP / "web"
        self.assertEqual(sorted(path.name for path in web.iterdir()), sorted(MOVED))
        for name, expected in MOVED.items():
            with self.subTest(name):
                self.assertEqual(blob_id((web / name).read_bytes()), expected, f"{name} is not byte for byte the file at 92d3cdc")
        self.assertFalse((AGENT / "web").exists(), "packages/agent/web still exists: there must be one copy of the page")


class CopiedLayoutTests(unittest.TestCase):
    """The two package folders copied outside this checkout, started as their own server."""

    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix="pa-app-layout-")
        self.addCleanup(holder.cleanup)
        self.root = Path(holder.name).resolve() / "copy"
        self.home = Path(holder.name).resolve() / "home"   # its own empty storage, never the default one
        self.log = Path(holder.name).resolve() / "server.log"
        skip = shutil.ignore_patterns("tests", "__pycache__")
        shutil.copytree(AGENT, self.root / "packages" / "agent", ignore=skip)
        shutil.copytree(APP, self.root / "packages" / "app", ignore=skip)
        self.web = self.root / "packages" / "app" / "web"
        self.proc = None
        self.addCleanup(self.stop)

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=WAIT_SECONDS)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()

    def serve(self) -> int:
        with socket.socket() as free:
            free.bind(("127.0.0.1", 0))
            port = free.getsockname()[1]
        with open(self.log, "ab") as log:
            self.proc = subprocess.Popen([sys.executable, "-m", "packages.agent.cli", "serve", "--port", str(port)],
                                         cwd=self.root, env=clean_env(PA_AGENT_HOME=str(self.home)), stdout=log, stderr=log)
        deadline = time.monotonic() + WAIT_SECONDS
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                raise AssertionError(f"the copied server exited:\n{self.log.read_text()}")
            try:
                if get(port, "/v1/runtimes")[0] == 200:
                    return port
            except OSError:
                time.sleep(0.05)
        raise AssertionError(f"the copied server never listened:\n{self.log.read_text()}")

    def test_a_copy_outside_the_checkout_imports_and_serves_only_its_own_files(self):
        self.assertNotIn(REPO.resolve(), [self.root, *self.root.parents])  # the copy really is outside this checkout
        facts = probe(self.root, self.root)
        for what in ("app", "web", "server", "server_web"):
            with self.subTest(what):
                found = Path(facts[what]).resolve()
                self.assertIn(self.root, found.parents, f"{what} was found at {found}, not in the copy")
                self.assertNotIn(REPO.resolve(), found.parents)
        self.assertEqual(Path(facts["web"]).resolve(), self.web)
        self.assertEqual(Path(facts["server_web"]).resolve(), self.web)
        if facts["server_checkout"]:
            self.assertEqual(Path(facts["server_checkout"]).resolve(), self.root)
        self.assertEqual(facts["agent_modules_after_app_alone"], [])

        # Make one copied file differ from this checkout's, so what is served says where it came from.
        marker = f"\n/* copied layout {uuid.uuid4().hex} */\n".encode()
        with open(self.web / "app.css", "ab") as style:
            style.write(marker)
        port = self.serve()
        self.assertIn(str(self.home), self.log.read_text())  # its storage is the empty folder it was given
        self.assertEqual(json.loads(get(port, "/v1/conversations")[2]), {"conversations": []})

        status, kind, page = get(port, "/")
        self.assertEqual((status, page), (200, (self.web / "index.html").read_bytes()))
        self.assertIn("text/html", kind)
        asked = set(re.findall(r'(?:src|href)="(ui/[^"]+)"', page.decode("utf-8")))
        self.assertEqual(asked, set(REFERENCED))  # everything the page loads, and nothing from elsewhere
        for target, expected_kind in REFERENCED.items():
            with self.subTest(target):
                status, kind, body = get(port, "/" + target)
                self.assertEqual(status, 200)
                self.assertIn(expected_kind, kind)
                self.assertEqual(body, (self.web / target.split("/", 1)[1]).read_bytes())
        style = get(port, "/ui/app.css")[2]
        self.assertTrue(style.endswith(marker), "the style sheet served is not the copy's")
        self.assertNotEqual(style, (APP / "web" / "app.css").read_bytes())

        # A file missing from the copy is missing, even though this checkout still has it.
        (self.web / "commonmark.min.js").unlink()
        status, _, body = get(port, "/ui/commonmark.min.js")
        self.assertEqual(status, 404)
        self.assertNotIn(b"commonmark", body.lower())
        self.assertTrue((APP / "web" / "commonmark.min.js").is_file())
        self.assertEqual(get(port, "/")[0], 200)  # still serving


if __name__ == "__main__":
    unittest.main()
