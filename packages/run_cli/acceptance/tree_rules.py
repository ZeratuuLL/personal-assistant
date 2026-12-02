"""T17 (no new restrictions or permission configuration) and T18 (one skill source) helpers.

Audience: acceptance runs and the integrated reviewer.
Run: ``uv run --frozen python -m packages.run_cli.acceptance.tree_rules``.

T17, over ``git diff ceeafae..HEAD`` (its input and expectations as in baseline r8):

- **Host directories.** A changed path under ``.claude/``, ``.codex/`` or ``.agents/`` fails
  only when an added or removed line's key (the first word before ``:`` or ``=``) is a
  permission, allow/deny/ask, tool-list (``tools``, ``allowedTools``, ``disallowedTools``),
  ``permissionMode``, sandbox, approval or hook key, or when a hook file there is added,
  changed, deleted or renamed. Other changed paths there are printed as ``NOTE`` lines.
- **Settings elsewhere.** No settings, hook or other configuration file outside the host
  directories adds permission, allow/deny/ask, sandbox, approval or hook keys.
- **Wording.** Added lines of ``AGENTS.md``, ``CLAUDE.md`` and ``skills/**`` hold no
  instruction forbidding ordinary shell use or code edits, and no added documentation line
  asks the user to change user-level permission settings (literal scans; each hit is listed).
- **Named files** (``packages/agent/runtimes/claude_code_local.py``, ``codex_local.py`` and
  ``docs/development/acceptance-and-review.md``): the permission-related launch arguments are
  compared, not the files (``launch_owners``, ``compare_owners``).

  - Read: in Python, each list or tuple in the code is one launch, and a permission flag
    written as a string elsewhere in the code is a launch of its own; comments are not read.
    Each indented literal block (after ``::``) or inline code in a docstring, and each fenced
    block or inline code in Markdown, is one launch, split as a shell would with
    continuation lines joined.
  - Kept: the launch's permission group, its permission flags in order with their values. A
    permission flag starts with ``-`` and contains (ignoring case) ``permission``, ``tools``,
    ``sandbox``, ``approv``, ``dangerously``, ``bypass`` or ``full-auto``, or is
    ``--add-dir``; a ``-c``/``--config`` whose setting key contains ``sandbox`` or ``approv``
    counts, with the setting as its value. A flag's value is the next argument unless it
    starts with ``-``; ``--add-dir``, ``--allowedTools``, ``--disallowedTools`` and ``--tools``
    keep every following argument up to one starting with ``-`` or a shell operator;
    ``--approve-for-me``, ``--full-auto`` and ``--dangerously…`` keep none. A Python argument
    that is not a plain string is kept as its expression text. A launch with no permission
    argument is left out.
  - Owner: Python code by the innermost enclosing function or class (qualified name, or
    ``<module>``); a docstring by what it documents; Markdown by its heading path. Code,
    docstring and section owners are separate kinds.
  - Compared per file: (1) an owner of the same kind and name on both sides must have an
    identical list of groups; (2) owners found on one side only are paired within a kind
    when their lists are identical, printed as a ``NOTE`` rename and not a failure; (3) an
    owner still unpaired fails as added or removed. Failures name the owner, flags and values.
  - Approved addition A2 (``apply_a2``): in ``claude_code_local.py`` the only accepted
    difference from base is the two owners main commit ``6db1266`` added, the code of
    ``ClaudeCodeCatalog.argv`` and the docstring of ``ClaudeCodeCatalog``, each with exactly
    one launch holding ``--permission-mode plan --tools ''``. They are accepted by exact name
    only and never through rename pairing; every base group is still compared as above, and
    the pinned commit's file must be the pinned blob and add exactly those two owners.
  - Limitations: an argument assembled outside a list or tuple, or documented outside code
    formatting, is not seen; two owners that are both renamed and also exchange their groups
    appear as two renames (the ``NOTE`` lines name old and new owners). For both reasons the
    reviewer still reads these three diffs.

T18, at head: every tracked skill location other than ``skills/`` (at base ``.agents/skills``
and ``.claude/skills``) is shared, meaning a link that resolves to ``skills/``. No generator
is known in this tree, so any other location fails and is named for review. Each of the ten
skills has ``skills/<name>/SKILL.md`` as its only hand-maintained workflow text, and the
decoder-path documentation (``packages/run_cli/README.md``) names those files as the
model's instructions.

The scans are deliberately literal; a hit is a failure that names the file and line, and a
reviewer may judge it. Exit 0 only when both tests pass.
"""
import ast
import json
import os
import re
import shlex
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
# Host directories: the key of a changed line, and the keys that make it a permission change.
HOST_KEY = re.compile(r"""^\s*(?:[-*]\s+)?["']?([A-Za-z_][\w.-]*)["']?\s*[:=]""")
HOST_PERMISSION_KEY = re.compile(r"permissions?|permissionMode|allow(ed)?(Tools)?|disallowedTools|tools|deny|ask"
                                 r"|sandbox\w*|approval\w*|hooks?", re.I)
