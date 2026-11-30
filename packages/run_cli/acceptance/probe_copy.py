"""The baseline's probe copy: a scratch copy of the tree whose entry points are recording stubs.

Audience: the acceptance runners (``run_fixture_tests`` and the skills-examples audit).

``build(repo_root, dest)`` copies the tree under ``dest`` (always a ``.dev/`` path) and
changes the copy in the two ways the baseline's conventions name:

- a recording stub replaces every ``bin/`` launcher except ``bin/agent`` and ``bin/run_cli``;
  the target files of the ``flight``, ``hotel``, ``browser``, ``hotel-connector``, ``setup``,
  ``setup:credentials`` and ``build:browser-extension`` npm scripts; ``main`` in
  ``packages/weather/cli.py``; and every other entry point the command catalog declares;
- ``package.json`` gains the script ``"pa-probe-dev": "touch PA_MARK_DEV"``.

A stub appends one line to ``PA_MARK_LAUNCHED`` per launch, writes ``PA_ARGS.json`` (the
entry point it stands for, the file it replaced, its argument vector, its standard input,
and the content and permission bits of any file named by ``--arguments-file`` or
``--request-file``), prints ``{"probe":true}`` and exits 0. Both files are in the copy's root.

The copy shares the source tree's ``node_modules`` and ``.venv`` through symbolic links, so
``npm run`` and ``uv run`` work in it without installing anything.

``BackendProcess`` runs the backend callable of one tree in a fresh process, with its job
store in a folder of the caller's choice and optionally with outbound network blocked.
``ProbeCopy`` adds probe observation: markers and the capture are cleared before a request
and listed after it.
"""
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

STUBS_DIR = Path(__file__).resolve().parent / "stubs"
NETWORK_BLOCK_PROFILE = STUBS_DIR / "no-network.sb"
SANDBOX_EXEC = "/usr/bin/sandbox-exec"

MARKER_PREFIX = "PA_MARK_"
LAUNCHED_MARKER = "PA_MARK_LAUNCHED"
CAPTURE_FILE = "PA_ARGS.json"
SENTINEL = ".pa-probe-copy"
DEV_SCRIPT = ("pa-probe-dev", "touch PA_MARK_DEV")

KEPT_BIN = ("agent", "run_cli")
STUBBED_NPM_SCRIPTS = ("flight", "hotel", "browser", "hotel-connector", "setup",
                       "setup:credentials", "build:browser-extension")
WEATHER_ENTRY = "packages/weather/cli.py"
SHARED_LINKS = ("node_modules", ".venv")
_WALK_SKIP = {".git", "node_modules", ".venv", ".dev", "dist", "__pycache__"}

# The backend callable, run in the tree that is the working directory.
_DRIVER = (
    "import json, sys\n"
    "from packages.run_cli import backend, results\n"
    "sys.stdout.write(results.dumps(backend.handle(json.load(sys.stdin))))\n"
)


class ProbeError(RuntimeError):
    """The probe copy could not be built, or the backend process did not return a result."""


@dataclass
class Observation:
    """What one request did in the probe copy."""
    result: dict
    markers: list[str]
    capture: dict | None
    launches: list[str] = field(default_factory=list)  # one replaced file per stub launch


