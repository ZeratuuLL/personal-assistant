"""The ordinary tool call owns resolution, mode requests and partial results."""
from datetime import datetime, timedelta
from urllib.parse import urlencode
from .models import Request, RouteError, straight_line, utc_iso, utc_now
from .timing import driving_result, transit_result
from .search import arrive_by_drive


def review_url(origin: dict, destination: dict, mode: str) -> str:
    params = {"api": "1", "origin": f'{origin["latitude"]},{origin["longitude"]}',
              "destination": f'{destination["latitude"]},{destination["longitude"]}',
              "travelmode": "driving" if mode == "drive" else "transit"}
    if origin.get("place_id"):
        params["origin_place_id"] = origin["place_id"]
    if destination.get("place_id"):
        params["destination_place_id"] = destination["place_id"]
    return "https://www.google.com/maps/dir/?" + urlencode(params)


def serializable(value):
    if isinstance(value, datetime):
        return utc_iso(value)
    if isinstance(value, dict):
        return {k: serializable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [serializable(v) for v in value]
    return value


def plan(request: Request, client) -> dict:
    result = {"schema_version": "route-plan.v1", "request": request.as_dict(),
              "source": "Google Maps", "warnings": ["ETAs are estimates. The buffer is separate from travel time; parking, security and indoor access are not added automatically.",
                                                         "Review links do not preserve the selected planning time."], "modes": []}
    try:
        origin, destination = client.resolve(request.origin), client.resolve(request.destination)
        result["resolved_endpoints"] = {"origin": origin, "destination": destination}
        for name, endpoint in (("origin", origin), ("destination", destination)):
            if endpoint.get("precision") == "building_centre":
                result["warnings"].append(f"The {name} address is located at the centre of its building, "
                                          "not at a specific entrance.")
        result["straight_line_distance_meters"] = straight_line(origin, destination)
        result["straight_line_basis"] = "Approximate surface great-circle distance between resolved points; route endpoints may be snapped to roads or stations."
    except RouteError as error:
        result.update(error.as_dict())
        result["request_accounting"] = client.budget.summary()
        return serializable(result)
    for mode in request.modes:
        try:
            if mode == "drive" and request.arrive_by:
                outcome = arrive_by_drive(client, origin, destination, request)
            else:
                if mode == "transit":
                    target = request.cutoff if request.arrive_by else request.depart_at
                    now = utc_now()
                    if target and not now - timedelta(days=7) <= target <= now + timedelta(days=100):
                        raise RouteError("unsupported_time", "Google transit supports times within 7 days past and 100 days future.")
                response = client.compute(origin, destination, mode,
                                          departure=None if request.arrive_by else request.depart_at,
                                          arrival=request.cutoff if request.arrive_by else None,
                                          prefer_rail=mode == "transit" and (request.transit_preference == "rail" or request.rail_only))
                outcome = driving_result(response, request.depart_at, request) if mode == "drive" else transit_result(response, request)
        except RouteError as error:
            outcome = error.as_dict()
        result["modes"].append({"mode": mode, **outcome, "source": "Google Maps", "review_url": review_url(origin, destination, mode),
                                "http_attempts": client.budget.attempts_for(mode)})
    success = sum(m["status"] in ("ok", "verified_candidate") for m in result["modes"])
    displayable = success or any(m["status"] == "degraded" for m in result["modes"])
    result["status"] = "ok" if success == len(request.modes) else "partial" if displayable else "no_usable_result"
    result["request_accounting"] = client.budget.summary()
    return serializable(result)
