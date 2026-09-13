"""Bounded driving arrive-by sampling; no assumption of monotonic traffic."""
from datetime import datetime, timedelta
from .models import Request, RouteError, utc_now
from .timing import driving_result

DISCLAIMER = "Latest verified among checked samples; not proven the latest possible departure."


def floor_minute(dt: datetime) -> datetime:
    return dt.replace(second=0, microsecond=0)


def ceil_minute(dt: datetime) -> datetime:
    floor = floor_minute(dt)
    return floor if floor == dt else floor + timedelta(minutes=1)


def arrive_by_drive(client, origin: dict, destination: dict, request: Request, *, clock=utc_now) -> dict:
    cutoff = request.cutoff
    earliest = request.earliest_departure or request.received_at
    lower = max(earliest, ceil_minute(clock() + timedelta(minutes=2)))
    samples, checked, feasible = [], set(), []
    failures = False
    exhausted = False
    info = {"requested_earliest_departure": earliest, "effective_earliest_departure": lower,
            "arrival_cutoff": cutoff, "max_driving_attempts": 10, "samples": samples,
            "note": DISCLAIMER, "window_note": "Sampling is limited; wider time windows have less coverage."}
    if lower >= cutoff:
        return {"status": "no_suitable_departure", "message": "No departure window remains after the disclosed two-minute operational lead time and buffer. This does not prove travel is impossible.", "search": info}

    def probe(candidate, stage):
        nonlocal failures, exhausted
        before = client.budget.attempts_for("drive")
        start = clock()
        row = {"departure": candidate, "stage": stage, "queried_at": None, "completed_at": start, "attempts": 0}
        limit = 8 if stage == "exploration" else 10
        try:
            if before >= limit:
                exhausted = True
                raise RouteError("request_budget_exceeded", "Driving request budget exhausted.")
            if candidate < clock() + timedelta(seconds=30):
                raise RouteError("stale_departure", "A checked departure expired during the search.")
            response = client.compute(origin, destination, "drive", departure=candidate, attempt_limit=limit)
            result = driving_result(response, candidate, request)
            row.update({k: result.get(k) for k in ("status", "queried_at", "completed_at", "duration_seconds", "arrival", "traffic_basis")})
            if result["status"] == "degraded":
                failures = True
            if result.get("traffic_reliable") and result.get("arrival") <= cutoff:
                if candidate > clock():
                    if stage == "exploration":
                        feasible.append((candidate, result))
                else:
                    row["status"] = "stale_departure"
                    failures = True
                    result = None
        except RouteError as error:
            row.update({"status": error.code, "completed_at": clock()})
            failures = True
            exhausted |= error.code in ("request_budget_exceeded", "deadline_exceeded")
            result = None
        row["attempts"] = client.budget.attempts_for("drive") - before
        samples.append(row)
        return result

    def explore(candidate):
        nonlocal exhausted
        candidate = max(lower, min(cutoff, candidate))
        if candidate in checked or len(checked) >= 7:
            return None
        if client.budget.attempts_for("drive") >= 8:
            exhausted = True
            return None
        checked.add(candidate)
        return probe(candidate, "exploration")

    candidate = cutoff
    for _ in range(4):
        result = explore(candidate)
        if result is None or "duration_seconds" not in result:
            break
        candidate = max(lower, min(cutoff, floor_minute(cutoff - timedelta(seconds=result["duration_seconds"]))))
        if candidate in checked:
            break
    if not feasible and not exhausted:
        for candidate in (lower, floor_minute(lower + (cutoff - lower) / 2)):
            explore(candidate)
    if feasible and not exhausted:
        latest = max(t for t, _ in feasible)
        later = [t for t in checked if t > latest]
        if later:
            explore(floor_minute(latest + (min(later) - latest) / 2))

    # Exactly reissue a checked feasible timestamp. It may have changed since its
    # exploratory query; a stale or now-late response cannot become a recommendation.
    for candidate, _ in sorted(feasible, key=lambda pair: pair[0], reverse=True)[:2]:
        if client.budget.attempts_for("drive") >= 10:
            exhausted = True
            break
        result = probe(candidate, "verification")
        if result and result.get("traffic_reliable") and result.get("arrival") <= cutoff and candidate > clock():
            return {**result, "status": "verified_candidate", "search": info}
        failures = True
    if failures or exhausted or feasible:
        status, message = "search_incomplete", "The bounded search could not verify a usable departure. No impossibility conclusion follows."
    elif samples and all(s["status"] == "no_route" for s in samples):
        status, message = "no_route_at_checked_times", "Google returned no route at the checked times; this does not prove travel is impossible."
    else:
        status, message = "no_suitable_departure", "No checked departure met the deadline and buffer; other departures may work."
    return {"status": status, "message": message, "search": info}
