"""Validated public inputs. Time arithmetic never inherits the host timezone."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import math
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


class RouteError(Exception):
    def __init__(self, code: str, message: str, details: dict | None = None):
        super().__init__(message)
        self.code, self.message, self.details = code, message, details or {}

    def as_dict(self) -> dict:
        return {"status": self.code, "message": self.message, **self.details}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def number(value, label: str, low: float, high: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high or not math.isfinite(value):
        raise RouteError("invalid_input", f"{label} must be a finite number from {low} to {high}.")
    return float(value)


def validate_coordinates(value: dict) -> dict:
    if not isinstance(value, dict) or set(value) != {"latitude", "longitude"}:
        raise RouteError("invalid_input", "Coordinates need exactly latitude and longitude.")
    return {"latitude": number(value["latitude"], "latitude", -90, 90),
            "longitude": number(value["longitude"], "longitude", -180, 180)}


def location(value) -> dict:
    if isinstance(value, str):
        value = {"address": value}
    if not isinstance(value, dict) or len(value) != 1 or not set(value) <= {"address", "query", "place_id", "lat_lng"}:
        raise RouteError("invalid_input", "Each endpoint needs exactly one address, query, place_id or lat_lng.")
    kind, data = next(iter(value.items()))
    if kind == "lat_lng":
        return {kind: validate_coordinates(data)}
    if not isinstance(data, str) or not data.strip() or len(data) > 1000 or any(ord(c) < 32 for c in data):
        raise RouteError("invalid_input", "Endpoint text must be nonempty, at most 1000 characters, and contain no control characters.")
    return {kind: data.strip()}


def time_zone(value: str | None):
    if value is None:
        return timezone.utc
    if not isinstance(value, str):
        raise RouteError("invalid_input", "time_zone must be an IANA timezone name.")
    try:
        return ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError):
        raise RouteError("invalid_input", "Unknown IANA time_zone; for example use America/Los_Angeles.") from None


def parse_time(value, zone_name: str | None = None) -> datetime:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:[Zz]|[+-]\d{2}:\d{2})?", value):
        raise RouteError("invalid_input", "Times need an ISO date and time with an explicit offset, or a time_zone.")
    try:
        dt = datetime.fromisoformat(value.replace("z", "+00:00").replace("Z", "+00:00"))
    except ValueError:
        raise RouteError("invalid_input", "Invalid calendar date, time or UTC offset.") from None
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc)
    if zone_name is None:
        raise RouteError("needs_clarification", "Local time needs an explicit IANA time_zone or UTC offset.")
    zone = time_zone(zone_name)
    possibilities = {dt.replace(tzinfo=zone, fold=f).astimezone(timezone.utc)
                     for f in (0, 1)
                     if dt.replace(tzinfo=zone, fold=f).astimezone(timezone.utc).astimezone(zone).replace(tzinfo=None) == dt}
    if len(possibilities) != 1:
        raise RouteError("needs_clarification", "This local time is missing or repeated at a daylight-saving transition; supply a valid explicit UTC offset.")
    return possibilities.pop()


@dataclass(frozen=True)
class Request:
    origin: dict
    destination: dict
    modes: tuple[str, ...]
    received_at: datetime
    depart_at: datetime | None
    arrive_by: datetime | None
    arrival_deadline: datetime | None
    earliest_departure: datetime | None
    time_zone: str | None
    buffer_minutes: float
    transit_preference: str
    rail_only: bool
    units: str

    @property
    def cutoff(self):
        deadline = self.arrive_by or self.arrival_deadline
        return deadline - timedelta(minutes=self.buffer_minutes) if deadline else None

    def as_dict(self):
        return {"origin": self.origin, "destination": self.destination, "modes": list(self.modes),
                "received_at": utc_iso(self.received_at),
                "depart_at": utc_iso(self.depart_at) if self.depart_at else (None if self.arrive_by else "now"),
                "arrive_by": utc_iso(self.arrive_by) if self.arrive_by else None,
                "arrival_deadline": utc_iso(self.arrival_deadline) if self.arrival_deadline else None,
                "earliest_departure": utc_iso(self.earliest_departure) if self.earliest_departure else None,
                "time_zone": self.time_zone or "UTC", "buffer_minutes": self.buffer_minutes,
                "transit_preference": self.transit_preference, "rail_only": self.rail_only, "units": self.units}


def parse_request(data: dict, now: datetime | None = None) -> Request:
    allowed = {"origin", "destination", "modes", "depart_at", "arrive_by", "arrival_deadline",
               "earliest_departure", "time_zone", "buffer_minutes", "transit_preference", "rail_only", "units"}
    if not isinstance(data, dict) or set(data) - allowed:
        raise RouteError("invalid_input", "Request must be an object with only the documented fields.")
    if not {"origin", "destination"} <= set(data):
        raise RouteError("invalid_input", "origin and destination are required.")
    now = now or utc_now()
    origin, destination = location(data["origin"]), location(data["destination"])
    modes = data.get("modes", ["drive"])
    if not isinstance(modes, list) or not modes or any(m not in ("drive", "transit") for m in modes) or len(set(modes)) != len(modes):
        raise RouteError("invalid_input", "modes must be a unique nonempty list of drive and/or transit.")
    zone = data.get("time_zone")
    time_zone(zone)
    if "arrive_by" in data and ("depart_at" in data or "arrival_deadline" in data):
        raise RouteError("invalid_input", "arrive_by is incompatible with depart_at and arrival_deadline.")
    if "earliest_departure" in data and ("arrive_by" not in data or "drive" not in modes):
        raise RouteError("invalid_input", "earliest_departure requires driving arrive_by.")
    pref, rail = data.get("transit_preference", "any"), data.get("rail_only", False)
    if pref not in ("any", "rail") or not isinstance(rail, bool):
        raise RouteError("invalid_input", "transit_preference must be any or rail; rail_only must be boolean.")
    if "transit" not in modes and ("transit_preference" in data or "rail_only" in data):
        raise RouteError("invalid_input", "Transit options require transit mode.")
    units = data.get("units", "metric")
    if units not in ("metric", "imperial"):
        raise RouteError("invalid_input", "units must be metric or imperial.")
    buffer = number(data.get("buffer_minutes", 0), "buffer_minutes", 0, 1440)
    depart = None if data.get("depart_at", "now") == "now" else parse_time(data["depart_at"], zone)
    arrive = parse_time(data["arrive_by"], zone) if "arrive_by" in data else None
    deadline = parse_time(data["arrival_deadline"], zone) if "arrival_deadline" in data else None
    earliest = parse_time(data["earliest_departure"], zone) if "earliest_departure" in data else None
    if depart and depart <= now and "drive" in modes:
        raise RouteError("stale_departure", "Driving departure is in the past; select a future departure or now.")
    if earliest and earliest < now:
        raise RouteError("stale_departure", "earliest_departure is in the past; supply a future instant or omit it.")
    if arrive and arrive <= now:
        raise RouteError("invalid_input", "arrive_by must be in the future.")
    return Request(origin, destination, tuple(modes), now, depart, arrive, deadline, earliest, zone, buffer, pref, rail, units)


def straight_line(a: dict, b: dict) -> float:
    lat1, lat2 = math.radians(a["latitude"]), math.radians(b["latitude"])
    dlat = lat2 - lat1
    dlon = math.radians(b["longitude"] - a["longitude"])
    hav = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 6371008.8 * 2 * math.asin(math.sqrt(max(0, min(1, hav))))
