"""Bounded resolution and details orchestration."""
from packages.route_planning.client import Budget
from packages.route_planning.models import RouteError, straight_line, utc_iso, validate_coordinates
from .details import candidate, detail_fields, identity, invalid, parse_groups, url

PLACE_SKUS = {"places_search": "Text Search Pro", "place_details": "Place Details Enterprise"}
NEARBY_FIELDS = ("places.id", "places.displayName", "places.formattedAddress", "places.location",
                 "places.types", "places.googleMapsUri", "places.attributions")
NEARBY_RESULTS = 5
NEARBY_RADIUS_METERS = 2000.0


class PlaceBudget(Budget):
    def __init__(self, *, details_sku="Place Details Enterprise", **kwargs):
        super().__init__(max_attempts=4, max_retries=2, deadline_seconds=60, **kwargs)
        self.details_sku = details_sku

    def summary(self):
        value = super().summary()
        skus = {**PLACE_SKUS, "place_details": self.details_sku}
        value["by_category"] = {name: {"attempts": self.counts[name], "expected_sku": sku}
                                for name, sku in skus.items()}
        return value


def _resolve(request, client):
    if request.place_id:
        return request.place_id, None
    fields = ("places.id", "places.displayName", "places.formattedAddress", "places.types",
              "places.attributions", "nextPageToken")
    response = client.search_places(fields, {"textQuery": request.query, "pageSize": 3,
                                             **({"languageCode": request.language_code} if request.language_code else {})})
    data = response["data"]
    rows, more = data.get("places", []), data.get("nextPageToken", "")
    if not isinstance(rows, list) or len(rows) > 100 or not isinstance(more, str):
        raise RouteError("provider_invalid_response", "Google returned malformed place candidates; try again.")
    candidates = [candidate(row) for row in rows[:3]]
    if not candidates:
        raise RouteError("not_found", "Google returned no place candidate for this query.")
    if len(rows) != 1 or more or not candidates[0]["_precise"]:
        raise RouteError("needs_clarification", "Choose a precise candidate place ID and repeat the request.", {
            "candidates": [{k: v for k, v in row.items() if not k.startswith("_")} for row in candidates],
            "has_more": bool(more),
        })
    return candidates[0]["place_id"], candidates[0]


def get_place(request, client):
    if hasattr(client.budget, "details_sku"):
        client.budget.details_sku = "Place Details Enterprise + Atmosphere" if "reviews" in request.include else "Place Details Enterprise"
    result = {"schema_version": "place-info.v1", "request": request.as_dict(), "source": "Google Maps",
              "groups": {g: {"status": "not_requested"} for g in ("hours", "rating", "reviews", "website")},
              "warnings": ["Place information reflects Google data at lookup time and can be incomplete or change."]}
    try:
        place_id, resolution = _resolve(request, client)
        if resolution:
            result["resolution"] = {k: v for k, v in resolution.items() if not k.startswith("_")}
            result["place"] = {"place_id": place_id, "display_name": resolution["display_name"],
                               "formatted_address": resolution.get("formatted_address"),
                               "attributions": resolution.get("attributions", [])}
        else:
            result["place"] = {"place_id": place_id}
        fields = detail_fields(request.include)
        response = client.place_details(place_id, fields, language_code=request.language_code)
        data = response["data"]
        result["place"] = identity(data, place_id)
        result["groups"], result["status"] = parse_groups(data, request.include)
        result["queried_at"] = utc_iso(response["queried_at"])
        result["completed_at"] = utc_iso(response["completed_at"])
        if "reviews" in request.include:
            result["display_requirements"] = {"human_review_text": "withheld",
                "reason": "A compliant rich consumer must display available author avatar, name, profile and individual Google Maps review link.",
                "ordering": "Google relevance; at most five reviews; not a complete archive."}
    except RouteError as error:
        result.update(error.as_dict())
        for group in request.include:
            result["groups"][group] = {"status": "error", "reason": error.code}
    result["request_accounting"] = client.budget.summary()
    return result


def nearby_body(request):
    """The Text Search body. Google does not document whether ``rankPreference: DISTANCE`` may be
    combined with a circle bias, so it is left out and ``nearby_candidates`` sorts by distance."""
    return {"textQuery": request.search, "pageSize": NEARBY_RESULTS,
            "locationBias": {"circle": {"center": request.center, "radius": NEARBY_RADIUS_METERS}},
            **({"languageCode": request.language_code} if request.language_code else {})}


def nearby_candidates(data, center):
    """Google's matches, nearest first. Their coordinates are used for the distance and dropped."""
    rows = data.get("places", [])
    if not isinstance(rows, list):
        raise invalid()
    found = []
    for row in rows[:NEARBY_RESULTS]:
        place = {k: v for k, v in candidate(row).items() if not k.startswith("_")}
        try:
            point = validate_coordinates(row.get("location"))
        except RouteError:
            raise invalid() from None
        found.append({**place, "google_maps_uri": url(row.get("googleMapsUri"), required=True),
                      "straight_line_distance_meters": round(straight_line(center, point))})
    return sorted(found, key=lambda place: place["straight_line_distance_meters"])


def get_nearby(request, client):
    result = {"schema_version": "place-info.v1", "request": request.as_dict(), "source": "Google Maps",
              "warnings": ["Up to five of Google's best matches around the point, nearest first; closer places can be "
                           "missing. Distances are straight lines, not walking or driving distances."]}
    try:
        response = client.search_places(NEARBY_FIELDS, nearby_body(request))
        result.update(status="ok", candidates=nearby_candidates(response["data"], request.center),
                      queried_at=utc_iso(response["queried_at"]), completed_at=utc_iso(response["completed_at"]))
    except RouteError as error:
        result.update(error.as_dict())
    result["request_accounting"] = client.budget.summary()
    return result
