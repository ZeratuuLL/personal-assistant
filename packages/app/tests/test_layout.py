"""Layout checks: the browser app's files live in ``packages/app`` and are found there.

``packages/app`` owns the page, its style sheet, its script and the Markdown parser
(``web/``) and says where they are (``WEB_DIR``); it imports nothing of the agent
package. The agent server serves those files from that folder. This repository is
used as a checkout, not as an installed package, so "moved" is checked the way it
is used: a plain copy of the two package folders under the ignored ``.dev/`` is
started as its own server and must serve its own files, never this checkout's.

    uv run --frozen python -m unittest discover -s packages/app/tests -v

Nothing here starts a turn, reaches a runtime or a provider, or touches the default
storage folder: the copied server gets an empty storage folder of its own.
"""
import ast
import http.client
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import unittest
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
APP = REPO / "packages" / "app"
AGENT = REPO / "packages" / "agent"
WORK_ROOT = REPO / ".dev" / "app-layout-tests"
# What the app cannot do without: the page, its style sheet and script, and the Markdown parser with the
# licence it is distributed under. Other files may join them; their contents are free to change.
REQUIRED = {"index.html", "app.css", "app.js", "commonmark.min.js", "commonmark.LICENSE"}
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
    "server": server.__file__, "server_web": str(server.WEB_DIR), "server_uses_the_apps": server.WEB_DIR == app.WEB_DIR,
    "server_checkout": str(getattr(server, "SKILL_CHECKOUT", "")),
}}))
"""


@contextmanager
def working_folder(name: str) -> Iterator[Path]:
    folder = WORK_ROOT / f"{name}-{uuid.uuid4().hex}"
    folder.mkdir(mode=0o700, parents=True)
    try:
        yield folder.resolve()
    finally:
        shutil.rmtree(folder)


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
        with working_folder("elsewhere") as elsewhere:
            facts = probe(REPO, elsewhere)  # started in another folder: nothing may depend on the current one
        self.assertEqual(Path(facts["app"]).resolve(), (APP / "__init__.py").resolve())
        self.assertEqual(Path(facts["web"]).resolve(), (APP / "web").resolve())  # beside the module that names it
        self.assertEqual(facts["agent_modules_after_app_alone"], [], "importing packages.app imported the agent")
        # The server has one folder to serve from, and it is the one the app names.
        self.assertTrue(facts["server_uses_the_apps"], f"server.WEB_DIR is {facts['server_web']}, not the app's {facts['web']}")
        self.assertEqual(Path(facts["server_web"]).resolve(), (APP / "web").resolve())
        # And in the source itself: the app package has no import that names the agent, absolute or relative.
        named = []
        for node in ast.walk(ast.parse((APP / "__init__.py").read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                named += [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                named += [f"{'.' * node.level}{node.module or ''}", *(alias.name for alias in node.names)]
        self.assertEqual([name for name in named if "agent" in name], [])

    def test_the_apps_files_are_all_in_its_one_folder_and_nowhere_in_the_agent_package(self):
        web = APP / "web"
        present = {path.name for path in web.iterdir() if path.is_file() and path.stat().st_size > 0}
        self.assertEqual(REQUIRED - present, set(), "a file the app needs is missing from packages/app/web or empty")
        self.assertEqual([path.name for path in web.iterdir() if path.is_dir()], [], "the folder is flat: files are served by name")
        self.assertFalse((AGENT / "web").exists(), "packages/agent/web exists: there must be one copy of the page")


class CopiedLayoutTests(unittest.TestCase):
    """The two package folders copied into a separate working layout and served there."""

    def setUp(self):
        holder = self.enterContext(working_folder("layout"))
        self.root = holder / "copy"
        self.home = holder / "home"   # its own empty storage, never the default one
        self.log = holder / "server.log"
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

    def test_a_separate_copy_imports_and_serves_only_its_own_files(self):
        original_packages = (REPO / "packages").resolve()
        self.assertNotIn(original_packages, [self.root, *self.root.parents])
        facts = probe(self.root, self.root)
        for what in ("app", "web", "server", "server_web"):
            with self.subTest(what):
                found = Path(facts[what]).resolve()
                self.assertIn(self.root, found.parents, f"{what} was found at {found}, not in the copy")
                self.assertNotIn(original_packages, found.parents)
        self.assertEqual(Path(facts["web"]).resolve(), self.web)
        self.assertEqual((facts["server_uses_the_apps"], Path(facts["server_web"]).resolve()), (True, self.web))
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