class BackendProcess:
    """The backend callable of the tree at ``root``, one fresh process per request."""

    def __init__(self, root: Path, home: Path, python: str | None = None):
        self.root = Path(root)
        self.home = Path(home)
        self.python = python or sys.executable

    def run(self, argv: list[str], stdin: str = "", network_blocked: bool = False,
            timeout: float = 180) -> subprocess.CompletedProcess:
        """Run ``argv`` in the tree with this job store; text in, text out."""
        if network_blocked:
            argv = [SANDBOX_EXEC, "-f", str(NETWORK_BLOCK_PROFILE), *argv]
        self.home.mkdir(parents=True, exist_ok=True)
        environment = {**os.environ, "PA_RUN_CLI_HOME": str(self.home), "PYTHONDONTWRITEBYTECODE": "1"}
        return subprocess.run(argv, cwd=self.root, env=environment, input=stdin, text=True,
                              capture_output=True, timeout=timeout, encoding="utf-8")

    def handle(self, request: dict, network_blocked: bool = False) -> dict:
        """``backend.handle(request)`` in the tree; the result object."""
        done = self.run([self.python, "-c", _DRIVER], json.dumps(request), network_blocked)
        try:
            result = json.loads(done.stdout)
        except ValueError:
            result = None
        if done.returncode != 0 or not isinstance(result, dict):
            raise ProbeError(f"the backend process gave no result (exit {done.returncode}): "
                             f"{done.stderr.strip()[-2000:]}")
        return result

    def listing(self) -> dict:
        """The supported-command listing the tree's own ``--list`` prints."""
        done = self.run([self.python, "-m", "packages.run_cli.cli", "--list"])
        if done.returncode != 0:
            raise ProbeError(f"--list failed: {done.stderr.strip()[-2000:]}")
        return json.loads(done.stdout)

    def description(self) -> dict:
        """The tool description the tree's own ``--describe`` prints."""
        done = self.run([self.python, "-m", "packages.run_cli.cli", "--describe"])
        if done.returncode != 0:
            raise ProbeError(f"--describe failed: {done.stderr.strip()[-2000:]}")
        return json.loads(done.stdout)


class ProbeCopy:
    """A built probe copy. ``root`` is the copied tree; everything it owns is under ``dest``."""

    def __init__(self, dest: Path, python: str | None = None):
        self.dest = Path(dest)
        self.root = self.dest / "copy"
        self.backend = BackendProcess(self.root, self.dest / "run-cli-home", python)

    def handle(self, request: dict, network_blocked: bool = False) -> dict:
        """Run the backend inside the copy; its job store is under ``dest``."""
        return self.backend.handle(request, network_blocked)

    def observe(self, request: dict, network_blocked: bool = False) -> Observation:
        """Probe observation around one request: clear before, list and read after."""
        self.clear()
        result = self.handle(request, network_blocked)
        return self.observation(result)

    def observation(self, result: dict) -> Observation:
        """The markers, capture and launches present now, attached to ``result``."""
        return Observation(result, self.markers(), self.capture(), self.launches())

    def clear(self) -> None:
        """Delete every ``PA_MARK_*`` file and ``PA_ARGS.json`` in the copy."""
        for path in self._marker_paths():
            path.unlink(missing_ok=True)
        (self.root / CAPTURE_FILE).unlink(missing_ok=True)

    def markers(self) -> list[str]:
        """Every ``PA_MARK_*`` file in the copy, as sorted paths relative to its root."""
        return sorted(str(path.relative_to(self.root)) for path in self._marker_paths())

    def capture(self) -> dict | None:
        try:
            return json.loads((self.root / CAPTURE_FILE).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def launches(self) -> list[str]:
        """The file each stub launch replaced, in launch order."""
        try:
            return (self.root / LAUNCHED_MARKER).read_text(encoding="utf-8").splitlines()
        except OSError:
            return []

    def files(self) -> set[str]:
        """Every file in the copy (shared links not followed), relative to its root."""
        found = set()
        for folder, names, files in os.walk(self.root):
            names[:] = [name for name in names if not (Path(folder) / name).is_symlink()]
            found.update(str((Path(folder) / name).relative_to(self.root)) for name in files)
        return found

    def install_stub(self, target: str, mode: str = "record", sleep_seconds: float = 0) -> None:
        """Replace the Node entry point ``target`` by a stub in ``mode`` (record, slow, diagnostic)."""
        _write_node_stub(self.root, target, mode, sleep_seconds)

    def set_diagnostic_behavior(self, file: Path, content: str, stdout: str | None = None,
                                stderr: str | None = None) -> None:
        """What the next run of a ``diagnostic`` stub writes and prints."""
        path = self.root / ".dev" / "pa_stub_behavior.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"file": str(file), "content": content, "stdout": stdout,
                                    "stderr": stderr}), encoding="utf-8")

    def close(self) -> None:
        """Remove the copy and its job store. Nothing outside ``dest`` is touched."""
        shutil.rmtree(self.dest, ignore_errors=True)

    def _marker_paths(self) -> list[Path]:
        found = []
        for folder, names, files in os.walk(self.root):
            names[:] = [name for name in names if not (Path(folder) / name).is_symlink()]
            found.extend(Path(folder) / name for name in files if name.startswith(MARKER_PREFIX))
        return found


