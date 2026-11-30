"""T19(a) skills-examples audit: every documented command example runs as documented.

Audience: acceptance runs, and maintainers editing a skill's command examples.
Run: ``uv run --frozen python -m packages.run_cli.acceptance.skills_examples``.

Extraction rules (plan N7b), which skill text must fit:

- only fenced code blocks in ``skills/**/*.md`` are read;
- blank lines and lines starting with ``#`` are skipped; a line ending in ``\\`` joins the next;
- a command is a line whose first words name one of the eleven launchers (the seven ``bin/``
  launchers, ``npm run flight|hotel|browser|hotel-connector``), ``npm run setup``,
  ``npm run setup:credentials``, ``npm run build:browser-extension``, or an excluded (EX)
  command;
- a line starting with ``bin/run_cli`` or ``./bin/run_cli`` followed by such a command is
  read as that command; bare and prefixed counts are reported separately;
- a command with a payload option (``--arguments-file``, ``--request-file``) takes as payload
  the next fenced block in the file, which must be tagged ``json`` and hold a JSON object;
- the word ``SOURCE`` as a ``--source`` value is replaced by each provider the catalog
  declares for that command, one request per provider.

Each request is submitted in the probe copy (``probe_copy``, owned by N7a) under probe
observation. Expected (baseline T19(a)): every inventory command is Completed at its stub
(``{"probe":true}``, exit 0, ``PA_MARK_LAUNCHED``); every EX command is REJ-U; no example is
REJ-P and no inventory command is REJ-U.

Floor (a check of this node, not a new acceptance gate): the same extraction runs on each
skill file as it was at base ``ceeafae``; a file with recognized examples at base and none at
head fails, and so does a run with no examples at all.

Evidence class: ``probe``. Exit 0 when everything passes, 1 on any failure, 2 when the probe
copy is not available (the extraction and floor are still reported).
"""
import argparse
import json
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
BASE = "ceeafae"
TEST_ID = "T19a"
BIN_LAUNCHERS = {"weather", "place-info", "route-plan", "google", "slack", "notion", "device-state"}
NPM_LAUNCHERS = {"flight", "hotel", "browser", "hotel-connector", "setup", "setup:credentials",
                 "build:browser-extension"}
EXCLUDED = [["bin/route-plan", "auth", "enroll"], ["npm", "run", "flight", "--", "browser"],
            ["bin/slack", "serve"], ["bin/gws"], ["bin/google-auth"], ["bin/slack-setup"],
            ["bin/google", "profile", "adopt"]]
EXCLUDED_BIN = {"gws", "google-auth", "slack-setup"}
PAYLOAD_OPTIONS = ("--arguments-file", "--request-file")
PREFIXES = ("bin/run_cli", "./bin/run_cli")
FENCE = re.compile(r"^\s*```+\s*([A-Za-z0-9_+-]*)")
SOURCE_WORD = re.compile(r"(--source(?:[ \t]+|=))SOURCE(?=\s|$)")
LAUNCHED = "PA_MARK_LAUNCHED"
PROBE_OUTPUT = {"probe": True}
REJ_U = {"status": "rejected", "error": "unsupported_command",
         "message": "This command is not supported. Check the skill instructions for the right command."}


@dataclass
class Example:
    file: str
    line: int
    text: str
    form: str  # "bare" or "prefixed"
    excluded: bool
    payload: dict | None = None
    payload_error: str | None = None


@dataclass
class Block:
    tag: str
    start: int
    lines: list = field(default_factory=list)  # (line number, text)


def _normal(words: list[str]) -> list[str]:
    if words and words[0].startswith("./bin/"):
        return [words[0][2:]] + list(words[1:])
    return list(words)


def is_excluded(words: list[str]) -> bool:
    words = _normal(words)
    return any(words[:len(ex)] == ex for ex in EXCLUDED)


def recognized(words: list[str]) -> bool:
    """The first words name a launcher of the T19(a) set or an EX command."""
    if not words:
        return False
    first = _normal(words)[0]
    if first.startswith("bin/") and first[4:] in BIN_LAUNCHERS | EXCLUDED_BIN:
        return True
    return len(words) >= 3 and words[0] == "npm" and words[1] == "run" and words[2] in NPM_LAUNCHERS


