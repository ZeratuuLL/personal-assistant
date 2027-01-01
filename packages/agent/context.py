"""Project the ordered app ledger without exporting private launch state."""
import copy


class NativeHistoryUnavailable(Exception):
    code = "session_unavailable"


_FIELDS = {
    "user": ("text",), "assistant": ("text",), "turn_end": ("status",),
    "tool_call": ("call_id", "name", "arguments"), "tool_result": ("call_id", "result", "outcome"),
    "native_tool_attempt": ("call_id", "name", "arguments"),
    "native_tool_result": ("call_id", "content", "is_error"),
    "assistant_observation": ("kind", "text", "status"),
}


def public_entry(row):
    kind = row["type"]
    entry = {"type": kind, **{key: copy.deepcopy(row[key]) for key in _FIELDS[kind]}}
    if kind == "turn_end" and row.get("error_code"):
        entry["error_code"] = row["error_code"]
    return entry


def grouped_turns(records):
    turns = {}
    for row in records:
        turns.setdefault(row["turn"], []).append(row)
    return turns


def public_history(records, pictures=None):
    """The turns as ordered entries. ``pictures(row)`` gives the pictures of a user row that has some.

    A call that is saved only to be shown, and its result, are left out.
    """
    shown = {(row["turn"], row["call_id"]) for row in records if row.get("shown_only")}
    records = [row for row in records if (row["turn"], row.get("call_id")) not in shown]
    history = []
    for turn, rows in grouped_turns(records).items():
        end = next((row for row in rows if row["type"] == "end"), None)
        entries = [{**public_entry(row), **({"pictures": pictures(row)} if row.get("pictures") else {})}
                   for row in rows if row["type"] == "user"]
        if end and "history" in end:
            entries.extend(public_entry(row) for row in end["history"])
        else:
            typed_text = any(r["type"] == "assistant" for r in rows) and (
                end and end["status"] == "completed" or not any(r["type"] == "assistant_fragment" for r in rows))
            for row in rows:
                kind = row["type"]
                if kind == "assistant" and typed_text:
                    entries.append(public_entry(row))
                elif kind == "native_cli_text" or (kind == "assistant_fragment" and not typed_text):
                    if entries and entries[-1]["type"] == "assistant":
                        entries[-1]["text"] += row["text"]
                    else:
                        entries.append({"type": "assistant", "text": row["text"]})
                elif kind in ("tool_call", "tool_result", "native_tool_attempt", "native_tool_result"):
                    entries.append(public_entry(row))
            if end and end["status"] == "completed" and not any(r["type"] == "assistant" for r in entries):
                entries.append({"type": "assistant", "text": end["reply"]})
        if end:
            answered = {row["call_id"] for row in entries if row["type"] == "tool_result"}
            entries.extend({"type": "tool_result", "call_id": row["call_id"], "result": None, "outcome": "uncertain"}
                           for row in list(entries) if row["type"] == "tool_call" and row["call_id"] not in answered)
            entries.append(public_entry({**end, "type": "turn_end"}))
        history.extend({"turn": turn, **row} for row in entries)
    return history


def owned_clocks(records, continuation):
    updates = {}
    for row in records:
        if row["type"] == "launch":
            clock = row.get("clock") or row.get("native_input", {}).get("clock") or row.get("codex_input", {}).get("clock")
            if clock:
                updates[row["turn"]] = clock
    if isinstance(continuation, dict):
        for update in continuation.get("context_updates", ()):
            number, clock = update["turn"], update["text"]
            if number in updates and updates[number] != clock:
                raise NativeHistoryUnavailable()
            updates[number] = clock
    return [{"turn": turn, "text": updates[turn]} for turn in sorted(updates)]
