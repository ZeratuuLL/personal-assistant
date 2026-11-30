"""T19(b) seeded divergences: the documented check names each seed and passes the clean tree.

Audience: acceptance runs and maintainers of the consistency check.
Run: ``uv run --frozen python -m packages.run_cli.acceptance.check_seeds``.

A scratch copy of the working tree's tracked files is made under
``.dev/controlled-command-skills/acceptance/T19b/scratch`` (never the OS temp directory),
with ``node_modules`` and ``.venv`` linked from the checkout. In that copy, both documented
check commands, ``bin/run_cli --check`` and ``uv run --frozen python -m
packages.run_cli.check``, must exit 0 on the clean tree, and exit 1 with output naming the
item for each of the baseline's four seeds, applied one at a time:

1. an option added to ``packages/weather/cli.py`` only;
2. an option added to the flight search list in ``packages/flight-harness/src/args.ts`` only;
3. a subcommand added to ``packages/google_workspace/cli.py`` only;
4. a parameter added to one ``run_cli`` definition (``catalog/weather.json``) only.

Evidence class: ``offline-utility``. Exit 0 only when every expectation holds.
"""
import json
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
TEST_ID = "T19b"
LINKED = ("node_modules", ".venv")
COMMANDS = {
    "bin/run_cli --check": ["bin/run_cli", "--check"],
    "python -m packages.run_cli.check": ["uv", "run", "--frozen", "python", "-m", "packages.run_cli.check"],
}


@dataclass(frozen=True)
class Seed:
    number: int
    path: str
    anchor: str
    replacement: str
    item: str  # the text the check output must name


SEEDS = (
    Seed(1, "packages/weather/cli.py",
         '    search.add_argument("--country",',
         '    search.add_argument("--pa-seed-weather")\n    search.add_argument("--country",',
         "--pa-seed-weather"),
    Seed(2, "packages/flight-harness/src/args.ts",
         'search: [...common, "origin",',
         'search: [...common, "pa-seed-flight", "origin",',
         "pa-seed-flight"),
    Seed(3, "packages/google_workspace/cli.py",
         "    p = mail.add_parser('labels'); _selection(p)\n",
         "    p = mail.add_parser('labels'); _selection(p)\n    p = mail.add_parser('pa-seed-google'); _selection(p)\n",
         "pa-seed-google"),
    Seed(4, "packages/run_cli/catalog/weather.json",
         '"options": [{"name": "--country", "kind": "value"}]',
         '"options": [{"name": "--country", "kind": "value"}, {"name": "--pa-seed-catalog", "kind": "value"}]',
         "--pa-seed-catalog"),
)


def evidence_dir(repo_root: Path = REPO_ROOT) -> Path:
    path = repo_root / ".dev" / "controlled-command-skills" / "acceptance" / TEST_ID
    path.mkdir(parents=True, exist_ok=True)
    return path


def make_scratch(repo_root: Path, dest: Path) -> Path:
    """Copy the tracked files (working-tree content) to ``dest`` and link the dependency folders."""
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    listed = subprocess.run(["git", "ls-files", "-s", "-z"], cwd=repo_root, capture_output=True,
                            check=True).stdout.decode("utf-8").split("\0")
    for record in filter(None, listed):
        meta, name = record.split("\t", 1)
        source, target = repo_root / name, dest / name
        if not source.exists() and not source.is_symlink():
            continue  # deleted in the working tree
        target.parent.mkdir(parents=True, exist_ok=True)
        if meta.startswith("120000"):
            os.symlink(os.readlink(source), target)
        else:
            shutil.copy2(source, target)
    for name in LINKED:
        if (repo_root / name).exists():
            os.symlink(repo_root / name, dest / name)
    return dest


def apply_seed(root: Path, seed: Seed) -> str:
    """Apply ``seed`` in ``root``; return the original text for ``restore``."""
    path = root / seed.path
    original = path.read_text(encoding="utf-8")
    if original.count(seed.anchor) != 1:
        raise RuntimeError(f"seed {seed.number}: anchor not found exactly once in {seed.path}")
    path.write_text(original.replace(seed.anchor, seed.replacement), encoding="utf-8")
    return original


def run_check(root: Path, argv: list[str]) -> tuple[int, str]:
    done = subprocess.run(argv, cwd=root, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=300)
    return done.returncode, done.stdout + done.stderr


def judge(seed: Seed | None, status: int, output: str) -> str | None:
    """None when the result meets T19(b) for this seed (or the clean tree when ``seed`` is None)."""
    if seed is None:
        return None if status == 0 else f"clean tree: exit {status}, expected 0"
    if status != 1:
        return f"seed {seed.number}: exit {status}, expected 1"
    named = [line for line in output.splitlines() if seed.item in line and not line.startswith("CONDITIONAL")]
    return None if named else f"seed {seed.number}: output does not name {seed.item}"


def main(argv=None) -> int:
    evidence = evidence_dir()
    root = make_scratch(REPO_ROOT, evidence / "scratch")
    failures, records = [], []
    try:
        for seed in (None, *SEEDS):
            original = apply_seed(root, seed) if seed else None
            try:
                for label, command in COMMANDS.items():
                    status, output = run_check(root, command)
                    reason = judge(seed, status, output)
                    name = "clean" if seed is None else f"seed{seed.number}"
                    (evidence / f"{name}-{command[0].replace('/', '_')}.txt").write_text(output, encoding="utf-8")
                    records.append({"case": name, "command": label, "exit": status, "passed": reason is None,
                                    "reason": reason})
                    print(f"{'ok  ' if reason is None else 'FAIL'} {name} via {label}: exit {status}"
                          + (f" ({reason})" if reason else ""))
                    if reason:
                        failures.append(f"{label}: {reason}")
            finally:
                if seed is not None:
                    (root / seed.path).write_text(original, encoding="utf-8")
    finally:
        shutil.rmtree(root, ignore_errors=True)
    (evidence / "result.json").write_text(json.dumps(
        {"test": TEST_ID, "evidence_class": "offline-utility", "records": records, "failures": failures,
         "passed": not failures}, indent=1) + "\n", encoding="utf-8")
    print(f"{'PASS' if not failures else 'FAIL'} T19b: {len(failures)} failure(s)")
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