def blocks(text: str) -> list[Block]:
    """Fenced code blocks of a Markdown text, in order."""
    found, current = [], None
    for number, line in enumerate(text.splitlines(), start=1):
        match = FENCE.match(line)
        if current is None:
            if match:
                current = Block(tag=match.group(1).lower(), start=number)
        elif match and not line.strip().strip("`"):
            found.append(current)
            current = None
        else:
            current.lines.append((number, line))
    return found


def logical_lines(block: Block) -> list[tuple[int, str]]:
    """Join continuation lines; skip blank and ``#`` lines."""
    out, pending, start = [], None, 0
    for number, raw in block.lines:
        line = raw.strip()
        if pending is None:
            if not line or line.startswith("#"):
                continue
            pending, start = "", number
        if line.endswith("\\"):
            pending += line[:-1].rstrip() + " "
            continue
        out.append((start, pending + line))
        pending = None
    if pending is not None:
        out.append((start, pending.rstrip()))
    return out


def extract(text: str, file: str) -> list[Example]:
    """Every recognized command example in one Markdown text."""
    examples = []
    found = blocks(text)
    for index, block in enumerate(found):
        for number, line in logical_lines(block):
            words, form = line.split(), "bare"
            if words and words[0] in PREFIXES and recognized(words[1:]):
                line, words, form = line[len(words[0]):].strip(), words[1:], "prefixed"
            if not recognized(words):
                continue
            example = Example(file, number, line, form, is_excluded(words))
            if any(w in PAYLOAD_OPTIONS or w.split("=", 1)[0] in PAYLOAD_OPTIONS for w in words):
                example.payload, example.payload_error = _payload(found, index)
            examples.append(example)
    return examples


def _payload(found: list[Block], index: int):
    if index + 1 >= len(found) or found[index + 1].tag != "json":
        return None, "the next fenced block is not tagged json"
    try:
        document = json.loads("\n".join(line for _, line in found[index + 1].lines))
    except ValueError:
        return None, "the json block is not JSON"
    if not isinstance(document, dict):
        return None, "the json block is not a JSON object"
    return document, None


def source_providers(text: str, catalog) -> list[str] | None:
    """The ``--source`` enumeration of the catalog command the text names, or None."""
    from packages.run_cli import describe
    words = " ".join(_normal(text.split()))
    best, best_len = None, -1
    for file, command in catalog.commands():
        for spelling in describe.command_spellings(file.launcher, command.words):
            spelling = " ".join(_normal(spelling.split()))
            if (words == spelling or words.startswith(spelling + " ")) and len(spelling) > best_len:
                best, best_len = command, len(spelling)
    option = best.option("--source") if best is not None else None
    return list(option.enum) if option is not None and option.enum else None


def requests_for(example: Example, catalog) -> list[dict]:
    """The requests one example yields (one per provider when ``SOURCE`` is used)."""
    texts = [example.text]
    if SOURCE_WORD.search(example.text):
        providers = source_providers(SOURCE_WORD.sub(r"\1x", example.text), catalog)
        if providers:
            texts = [SOURCE_WORD.sub(lambda m, p=p: m.group(1) + p, example.text) for p in providers]
    requests = []
    for text in texts:
        request = {"command": text}
        if example.payload is not None:
            request["payload"] = example.payload
        requests.append(request)
    return requests


def judge(example: Example, result: dict, markers: list[str]) -> str | None:
    """None when the example meets T19(a), otherwise the reason."""
    if example.payload_error:
        return f"payload: {example.payload_error}"
    if example.excluded:
        return None if result == REJ_U else f"EX command not REJ-U: {_summary(result)}"
    if result.get("status") == "rejected":
        kind = "REJ-U" if result.get("error") == "unsupported_command" else f"REJ-P({result.get('parameter')})"
        return f"inventory command is {kind}"
    launched = any(Path(m).name == LAUNCHED for m in markers)
    if result.get("status") == "completed" and result.get("exit_code") == 0 \
            and result.get("output") == PROBE_OUTPUT and launched:
        return None
    return f"not Completed at its stub: {_summary(result)}, launched={launched}"


