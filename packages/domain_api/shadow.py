"""The shadow of each hotel call, and the report that compares the two (validation only).

A tool server started with ``--shadow-run RUN`` answers every call as usual. After a hotel call that
read IHG, Hilton or Marriott, the same command runs once more against the test installation, whose
tabs stay hidden, and its response is kept beside the real one. The real response never depends on
it: a shadow's failure is only recorded here. A later call for a source waits until that source's
running shadow has ended, so the two never read one site at once and each shadow finds what the
earlier ones saved.

``python -m packages.domain_api.shadow report RUN`` waits for the shadows of the calls made so far and
prints every difference, with no tolerance, and whether the shadow was proven hidden.

Private run record, ``<application folder>/runs/shadow/RUN/``: ``calls.jsonl`` (one line per real call,
written before its answer is returned), ``NNN-shadow.json`` (what its shadow returned),
``NNN-proof.jsonl`` (what the harness wrote about the shadow's tabs, hotel-harness/src/shadow.ts) and
``<call id>-page-text.jsonl`` (the whole page text of each details extraction of either call,
hotel-harness/src/layers/hotel-info.ts).
"""
import argparse
import datetime
import difflib
import itertools
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from collections import Counter
from pathlib import Path

from ..device_state.files import device_root, private_directory, read_private, write_json
from . import dispatch, errors, execute, request_trace, trace
from .browser_installation import BrowserInstallation

CHAINS = ("ihg", "hilton", "marriott")
# The site refused the read or asked for verification: it is not read again.
BLOCKED_CODES = ("ACCESS_DENIED", "VERIFICATION_REQUIRED")
NOT_IN_FRONT = ("front", "presented", "detached", "replaced", "childFront")
PRINTED_VALUE_LIMIT = 2_000
READ_TEXT_LIMIT = 2_000     # characters the hotel readers take of one page element
ABSENT = object()


def _now(seconds_ago: float = 0) -> str:
    now = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(seconds=seconds_ago)
    return now.isoformat(timespec="milliseconds")


def _folder(run_id: str) -> Path:
    if not trace.is_call_id(run_id):
        raise ValueError("a run ID is letters, digits, - and _")
    return request_trace.directory().parent / "shadow" / run_id


def _chains(arguments) -> set:
    """The chains a call's arguments name; they may not be validated yet."""
    accounts = arguments.get("accounts") if isinstance(arguments, dict) else None
    named = [account.get("source") for account in accounts if isinstance(account, dict)] if isinstance(accounts, list) else []
    return {source for source in CHAINS if source in named}


