"""T26 helper (addition A1): what the skill guidance says about the human-login limit.

Audience: main, when it reads T26 against A1.

    uv run --frozen python -m packages.run_cli.acceptance.login_docs [--repo-root PATH] [--json]

For every file of A1's T26 set (``data/a1_rows.json``: the skills, their references and the
sign-in guides), and for every repository Markdown file a listed skill file links to, it
reports:

- whether ``LOGIN_TIMEOUT`` is named, with the lines that name it;
- every statement of a time limit it can find near words about logging in, signing in,
  consent or verification, each tagged ``10 minutes`` or ``other limit``.

It reports; it does not decide. A statement it lists may be about something else (a page or
command limit), and a limit phrased in a way it does not recognize is not listed. The exit
status is 0 whenever the report was written, 2 for a usage error.
"""
import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote

DATA_DIR = Path(__file__).resolve().parent / "data"
DEFAULT_REPO_ROOT = Path(__file__).resolve().parents[3]

_NUMBER_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
                 "nine": 9, "ten": 10, "fifteen": 15, "twenty": 20, "thirty": 30, "sixty": 60}
_DURATION = re.compile(
    r"\b(?:(?P<number>\d+(?:\.\d+)?|" + "|".join(_NUMBER_WORDS) + r")[\s-]?"
    r"(?P<unit>minutes?|mins?|seconds?|secs?|hours?|hrs?)"
    r"|(?P<short_number>\d+(?:\.\d+)?)(?P<short_unit>s|m|h))\b", re.IGNORECASE)
_LOGIN_WORDS = re.compile(
    r"log ?in|log-in|sign[\s-]?in|consent|verif|authori[sz]|human step|callback|oauth|challenge",
    re.IGNORECASE)
_UNIT_MINUTES = {"s": 1 / 60, "sec": 1 / 60, "second": 1 / 60, "m": 1, "min": 1, "minute": 1,
                 "h": 60, "hr": 60, "hour": 60}
_LINK = re.compile(r"\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")


def listed_files(repo_root: Path) -> list[tuple[str, str | None]]:
    """``(path, linked from)`` for A1's T26 files, its guides and the Markdown the skill files link to."""
    t26 = json.loads((DATA_DIR / "a1_rows.json").read_text(encoding="utf-8"))["t26"]
    found: dict[str, str | None] = {path: None for path in [*t26["files"], *t26["guides"]]}
    for path in t26["files"]:
        for target in linked_markdown(repo_root, path):
            found.setdefault(target, path)
    return list(found.items())


def linked_markdown(repo_root: Path, path: str) -> list[str]:
    """The repository Markdown files ``path`` links to, relative to the repository root."""
    file = repo_root / path
    if not file.is_file():
        return []
    targets = []
    for address in _LINK.findall(file.read_text(encoding="utf-8")):
        address = address.strip("<>")
        if "://" in address or address.startswith(("mailto:", "#")):
            continue
        target = unquote(address.split("#", 1)[0])
        if not target.endswith(".md"):
            continue
        resolved = (file.parent / target).resolve()
        try:
            relative = str(resolved.relative_to(repo_root.resolve()))
        except ValueError:
            continue
        if resolved.is_file() and relative not in targets:
            targets.append(relative)
    return targets


def minutes_of(number: str, unit: str) -> float:
    value = float(_NUMBER_WORDS.get(number.lower(), 0) or number)
    unit = unit.lower()
    unit = unit if unit in _UNIT_MINUTES else unit[:-1]
    return value * _UNIT_MINUTES.get(unit, 0)


def file_report(repo_root: Path, path: str, linked_from: str | None) -> dict:
    report = {"path": path, "linked_from": linked_from}
    file = repo_root / path
    if not file.is_file():
        return {**report, "exists": False}
    lines = file.read_text(encoding="utf-8").splitlines()
    names = [{"line": number, "text": line.strip()}
             for number, line in enumerate(lines, 1) if "LOGIN_TIMEOUT" in line]
    limits = []
    for number, line in enumerate(lines, 1):
        durations = list(_DURATION.finditer(line))
        if not durations:
            continue
        context = " ".join(lines[max(0, number - 2):number + 1])
        if not _LOGIN_WORDS.search(context):
            continue
        for match in durations:
            value = minutes_of(match.group("number") or match.group("short_number"),
                               match.group("unit") or match.group("short_unit"))
            ten = abs(value - 10) < 1e-9
            limits.append({"line": number, "limit": match.group(0), "kind": "10 minutes" if ten else "other limit",
                           "text": line.strip()})
    return {**report, "exists": True, "names_login_timeout": bool(names), "login_timeout_lines": names,
            "limit_statements": limits}


def report(repo_root: Path) -> list[dict]:
    return [file_report(repo_root, path, linked_from) for path, linked_from in listed_files(repo_root)]


def print_text(files: list[dict], out) -> None:
    for item in files:
        origin = f" (linked from {item['linked_from']})" if item["linked_from"] else ""
        if not item["exists"]:
            print(f"{item['path']}{origin}: MISSING", file=out)
            continue
        named = "names LOGIN_TIMEOUT" if item["names_login_timeout"] else "does not name LOGIN_TIMEOUT"
        other = sum(1 for statement in item["limit_statements"] if statement["kind"] == "other limit")
        print(f"{item['path']}{origin}: {named}; {other} other login-limit statement(s)", file=out)
        for line in item["login_timeout_lines"]:
            print(f"  LOGIN_TIMEOUT  {line['line']}: {line['text']}", file=out)
        for statement in item["limit_statements"]:
            print(f"  {statement['kind']:13}  {statement['line']}: [{statement['limit']}] {statement['text']}", file=out)


def main(argv=None, out=None) -> int:
    out = out or sys.stdout
    parser = argparse.ArgumentParser(prog="login_docs", description="List what A1's T26 files say about login limits.")
    parser.add_argument("--repo-root", type=Path, default=DEFAULT_REPO_ROOT, help="the tree to read")
    parser.add_argument("--json", action="store_true", help="print the listing as JSON")
    arguments = parser.parse_args(argv)
    repo_root = arguments.repo_root.resolve()
    if not repo_root.is_dir():
        parser.error(f"not a folder: {repo_root}")
    files = report(repo_root)
    if arguments.json:
        print(json.dumps({"repo_root": str(repo_root), "files": files}, ensure_ascii=False, indent=1), file=out)
    else:
        print_text(files, out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
