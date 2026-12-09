"""Disjoint token categories and decimal per-request pricing, then turn sums."""
from decimal import Decimal, InvalidOperation, localcontext

COUNTS = ("input_tokens", "cache_read_tokens", "cache_write_tokens", "output_tokens", "reasoning_tokens")


def count(value):
    if type(value) is not int or value < 0:
        raise ValueError("invalid token count")
    return value


def normalize(provider, raw, model=None):
    output = count(raw["output_tokens"])
    reasoning = 0
    if provider == "openai":
        total = count(raw["input_tokens"])
        details = raw.get("input_tokens_details") or {}
        read = count(details.get("cached_tokens", 0))
        write = count(details.get("cache_write_tokens", 0))
        split = details.get("cache_write_tokens_details") or {}
        parts = {"write_30m": count(split.get("ttl_30m_tokens", 0)),
                 "write_12h": count(split.get("ttl_12h_tokens", 0))}
        ordinary = count(total - read - write)
        reasoning = count((raw.get("output_tokens_details") or {}).get("reasoning_tokens", 0))
        if reasoning > output:
            raise ValueError("reasoning tokens exceed output")
        known = not any(count(v) for k, v in split.items() if k not in ("ttl_30m_tokens", "ttl_12h_tokens"))
        known = known and not any(v for k, v in details.items() if k not in (
            "cached_tokens", "cache_write_tokens", "cache_write_tokens_details"))
        known = known and not any(v for k, v in (raw.get("output_tokens_details") or {}).items()
                                  if k != "reasoning_tokens")
    else:
        ordinary = count(raw["input_tokens"])
        read = count(raw.get("cache_read_input_tokens", 0))
        write = count(raw.get("cache_creation_input_tokens", 0))
        split = raw.get("cache_creation") or {}
        parts = {"write_5m": count(split.get("ephemeral_5m_input_tokens", 0)),
                 "write_1h": count(split.get("ephemeral_1h_input_tokens", 0))}
        # Without a TTL breakdown the creation category has no known rate.
        known = not any(count(v) for k, v in split.items() if k not in (
            "ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens"))
        total = ordinary + read + write
        reasoning = count((raw.get("output_tokens_details") or {}).get("thinking_tokens", 0))
        if reasoning > output:
            raise ValueError("thinking tokens exceed output")
        known = known and raw.get("service_tier") in (None, "standard")
        known = known and raw.get("speed") in (None, "standard")
        known = known and raw.get("inference_geo") in (None, "global")
        known = known and not any((raw.get("server_tool_use") or {}).values())
        known = known and not any(v for k, v in (raw.get("output_tokens_details") or {}).items()
                                  if k != "thinking_tokens")
    known = known and sum(parts.values()) == write
    categories = {"input": ordinary, "read": read, **parts, "output": output}
    cost = None
    if model is not None and known and all(k in model.rates for k, n in categories.items() if n):
        long = model.long_input_threshold is not None and total > model.long_input_threshold
        cost = Decimal(0)
        for category, tokens in categories.items():
            if not tokens:
                continue
            multiplier = (Decimal("1.5") if category == "output" else Decimal(2)) if long else Decimal(1)
            cost += Decimal(tokens) * model.rates[category] * multiplier / Decimal(1_000_000)
    return {"input_tokens": ordinary, "cache_read_tokens": read, "cache_write_tokens": write,
            "output_tokens": output, "reasoning_tokens": reasoning,
            "cost_usd": str(cost) if cost is not None else None, "requests": 1}


def add(total, request):
    if total is None:
        return dict(request)
    cost = None if total["cost_usd"] is None or request["cost_usd"] is None else str(
        Decimal(total["cost_usd"]) + Decimal(request["cost_usd"]))
    return {**{key: total[key] + request[key] for key in (*COUNTS, "requests")}, "cost_usd": cost,
            "complete": total.get("complete", True) and request.get("complete", True)}


def _snapshot(data):
    """Project only public accounting fields; old unmarked snapshots are partial."""
    if not isinstance(data, dict):
        return None
    result = {key: value for key in (*COUNTS, "requests") if key in data
              and type(value := data[key]) is int and value >= 0}
    complete = data.get("complete") is True and all(
        key not in data or key in result for key in (*COUNTS, "requests"))
    cost = None
    if complete and isinstance(data.get("cost_usd"), (str, int, float)) and not isinstance(data["cost_usd"], bool):
        try:
            value = Decimal(str(data["cost_usd"]))
            if value.is_finite() and value >= 0:
                cost = str(value)
        except InvalidOperation:
            pass
    return {**result, "complete": complete, "cost_usd": cost}


def summarize(records):
    """Last cumulative snapshot per turn and one honest conversation projection.

    Returns {"turns": {int: snapshot | None}, "conversation":
             {"reported_turns": int, "unreported_turns": int, "totals": snapshot | None}}.
    Every recorded turn counts, independent of runtime, outcome or dismissal.
    Optional counts are observed subtotals when incomplete; missing fields are
    never invented zeros. Historical costs are added as saved, never repriced.
    """
    turns = {}
    for record in records:
        number = record["turn"]
        turns.setdefault(number, None)
        if record["type"] == "usage":
            turns[number] = _snapshot(record.get("data"))
    reported = [snapshot for snapshot in turns.values() if snapshot is not None]
    missing = len(turns) - len(reported)
    totals = None
    if reported:
        totals = {}
        for key in (*COUNTS, "requests"):
            observed = [snapshot[key] for snapshot in reported if key in snapshot]
            if observed:
                totals[key] = sum(observed)
        complete = missing == 0 and all(snapshot["complete"] for snapshot in reported)
        cost = None
        if complete and all(snapshot["cost_usd"] is not None for snapshot in reported):
            costs = [Decimal(snapshot["cost_usd"]) for snapshot in reported]
            # Preserve historical decimal precision, even beyond the ambient
            # context; reasoning is already included in output and its price.
            digits = max(value.adjusted() for value in costs) - min(value.as_tuple().exponent for value in costs) + 1
            with localcontext() as context:
                context.prec = max(context.prec, digits + len(str(len(costs))))
                cost = str(sum(costs, Decimal(0)))
        totals.update(complete=complete, cost_usd=cost)
    return {"turns": turns, "conversation": {"reported_turns": len(reported),
            "unreported_turns": missing, "totals": totals}}
