"""Turn provider durations and stop anchors into explicit journey timing."""
from datetime import datetime, timedelta
import math
import re
from .models import Request, RouteError, parse_time

RAIL_TYPES = {"COMMUTER_TRAIN", "HEAVY_RAIL", "HIGH_SPEED_TRAIN", "LONG_DISTANCE_TRAIN",
              "METRO_RAIL", "MONORAIL", "RAIL", "SUBWAY", "TRAM"}


def duration(value) -> float:
    if not isinstance(value, str) or not re.fullmatch(r"\d+(?:\.\d{1,9})?s", value):
        raise RouteError("provider_invalid_response", "Google returned missing or invalid travel duration.")
    result = float(value[:-1])
    if not math.isfinite(result) or result > 315360000:
        raise RouteError("provider_invalid_response", "Google returned an unsupported travel duration.")
    return result


def instant(value) -> datetime:
    try:
        return parse_time(value)
    except RouteError:
        raise RouteError("timing_unknown", "Google returned missing or invalid transit stop times.") from None


def route_basics(route: dict) -> dict:
    if not isinstance(route, dict):
        raise RouteError("provider_invalid_response", "Google returned an invalid route.")
    seconds = duration(route.get("duration"))
    meters = route.get("distanceMeters", 0 if seconds == 0 else None)
    if isinstance(meters, bool) or not isinstance(meters, (float, int)) or not 0 <= meters <= 1e10 or not math.isfinite(meters):
        raise RouteError("provider_invalid_response", "Google returned missing or invalid route distance.")
    return {"distance_meters": meters, "duration_seconds": seconds,
            "static_duration_seconds": duration(route["staticDuration"]) if "staticDuration" in route else None}


def deadline_evaluation(arrival: datetime | None, request: Request, *, adjusted_arrival=None, reliable=True) -> dict:
    deadline = request.arrive_by or request.arrival_deadline
    if not deadline:
        return {"status": "not_requested", "buffer_minutes": request.buffer_minutes}
    result = {"deadline": deadline, "arrival_cutoff": request.cutoff, "buffer_minutes": request.buffer_minutes}
    if arrival is None or not reliable:
        return {**result, "status": "unknown", "slack_seconds": None}
    slack = (request.cutoff - arrival).total_seconds()
    if adjusted_arrival is not None:
        adjusted_slack = (request.cutoff - adjusted_arrival).total_seconds()
        status = "meets" if min(slack, adjusted_slack) >= 0 else "misses" if max(slack, adjusted_slack) < 0 else "uncertain_due_to_query_latency"
        return {**result, "status": status, "slack_seconds": slack, "completion_adjusted_slack_seconds": adjusted_slack}
    return {**result, "status": "meets" if slack >= 0 else "misses", "slack_seconds": slack}


def driving_result(response: dict, departure: datetime | None, request: Request) -> dict:
    routes = response["data"].get("routes", [])
    if not isinstance(routes, list):
        raise RouteError("provider_invalid_response", "Google returned an invalid route list.")
    if not routes:
        return {"status": "no_route", "message": "Google returned no driving route for the checked departure.",
                "queried_at": response["queried_at"], "completed_at": response["completed_at"]}
    basic = route_basics(routes[0])
    reliable = "fallbackInfo" not in response["data"]
    effective = departure or response["queried_at"]
    arrival = effective + timedelta(seconds=basic["duration_seconds"])
    adjusted = response["completed_at"] + timedelta(seconds=basic["duration_seconds"]) if departure is None else None
    return {"status": "ok" if reliable else "degraded", **basic, "departure": effective,
            "arrival": arrival, "completion_adjusted_arrival": adjusted,
            "queried_at": response["queried_at"], "completed_at": response["completed_at"],
            "traffic_basis": "google_traffic_aware_optimal" if reliable else "provider_fallback",
            "traffic_reliable": reliable,
            "timing_note": "Traffic prediction uses current conditions and historical patterns; future estimates increasingly rely on history.",
            "deadline": deadline_evaluation(arrival, request, adjusted_arrival=adjusted, reliable=reliable)}


def _steps(route: dict) -> list[dict]:
    legs = route.get("legs")
    if not isinstance(legs, list) or not legs:
        raise RouteError("timing_unknown", "Transit legs are missing; endpoint timing is unknown.")
    steps = []
    for leg in legs:
        if not isinstance(leg, dict) or not isinstance(leg.get("steps"), list) or not leg["steps"]:
            raise RouteError("timing_unknown", "Transit steps are incomplete; endpoint timing is unknown.")
        steps.extend(leg["steps"])
    if any(not isinstance(s, dict) or s.get("travelMode") not in ("WALK", "TRANSIT") for s in steps):
        raise RouteError("timing_unknown", "Transit itinerary contains missing or unsupported step modes.")
    return steps


def _label(value, default="") -> str:
    if value is None:
        return default
    if not isinstance(value, str) or len(value) > 1000:
        raise RouteError("provider_invalid_response", "Google returned invalid transit names or vehicle details.")
    return " ".join(value.split()) or default


