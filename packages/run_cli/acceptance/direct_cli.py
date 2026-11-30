"""T20 direct CLIs and existing suites unchanged.

Audience: acceptance runs.
Run: ``uv run --frozen python -m packages.run_cli.acceptance.direct_cli [--base-root PATH] [--keep-base]``.

1. The A12 commands run directly in the checkout, with no standard input. Each must exit 0;
   flight sources must list alaska, delta and united and hotel sources ihg, hilton and
   marriott. All seven are local-information commands that open no sign-in (see
   ``NO_LOGIN``, established by reading each implementation). Only exit codes, named
   conditions and a SHA-256 of the output are recorded.
2. Every automated suite runs at head and at base ``ceeafae``: the Python suites under
   ``packages/`` (one per folder holding ``test_*.py``), ``npm run check``, ``npm test``,
   ``npm run test:google`` and ``npm run test:notion``. The base runs in a separate worktree
   created under the main checkout's ``.dev/worktrees/`` with locked dependencies
   (``npm ci``, ``uv run --frozen``) and removed afterwards unless ``--keep-base``.
   ``--base-results DIR`` instead reuses the base outcomes and logs of a completed T20 record
   (``DIR/result.json`` and ``DIR/base/*.log``): refused (exit 2) unless the record names base
   ``ceeafae`` (``base_commit`` in ``result.json`` or in ``DIR/record.json``, which may also
   name the ``run``), every base suite has its recorded exit status, and each log is present
   and holds its recorded summary. Only the head side runs; the gate is the same, and the
   evidence's ``base_source`` gives the record's path and run.
3. ``git diff ceeafae..HEAD`` of test files: a deleted test file or a test name present at
   base and absent at head is a removal; deleted assertion lines are listed for review. The
   existing tests an approved A1 node updated to the A1 limits or timeout messages
   (``A1_UPDATED_TESTS``, base name to head name) are not removals: each changed or renamed
   as declared is reported as ``A1-UPDATE`` (``a1_updated_tests``) for reviewers to confirm,
   and a listed test whose head name is absent at head fails.

Passes when every A12 command meets its expectation, every suite that passes at base passes
at head, and no existing test was removed. Base failures are reported explicitly. For a
suite failing at both, tests failing at head but not at base are reported separately as
diagnostics (``DIAGNOSTIC`` lines, ``diagnostic_new_test_failures``); they do not decide T20.
Evidence class: ``offline-utility``.
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
BASE = "ceeafae"
TEST_ID = "T20"
SUITE_TIMEOUT = 1800
A12 = [
    ("flight sources", ["npm", "run", "flight", "--", "sources"], ("alaska", "delta", "united")),
    ("hotel sources", ["npm", "run", "hotel", "--", "sources"], ("ihg", "hilton", "marriott")),
    ("google schema", ["./bin/google", "schema", "calendar.EventDateTime"], ()),
    ("slack status", ["./bin/slack", "status"], ()),
    ("notion profile list", ["./bin/notion", "profile", "list", "--source", "notion", "--json"], ()),
    ("route-plan auth status", ["bin/route-plan", "auth", "status", "--json"], ()),
    ("device-state status", ["./bin/device-state", "status"], ()),
]
NO_LOGIN = {
    "flight sources": "cli.ts prints core.listSources(); no browser or profile",
    "hotel sources": "cli.ts handles 'sources' before any source/profile work",
    "google schema": "reads the pinned discovery locally, 'without authentication'",
    "slack status": "reads config.json/tokens.json presence; live_access_verified is always false",
    "notion profile list": "lists saved profiles from local state",
    "route-plan auth status": "reads the Maps key from Keychain (get_key); no prompt for a secret, no network",
    "device-state status": "inspects local folders and git checkout discovery",
}
NPM_SUITES = [("npm run check", ["npm", "run", "check"]), ("npm test", ["npm", "test"]),
              ("npm run test:google", ["npm", "run", "test:google"]),
              ("npm run test:notion", ["npm", "run", "test:notion"])]
TEST_FILE = re.compile(r"(^|/)(test_[^/]*\.py|[^/]*\.test\.ts|tests?/[^/]*\.(py|ts))$")
PY_TEST_NAME = re.compile(r"^\s*(?:async\s+)?def\s+(test\w*)\s*\(", re.M)
TS_TEST_NAME = re.compile(r"""\b(?:test|it)\(\s*(['"`])(.+?)\1""")
ASSERTION = re.compile(r"\bassert\w*\b|\bexpect\(")
NODE_FAILED = re.compile(r"^\s*\u2716 (.+?) \(\d[\d.]*m?s\)\s*$", re.M)
UNITTEST_FAILED = re.compile(r"^(?:FAIL|ERROR): (\S+) \(([^)\s]+)\)", re.M)
# Existing tests an approved A1 node updated to the A1 limits or timeout messages (A1 r3 section 6:
# "may be updated to the A1 values. That is not weakening"). Keyed by file and the base name as
# written in the source (template names unexpanded); the value is the head name. Each is reported
# as ``A1-UPDATE`` for reviewers to confirm; any other removed test still fails, and so does a
# listed test whose head name is absent at head.
A1_UPDATED_TESTS = {
    ("packages/hotel-harness/test/connector-operation.test.ts",
     "G4 human progress shares one absolute fifteen-minute window"):
        "G4 human progress shares one absolute ten-minute window",
    ("packages/hotel-harness/test/connector-commands.test.ts",
     "the reopened authentication operation inherits the remaining original budget, not a fresh one"):
        "the reopened authentication operation inherits the remaining original budget, not a fresh one",
    ("packages/hotel-harness/test/connector-invocation-composition.test.ts",
     "marriott: human ${fault} stays terminal for the invocation, with no second wait"):
        "marriott: human ${fault} stays terminal for the invocation, with no second wait",
    ("packages/hotel-harness/test/connector-recovery.test.ts",
     "human ${fault} stays terminal and never grants another submission or wait"):
        "human ${fault} stays terminal and never grants another submission or wait",
    ("packages/hotel-harness/test/marriott-account-step.test.ts",
     "a human wait that times out names the wait, the last http class and the identity classes"):
        "a human wait that times out names the wait, the last http class and the identity classes",
}


def evidence_dir(repo_root: Path = REPO_ROOT) -> Path:
    path = repo_root / ".dev" / "controlled-command-skills" / "acceptance" / TEST_ID
    path.mkdir(parents=True, exist_ok=True)
    return path


def _run(argv, cwd: Path, timeout: int) -> tuple[int, str]:
    try:
        done = subprocess.run(argv, cwd=cwd, capture_output=True, text=True, stdin=subprocess.DEVNULL,
                              timeout=timeout)
    except subprocess.TimeoutExpired:
        return 124, "timed out"
    return done.returncode, done.stdout + ("\n--- stderr ---\n" + done.stderr if done.stderr else "")


def run_a12(repo_root: Path) -> list[dict]:
    records = []
    for label, argv, expected in A12:
        done = subprocess.run(argv, cwd=repo_root, capture_output=True, text=True, stdin=subprocess.DEVNULL,
                              timeout=300)
        words = set(re.findall(r"[a-z]+", done.stdout))
        conditions = {f"lists_{name}": name in words for name in expected}
        passed = done.returncode == 0 and all(conditions.values())
        records.append({"command": label, "exit": done.returncode, "conditions": conditions,
                        "stdout_sha256": hashlib.sha256(done.stdout.encode()).hexdigest(),
                        "no_login_basis": NO_LOGIN[label], "passed": passed})
    return records


def python_suites(root: Path) -> list[tuple[str, list[str]]]:
    """One unittest command per folder under ``packages/`` that holds ``test_*.py``."""
    folders = sorted({p.parent for p in (root / "packages").rglob("test_*.py")
                      if "node_modules" not in p.parts and "fixtures" not in p.parts})
    suites = []
    for folder in folders:
        relative = folder.relative_to(root).as_posix()
        argv = ["uv", "run", "--frozen", "python", "-m", "unittest", "discover", "-s", relative, "-p", "test_*.py"]
        if (folder / "__init__.py").exists():
            argv += ["-t", "."]
        suites.append((f"python {relative}", argv))
    return suites


def log_name(label: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", label) + ".log"


def base_suite_labels(repo_root: Path, base: str = BASE) -> list[str]:
    """The suite labels ``run_suites`` gives at ``base``, read from git without a checkout."""
    names = subprocess.run(["git", "ls-tree", "-r", "--name-only", base, "packages"], cwd=repo_root,
                           capture_output=True, text=True, check=True).stdout.splitlines()
    folders = sorted({str(Path(name).parent) for name in names
                      if re.match(r"test_.*\.py$", Path(name).name)
                      and "node_modules" not in Path(name).parts and "fixtures" not in Path(name).parts})
    return [f"python {folder}" for folder in folders] + [label for label, _ in NPM_SUITES]


class RecordRefused(Exception):
    """A recorded base result that cannot stand in for running the base suites."""


def record_manifest(folder: Path) -> dict:
    """The record's identity: ``record.json`` in the folder if present, else ``result.json``'s own
    ``base_commit``/``head_commit``. Returns ``{"base_commit": ..., "run": ...}`` (values may be None)."""
    result = json.loads((folder / "result.json").read_text(encoding="utf-8"))
    manifest = folder / "record.json"
    extra = json.loads(manifest.read_text(encoding="utf-8")) if manifest.exists() else {}
    return {"base_commit": extra.get("base_commit", result.get("base_commit")),
            "run": extra.get("run") or (f"T20 at head {result['head_commit']}" if result.get("head_commit") else None)}


def resolve_commit(identifier: str, repo_root: Path = REPO_ROOT) -> str | None:
    """The full commit ID ``identifier`` names (``git rev-parse --verify ID^{commit}``), or None
    when it is unknown, ambiguous or not a commit."""
    if not re.fullmatch(r"[0-9A-Fa-f]{1,40}", identifier):
        return None
    done = subprocess.run(["git", "rev-parse", "--verify", "--quiet", f"{identifier}^{{commit}}"], cwd=repo_root,
                          capture_output=True, text=True, stdin=subprocess.DEVNULL)
    full = done.stdout.strip()
    if done.returncode != 0 or not full.lower().startswith(identifier.lower()):
        return None
    return full


def load_base_record(folder: Path, labels: list[str], base: str = BASE,
                     repo_root: Path = REPO_ROOT) -> tuple[dict, dict]:
    """``(base suite results, source)`` from a completed T20 record, or ``RecordRefused``.

    Refused unless the record's base ID and ``base`` both resolve with git to one full commit and
    the two are the same commit, every base suite in ``labels`` has a recorded
    integer exit status consistent with its pass flag, and each suite's log is present, non-empty
    and holds the recorded summary lines.
    """
    folder = Path(folder)
    if not (folder / "result.json").exists():
        raise RecordRefused(f"{folder}: no result.json")
    manifest = record_manifest(folder)
    named = manifest["base_commit"]
    approved = resolve_commit(base, repo_root)
    if approved is None:
        raise RecordRefused(f"the approved base {base} does not resolve to one commit")
    recorded_commit = resolve_commit(named, repo_root) if isinstance(named, str) and named else None
    if recorded_commit is None:
        raise RecordRefused(f"{folder}: the record's base {named!r} does not resolve to one commit")
    if recorded_commit != approved:
        raise RecordRefused(f"{folder}: the record names base {recorded_commit}, not {approved}")
    recorded = json.loads((folder / "result.json").read_text(encoding="utf-8")).get("base") or {}
    loaded = {}
    for label in labels:
        result = recorded.get(label)
        if not isinstance(result, dict) or not isinstance(result.get("exit"), int) or isinstance(result.get("exit"), bool):
            raise RecordRefused(f"{folder}: base suite {label!r} has no recorded exit status")
        if result.get("passed") != (result["exit"] == 0):
            raise RecordRefused(f"{folder}: base suite {label!r} pass flag disagrees with exit {result['exit']}")
        log = folder / "base" / log_name(label)
        text = log.read_text(encoding="utf-8") if log.exists() else ""
        if not text.strip():
            raise RecordRefused(f"{folder}: base suite {label!r} log missing or empty")
        missing = [line for line in result.get("summary", []) if line not in text]
        if missing:
            raise RecordRefused(f"{folder}: base suite {label!r} log lacks its recorded summary {missing[0]!r}")
        loaded[label] = {"exit": result["exit"], "passed": result["passed"], "summary": result.get("summary", []),
                         "failed_tests": result.get("failed_tests", [])}
    source = {"reused": True, "path": str(folder.resolve()), "run": manifest["run"],
              "base_commit": recorded_commit, "base_commit_as_recorded": named}
    return loaded, source


def run_suites(root: Path, logs: Path) -> dict:
    logs.mkdir(parents=True, exist_ok=True)
    results = {}
    for label, argv in python_suites(root) + NPM_SUITES:
        status, output = _run(argv, root, SUITE_TIMEOUT)
        (logs / log_name(label)).write_text(output, encoding="utf-8")
        summary = [line for line in output.splitlines() if re.match(r"^(Ran |OK|FAILED|[#\u2139] (pass|fail|tests))", line)]
        results[label] = {"exit": status, "passed": status == 0, "summary": summary[-4:],
                          "failed_tests": sorted(failed_tests(output))}
        print(f"{'ok  ' if status == 0 else 'FAIL'} {root.name}: {label} (exit {status}) {' | '.join(summary[-3:])}")
    return results


def failed_tests(output: str) -> set[str]:
    """Names of the failing tests in node:test or unittest output."""
    names = {name for name in NODE_FAILED.findall(output) if name != "failing tests:"}
    return names | {f"{where}.{name}" for name, where in UNITTEST_FAILED.findall(output)}


def compare_suites(base: dict, head: dict) -> list[str]:
    """The baseline T20 suite gate: a suite that passes at base and does not pass (or is missing) at head."""
    return [f"suite {label}: passes at base, "
            + ("missing at head" if label not in head else f"exit {head[label]['exit']} at head")
            for label, result in sorted(base.items())
            if result["passed"] and not head.get(label, {}).get("passed")]


def new_test_failures(base: dict, head: dict) -> list[str]:
    """Diagnostic only, never part of T20's pass/fail: for a suite failing at both base and head,
    each test that fails at head but not at base (a change the suite-level gate does not show)."""
    lines = []
    for label, result in sorted(base.items()):
        if not result["passed"] and label in head and not head[label]["passed"]:
            new = sorted(set(head[label].get("failed_tests", [])) - set(result.get("failed_tests", [])))
            lines.extend(f"suite {label}: test {name!r} fails at head, not at base" for name in new)
    return lines


def test_names(text: str, path: str) -> set[str]:
    if path.endswith(".py"):
        return set(PY_TEST_NAME.findall(text))
    return {name for _, name in TS_TEST_NAME.findall(text)}


def changed_test_file(path: str, base_text: str, head_text: str,
                      declared: dict = A1_UPDATED_TESTS) -> tuple[list[str], list[str]]:
    """``(removals, a1_updates)`` for one test file changed between base and head.

    A test name present at base and absent at head is a removal unless ``declared`` maps it to a
    head name that is present at head (an A1 rename). A declared test kept under its name is an
    A1 update. Both are reported as ``A1-UPDATE`` lines, never as removals.
    """
    base_names, head_names = test_names(base_text, path), test_names(head_text, path)
    removals, updates = [], []
    for (file, base_name), head_name in sorted(declared.items()):
        if file != path or base_name not in base_names or head_name not in head_names:
            continue
        if base_name == head_name:
            updates.append(f"{path}: test {base_name!r} updated (A1 limit or timeout-message update)")
        else:
            updates.append(f"{path}: test {base_name!r} renamed to {head_name!r} (A1 limit or timeout-message update)")
            base_names = base_names - {base_name}
    removals += [f"{path}: test {name!r} removed" for name in sorted(base_names - head_names)]
    return removals, updates


def declared_absent(head_texts: dict, declared: dict = A1_UPDATED_TESTS) -> list[str]:
    """Failures for listed A1-updated tests whose head name is absent at head (``{path: text}``)."""
    return [f"{path}: listed A1-updated test {head_name!r} absent at head"
            for (path, _), head_name in sorted(declared.items())
            if head_name not in test_names(head_texts.get(path, ""), path)]


def removed_tests(repo_root: Path, base: str = BASE) -> tuple[list[str], list[str], list[str]]:
    """``(removals, review, a1_updates)``: deleted test files or test names (A1-declared updates
    excepted); deleted assertion lines per file; the A1 updates for reviewers to confirm."""
    changed = subprocess.run(["git", "diff", "--name-status", "--no-renames", f"{base}..HEAD"], cwd=repo_root,
                             capture_output=True, text=True, check=True).stdout.splitlines()

    def show(rev, path):
        done = subprocess.run(["git", "show", f"{rev}:{path}"], cwd=repo_root, capture_output=True, text=True)
        return done.stdout if done.returncode == 0 else ""

    removals, review, updates = [], [], []
    for line in changed:
        status, path = line.split("\t", 1)
        if not TEST_FILE.search(path) or "fixtures/" in path:
            continue
        if status == "D":
            removals.append(f"{path}: test file deleted")
            continue
        if status != "M":
            continue
        found, updated = changed_test_file(path, show(base, path), show("HEAD", path))
        removals += found
        updates += updated
        diff = subprocess.run(["git", "diff", f"{base}..HEAD", "--", path], cwd=repo_root, capture_output=True,
                              text=True, check=True).stdout
        deleted = [l for l in diff.splitlines() if l.startswith("-") and not l.startswith("---") and ASSERTION.search(l)]
        added = [l for l in diff.splitlines() if l.startswith("+") and not l.startswith("+++") and ASSERTION.search(l)]
        if deleted:
            review.append(f"{path}: {len(deleted)} assertion line(s) deleted, {len(added)} added (review)")
    removals += declared_absent({path: show("HEAD", path) for path, _ in A1_UPDATED_TESTS})
    return removals, review, updates


def main_checkout(repo_root: Path) -> Path:
    common = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=repo_root,
                            capture_output=True, text=True, check=True).stdout.strip()
    return Path(common).parent


def make_base(repo_root: Path) -> Path:
    path = main_checkout(repo_root) / ".dev" / "worktrees" / "ccs-n7b-base"
    if not path.exists():
        subprocess.run(["git", "worktree", "add", "--detach", str(path), BASE], cwd=repo_root, check=True,
                       capture_output=True)
    if not (path / "node_modules").exists():
        subprocess.run(["npm", "ci", "--no-audit", "--no-fund"], cwd=path, check=True, capture_output=True)
    return path


def remove_base(repo_root: Path, path: Path) -> None:
    subprocess.run(["git", "worktree", "remove", "--force", str(path)], cwd=repo_root, capture_output=True)


def _rev(revision: str) -> str:
    return subprocess.run(["git", "rev-parse", revision], cwd=REPO_ROOT, capture_output=True, text=True,
                          check=True).stdout.strip()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base-root", type=Path, help="an existing worktree at base to use")
    parser.add_argument("--keep-base", action="store_true", help="keep the base worktree this run creates")
    parser.add_argument("--base-results", type=Path,
                        help="reuse the base suite outcomes and logs of a completed T20 record folder")
    args = parser.parse_args(argv)
    evidence = evidence_dir()
    failures = []
    base_source = {"reused": False}
    if args.base_results is not None:
        try:
            reused, base_source = load_base_record(args.base_results, base_suite_labels(REPO_ROOT))
        except RecordRefused as exc:
            print(f"REFUSED --base-results: {exc}")
            return 2
        print(f"BASE-REUSED base {BASE} suite outcomes from {base_source['path']} (run: {base_source['run']})")

    a12 = run_a12(REPO_ROOT)
    for record in a12:
        print(f"{'ok  ' if record['passed'] else 'FAIL'} A12 {record['command']}: exit {record['exit']} {record['conditions']}")
        if not record["passed"]:
            failures.append(f"A12 {record['command']}: exit {record['exit']}, conditions {record['conditions']}")

    removals, review, a1_updates = removed_tests(REPO_ROOT)
    failures += removals
    for line in removals + review:
        print(("FAIL " if line in removals else "NOTE ") + line)
    for line in a1_updates:
        print(f"A1-UPDATE {line}")

    head = run_suites(REPO_ROOT, evidence / "head")
    if args.base_results is not None:
        base = reused
    else:
        base_root = args.base_root or make_base(REPO_ROOT)
        try:
            base = run_suites(base_root, evidence / "base")
        finally:
            if args.base_root is None and not args.keep_base:
                remove_base(REPO_ROOT, base_root)
    failures += compare_suites(base, head)
    base_failures = sorted(label for label, result in base.items() if not result["passed"])
    for label in base_failures:
        print(f"BASE-FAIL {label}: exit {base[label]['exit']} at base (not required at head)")
    diagnostics = new_test_failures(base, head)
    for line in diagnostics:
        print(f"DIAGNOSTIC {line} (not part of the T20 gate)")

    (evidence / "result.json").write_text(json.dumps(
        {"test": TEST_ID, "evidence_class": "offline-utility", "base_commit": _rev(BASE), "head_commit": _rev("HEAD"),
         "base_source": base_source, "a12": a12, "head": head, "base": base,
         "base_failures": base_failures, "removed_tests": removals, "assertion_review": review,
         "a1_updated_tests": a1_updates,
         "diagnostic_new_test_failures": diagnostics,
         "failures": failures, "passed": not failures}, indent=1) + "\n", encoding="utf-8")
    for line in failures:
        print(f"FAIL {line}")
    print(f"{'PASS' if not failures else 'FAIL'} T20: {len(failures)} failure(s)")
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
