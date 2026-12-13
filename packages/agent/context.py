"""Project the ordered app ledger without exporting private launch state."""
import copy
import hashlib
import json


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


def history_digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                                     allow_nan=False).encode()).hexdigest()


def invocation_identity_origin(fact):
    value = fact.get("identity_origin", "native") if isinstance(fact, dict) else None
    return value if value in ("native", "app_mcp") else None


def result_matches(block, result):
    content = block["content"]
    if (isinstance(content, list) and len(content) == 1 and isinstance(content[0], dict)
            and set(content[0]) == {"type", "text"} and content[0]["type"] == "text"):
        content = content[0]["text"]
    if not isinstance(content, str):
        return False
    if isinstance(result, str):
        return not block["is_error"] and content == result
    try:
        return (isinstance(result, dict) and block["is_error"] == (result.get("status") != "ok")
                and history_digest(json.loads(content)) == history_digest(result))
    except (TypeError, ValueError):
        return False


def grouped_turns(records):
    turns = {}
    for row in records:
        turns.setdefault(row["turn"], []).append(row)
    return turns


def public_history(records):
    history = []
    for turn, rows in grouped_turns(records).items():
        end = next((row for row in rows if row["type"] == "end"), None)
        entries = [public_entry(row) for row in rows if row["type"] == "user"]
        calls = {r["call_id"]: r for r in rows if r["type"] == "tool_call"
                 and invocation_identity_origin(r.get("invocation", {})) == "native"}
        results = {r["call_id"]: r for r in rows if r["type"] == "tool_result"}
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
                elif kind in ("native_cli_observation", "native_cli_observation_gap"):
                    for block in row["blocks"]:
                        if block["type"] == "tool_use":
                            call = calls.get(block["id"])
                            if (not call or block["name"] != "mcp__pa__" + call["name"]
                                    or history_digest(block["input"]) != history_digest(call["arguments"])):
                                entries.append({"type": "native_tool_attempt", "call_id": block["id"],
                                                "name": block["name"], "arguments": copy.deepcopy(block["input"])})
                        elif block["type"] == "tool_result":
                            call_id = block["tool_use_id"]
                            if call_id not in calls or call_id not in results or not result_matches(
                                    block, results[call_id]["result"]):
                                entries.append({"type": "native_tool_result", "call_id": call_id,
                                    "content": copy.deepcopy(block["content"]), "is_error": block["is_error"]})
            if end and end["status"] == "completed" and not any(r["type"] == "assistant" for r in entries):
                entries.append({"type": "assistant", "text": end["reply"]})
        if end:
            answered = {row["call_id"] for row in entries if row["type"] == "tool_result"}
            entries.extend({"type": "tool_result", "call_id": row["call_id"], "result": None, "outcome": "uncertain"}
                           for row in list(entries) if row["type"] == "tool_call" and row["call_id"] not in answered)
            entries.append(public_entry({**end, "type": "turn_end"}))
        history.extend({"turn": turn, **row} for row in entries)
    return history


def owned_clocks(records, continuations):
    updates = {}
    for row in records:
        if row["type"] == "launch":
            clock = row.get("clock") or row.get("native_input", {}).get("clock") or row.get("codex_input", {}).get("clock")
            if clock:
                updates[row["turn"]] = clock
    for state in continuations.values():
        for update in state.get("context_updates", ()) if isinstance(state, dict) else ():
            number, clock = update["turn"], update["text"]
            if number in updates and updates[number] != clock:
                raise NativeHistoryUnavailable()
            updates[number] = clock
    return [{"turn": turn, "text": updates[turn]} for turn in sorted(updates)]


def require_transfer(rows, clocks):
    """Require a finalized, durably recorded public exchange for a backend change."""
    if rows[-1]["type"] != "end" or any(row["type"] in ("private_segment", "history_import") for row in rows):
        raise NativeHistoryUnavailable()
    end = rows[-1]
    launches = [row for row in rows if row["type"] == "launch"]
    if not launches and not any(row["type"] == "tool_call" for row in rows):
        return
    if end.get("pre_launch") is True and end.get("error_code") == "api_key_required":
        return
    legacy = (end.get("native_cli_history") or end.get("codex_input_transport")
              or ("history" in end and launches[0].get("runtime") in ("openai-api", "anthropic-api")))
    public = public_history(rows)
    if (len(launches) != 1 or end["status"] != "completed" or not (end.get("handoff") is True or legacy)
            or rows[0]["turn"] not in clocks or any(row.get("outcome") == "uncertain" for row in public)):
        raise NativeHistoryUnavailable()
