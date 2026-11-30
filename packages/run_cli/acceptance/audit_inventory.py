"""T01 inventory mapping audit: the supported-command listing against the frozen inventory.

Audience: acceptance runs and maintainers adding a command.
Run: ``uv run --frozen python -m packages.run_cli.acceptance.audit_inventory``.

The listing is obtained from its documented source, ``bin/run_cli --list``, and compared
with ``acceptance/data/inventory.json`` (baseline section 3) as baseline T01 states:

- listing entries correspond one-to-one to inventory IDs, other than MS-1, F-14, H-12, SU-4
  and HP-1 (the entries the frozen data marks ``in_listing: false``);
- each listing entry states the ID, the command words, the entry point and the class, and
  its parameters (name, required or optional, value or flag, numeric, enumeration, payload);
- for entries marked "each", the ``--source`` enumeration is exactly the listed providers;
- no EX command appears.

Where section 3 names no entry point for a launcher (place-info, route-plan, device-state),
the frozen data holds ``null`` and the listing's value is not compared. Evidence class:
``offline-utility``. Exit 0 only when no ID is missing, extra or mismatched.
"""
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
INVENTORY_FILE = Path(__file__).resolve().parent / "data" / "inventory.json"
TEST_ID = "T01"
NOT_LISTED = {"MS-1", "F-14", "H-12", "SU-4", "HP-1"}
PARAMETER_FIELDS = {"name": str, "required": bool, "kind": str, "numeric": (str, type(None)),
                    "enum": (list, type(None)), "payload": bool}
KINDS = {"flag", "value", "positional"}


def evidence_dir(repo_root: Path = REPO_ROOT) -> Path:
    path = repo_root / ".dev" / "controlled-command-skills" / "acceptance" / TEST_ID
    path.mkdir(parents=True, exist_ok=True)
    return path


def _normalize(command: str) -> str:
    """One spelling: ``./bin/NAME`` becomes ``bin/NAME``; whitespace collapsed."""
    words = command.split()
    if words and words[0].startswith("./bin/"):
        words[0] = words[0][2:]
    return " ".join(words)


def excluded_commands(exclusion: dict) -> list[list[str]]:
    """The word sequences one EX row names (``a|b`` alternatives and comma lists expanded)."""
    commands = []
    for part in exclusion["command"].split(","):
        words = _normalize(part.strip()).split()
        if words and "|" in words[-1]:
            commands.extend(words[:-1] + [choice] for choice in words[-1].split("|"))
        elif words:
            commands.append(words)
    return commands


def inventory_spelling(entry: dict) -> str:
    """The launcher and words section 3 gives, written as one command (``npm run X -- words``)."""
    launcher = entry["launcher"].split()
    words = list(entry["words"])
    if launcher[:2] == ["npm", "run"] and launcher[-1] == "--":
        launcher = launcher[:-1]
        return " ".join(launcher + (["--"] + words if words else []))
    return _normalize(" ".join(launcher + words))


def audit(listing: dict, inventory: dict) -> list[str]:
    """Return one failure line per missing, extra or mismatched ID (empty when T01 passes)."""
    failures = []
    expected = {e["id"]: e for e in inventory["entries"] if e["id"] not in NOT_LISTED}
    marked = {e["id"] for e in inventory["entries"] if not e["in_listing"]}
    if marked != NOT_LISTED:
        failures.append(f"frozen data: entries outside the listing are {sorted(marked)}, baseline says {sorted(NOT_LISTED)}")
    seen = {}
    for item in listing.get("commands", []):
        entry_id = item.get("id")
        if entry_id in seen:
            failures.append(f"{entry_id}: listed more than once")
        seen[entry_id] = item
    for entry_id in sorted(set(expected) - set(seen)):
        failures.append(f"{entry_id}: missing from the listing")
    for entry_id in sorted(set(seen) - set(expected)):
        failures.append(f"{entry_id}: extra listing entry (not an inventory ID that is listed)")
    for entry_id in sorted(set(seen) & set(expected)):
        failures.extend(f"{entry_id}: {problem}" for problem in _compare(seen[entry_id], expected[entry_id]))
    failures.extend(_excluded_present(listing, inventory["exclusions"]))
    return failures