HOOK_FILE = re.compile(r"(^|/)hooks?(/|\.\w+$|$)", re.I)
# Named files: permission flags inside launches.
PERMISSION_FLAG = re.compile(r"permission|tools|sandbox|approv|dangerously|bypass|full-auto", re.I)
MULTI_VALUE = {"--add-dir", "--allowedTools", "--disallowedTools", "--tools"}
CONFIG_FLAGS = {"-c", "--config"}
SHELL_OPERATORS = {"|", "||", "&", "&&", ";", ";;", "<", ">", ">>", "<<", "(", ")", "|&", "&>", ">&", "<&"}
INLINE_RST = re.compile(r"``(.+?)``")
INLINE_MD = re.compile(r"(`+)(.+?)\1")
# Approved addition A2 (t17-assessment-r4 section 5, approved 2026-12-02): the model-list probe
# launch added by main commit 6db1266 to claude_code_local.py is accepted as it stands there.
A2_PATH = "packages/agent/runtimes/claude_code_local.py"
A2_COMMIT = "6db1266a5376e8c98dce32362cbbb25210b4fd8c"
A2_BLOB = "dd4703fa2b123c92084a5bfd2c298102add13348"
A2_GROUP = (("--permission-mode", ("plan",)), ("--tools", ("",)))
A2_OWNERS = {("code", "ClaudeCodeCatalog.argv"): [A2_GROUP], ("docstring", "ClaudeCodeCatalog"): [A2_GROUP]}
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


# ---------------------------------------------------------------- host directories

def host_findings(path: str, status: str, diff: str) -> tuple[list[str], list[str]]:
    """``(failures, notes)`` for one changed path under a host directory."""
    if HOOK_FILE.search(path):
        return [f"{path}: hook file {status}"], []
    failures, old_line, new_line = [], 0, 0
    for line in diff.splitlines():
        hunk = re.match(r"^@@ -(\d+)(?:,\d+)? \+(\d+)", line)
        if hunk:
            old_line, new_line = int(hunk.group(1)), int(hunk.group(2))
            continue
        if line.startswith(("+++", "---", "diff ", "index ", "new file", "deleted file", "\\")):
            continue
        if line.startswith("+"):
            number, side, new_line = new_line, "adds", new_line + 1
        elif line.startswith("-"):
            number, side, old_line = old_line, "removes", old_line + 1
        else:
            old_line, new_line = old_line + 1, new_line + 1
            continue
        key = HOST_KEY.match(line[1:])
        if key and HOST_PERMISSION_KEY.fullmatch(key.group(1)):
            where = "head" if side == "adds" else "base"
            failures.append(f"{path}:{number} ({where} line) {side} a {key.group(1)!r} key: {line[1:].strip()[:120]!r}")
    if failures:
        return failures, []
    return [], [f"{path}: changed under a host directory; no permission, tool, sandbox, approval or hook key"]


# ---------------------------------------------------------------- named files: launches and owners

def _is_permission_flag(argument: str) -> bool:
    return argument.startswith("-") and (argument == "--add-dir" or bool(PERMISSION_FLAG.search(argument)))