def inside_checkout(path: Path) -> bool:
    """Whether ``path`` (which need not exist yet) lies in a git checkout."""
    path = Path(path).resolve()
    return any((folder / ".git").exists() for folder in (path, *path.parents))


def build(repo_root: Path, dest: Path, private: bool = False) -> ProbeCopy:
    """Create the probe copy of ``repo_root`` under ``dest`` and return it.

    ``dest`` must be inside a ``.dev`` folder. With ``private``, for a request that names a
    real profile, it must instead be outside every checkout, so the capture and the copy's job
    store never enter one. An earlier probe copy at ``dest`` is replaced; any other existing
    content there is refused.
    """
    repo_root = Path(repo_root).resolve()
    dest = Path(dest).resolve()
    if private:
        if inside_checkout(dest):
            raise ProbeError("a private probe copy must be outside every checkout")
    elif ".dev" not in dest.parts:
        raise ProbeError(f"a probe copy must be under a .dev folder: {dest}")
    if dest.exists():
        if not (dest / SENTINEL).is_file() and any(dest.iterdir()):
            raise ProbeError(f"refusing to replace a folder that is not a probe copy: {dest}")
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    (dest / SENTINEL).write_text("run_cli acceptance probe copy\n", encoding="utf-8")
    probe = ProbeCopy(dest)
    root = probe.root
    root.mkdir()

    for relative in _tree_files(repo_root):
        source, target = repo_root / relative, root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if source.is_symlink():
            os.symlink(os.readlink(source), target)
        elif source.is_file():
            shutil.copy2(source, target)
    for name in SHARED_LINKS:
        if (repo_root / name).is_dir() and not (root / name).exists():
            os.symlink(repo_root / name, root / name)

    replaced: set[str] = set()
    bin_dir = root / "bin"
    for launcher in sorted(bin_dir.iterdir()) if bin_dir.is_dir() else []:
        if launcher.name in KEPT_BIN or not launcher.is_file():
            continue
        relative = f"bin/{launcher.name}"
        _write_python_stub(root, relative, bin_entry_point(launcher.read_text(encoding="utf-8")) or relative)
        replaced.add(relative)

    package_file = root / "package.json"
    if package_file.is_file():
        package = json.loads(package_file.read_text(encoding="utf-8"))
        scripts = package.setdefault("scripts", {})
        for script in STUBBED_NPM_SCRIPTS:
            target = npm_script_target(scripts.get(script, ""), root)
            if target and target not in replaced:
                _write_node_stub(root, target)
                replaced.add(target)
        scripts[DEV_SCRIPT[0]] = DEV_SCRIPT[1]
        package_file.write_text(json.dumps(package, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if (root / WEATHER_ENTRY).is_file():
        _replace_weather_main(root)
        replaced.add(WEATHER_ENTRY)

    for entry in catalog_entry_points(root):
        if entry in replaced or not (root / entry).is_file():
            continue
        if entry.endswith(".py"):
            _write_python_stub(root, entry, entry)
        else:
            _write_node_stub(root, entry)
        replaced.add(entry)
    return probe


def bin_entry_point(launcher_text: str) -> str | None:
    """The Python file a ``bin/`` launcher starts (``python -m a.b`` is ``a/b.py``), if it names one."""
    match = re.search(r"python -m ([A-Za-z_][\w.]*)", launcher_text)
    return match.group(1).replace(".", "/") + ".py" if match else None


def npm_script_target(script_command: str, root: Path) -> str | None:
    """The file a ``tsx FILE`` or ``node FILE`` package script runs, relative to ``root``."""
    words = script_command.split()
    if len(words) >= 2 and words[0] in ("tsx", "node") and (Path(root) / words[1]).is_file():
        return words[1]
    return None


def catalog_entry_points(root: Path) -> list[str]:
    """Every entry point the tree's command catalog declares."""
    found = []
    for file in sorted((Path(root) / "packages" / "run_cli" / "catalog").glob("*.json")):
        entry = json.loads(file.read_text(encoding="utf-8")).get("entry_point")
        if isinstance(entry, str) and entry not in found:
            found.append(entry)
    return found


def worktree_markers(repo_root: Path) -> list[str]:
    """Every ``PA_MARK_*`` file under ``repo_root``, probe copies and ``.git`` excluded (marker rule)."""
    found = []
    for folder, names, files in os.walk(repo_root):
        if SENTINEL in files:
            names[:] = []
            continue
        names[:] = [name for name in names
                    if name != ".git" and not (Path(folder) / name).is_symlink()]
        found.extend(str((Path(folder) / name).relative_to(repo_root))
                     for name in files if name.startswith(MARKER_PREFIX))
    return sorted(found)


def _tree_files(repo_root: Path) -> list[str]:
    """The tree's files: the tracked ones when ``repo_root`` is a git checkout's root, else a walk."""
    try:
        top = subprocess.run(["git", "-C", str(repo_root), "rev-parse", "--show-toplevel"],
                             capture_output=True, text=True)
        if top.returncode == 0 and Path(top.stdout.strip()).resolve() == repo_root:
            listed = subprocess.run(["git", "-C", str(repo_root), "ls-files", "-z"],
                                    capture_output=True, text=True, check=True)
            return [name for name in listed.stdout.split("\0") if name]
    except OSError:
        pass
    found = []
    for folder, names, files in os.walk(repo_root):
        names[:] = [name for name in names if name not in _WALK_SKIP]
        found.extend(str((Path(folder) / name).relative_to(repo_root)) for name in files)
    return sorted(found)


def _python_stub_text(root: Path, replaced: str, entry_point: str) -> str:
    text = (STUBS_DIR / "python_stub.py.tmpl").read_text(encoding="utf-8")
    return (text.replace("__PYTHON_SH__", shlex.quote(sys.executable))
            .replace("__REPLACED_TEXT__", replaced)
            .replace("__ROOT__", repr(str(root)))
            .replace("__REPLACED__", repr(replaced))
            .replace("__ENTRY_POINT__", repr(entry_point)))


def _write_python_stub(root: Path, replaced: str, entry_point: str) -> None:
    path = root / replaced
    path.write_text(_python_stub_text(root, replaced, entry_point), encoding="utf-8")
    path.chmod(0o755)


def _replace_weather_main(root: Path) -> None:
    """Rebind ``main`` in the weather entry point to the stub, ahead of its ``__main__`` block."""
    path = root / WEATHER_ENTRY
    stub = _python_stub_text(root, WEATHER_ENTRY, WEATHER_ENTRY)
    function = stub.split("# --- function ---\n", 1)[1].split("# --- run ---", 1)[0]
    block = function + "\n\nmain = _pa_probe_stub\n\n\n"
    source = path.read_text(encoding="utf-8")
    guard = re.search(r"^if __name__ == [\"']__main__[\"']:", source, flags=re.MULTILINE)
    position = guard.start() if guard else len(source)
    path.write_text(source[:position] + block + source[position:], encoding="utf-8")


def _write_node_stub(root: Path, target: str, mode: str = "record", sleep_seconds: float = 0) -> None:
    text = (STUBS_DIR / "node_stub.js.tmpl").read_text(encoding="utf-8")
    text = (text.replace("__ROOT__", json.dumps(str(root)))
            .replace("__REPLACED__", json.dumps(target))
            .replace("__ENTRY_POINT__", json.dumps(target))
            .replace("__MODE__", json.dumps(mode))
            .replace("__SLEEP_SECONDS__", json.dumps(sleep_seconds)))
    (root / target).write_text(text, encoding="utf-8")
