"""Strict projection of Google Place resources into place-info.v1."""
from datetime import datetime
import math
import unicodedata
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from packages.route_planning.models import RouteError

COARSE_TYPES = {"political", "country", "locality", "route", "intersection", "postal_code",
                "postal_town", "neighborhood", "sublocality", "administrative_area", "continent",
                "natural_feature"}
BASE_FIELDS = ("id", "displayName", "formattedAddress", "googleMapsUri", "attributions")
GROUP_FIELDS = {
    "hours": ("currentOpeningHours", "regularOpeningHours", "timeZone", "utcOffsetMinutes", "businessStatus"),
    "rating": ("rating", "userRatingCount"),
    "reviews": ("reviews",),
    "website": ("websiteUri",),
}


def invalid(message="Google returned malformed place information; try again."):
    return RouteError("provider_invalid_response", message)


def text(value, *, required=False, limit=1000, multiline=False):
    if value is None and not required:
        return None
    if not isinstance(value, str) or len(value) > limit:
        raise invalid()
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    bidi = {"\u061c", "\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069"}
    cleaned = "".join("\n" if multiline and c == "\n" else " " if c in bidi or unicodedata.category(c) in ("Cc", "Cs")
                      or (unicodedata.category(c) == "Cf" and c not in ("\u200c", "\u200d")) else c for c in value)
    cleaned = "\n".join(" ".join(line.split()) for line in cleaned.splitlines()) if multiline else " ".join(cleaned.split())
    if required and not cleaned:
        raise invalid()
    return cleaned


def url(value, *, required=False, website=False):
    if value is None and not required:
        return None
    if not isinstance(value, str) or len(value) > 4096 or any(c.isspace() or unicodedata.category(c).startswith("C") for c in value):
        raise invalid()
    try:
        parsed = urlsplit(value)
        parsed.port
        valid = parsed.scheme in (("http", "https") if website else ("https",)) and parsed.hostname and not parsed.username and not parsed.password
    except ValueError:
        valid = False
    if not valid:
        raise invalid()
    return value


def localized(value, *, required=False, limit=1000, multiline=False):
    if value is None and not required:
        return None
    if not isinstance(value, dict) or set(value) - {"text", "languageCode"}:
        raise invalid()
    result = {"text": text(value.get("text"), required=required, limit=limit, multiline=multiline)}
    if value.get("languageCode") is not None:
        result["language_code"] = text(value["languageCode"], required=True, limit=64)
    return result


def attributions(value):
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > 100:
        raise invalid()
    result = []
    for item in value:
        if not isinstance(item, dict):
            raise invalid()
        provider = text(item.get("provider"), required=True)
        provider_uri = url(item.get("providerUri")) if item.get("providerUri") is not None else None
        result.append({"provider": provider, **({"uri": provider_uri} if provider_uri else {})})
    return result


def candidate(row):
    if not isinstance(row, dict):
        raise invalid()
    pid = text(row.get("id"), required=True)
    name = localized(row.get("displayName"), required=True)
    address = text(row.get("formattedAddress"))
    types = row.get("types", [])
    if not isinstance(types, list) or len(types) > 100 or any(not isinstance(v, str) for v in types):
        raise invalid()
    precise = bool(set(types) - COARSE_TYPES) and bool({"establishment", "point_of_interest"} & set(types))
    label = name["text"] + (f" — {address}" if address else "")
    return {"place_id": pid, "label": label, "display_name": name, "formatted_address": address,
            "types": types, "attributions": attributions(row.get("attributions")), "_precise": precise}


def identity(data, expected_id):
    if not isinstance(data, dict):
        raise invalid()
    pid = text(data.get("id"), required=True)
    if pid != expected_id:
        raise invalid("Google returned a different place than the requested place ID.")
    return {"place_id": pid, "display_name": localized(data.get("displayName"), required=True),
            "formatted_address": text(data.get("formattedAddress")),
            "google_maps_uri": url(data.get("googleMapsUri"), required=True),
            "attributions": attributions(data.get("attributions"))}


def finite(value, low, high):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        raise invalid()
    return value


def sanitize_json(value, *, depth=0):
    if depth > 12:
        raise invalid()
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, str):
        return text(value, limit=16384, multiline=True)
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            raise invalid()
        return value
    if isinstance(value, list):
        if len(value) > 100:
            raise invalid()
        return [sanitize_json(v, depth=depth + 1) for v in value]
    if isinstance(value, dict):
        if len(value) > 100 or any(not isinstance(k, str) or len(k) > 200 for k in value):
            raise invalid()
        return {k: sanitize_json(v, depth=depth + 1) for k, v in value.items()}
    raise invalid()