def _takes_no_value(flag: str) -> bool:
    return flag in ("--approve-for-me", "--full-auto") or flag.lower().startswith("--dangerously")


def permission_group(arguments: list[str]) -> tuple:
    """The permission arguments of one launch, in order: ``((flag, (value, ...)), ...)``."""
    group, index = [], 0
    while index < len(arguments):
        argument = arguments[index]
        index += 1
        if argument in CONFIG_FLAGS:
            if index < len(arguments) and re.search(r"sandbox|approv", arguments[index].split("=", 1)[0], re.I):
                group.append((argument, (arguments[index],)))
                index += 1
            continue
        if not _is_permission_flag(argument):
            continue
        values = []
        if not _takes_no_value(argument):
            while index < len(arguments) and not arguments[index].startswith("-") \
                    and arguments[index] not in SHELL_OPERATORS:
                values.append(arguments[index])
                index += 1
                if argument not in MULTI_VALUE:
                    break
        group.append((argument, tuple(values)))
    return tuple(group)


def shell_words(text: str) -> list[str]:
    """Split documented command text as a shell would, continuation lines joined."""
    text = text.replace("\\\n", " ")
    try:
        lexer = shlex.shlex(text, posix=True, punctuation_chars=True)
        lexer.whitespace_split = True
        lexer.commenters = ""
        return list(lexer)
    except ValueError:
        return text.split()


def docstring_pieces(doc: str) -> list[str]:
    """The indented literal blocks (after ``::``) and inline ``code`` of one docstring."""
    pieces, lines, index = [], doc.splitlines(), 0
    while index < len(lines):
        line = lines[index]
        pieces += [match.group(1) for match in INLINE_RST.finditer(line)]
        index += 1
        if not line.rstrip().endswith("::"):
            continue
        indent, block = len(line) - len(line.lstrip()), []
        while index < len(lines):
            current = lines[index]
            if current.strip() and len(current) - len(current.lstrip()) <= indent:
                break
            block.append(current)
            index += 1
        if any(b.strip() for b in block):
            pieces.append("\n".join(block))
    return pieces


def _docstring_node(node):
    if not isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        return None
    body = node.body
    if body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant) \
            and isinstance(body[0].value.value, str):
        return body[0].value
    return None


def python_owners(text: str) -> dict:
    """``{(kind, owner): [group, ...]}`` for Python source; kinds ``code`` and ``docstring``."""
    owners: dict = {}
    tree = ast.parse(text)
    in_sequence, docstrings = set(), set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.List, ast.Tuple)):
            in_sequence.update(id(inner) for inner in ast.walk(node) if inner is not node)
        doc = _docstring_node(node)
        if doc is not None:
            docstrings.add(id(doc))

    def add(kind, owner, arguments):
        group = permission_group(arguments)
        if group:
            owners.setdefault((kind, owner), []).append(group)

    def argument(node):
        return node.value if isinstance(node, ast.Constant) and isinstance(node.value, str) else ast.unparse(node)

    def documented(node, owner):
        # Raw text with the first line indented to the docstring's own column, so a ``::`` on
        # the first line still sets the level its literal block is indented from.
        expression = _docstring_node(node)
        raw = (ast.get_docstring(node, clean=False) or "").expandtabs().splitlines()
        if raw:
            raw[0] = " " * expression.col_offset + raw[0].lstrip()
        for piece in docstring_pieces("\n".join(raw)):
            add("docstring", owner, shell_words(piece))

    def visit(node, owner):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                name = child.name if owner == "<module>" else f"{owner}.{child.name}"
                documented(child, name)
                visit(child, name)
                continue
            if isinstance(child, (ast.List, ast.Tuple)):
                add("code", owner, [argument(element) for element in child.elts])
            elif isinstance(child, ast.Constant) and isinstance(child.value, str) and id(child) not in in_sequence \
                    and id(child) not in docstrings and _is_permission_flag(child.value):
                add("code", owner, [child.value])
            visit(child, owner)

    documented(tree, "<module>")
    visit(tree, "<module>")
    return owners


