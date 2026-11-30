"""Access discovery for the live rows: which access exists, as yes or no only.

Audience: the orchestrator, before it asks the human which profiles to use for T14.

    uv run --frozen python -m packages.run_cli.acceptance.access_discovery [--dry-run]

Each access item of the plan's discovery table is checked with its local listing or status
command, submitted through ``run_cli``. None of these commands contacts a provider or opens
a sign-in. The answer recorded and printed for an item is ``yes`` or ``no`` and nothing
else: no alias, account identifier, path or command output is printed or written, and the
commands' output stays in the device job store. ``no`` also covers a command that failed
or did not finish within the wait limit.

Notion needs a second command per saved profile (its workspaces). That command names the
profile, so its text exists only in memory and in the job store.

Evidence: ``.dev/controlled-command-skills/acceptance/T14/access-discovery.json``.
Exit status: 0 when the discovery ran (whatever the answers), 2 for a usage error.
"""
import argparse
import datetime
import sys
from pathlib import Path

from packages.run_cli.acceptance import live_matrix

YES, NO = "yes", "no"


def _completed_zero(result) -> bool:
    return live_matrix.shape_fault(result) is None and result["status"] == "completed" and result["exit_code"] == 0


def _document(result) -> dict:
    return result["output"] if isinstance(result.get("output"), dict) else {}


def _maps(handle) -> bool:
    result = handle({"command": "bin/route-plan auth status --json"})
    return _completed_zero(result) and _document(result).get("status") == "enrolled"


def _google(handle) -> bool:
    result = handle({"command": "./bin/google profile list --source google"})
    if not _completed_zero(result):
        return False
    profiles = _document(result).get("profiles")
    if profiles is None and isinstance(result["output"], str):
        for line in result["output"].split("\n"):
            if line.startswith("profiles: "):
                profiles = live_matrix._json_or_none(line[len("profiles: "):])
    return isinstance(profiles, list) and bool(profiles)


def _slack(handle) -> bool:
    result = handle({"command": "./bin/slack status"})
    document = _document(result) if _completed_zero(result) else {}
    return document.get("configured") is True and document.get("saved_credentials") is True


def _notion_profiles(result) -> list[str]:
    output = result["output"]
    if isinstance(output, dict):
        return [name for name in output.get("profiles") or [] if isinstance(name, str)]
    lines = [line for line in output.split("\n")[1:] if line.strip()] if isinstance(output, str) else []
    return [line for line in lines if live_matrix.selection({"value": line}, "value")[0]]


def _notion(handle) -> bool:
    listing = handle({"command": "./bin/notion profile list --source notion"})
    if not _completed_zero(listing):
        return False
    for profile in _notion_profiles(listing):
        result = handle({"command": f"./bin/notion workspace list --source notion --profile {profile}"})
        if not _completed_zero(result):
            continue
        output = result["output"]
        if isinstance(output, dict):
            if output.get("workspaces"):
                return True
        elif isinstance(output, str) and any(
                ": " in line and " | " in line for line in output.split("\n")[2:]):
            return True
    return False


def _flight(source: str):
    def check(handle) -> bool:
        result = handle({"command": f"npm run flight -- profiles --source {source}"})
        output = result["output"] if _completed_zero(result) else ""
        return isinstance(output, str) and bool(output.strip()) and not output.startswith("No profiles configured")
    return check


def _hotel(source: str):
    def check(handle) -> bool:
        result = handle({"command": f"npm run hotel -- profiles --source {source}"})
        output = result["output"] if _completed_zero(result) else None
        return isinstance(output, list) and bool(output)
    return check


# (item, what "yes" means, discovery command as the plan lists it, check)
ITEMS = (
    ("maps_key", "readable", "bin/route-plan auth status --json", _maps),
    ("google_profile", "at least one exists", "./bin/google profile list --source google", _google),
    ("slack", "configured and saved credentials", "./bin/slack status", _slack),
    ("notion", "at least one profile and workspace",
     "./bin/notion profile list --source notion, then workspace list", _notion),
    *((f"flight_{name}", "at least one profile", f"npm run flight -- profiles --source {name}", _flight(name))
      for name in live_matrix.AIRLINES),
    *((f"hotel_{name}", "at least one profile", f"npm run hotel -- profiles --source {name}", _hotel(name))
      for name in live_matrix.HOTELS),
)


def discover(handle) -> dict[str, str]:
    """``{item: "yes" | "no"}`` for every access item."""
    answers = {}
    for item, _meaning, _command, check in ITEMS:
        try:
            answers[item] = YES if check(handle) else NO
        except Exception:  # an unreadable answer is "no"; nothing about it is recorded
            answers[item] = NO
    return answers


def main(argv=None, handle=None, stdout=None) -> int:
    stdout = stdout or sys.stdout
    parser = argparse.ArgumentParser(prog="access_discovery",
                                     description="Record which live access exists, as yes or no only.")
    parser.add_argument("--dry-run", action="store_true", help="run nothing; list the items and commands")
    parser.add_argument("--evidence-dir", type=Path, default=live_matrix.EVIDENCE_ROOT / "T14")
    args = parser.parse_args(argv)
    if args.dry_run:
        for item, meaning, command, _check in ITEMS:
            print(f"{item}: {meaning} <- {command}", file=stdout)
        return 0
    if handle is None:
        from packages.run_cli.backend import handle
    answers = discover(handle)
    path = live_matrix.write_evidence(args.evidence_dir, "access-discovery.json", {
        "head_commit": live_matrix.head_commit(),
        "recorded_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "access": answers})
    for item, meaning, _command, _check in ITEMS:
        print(f"{item} ({meaning}): {answers[item]}", file=stdout)
    print(f"Evidence: {path}", file=stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