def group_hours(data):
    if not any(k in data for k in GROUP_FIELDS["hours"]):
        return {"status": "unavailable", "reason": "omitted"}
    result = {}
    for source, target in (("currentOpeningHours", "current"), ("regularOpeningHours", "regular")):
        if source in data:
            result[target] = opening_hours(data[source])
    if "timeZone" in data:
        zone_value = data["timeZone"]
        if not isinstance(zone_value, dict) or set(zone_value) - {"id", "version"}:
            raise invalid()
        zone = text(zone_value.get("id"), required=True, limit=100)
        version = text(zone_value.get("version"), limit=100) if "version" in zone_value else None
        try:
            ZoneInfo(zone)
        except (ZoneInfoNotFoundError, ValueError):
            raise invalid() from None
        result["time_zone"] = {"id": zone, **({"version": version} if version else {})}
    if "utcOffsetMinutes" in data:
        offset = data["utcOffsetMinutes"]
        if isinstance(offset, bool) or not isinstance(offset, int) or not -1440 <= offset <= 1440:
            raise invalid()
        result["utc_offset_minutes"] = offset
    if "businessStatus" in data:
        status = text(data["businessStatus"], required=True, limit=40)
        if status not in {"OPERATIONAL", "CLOSED_TEMPORARILY", "CLOSED_PERMANENTLY"}:
            raise invalid()
        result["business_status"] = status
    return {"status": "available", "data": result}


def date_value(value, *, allow_zero_day=False):
    if not isinstance(value, dict) or set(value) - {"year", "month", "day"}:
        raise invalid()
    result = {}
    for key, low, high in (("year", 1, 9999), ("month", 1, 12), ("day", 0 if allow_zero_day else 1, 31)):
        if key in value:
            item = value[key]
            if isinstance(item, bool) or not isinstance(item, int) or not low <= item <= high:
                raise invalid()
            if key != "day" or item:
                result[key] = item
    return result


def timestamp(value):
    value = text(value, required=True, limit=100)
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise invalid() from None
    return value


def opening_point(value):
    if not isinstance(value, dict) or set(value) - {"day", "hour", "minute", "date", "truncated"}:
        raise invalid()
    result = {}
    for key, low, high in (("day", 0, 6), ("hour", 0, 23), ("minute", 0, 59)):
        if key in value:
            item = value[key]
            if isinstance(item, bool) or not isinstance(item, int) or not low <= item <= high:
                raise invalid()
            result[key] = item
    if "date" in value:
        result["date"] = date_value(value["date"])
    if "truncated" in value:
        if not isinstance(value["truncated"], bool):
            raise invalid()
        result["truncated"] = value["truncated"]
    return result


def opening_hours(value):
    allowed = {"openNow", "periods", "weekdayDescriptions", "specialDays", "nextOpenTime", "nextCloseTime", "secondaryHoursType"}
    if not isinstance(value, dict) or set(value) - allowed:
        raise invalid()
    result = {}
    if "secondaryHoursType" in value:
        result["secondary_hours_type"] = text(value["secondaryHoursType"], required=True, limit=100)
    if "openNow" in value:
        if not isinstance(value["openNow"], bool):
            raise invalid()
        result["open_now"] = value["openNow"]
    if "weekdayDescriptions" in value:
        rows = value["weekdayDescriptions"]
        if not isinstance(rows, list) or len(rows) > 14:
            raise invalid()
        result["weekday_descriptions"] = [text(row, required=True) for row in rows]
    if "periods" in value:
        rows = value["periods"]
        if not isinstance(rows, list) or len(rows) > 100:
            raise invalid()
        periods = []
        for row in rows:
            if not isinstance(row, dict) or set(row) - {"open", "close"} or "open" not in row:
                raise invalid()
            periods.append({"open": opening_point(row["open"]),
                            **({"close": opening_point(row["close"])} if "close" in row else {})})
        result["periods"] = periods
    if "specialDays" in value:
        rows = value["specialDays"]
        if not isinstance(rows, list) or len(rows) > 100:
            raise invalid()
        special = []
        for row in rows:
            if not isinstance(row, dict) or set(row) - {"date", "exceptionalHours"} or "date" not in row:
                raise invalid()
            flag = row.get("exceptionalHours")
            if flag is not None and not isinstance(flag, bool):
                raise invalid()
            special.append({"date": date_value(row["date"]), **({"exceptional_hours": flag} if flag is not None else {})})
        result["special_days"] = special
    for source, target in (("nextOpenTime", "next_open_time"), ("nextCloseTime", "next_close_time")):
        if source in value:
            result[target] = timestamp(value[source])
    return result