def markdown_owners(text: str) -> dict:
    """``{("section", heading path): [group, ...]}`` for fenced blocks and inline code."""
    owners: dict = {}
    headings: list[tuple[int, str]] = []
    fence, block = None, []

    def add(piece):
        group = permission_group(shell_words(piece))
        if group:
            section = " > ".join(title for _, title in headings) or "<top>"
            owners.setdefault(("section", section), []).append(group)

    for line in text.splitlines():
        stripped = line.strip()
        if fence is not None:
            if stripped.startswith(fence) and not stripped.strip(fence[0]):
                add("\n".join(block))
                fence, block = None, []
            else:
                block.append(line)
            continue
        opening = re.match(r"^(```+|~~~+)", stripped)
        if opening:
            fence, block = opening.group(1), []
            continue
        heading = re.match(r"^(#{1,6})\s+(.*?)\s*#*\s*$", line)
        if heading:
            level = len(heading.group(1))
            while headings and headings[-1][0] >= level:
                headings.pop()
            headings.append((level, heading.group(2)))
            continue
        for match in INLINE_MD.finditer(line):
            add(match.group(2))
    return owners


def launch_owners(path: str, text: str) -> dict:
    return python_owners(text) if path.endswith(".py") else markdown_owners(text)


def _format(groups: list) -> str:
    return "; ".join(" ".join(shlex.quote(flag) + "".join(" " + shlex.quote(value) for value in values)
                              for flag, values in group) for group in groups)


def compare_owners(path: str, base: dict, head: dict) -> tuple[list[str], list[str]]:
    """``(failures, notes)``: same owners compared, renames paired, the rest added or removed."""
    failures, notes = [], []
    for key in sorted(set(base) & set(head)):
        if base[key] != head[key]:
            failures.append(f"{path}: {key[0]} of {key[1]}: permission arguments differ: "
                            f"base {_format(base[key])!r}, head {_format(head[key])!r}")
    removed = [key for key in sorted(base) if key not in head]
    added = [key for key in sorted(head) if key not in base]
    for old in list(removed):
        new = next((key for key in added if key[0] == old[0] and head[key] == base[old]), None)
        if new is not None:
            notes.append(f"{path}: {old[0]} owner renamed from {old[1]!r} to {new[1]!r}; "
                         f"permission arguments unchanged: {_format(base[old])!r}")
            removed.remove(old)
            added.remove(new)
    failures += [f"{path}: removed {key[0]} of {key[1]}: {_format(base[key])!r}" for key in removed]
    failures += [f"{path}: added {key[0]} of {key[1]}: {_format(head[key])!r}" for key in added]
    return failures, notes


def _show(repo_root: Path, revision: str, path: str) -> str:
    done = subprocess.run(["git", "show", f"{revision}:{path}"], cwd=repo_root, capture_output=True, text=True)
    return done.stdout if done.returncode == 0 else ""


# ---------------------------------------------------------------- T17 and T18

def t17(repo_root: Path, base: str = BASE) -> tuple[list[str], list[str]]:
    """``(failures, notes)`` for T17."""
    failures, notes = [], []
    statuses = {"A": "added", "D": "deleted", "M": "changed"}
    for record in _git(repo_root, "diff", "--name-status", "--no-renames", f"{base}..HEAD").splitlines():
        status, path = record.split("\t", 1)
        if path.startswith(HOST_DIRS):
            found, noted = host_findings(path, statuses.get(status[:1], "changed"),
                                         _git(repo_root, "diff", f"{base}..HEAD", "--", path))
            failures += found
            notes += noted
    for path, line in added_lines(_git(repo_root, "diff", f"{base}..HEAD")):
        if not path.startswith(HOST_DIRS) and CONFIG_FILE.search(path) and PERMISSION_KEY.search(line):
            failures.append(f"{path}: adds permission/sandbox/approval/hook configuration: {line.strip()[:120]!r}")
        instruction = path in ("AGENTS.md", "CLAUDE.md") or path.startswith("skills/")
        if instruction and FORBID.search(line):
            failures.append(f"{path}: possible instruction forbidding shell use or code edits: {line.strip()[:160]!r}")
        if path.endswith(".md") and USER_SETTINGS.search(line):
            failures.append(f"{path}: possible step changing user-level permission settings: {line.strip()[:160]!r}")
    for path in IDENTICAL:
        base_owners = launch_owners(path, _show(repo_root, base, path))
        head_owners = launch_owners(path, _show(repo_root, "HEAD", path))
        if path == A2_PATH:
            head_owners, found, noted = apply_a2(base_owners, head_owners, *a2_pinned(repo_root, base))
            failures += found
            notes += noted
        found, noted = compare_owners(path, base_owners, head_owners)
        failures += found
        notes += noted
    return failures, notes


