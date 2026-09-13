"""Concise plain text rendering of the same versioned JSON facts."""
from datetime import datetime
from .models import time_zone


def clean(value, limit=240):
    return " ".join(str(value).split())[:limit].replace("\x1b", "")


def render(result: dict) -> str:
    request = result.get("request", {})
    units = request.get("units", "metric")
    zone = time_zone(request.get("time_zone"))

    def stamp(value):
        return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(zone).strftime("%Y-%m-%d %H:%M:%S %Z") if value else "unknown"

    def distance(value):
        return f"{value / 1609.344:.1f} mi" if units == "imperial" else f"{value / 1000:.1f} km"

    lines = [f'Route plan: {result["status"]}']
    endpoints = result.get("resolved_endpoints")
    if endpoints:
        lines.append(f'{clean(endpoints["origin"]["label"])} → {clean(endpoints["destination"]["label"])}')
        lines.append(f'Approximate straight-line distance: {distance(result["straight_line_distance_meters"])}')
    if result.get("message"):
        lines.append(clean(result["message"], 500))
    if result.get("candidates"):
        for c in result["candidates"]:
            lines.append(f'Candidate: {clean(c.get("label", ""))} | place_id: {clean(c.get("place_id", ""))}')
    for mode in result.get("modes", []):
        lines.append(f'\n{mode["mode"].capitalize()}: {mode["status"]} ({mode.get("http_attempts", 0)} API attempts)')
        if mode.get("message"):
            lines.append(clean(mode["message"], 500))
        if mode.get("distance_meters") is not None:
            lines.append(f'Route: {distance(mode["distance_meters"])}; duration {mode["duration_seconds"] / 60:.1f} min')
        if mode.get("departure"):
            lines.append(f'Depart: {stamp(mode["departure"])}; estimated arrival: {stamp(mode["arrival"])}')
        if mode.get("completion_adjusted_arrival"):
            lines.append(f'Arrival adjusted for lookup time: {stamp(mode["completion_adjusted_arrival"])} (estimate)')
        if mode.get("traffic_basis"):
            lines.append(f'Traffic basis: {mode["traffic_basis"]}; historical baseline: ' +
                         (f'{mode["static_duration_seconds"] / 60:.1f} min' if mode.get("static_duration_seconds") is not None else "unavailable"))
        if mode.get("segments"):
            wait = mode.get("initial_wait_seconds")
            lines.append(f'Walking {mode["walking_seconds"] / 60:.1f} min; transfers {mode["transfers"]}' +
                         (f'; initial wait {wait / 60:.1f} min; elapsed from readiness {mode["elapsed_from_readiness_seconds"] / 60:.1f} min' if wait is not None else ""))
            for segment in mode["segments"]:
                lines.append(f'  {clean(segment["line"])} ({clean(segment["vehicle"])}): {clean(segment["departure_stop"])} '
                             f'{stamp(segment["departure"])} → {clean(segment["arrival_stop"])} {stamp(segment["arrival"])}')
        evaluation = mode.get("deadline", {})
        if evaluation.get("status") and evaluation["status"] != "not_requested":
            slack = evaluation.get("slack_seconds")
            lines.append(f'Deadline: {evaluation["status"]}; buffer {evaluation["buffer_minutes"]:g} min' +
                         (f'; margin {slack / 60:+.1f} min' if slack is not None else ""))
        if mode.get("search"):
            search = mode["search"]
            lines.append(f'Checked {len(search["samples"])} samples including verification. Effective earliest departure: {stamp(search["effective_earliest_departure"])}.')
            lines.append(search["note"] if mode["status"] == "verified_candidate" else "Limited search; this is not proof that travel is impossible.")
        if mode.get("timing_note"):
            lines.append(mode["timing_note"])
        if mode.get("review_url"):
            lines.append(f'Review: {mode["review_url"]}')
    accounting = result.get("request_accounting")
    if accounting:
        lines.append(f'\nTotal HTTP attempts: {accounting["total_attempts"]}; inferred categories below are not actual billed usage.')
        for category, item in accounting.get("by_category", {}).items():
            if item["attempts"]:
                lines.append(f'  {category}: {item["attempts"]} — {item["expected_sku"]}')
    for warning in result.get("warnings", []):
        lines.append(warning)
    lines.append("Source: Google Maps — https://maps.google.com/")
    attribution_sources = list(endpoints.values()) if endpoints else []
    attribution_sources.extend(result.get("candidates", []))
    if attribution_sources:
        seen = set()
        for endpoint in attribution_sources:
            for attribution in endpoint.get("attributions", []):
                label = clean(attribution.get("displayName", ""))
                uri = clean(attribution.get("uri", ""), 2000)
                if (label, uri) not in seen:
                    lines.append(f'Additional attribution: {label} {uri}')
                    seen.add((label, uri))
    return "\n".join(lines)
