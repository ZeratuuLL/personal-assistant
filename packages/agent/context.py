"""Complete, inert public history for API requests and native handoffs.

Only known public envelopes are projected. Runtime launch data, private event
channels and provider continuation are never model input. Task payloads are
already public at the domain boundary and stay byte-for-byte equivalent as JSON:
do not recursively scrub keys or text that happen to resemble machine metadata.

Assistant segments are staged in memory and committed as end.history only after
success. Calls/results persist before settlement so a crash cannot erase an
uncertain action. Completed history replaces these incremental entries, avoiding
duplication while preserving their ordering around assistant segments.
"""
import copy
from collections.abc import Callable, Iterable


class ContextLimitExceeded(Exception):
    code = "context_limit_exceeded"

    def __init__(self):
        super().__init__("Complete conversation exceeds the selected model context limit.")


_FIELDS = {
    "user": ("text",),
    "assistant": ("text",),
    "tool_call": ("call_id", "name", "arguments"),
    "tool_result": ("call_id", "result", "outcome"),
    "turn_end": ("status",),
}


def public_entry(entry: dict) -> dict:
    """Copy an explicit public envelope; private sibling fields never cross.

    Callers supply the public result, not a whole dispatcher/transport envelope.
    Unsupported kinds fail explicitly, rather than silently losing task content.
    """
    kind = entry["type"]
    if kind not in _FIELDS:
        raise ValueError("unsupported public history entry")
    result = {"type": kind, **{key: copy.deepcopy(entry[key]) for key in _FIELDS[kind]}}
    if kind == "turn_end" and entry.get("error_code") is not None:
        result["error_code"] = entry["error_code"]
    return result


def public_history(records: list[dict], *, after_turn: int = 0) -> list[dict]:
    """Full ordered public content, including failed turns and uncertain tools.

    Dismissal is a display preference, never a context deletion. Old user/launch/
    end records need no rewrite and use the saved successful reply. No executor,
    skill file reader or provider client is called while constructing history.
    """
    grouped: dict[int, list[dict]] = {}
    for record in records:
        if record["turn"] > after_turn:
            grouped.setdefault(record["turn"], []).append(record)
    history = []
    for turn, saved in grouped.items():
        end = next((r for r in reversed(saved) if r["type"] == "end"), None)
        users = [public_entry(r) for r in saved if r["type"] == "user"]
        if end and end["status"] == "completed" and "history" in end:
            exchange = [public_entry(r) for r in end["history"]]
        else:
            exchange = [public_entry(r) for r in saved if r["type"] in ("tool_call", "tool_result")]
            if end and end["status"] == "completed":
                exchange.append({"type": "assistant", "text": end["reply"]})
        if end:
            # An interrupted call may already have performed an external write.
            # Represent missing outcomes explicitly, never as a failed operation.
            answered = {r["call_id"] for r in exchange if r["type"] == "tool_result"}
            for call in list(exchange):
                if call["type"] == "tool_call" and call["call_id"] not in answered:
                    exchange.append({"type": "tool_result", "call_id": call["call_id"],
                                     "result": None, "outcome": "uncertain"})
            exchange.append(public_entry({"type": "turn_end", **{
                key: end[key] for key in ("status", "error_code") if key in end}}))
        history.extend({"turn": turn, **entry} for entry in [*users, *exchange])
    return history


def build_context(records: list[dict], *, current: Iterable[dict] = (), after_turn: int = 0,
                  max_input_tokens: int | None = None,
                  count_tokens: Callable[[list[dict]], int] | None = None) -> list[dict]:
    """Return every applicable item or fail; never summarize, drop or truncate.

    current contains the current in-memory exchange only if it is not already in
    records. The adapter supplies a count over its complete wire request (policy,
    loader declaration, opaque protocol items and output reserve included in its
    budget calculation). Without a reliable count, leave the limit unset and
    translate a provider context refusal explicitly. No guessed tokenizer.
    """
    context = public_history(records, after_turn=after_turn)
    context.extend(public_entry(entry) for entry in current)
    if max_input_tokens is not None:
        if type(max_input_tokens) is not int or max_input_tokens < 0 or count_tokens is None:
            raise ValueError("context limit requires a nonnegative budget and token counter")
        count = count_tokens(copy.deepcopy(context))
        if type(count) is not int or count < 0:
            raise ValueError("invalid context token count")
        if count > max_input_tokens:
            raise ContextLimitExceeded()
    return context