def _compare(item: dict, entry: dict) -> list[str]:
    problems = []
    spellings = [_normalize(c) for c in item.get("command") or []]
    want = inventory_spelling(entry)
    if want not in spellings:
        problems.append(f"command words: listing {item.get('command')!r} does not state {want!r}")
    if entry["entry_point"] is not None and item.get("entry_point") != entry["entry_point"]:
        problems.append(f"entry point: listing {item.get('entry_point')!r}, inventory {entry['entry_point']!r}")
    if item.get("class") != entry["class"]:
        problems.append(f"class: listing {item.get('class')!r}, inventory {entry['class']!r}")
    if sorted(item.get("tags") or []) != sorted(entry["tags"]):
        problems.append(f"tags: listing {item.get('tags')!r}, inventory {entry['tags']!r}")
    if sorted(item.get("providers") or []) != sorted(entry["providers"]):
        problems.append(f"providers: listing {item.get('providers')!r}, inventory {entry['providers']!r}")
    parameters = item.get("parameters")
    if not isinstance(parameters, list):
        return problems + ["parameters: not stated"]
    for parameter in parameters:
        name = parameter.get("name") if isinstance(parameter, dict) else None
        for field, kind in PARAMETER_FIELDS.items():
            if not isinstance(parameter, dict) or field not in parameter or not isinstance(parameter[field], kind):
                problems.append(f"parameter {name!r}: field {field!r} missing or of the wrong type")
        if isinstance(parameter, dict) and parameter.get("kind") not in KINDS:
            problems.append(f"parameter {name!r}: kind {parameter.get('kind')!r} is not flag, value or positional")
    payload = any(isinstance(p, dict) and p.get("payload") for p in parameters)
    if payload != ("P" in entry["tags"]):
        problems.append(f"payload: listing declares payload={payload}, inventory tag P is {'P' in entry['tags']}")
    if entry["each"]:
        source = next((p for p in parameters if isinstance(p, dict) and p.get("name") == "--source"), None)
        if source is None:
            problems.append("--source: not stated for an 'each' entry")
        elif sorted(source.get("enum") or []) != sorted(entry["providers"]):
            problems.append(f"--source enumeration {source.get('enum')!r} is not exactly {entry['providers']!r}")
    return problems


def _excluded_present(listing: dict, exclusions: list[dict]) -> list[str]:
    written = [_normalize(c).split() for item in listing.get("commands", []) for c in item.get("command") or []]
    written += [_normalize(c).split() for c in listing.get("help_launchers", [])]
    failures = []
    for exclusion in exclusions:
        for words in excluded_commands(exclusion):
            hits = [w for w in written if w[:len(words)] == words
                    or (len(words) == 1 and w[:1] == words)]
            if hits:
                failures.append(f"{exclusion['id']}: excluded command {' '.join(words)!r} appears in the listing")
    return failures


def obtain_listing(repo_root: Path = REPO_ROOT) -> dict:
    done = subprocess.run([str(repo_root / "bin" / "run_cli"), "--list"], cwd=repo_root, capture_output=True,
                          text=True, stdin=subprocess.DEVNULL, timeout=120)
    if done.returncode != 0:
        raise RuntimeError(f"bin/run_cli --list exited {done.returncode}")
    return json.loads(done.stdout)


def main(argv=None) -> int:
    inventory = json.loads(INVENTORY_FILE.read_text(encoding="utf-8"))
    listing = obtain_listing()
    failures = audit(listing, inventory)
    expected = len([e for e in inventory["entries"] if e["id"] not in NOT_LISTED])
    record = {"test": TEST_ID, "evidence_class": "offline-utility", "source": "bin/run_cli --list",
              "listed": len(listing.get("commands", [])), "expected": expected,
              "not_listed": sorted(NOT_LISTED), "failures": failures, "passed": not failures}
    folder = evidence_dir()
    (folder / "listing.json").write_text(json.dumps(listing, indent=1) + "\n", encoding="utf-8")
    (folder / "result.json").write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8")
    for line in failures:
        print(f"FAIL {line}")
    print(f"{'PASS' if not failures else 'FAIL'} T01: {record['listed']} listing entries, "
          f"{expected} inventory IDs expected, {len(failures)} failure(s)")
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