def _transit_route(route: dict, response: dict, request: Request) -> dict:
    basic = route_basics(route)
    steps = _steps(route)
    rides = [(i, s) for i, s in enumerate(steps) if s["travelMode"] == "TRANSIT"]
    if not rides:
        raise RouteError("no_transit_itinerary", "Google returned a walking-only itinerary with no transit service.")
    vehicles = []
    for _, s in rides:
        details = s.get("transitDetails")
        if not isinstance(details, dict):
            raise RouteError("timing_unknown", "Transit details are missing.")
        line = details.get("transitLine", {})
        if not isinstance(line, dict) or not isinstance(line.get("vehicle", {}), dict):
            raise RouteError("timing_unknown", "Transit vehicle details are invalid.")
        vehicles.append(_label(line.get("vehicle", {}).get("type"), "UNKNOWN"))
    if request.rail_only and any(v not in RAIL_TYPES for v in vehicles):
        raise RouteError("no_matching_itinerary", "No checked rail-only itinerary: a returned step uses a non-rail or unknown vehicle.")
    walk = {}
    for i, s in enumerate(steps):
        if s["travelMode"] == "WALK":
            try:
                walk[i] = duration(s.get("staticDuration"))
            except RouteError:
                raise RouteError("timing_unknown", "A walking duration is missing; transit endpoint times cannot be derived.") from None
    summary = []
    previous_arrival, previous_index = None, None
    for (index, s), vehicle in zip(rides, vehicles):
        details = s["transitDetails"]
        stop = details.get("stopDetails", {})
        line = details.get("transitLine", {})
        if not isinstance(stop, dict):
            raise RouteError("timing_unknown", "Transit stop details are invalid.")
        depart, arrive = instant(stop.get("departureTime")), instant(stop.get("arrivalTime"))
        if arrive < depart:
            raise RouteError("timing_unknown", "Transit stop timestamps are out of order.")
        transfer_walk = sum(v for i, v in walk.items() if previous_index is not None and previous_index < i < index)
        transfer_wait = None
        if previous_arrival is not None:
            transfer_wait = (depart - previous_arrival).total_seconds() - transfer_walk
            if transfer_wait < 0:
                raise RouteError("timing_unknown", "Transit connection is too short for the returned walking steps.")
        dep_stop, arr_stop = stop.get("departureStop", {}), stop.get("arrivalStop", {})
        if not isinstance(dep_stop, dict) or not isinstance(arr_stop, dict):
            raise RouteError("timing_unknown", "Transit stop names are invalid.")
        summary.append({"line": _label(line.get("nameShort")) or _label(line.get("name"), "Unnamed line"), "vehicle": vehicle,
                        "departure_stop": _label(dep_stop.get("name"), "Unknown stop"), "arrival_stop": _label(arr_stop.get("name"), "Unknown stop"),
                        "departure": depart, "arrival": arrive,
                        "transfer_walk_seconds": transfer_walk, "transfer_wait_seconds": transfer_wait})
        previous_arrival, previous_index = arrive, index
    access = sum(v for i, v in walk.items() if i < rides[0][0])
    egress = sum(v for i, v in walk.items() if i > rides[-1][0])
    departure = summary[0]["departure"] - timedelta(seconds=access)
    arrival = summary[-1]["arrival"] + timedelta(seconds=egress)
    readiness = None if request.arrive_by else (request.depart_at or response["queried_at"])
    wait = (departure - readiness).total_seconds() if readiness else None
    elapsed = (arrival - departure).total_seconds()
    if wait is not None and wait < 0:
        raise RouteError("timing_unknown", "The returned transit journey starts before requested readiness.")
    if request.arrive_by and departure <= response["completed_at"]:
        raise RouteError("no_suitable_departure", "The returned transit journey would already have departed.")
    # Providers can account for initial waiting differently. Validate against either
    # interpretation without ever using duration to invent endpoint timestamps.
    plausible_durations = [elapsed, elapsed + (wait or 0)]
    tolerance = max(120, 0.1 * max(plausible_durations))
    if min(abs(basic["duration_seconds"] - d) for d in plausible_durations) > tolerance:
        raise RouteError("timing_unknown", "Transit duration disagrees with the returned stop and walking timeline.")
    evaluation = deadline_evaluation(arrival, request)
    status = "no_suitable_departure" if request.arrive_by and evaluation["status"] != "meets" else "ok"
    return {"status": status, **basic, "departure": departure, "arrival": arrival,
            "requested_readiness": readiness, "initial_wait_seconds": wait,
            "itinerary_duration_seconds": elapsed, "elapsed_from_readiness_seconds": elapsed + wait if wait is not None else None,
            "access_walk_seconds": access, "egress_walk_seconds": egress, "walking_seconds": sum(walk.values()),
            "transfers": len(rides) - 1, "segments": summary, "deadline": evaluation,
            "queried_at": response["queried_at"], "completed_at": response["completed_at"],
            "timing_basis": "provider_stop_times_plus_walking", "timing_note": "Transit schedule/estimate; real-time delay status is not established."}


def transit_result(response: dict, request: Request) -> dict:
    routes = response["data"].get("routes", [])
    if not isinstance(routes, list):
        raise RouteError("provider_invalid_response", "Google returned an invalid transit route list.")
    if not routes:
        return {"status": "no_route", "message": "Google returned no transit route for the requested time."}
    outcomes = []
    for route in routes:
        try:
            outcomes.append(_transit_route(route, response, request))
        except RouteError as error:
            outcomes.append({**error.as_dict(), "deadline": deadline_evaluation(None, request)})
    usable = [r for r in outcomes if r["status"] == "ok"]
    if usable:
        chosen = max(usable, key=lambda r: r["departure"]) if request.arrive_by else min(usable, key=lambda r: r["arrival"])
    else:
        # An incomplete candidate prevents claiming all alternatives violate rail-only.
        chosen = next((r for r in outcomes if r["status"] in ("timing_unknown", "provider_invalid_response")), outcomes[0])
    return {**chosen, "returned_itineraries": len(routes), "usable_itineraries": len(usable)}