def group_rating(data):
    if "rating" not in data and "userRatingCount" not in data:
        return {"status": "unavailable", "reason": "omitted"}
    result = {}
    if "rating" in data:
        result["rating"] = finite(data["rating"], 1, 5)
    if "userRatingCount" in data:
        count = data["userRatingCount"]
        if isinstance(count, bool) or not isinstance(count, int) or count < 0:
            raise invalid()
        result["user_rating_count"] = count
    return {"status": "available", "data": result}


def review_item(item):
    if not isinstance(item, dict):
        raise invalid()
    author = item.get("authorAttribution")
    if not isinstance(author, dict):
        raise invalid()
    out = {
        "rating": finite(item.get("rating"), 1, 5),
        "author": {"display_name": text(author.get("displayName"), required=True),
                   "profile_uri": url(author.get("uri"), required=True),
                   "photo_uri": url(author.get("photoUri"), required=True)},
        "google_maps_uri": url(item.get("googleMapsUri"), required=True),
        "attribution_complete": True,
    }
    mapping = (("name", "name"), ("relativePublishTimeDescription", "relative_publish_time_description"))
    for source, target in mapping:
        if source in item:
            out[target] = text(item[source], required=True)
    if "publishTime" in item:
        stamp = text(item["publishTime"], required=True)
        try:
            datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        except ValueError:
            raise invalid() from None
        out["publish_time"] = stamp
    for source, target in (("text", "text"), ("originalText", "original_text")):
        if source in item:
            out[target] = localized(item[source], limit=16384, multiline=True)
    for source, target in (("flagContentUri", "flag_content_uri"),):
        if source in item:
            out[target] = url(item[source], required=True)
    if "visitDate" in item:
        visit = item["visitDate"]
        out["visit_date"] = date_value(visit, allow_zero_day=True)
    return out


def group_reviews(data):
    if "reviews" not in data:
        return {"status": "unavailable", "reason": "omitted", "data": {"returned_count": 0, "provider_max_returned": 5, "complete_archive": False}}
    rows = data["reviews"]
    if not isinstance(rows, list) or len(rows) > 5:
        raise invalid()
    if not rows:
        return {"status": "unavailable", "reason": "no_reviews_returned", "data": {"returned_count": 0, "provider_max_returned": 5, "complete_archive": False}}
    valid, issues = [], []
    for index, item in enumerate(rows):
        try:
            valid.append(review_item(item))
        except RouteError:
            issues.append({"index": index, "reason": "invalid_or_incomplete_attribution"})
    if not valid:
        raise invalid()
    return {"status": "partial" if issues else "available", "data": {"returned_count": len(rows),
            "displayed_count": len(valid), "suppressed_count": len(issues), "provider_max_returned": 5,
            "order": "relevance", "complete_archive": False, "items": valid}, **({"issues": issues} if issues else {})}


def group_website(data):
    if "websiteUri" not in data:
        return {"status": "unavailable", "reason": "omitted"}
    return {"status": "available", "data": {"uri": url(data["websiteUri"], required=True, website=True), "fetched": False}}


GROUP_PARSERS = {"hours": group_hours, "rating": group_rating, "reviews": group_reviews, "website": group_website}


def parse_groups(data, requested):
    result = {group: {"status": "not_requested"} for group in GROUP_FIELDS}
    for group in requested:
        try:
            result[group] = GROUP_PARSERS[group](data)
        except RouteError:
            result[group] = {"status": "error", "reason": "provider_invalid_response"}
    usable = any(result[g]["status"] in ("available", "partial") for g in requested)
    bad = any(result[g]["status"] in ("partial", "error") for g in requested)
    status = "partial" if usable and bad else "no_usable_result" if bad else "ok"
    return result, status


def detail_fields(groups):
    fields = list(BASE_FIELDS)
    for group in groups:
        fields.extend(GROUP_FIELDS[group])
    return tuple(dict.fromkeys(fields))