class NativeHistoryUnavailable(Exception):
    code = "session_unavailable"

    def __init__(self):
        super().__init__("Native session history coverage is unverified.")


def native_history(records: list[dict], state: dict, *, runtime: str, current_turn: int) -> list[dict]:
    """Safe whole-turn handoff only when the exact missing prefix is established.

    Unknown legacy state and partially covered accepted input need host evidence
    for an entry-level suffix. This interim seam cannot establish that evidence:
    refuse before submitting any prompt, never replay input or omit its outcomes.
    W6 owns a supported exact-suffix mechanism, not a guessed after_turn cursor.
    """
    covered = state["through_turn"]
    accepted = state["input_accepted_through_turn"]
    if covered is None or accepted is None or accepted > covered or covered >= current_turn:
        raise NativeHistoryUnavailable()
    prior = [record for record in records if record["turn"] < current_turn]
    # A launch can have consumed input even without an acceptance event. Missing
    # acknowledgment is not proof of non-delivery. Other backends are unrelated.
    if any(record["type"] == "launch"
           and (record.get("runtime") == runtime
                or ("runtime" not in record and bool(state["data"])))
           and record["turn"] > max(covered, accepted) for record in prior):
        raise NativeHistoryUnavailable()
    ended = {record["turn"] for record in prior if record["type"] == "end"}
    if any(record["type"] == "user" and record["turn"] not in ended for record in prior):
        raise NativeHistoryUnavailable()
    return public_history(prior, after_turn=covered)


def can_continue_native_session(records: list[dict], state: dict, runtime: str,
                                current_turn: int, original_runtime: str | None) -> bool:
    """Whether the saved native session can receive just the new user input.

    Ordinary own-session delegation is not a history import or an attestation.
    The runner preserves the saved session and never falls back to a new one.
    Unknown coverage/acceptance stays unknown; genuine handoffs still go through
    native_history. Private native_tool_start records only establish activity,
    not call arguments, execution success or delivery to the model.
    """
    if not state["data"]:
        return False
    covered = state["through_turn"]
    if covered is not None and covered >= current_turn:
        return False
    prior = [record for record in records if record["turn"] < current_turn]
    if not any(record["type"] == "launch"
               and record.get("runtime", original_runtime) == runtime for record in prior):
        return False

    grouped: dict[int, list[dict]] = {}
    for record in prior:
        if covered is None or record["turn"] > covered:
            grouped.setdefault(record["turn"], []).append(record)
    for saved in grouped.values():
        users = [record for record in saved if record["type"] == "user"]
        launches = [record for record in saved if record["type"] == "launch"]
        ends = [record for record in saved if record["type"] == "end"]
        if len(users) != 1 or len(launches) != 1 or len(ends) != 1:
            return False
        if (launches[0].get("runtime", original_runtime) != runtime
                or users[0].get("runtime", runtime) != runtime):
            return False
        end = ends[0]
        if end["status"] not in ("completed", "failed", "cancelled", "interrupted"):
            return False
        tools = [record for record in [*saved, *end.get("history", [])]
                 if record["type"] in ("native_tool_start", "tool_call", "tool_result")]
        if end["status"] != "completed" and tools:
            return False
        calls = {record["call_id"] for record in tools if record["type"] == "tool_call"}
        results = {record["call_id"] for record in tools if record["type"] == "tool_result"}
        if calls != results or any(record.get("outcome") not in ("completed", "failed")
                                   for record in tools if record["type"] == "tool_result"):
            return False
    return True
