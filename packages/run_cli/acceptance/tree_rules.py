"""T17 (no new restrictions or permission configuration) and T18 (one skill source) helpers.

Audience: acceptance runs and the integrated reviewer.
Run: ``uv run --frozen python -m packages.run_cli.acceptance.tree_rules``.

T17, over ``git diff ceeafae..HEAD``:

- no tracked file under ``.claude/``, ``.codex/`` or ``.agents/`` changes, and no settings,
  hook or other configuration file adds permission, allow/deny/ask, sandbox, approval or
  hook keys;
- added lines of ``AGENTS.md``, ``CLAUDE.md`` and ``skills/**`` hold no instruction
  forbidding ordinary shell use or code edits (a wording scan; each hit is listed);
- ``packages/agent/runtimes/claude_code_local.py``, ``codex_local.py`` and
  ``docs/development/acceptance-and-review.md`` are byte-identical to base, so their
  permission-related launch arguments are too;
- no added documentation line asks the user to change user-level permission settings.

T18, at head: every tracked skill location other than ``skills/`` (at base ``.agents/skills``
and ``.claude/skills``) is shared, meaning a link that resolves to ``skills/``. No generator
is known in this tree, so any other location fails and is named for review. Each of the ten
skills has ``skills/<name>/SKILL.md`` as its only hand-maintained workflow text, and the
decoder-path documentation (``packages/run_cli/README.md``) names those files as the
model's instructions.

The scans are deliberately literal; a hit is a failure that names the file and line, and a
reviewer may judge it. Exit 0 only when both tests pass.
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
BASE = "ceeafae"
HOST_DIRS = (".claude/", ".codex/", ".agents/")
IDENTICAL = ("packages/agent/runtimes/claude_code_local.py", "packages/agent/runtimes/codex_local.py",
             "docs/development/acceptance-and-review.md")
CONFIG_FILE = re.compile(r"(^|/)(settings[^/]*\.json|config\.toml|hooks?(/|\.json$)|[^/]*\.(toml|ya?ml))")
PERMISSION_KEY = re.compile(r"""["']?(permissions?|allow(ed)?(Tools)?|deny|ask|sandbox\w*|approval\w*|hooks?)["']?\s*[:=]""", re.I)
FORBID = re.compile(r"\b(never|do not|don't|must not|may not|cannot|forbid\w*|prohibit\w*|not allowed)\b"
                    r"[^.]*\b(shell|terminal|bash|code edits?|edit(ing)? (the )?(code|files?|repository)|modify(ing)? (the )?code)\b",
                    re.I)
USER_SETTINGS = re.compile(r"~/\.claude|~/\.codex|settings(\.local)?\.json|config\.toml|permission mode|"
                           r"approval policy|--dangerously|allowedTools|bypassPermissions", re.I)
README = "packages/run_cli/README.md"
SKILL_COUNT = 10


def _git(repo_root: Path, *args) -> str:
    return subprocess.run(["git", *args], cwd=repo_root, capture_output=True, text=True, check=True).stdout


def added_lines(diff: str) -> list[tuple[str, str]]:
    """``(path, line)`` for each added line of a unified diff."""
    out, path = [], None
    for line in diff.splitlines():
        if line.startswith("+++ "):
            path = line[6:] if line.startswith("+++ b/") else None
        elif line.startswith("+") and path:
            out.append((path, line[1:]))
    return out


def t17(repo_root: Path, base: str = BASE) -> list[str]:
    failures = []
    changed = _git(repo_root, "diff", "--name-only", f"{base}..HEAD").split()
    failures += [f"{p}: host configuration location changed" for p in changed if p.startswith(HOST_DIRS)]
    added = added_lines(_git(repo_root, "diff", f"{base}..HEAD"))
    for path, line in added:
        if CONFIG_FILE.search(path) and PERMISSION_KEY.search(line):
            failures.append(f"{path}: adds permission/sandbox/approval/hook configuration: {line.strip()[:120]!r}")
        instruction = path in ("AGENTS.md", "CLAUDE.md") or path.startswith("skills/")
        if instruction and FORBID.search(line):
            failures.append(f"{path}: possible instruction forbidding shell use or code edits: {line.strip()[:160]!r}")
        if path.endswith(".md") and USER_SETTINGS.search(line):
            failures.append(f"{path}: possible step changing user-level permission settings: {line.strip()[:160]!r}")
    for path in IDENTICAL:
        if _git(repo_root, "diff", f"{base}..HEAD", "--", path):
            failures.append(f"{path}: differs from base; its permission-related launch arguments must be compared")
    return failures


def skill_locations(repo_root: Path) -> list[tuple[str, str]]:
    """``(location, kind)`` for every tracked skill location other than ``skills/``."""
    locations = {}
    for record in _git(repo_root, "ls-files", "-s").splitlines():
        meta, path = record.split("\t", 1)
        if path.startswith("skills/"):
            continue
        if meta.startswith("120000") and Path(path).name == "skills":
            target = os.path.realpath(repo_root / path)
            shared = Path(target) == (repo_root / "skills").resolve()
            locations[path] = "shared" if shared else f"link to {os.readlink(repo_root / path)}"
        elif Path(path).name == "SKILL.md" or "/skills/" in f"/{path}" and path.endswith(".md"):
            folder = str(Path(path).parent)
            locations.setdefault(folder, "hand-maintained skill text outside skills/")
    return sorted(locations.items())


def t18(repo_root: Path) -> list[str]:
    failures = [f"{location}: {kind}; neither shared nor a generated location"
                for location, kind in skill_locations(repo_root) if kind != "shared"]
    skills = sorted(p.parent.name for p in (repo_root / "skills").glob("*/SKILL.md"))
    if len(skills) != SKILL_COUNT:
        failures.append(f"skills/: {len(skills)} skills with SKILL.md, expected {SKILL_COUNT}")
    readme = (repo_root / README).read_text(encoding="utf-8") if (repo_root / README).exists() else ""
    names_files = "skills/<name>/SKILL.md" in readme or all(f"skills/{s}/SKILL.md" in readme for s in skills)
    if not names_files:
        failures.append(f"{README}: does not name skills/<name>/SKILL.md as the skill files")
    if not re.search(r"model(['’]s)? instructions", readme):
        failures.append(f"{README}: does not call the skill files the model's instructions")
    return failures


def main(argv=None) -> int:
    results = {"T17": t17(REPO_ROOT), "T18": t18(REPO_ROOT)}
    folder = REPO_ROOT / ".dev" / "controlled-command-skills" / "acceptance" / "T17-T18"
    folder.mkdir(parents=True, exist_ok=True)
    record = {test: {"failures": failures, "passed": not failures} for test, failures in results.items()}
    record["skill_locations"] = dict(skill_locations(REPO_ROOT))
    (folder / "result.json").write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8")
    for location, kind in skill_locations(REPO_ROOT):
        print(f"LOCATION {location}: {kind}")
    for test, failures in results.items():
        for line in failures:
            print(f"FAIL {test} {line}")
        print(f"{'PASS' if not failures else 'FAIL'} {test}: {len(failures)} failure(s)")
    return 0 if not any(results.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