class Shadow:
    """The shadows of one tool server."""

    def __init__(self, run_id: str):
        self._folder = _folder(run_id)
        connection = json.loads(read_private(device_root() / "browser-bridge-test" / "connection.json"))
        self._extension_id = BrowserInstallation(connection["extensionId"]).extension_id
        if not self._folder.exists():  # a new run starts from nothing an earlier one saved
            for cache in (device_root() / "browser-profiles").glob(f"*/*/.hotel-cache/joint/{self._extension_id}"):
                shutil.rmtree(cache)
            private_directory(self._folder, boundary=self._folder.parent)
        os.environ["PA_SHADOW_RUN"] = str(self._folder)  # both arms' commands keep their page text there
        commit = subprocess.run(["git", "describe", "--always", "--dirty", "--abbrev=40", "--exclude=*"], cwd=execute.REPO_ROOT,
                                capture_output=True, text=True, check=True).stdout.strip()
        self._server = {"checkout": str(execute.REPO_ROOT), "commit": commit, "server_pid": os.getpid()}
        self._lock, self._closed = threading.RLock(), False
        self._active: dict = {}     # each running shadow -> an event set when its result is written
        self._threads: list = []    # (sources, thread)

    def wait_for(self, arguments) -> None:
        """Wait until no shadow of a source these arguments name is running."""
        sources = _chains(arguments)
        for named, thread in list(self._threads):
            if named & sources:
                thread.join()

    def follow(self, call, arguments, response) -> None:
        """Record a settled real call and start its shadow. Never raises: the answer is the caller's."""
        shadow_id = trace.call_id_for()
        try:
            request = call._request  # none when the call was refused before any command ran
            if request is None or request.tool != "hotel" or not _chains(arguments):
                return
            record = {"arguments": arguments, "response": response, "call_id": call.call_id,
                      "started": _now(time.monotonic() - call._started), "ended": _now(), "shadow_call_id": shadow_id,
                      **self._server}
            if blocked := _blocked(response):
                record["not_run"] = f"the site refused the visible read ({blocked})"
            elif response.get("error") == errors.STOPPED_CODE:
                record["not_run"] = "the visible call was stopped"
            with self._lock:
                calls = self._folder / "calls.jsonl"
                number = len(_lines(calls)) + 1
                descriptor = os.open(calls, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
                with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                    stream.write(json.dumps(record, ensure_ascii=False) + "\n")
                if "not_run" not in record:
                    thread = threading.Thread(target=self._run, args=(request, number, shadow_id), daemon=True)
                    self._threads.append((_chains(arguments), thread))
                    thread.start()
        except Exception as error:
            trace.record(shadow_id, error)

    def _run(self, request, number: int, shadow_id: str) -> None:
        record, ended, child = {"started": _now()}, threading.Event(), None
        try:
            command = request.definition.command(request.operation, request.arguments)
            words = [*command.words, "--installation", "test", "--extension-id", self._extension_id,
                     "--shadow", str(self._folder / f"{number:03}-proof.jsonl")]
            with self._lock:
                if self._closed:
                    record["failure"] = "the tool server ended"
                    return
                child = execute.start(words, command.payload, None, call_id=shadow_id, effect=request.effect,
                                      readiness=request.definition.readiness)
                self._active[child] = ended
            response = dispatch._shape(request, child.wait(), shadow_id)
            if response.get("error") == errors.STOPPED_CODE:  # by the server as it ended, not an answer to compare
                record["failure"] = "the tool server ended"
            else:
                record["response"] = response
        except Exception as error:
            trace.record(shadow_id, error)
            record["failure"] = type(error).__name__
        finally:
            try:
                write_json(self._folder / f"{number:03}-shadow.json", {**record, "ended": _now()})
            finally:
                self._active.pop(child, None)
                ended.set()

    def close(self) -> list:
        """Start no more shadows; return the running ones, each with its event, for the server to stop."""
        with self._lock:
            self._closed = True
            return list(self._active.items())


def _codes(response) -> list:
    """The failure codes of a response: its own and each section's."""
    if not isinstance(response, dict):
        return []
    body = response.get("data", response.get("partial"))
    sections = body.get("sections", []) if isinstance(body, dict) else []
    return [response.get("error"), *((section.get("failure") or {}).get("code") for section in sections)]


def _blocked(response) -> str | None:
    return next((code for code in _codes(response) if code in BLOCKED_CODES), None)


def _lines(path: Path) -> list:
    # Split at the line feed only: page text may hold other line separators.
    return [json.loads(line) for line in path.read_text(encoding="utf-8").split("\n") if line] if path.exists() else []


def differences(visible, hidden, path=()):
    """Every field that is not exactly equal, as ``(path, visible, hidden)``.

    A path holds object keys and, for a list item, ``(index, name)`` with the item's own name if any.
    """
    if isinstance(visible, dict) and isinstance(hidden, dict):
        for key in [*visible, *(key for key in hidden if key not in visible)]:
            yield from differences(visible.get(key, ABSENT), hidden.get(key, ABSENT), (*path, key))
    elif isinstance(visible, list) and isinstance(hidden, list):
        for index in range(max(len(visible), len(hidden))):
            pair = [items[index] if index < len(items) else ABSENT for items in (visible, hidden)]
            yield from differences(*pair, (*path, (index, _name(pair[0]) or _name(pair[1]))))
    elif ABSENT in (visible, hidden) or json.dumps(visible) != json.dumps(hidden):  # 1, 1.0 and true are not equal
        yield path, visible, hidden


def _name(item) -> str | None:
    named = (item.get(key) for key in ("name", "label", "room", "hotel", "source")) if isinstance(item, dict) else ()
    return next((value for value in named if isinstance(value, str)), None)


def unproven(proof: list, sources: list) -> list[str]:
    """Why the shadow's tabs are not proven hidden for their whole life; empty when they are."""
    opened = [line.get("grant") for line in proof if line.get("event") == "grant-open"]
    closes = [line for line in proof if line.get("event") == "grant-close"]
    failed = []
    if len(sources) != 1:  # the proof does not say which source a tab belonged to
        failed.append("the call read several sources")
    if not opened:
        failed.append("no grant was opened")
    if sorted(map(str, opened)) != sorted(str(line.get("grant")) for line in closes):
        failed.append("a grant has no matching close record")
    if opened and not any(line.get("requested") for line in closes):
        failed.append("no tab was created")
    for line in closes:
        requested, hidden = line.get("requested"), line.get("hidden")
        if line.get("cleanup") != "confirmed":
            failed.append(f"cleanup = {line.get('cleanup')}")
        if hidden is None and requested == 0:  # a grant that asked for no tab has nothing to report
            continue
        hidden = hidden or {}
        if not requested == hidden.get("created") == hidden.get("removed"):
            failed.append(f"requested = {requested}, created = {hidden.get('created')}, removed = {hidden.get('removed')}")
        failed += [f"{key} = {hidden.get(key)}" for key in NOT_IN_FRONT if hidden.get(key) != 0]
        if hidden.get("complete") is not True:
            failed.append("the record of the tabs is incomplete")
    return failed


def by_source(found: list, sources: list) -> dict:
    """The differences of each source's section; with several sources, the rest under ``whole call``."""
    groups = {source: [] for source in sources}
    for difference in found:
        path = difference[0]
        section = path[2][0] if len(path) > 2 and path[1] == "sections" else None
        if len(sources) == 1:
            source = sources[0]
        else:
            source = "whole call" if section is None or section >= len(sources) else sources[section]
        groups.setdefault(source, []).append(difference)
    return groups


def render(run_id: str, calls: list) -> str:
    """The report: the answer for each call and source first, then each call's evidence.

    Each call is its ``calls.jsonl`` record with ``shadow`` (its result, or None), ``proof`` (its proof
    lines), ``page_text`` (each arm's extraction trace records), ``reads`` (the counts of each arm's
    section reads) and ``texts`` (each arm's page texts, in extraction order) added.
    """
    answer, details = [], []
    for number, call in enumerate(calls, 1):
        arguments, shadow = call["arguments"], call["shadow"] or {}
        sources = [account["source"] for account in arguments["accounts"]]
        title = f"{number}. {arguments['view']}"
        details += ["", f"CALL {title}, {', '.join(sources)}", f"arguments: {_value(arguments)}",
                    f"checkout: {call['checkout']} at {call['commit']}", f"visible: {_arm(call, call['call_id'])}"]
        if "response" not in shadow:
            reason = call.get("not_run") or f"the shadow did not finish: {shadow.get('failure', 'the tool server ended')}"
            answer += [f"{title}, {source}: NOT COMPARED: {reason}" for source in sources]
            details.append(f"hidden: no response: {reason}")
            continue
        failed = unproven(call["proof"], [source for source in sources if source in CHAINS])
        verdict = "NOT proven hidden: " + "; ".join(failed) if failed else "shadow proven hidden"
        stops = [line["at"] for line in call["proof"] if line.get("event") == "stopped"]
        blocked, error = _blocked(shadow["response"]), shadow["response"].get("error")
        note = "".join([f"; the shadow stopped at {stop}" for stop in stops]
                       + ([f"; the site refused the hidden read ({blocked})"] if blocked
                          else [f"; the hidden read failed ({error})"] if error else []))
        found = list(differences(call["response"], shadow["response"]))
        for source, group in by_source(found, sources).items():
            fields = Counter(next((str(part) for part in reversed(path) if isinstance(part, str)), "response") for path, _, _ in group)
            count = f"{len(group)} difference{'' if len(group) == 1 else 's'}"
            tally = f" ({', '.join(f'{field} {times}' for field, times in fields.most_common())})" if group else ""
            answer.append(f"{title}, {source}: {'DIFFERENT' if group else 'MATCH'}, {count}{tally}; {verdict}{note}")
        details += [f"hidden: {_arm(shadow, call['shadow_call_id'])}; started {_seconds(call['ended'], shadow['started'])} after the visible call ended",
                    f"hidden proof: {verdict}{note}", *_page_text(call["page_text"]),
                    *(_text_lines(call) if arguments["view"] == "details" else []), f"differences: {len(found)}"]
        for path, visible, hidden in found:
            key = next((part for part in reversed(path) if isinstance(part, str)), "")
            apart = f" ({_seconds(visible, hidden)} apart)" if key == "observedAt" and ABSENT not in (visible, hidden) else ""
            details += [f"  {_path(path)}{apart}", f"    visible: {_value(visible, key)}", f"    hidden:  {_value(hidden, key)}"]
    return "\n".join([f"Shadow run {run_id}: {len(calls)} call{'' if len(calls) == 1 else 's'}", "", "RESULT", *answer, *details])


def _arm(record: dict, call_id: str) -> str:
    response = record["response"]
    outcome = response["status"] if response["status"] == "ok" else f"{response['status']} {response.get('error')}"
    return f"{outcome}; call {call_id}; {record['started']} to {record['ended']} ({_seconds(record['started'], record['ended'])})"


def _seconds(start: str, end: str) -> str:
    return f"{(datetime.datetime.fromisoformat(end) - datetime.datetime.fromisoformat(start)).total_seconds():.1f} s"


def _page_text(arms: list) -> list[str]:
    """What each arm's extraction records say (hotel-harness/src/layers/hotel-info.ts): `cause` is the
    page text's digest, `dur` the time the extraction took."""
    if not any(arms):
        return []
    if not all(arms):
        return [f"page text behind `information`: not compared, no extraction recorded for {'hidden' if arms[0] else 'visible'}"]
    visible, hidden = (sorted(str(record.get("cause")) for record in arm) for arm in arms)
    times = ["/".join(f"{record.get('dur', 0) / 1000:.1f}" for record in arm) for arm in arms]
    return [f"page text behind `information`: {'identical' if visible == hidden else 'not identical'}; "
            f"extraction seconds: visible {times[0]}, hidden {times[1]}"]


def _text_lines(call: dict) -> list[str]:
    """Each captured page's size in both arms, then every line, in order, that is not in both.

    The captures do not name their hotel, so pages are paired by extraction order only.
    """
    files = [f"{call[key]}-page-text.jsonl" for key in ("call_id", "shadow_call_id")]
    pages = [[text.split("\n") for text in arm] for arm in call["texts"]]
    printed = [f"sections read, {arm}: " + ", ".join(f"{key} {value}" for key, value in counts.items())
               for arm, reads in zip(("visible", "hidden"), call["reads"]) for counts in reads]
    if not any(pages):
        return [*printed, "page text lines: not captured for either call, so the same input is not established"]
    if max(map(len, pages)) > 1:
        printed.append("page text lines: several pages, numbered by extraction order; the same number may be another hotel")
    for index in range(max(map(len, pages))):
        arms = [arm[index] if index < len(arm) else None for arm in pages]
        sizes = []
        for arm, lines in zip(("visible", "hidden"), arms):
            cut = [str(at) for at, line in enumerate(lines or [], 1) if len(line) == READ_TEXT_LIMIT]
            sizes.append(f"{arm} not captured" if lines is None else
                         f"{arm} {len(lines)} lines, {len(chr(10).join(lines))} characters"
                         + (f" (at the {READ_TEXT_LIMIT}-character read limit: line {', '.join(cut)})" if cut else ""))
        if None in arms:
            printed.append(f"page text {index + 1}: {'; '.join(sizes)}; the same input is not established")
            continue
        found = [pair for tag, a, b, c, d in difflib.SequenceMatcher(None, *arms, autojunk=False).get_opcodes() if tag != "equal"
                 for pair in itertools.zip_longest(range(a, b), range(c, d))]
        printed.append(f"page text {index + 1}: {'; '.join(sizes)}; {f'differing lines: {len(found)}' if found else 'every line identical'}")
        for pair in found:
            printed.append(f"  line {' / '.join('none' if at is None else str(at + 1) for at in pair)} (visible / hidden)")
            for arm, lines, at, file in zip(("visible:", "hidden: "), arms, pair, files):
                value = ABSENT if at is None else lines[at]
                printed.append(f"    {arm} {_value(value, whole=f'{file}, page {index + 1}')}")
    return printed


def _path(path) -> str:
    text = "".join(f".{part}" if isinstance(part, str) else f"[{part[0]}{f' {json.dumps(part[1], ensure_ascii=False)}' if part[1] else ''}]"
                   for part in path)
    return trace.redact(text.removeprefix(".")) or "response"


def _value(value, key: str = "", whole: str = "the run record") -> str:
    if value is ABSENT:
        return "(absent)"
    text = json.dumps(trace.redact({key: value})[key], ensure_ascii=False)
    return text if len(text) <= PRINTED_VALUE_LIMIT else f"{text[:PRINTED_VALUE_LIMIT]}… ({len(text)} characters; whole in {whole})"


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:  # it exists; a host's command sandbox refuses the signal
        pass
    return True


def report(run_id: str) -> str:
    """Wait for the shadows of the calls recorded so far, then render the run."""
    folder = _folder(run_id)
    calls = _lines(folder / "calls.jsonl")
    for number, call in enumerate(calls, 1):
        result = folder / f"{number:03}-shadow.json"
        while "not_run" not in call and not result.exists() and _alive(call["server_pid"]):
            time.sleep(1)
        call["shadow"] = json.loads(result.read_text(encoding="utf-8")) if result.exists() else None
        call["proof"] = _lines(folder / f"{number:03}-proof.jsonl")
        ids = [call["call_id"], call["shadow_call_id"]]
        records = [_lines(request_trace.directory() / f"{call_id}.jsonl") for call_id in ids]
        call["page_text"] = [[record for record in arm if record.get("step") == "hotel-info" and record.get("phase") == "end"] for arm in records]
        call["reads"] = [[record["counts"] for record in arm if record.get("step") == "overview-text"] for arm in records]
        call["texts"] = [[line["text"] for line in _lines(folder / f"{call_id}-page-text.jsonl")] for call_id in ids]
    return render(run_id, calls)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m packages.domain_api.shadow")
    parser.add_argument("command", choices=("report",))
    parser.add_argument("run")
    args = parser.parse_args(argv)
    if not trace.is_call_id(args.run) or not _folder(args.run).exists():
        parser.error("no such run")
    print(report(args.run))
    return 0


if __name__ == "__main__":
    sys.exit(main())
