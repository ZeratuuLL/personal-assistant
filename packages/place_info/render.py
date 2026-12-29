"""Plain-text rendering for non-review place facts and nearby candidates."""
import unicodedata


def clean(value, limit=1000):
    return " ".join("".join(c if not unicodedata.category(c).startswith("C") else " " for c in str(value)).split())[:limit]


def render(result):
    lines = [f'Place information: {result.get("status", "error")}']
    place = result.get("place")
    if place:
        display = place.get("display_name")
        lines.append(clean(display.get("text")) if isinstance(display, dict) and display.get("text") else
                     "Place ID: " + clean(place.get("place_id", "unknown")))
        if place.get("formatted_address"):
            lines.append(clean(place["formatted_address"]))
        if place.get("google_maps_uri"):
            lines.append("Google Maps: " + clean(place["google_maps_uri"], 4096))
    if result.get("message"):
        lines.append(clean(result["message"]))
    for row in result.get("candidates", []):
        lines.append(f'Candidate: {clean(row.get("label", ""))} | place_id: {clean(row.get("place_id", ""))}')
        if "straight_line_distance_meters" in row:
            lines.append(f'  {row["straight_line_distance_meters"]} m in a straight line | Google Maps: {clean(row["google_maps_uri"], 4096)}')
        for attribution in row.get("attributions", []):
            lines.append("  Additional attribution: " + clean(attribution.get("provider", "")) +
                         (" " + clean(attribution["uri"], 4096) if attribution.get("uri") else ""))
    groups = result.get("groups")
    if not isinstance(groups, dict):
        lines.extend(result.get("warnings", []))
        lines.append("Source: Google Maps — https://maps.google.com/")
        return "\n".join(lines)
    hours = groups.get("hours", {})
    if hours.get("status") != "not_requested":
        lines.append("Hours: " + hours.get("status", "unknown"))
        data = hours.get("data", {})
        current = data.get("current", {}) if isinstance(data, dict) else {}
        if isinstance(current, dict) and "open_now" in current:
            lines.append("Open now (provider observation): " + ("yes" if current["open_now"] is True else "no"))
        if data.get("business_status"):
            lines.append("Business status: " + clean(data["business_status"]))
        for label, schedule in (("Current schedule", current),
                                ("Regular schedule", data.get("regular", {}) if isinstance(data, dict) else {})):
            descriptions = schedule.get("weekday_descriptions", []) if isinstance(schedule, dict) else []
            if isinstance(descriptions, list) and descriptions:
                lines.append(label + ":")
                for description in descriptions[:7]:
                    lines.append("  " + clean(description))
    rating = groups.get("rating", {})
    if rating.get("status") != "not_requested":
        data = rating.get("data", {})
        lines.append("Rating: " + (rating.get("status", "unknown") if rating.get("status") != "available" else str(data.get("rating", "unavailable")) +
                     (f' from {data["user_rating_count"]} ratings' if "user_rating_count" in data else "")))
    website = groups.get("website", {})
    if website.get("status") == "available":
        lines.append("Website: " + clean(website["data"]["uri"], 4096))
    elif website.get("status") not in (None, "not_requested"):
        lines.append("Website: " + website.get("status", "unknown"))
    reviews = groups.get("reviews", {})
    if reviews.get("status") != "not_requested":
        lines.append("Reviews: structured retrieval only; review text is withheld from terminal output.")
    accounting = result.get("request_accounting", {})
    if accounting:
        lines.append(f'HTTP attempts: {accounting.get("total_attempts", 0)}; inferred categories are not actual billed usage.')
    if result.get("queried_at"):
        lines.append("Observed at: " + clean(result["queried_at"]))
    lines.extend(result.get("warnings", []))
    lines.append("Source: Google Maps — https://maps.google.com/")
    if place:
        for attribution in place.get("attributions", []):
            lines.append("Additional attribution: " + clean(attribution.get("provider", "")) +
                         (" " + clean(attribution["uri"], 4096) if attribution.get("uri") else ""))
    return "\n".join(lines)