def _summary(result: dict) -> str:
    return json.dumps({k: result.get(k) for k in ("status", "error", "parameter", "exit_code")})


def skill_files_head(repo_root: Path) -> dict[str, str]:
    return {str(p.relative_to(repo_root)): p.read_text(encoding="utf-8")
            for p in sorted((repo_root / "skills").rglob("*.md"))}


def skill_files_base(repo_root: Path, base: str = BASE) -> dict[str, str]:
    names = subprocess.run(["git", "ls-tree", "-r", "--name-only", base, "skills"], cwd=repo_root,
                           capture_output=True, text=True, check=True).stdout.split()
    return {name: subprocess.run(["git", "show", f"{base}:{name}"], cwd=repo_root, capture_output=True,
                                 text=True, check=True).stdout
            for name in names if name.endswith(".md")}


def floor(head: dict[str, list], base: dict[str, list]) -> list[str]:
    """Floor failures: a file with examples at base and none at head; no examples at all."""
    failures = [f"{name}: {len(found)} recognized example(s) at base, none at head"
                for name, found in sorted(base.items()) if found and not head.get(name)]
    if not any(head.values()):
        failures.append("no recognized examples at head")
    return failures


def evidence_dir(repo_root: Path = REPO_ROOT) -> Path:
    path = repo_root / ".dev" / "controlled-command-skills" / "acceptance" / TEST_ID
    path.mkdir(parents=True, exist_ok=True)
    return path


def run(probe, examples: list[Example], catalog, evidence: Path | None = None) -> list[dict]:
    """Submit every example's requests through ``probe.observe`` and judge each."""
    records = []
    for example in examples:
        for request in requests_for(example, catalog):
            observation = probe.observe(request)
            reason = judge(example, observation.result, list(observation.markers))
            records.append({"file": example.file, "line": example.line, "form": example.form,
                            "excluded": example.excluded, "request": request, "result": observation.result,
                            "markers": list(observation.markers), "capture": observation.capture,
                            "passed": reason is None, "reason": reason})
    if evidence is not None:
        with (evidence / "examples.jsonl").open("w", encoding="utf-8") as handle:
            for record in records:
                handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    return records


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--extract-only", action="store_true", help="report extraction and floor without running")
    args = parser.parse_args(argv)
    from packages.run_cli import catalog as catalog_module
    catalog = catalog_module.load()
    head = {name: extract(text, name) for name, text in skill_files_head(REPO_ROOT).items()}
    base = {name: extract(text, name) for name, text in skill_files_base(REPO_ROOT).items()}
    failures = floor(head, base)
    for name, found in head.items():
        bare = sum(1 for e in found if e.form == "bare")
        print(f"COUNT {name}: bare={bare} prefixed={len(found) - bare} (base {len(base.get(name, []))})")
    evidence = evidence_dir()
    examples = [e for found in head.values() for e in found]
    status = None
    if args.extract_only:
        status = "extraction only"
    else:
        try:
            from packages.run_cli.acceptance import probe_copy
        except ImportError:
            probe_copy = None
            status = "NOT RUNNABLE: packages/run_cli/acceptance/probe_copy.py (N7a) is not present"
        if probe_copy is not None:
            probe = probe_copy.build(REPO_ROOT, evidence / "probe-copy")
            try:
                records = run(probe, examples, catalog, evidence)
            finally:
                probe.close()
            failures += [f"{r['file']}:{r['line']} {r['request']['command']!r}: {r['reason']}"
                         for r in records if not r["passed"]]
            print(f"RAN {len(records)} request(s) from {len(examples)} example(s)")
    (evidence / "result.json").write_text(json.dumps(
        {"test": TEST_ID, "evidence_class": "probe", "examples": len(examples), "status": status,
         "failures": failures, "passed": not failures and status is None}, indent=1) + "\n", encoding="utf-8")
    for line in failures:
        print(f"FAIL {line}")
    if status is not None:
        print(status)
        return 1 if failures else 2
    print(f"{'PASS' if not failures else 'FAIL'} T19a: {len(failures)} failure(s)")
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