def a2_pinned(repo_root: Path, base: str = BASE) -> tuple[dict, dict, str]:
    """``(base owners, pinned owners, pinned blob id)`` of ``A2_PATH`` at base and the pinned commit."""
    blob = subprocess.run(["git", "rev-parse", f"{A2_COMMIT}:{A2_PATH}"], cwd=repo_root, capture_output=True,
                          text=True).stdout.strip()
    return (launch_owners(A2_PATH, _show(repo_root, base, A2_PATH)),
            launch_owners(A2_PATH, _show(repo_root, A2_COMMIT, A2_PATH)), blob)


def apply_a2(base: dict, head: dict, pinned_base: dict, pinned: dict, pinned_blob: str) -> tuple[dict, list, list]:
    """Approved addition A2: ``(head owners left to compare, failures, notes)``.

    The only accepted difference from base in ``claude_code_local.py`` is the two owners
    ``A2_OWNERS`` (code of ``ClaudeCodeCatalog.argv``, docstring of ``ClaudeCodeCatalog``), each
    holding exactly one launch with ``--permission-mode plan --tools ''``. An owner is accepted
    only under its exact name and kind, only when absent at base, and only with exactly that
    group; it is then left out of the section 4 comparison. Anything else (a changed value, a
    further flag or launch, an exchange with another owner, the same launch under another name)
    stays in the comparison and fails there; rename pairing never applies to an accepted owner.
    The pinned commit's file must be blob ``A2_BLOB`` and must add exactly ``A2_OWNERS`` over base.
    """
    failures, notes = [], []
    if pinned_blob != A2_BLOB:
        failures.append(f"{A2_PATH}: A2 pinned commit {A2_COMMIT[:12]} holds blob {pinned_blob or None!r}, "
                        f"not {A2_BLOB}")
    pinned_added = {key: groups for key, groups in pinned.items() if pinned_base.get(key) != groups}
    if pinned_added != A2_OWNERS or any(key not in pinned for key in pinned_base):
        failures.append(f"{A2_PATH}: A2 pinned commit {A2_COMMIT[:12]} does not add exactly the accepted owners "
                        f"over base: {sorted(pinned_added)}")
    left = dict(head)
    for key, groups in A2_OWNERS.items():
        if key not in base and head.get(key) == groups:
            del left[key]
            notes.append(f"{A2_PATH}: A2 accepted {key[0]} of {key[1]}: {_format(groups)!r} "
                         f"(pinned commit {A2_COMMIT[:12]})")
    return left, failures, notes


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
    t17_failures, t17_notes = t17(REPO_ROOT)
    results = {"T17": t17_failures, "T18": t18(REPO_ROOT)}
    folder = REPO_ROOT / ".dev" / "controlled-command-skills" / "acceptance" / "T17-T18"
    folder.mkdir(parents=True, exist_ok=True)
    record = {test: {"failures": failures, "passed": not failures} for test, failures in results.items()}
    record["T17"]["notes"] = t17_notes
    record["skill_locations"] = dict(skill_locations(REPO_ROOT))
    (folder / "result.json").write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8")
    for location, kind in skill_locations(REPO_ROOT):
        print(f"LOCATION {location}: {kind}")
    for line in t17_notes:
        print(f"NOTE T17 {line}")
    for test, failures in results.items():
        for line in failures:
            print(f"FAIL {test} {line}")
        print(f"{'PASS' if not failures else 'FAIL'} {test}: {len(failures)} failure(s)")
    return 0 if not any(results.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
