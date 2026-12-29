"""Where a message came from: the device that sent it, and that device's own location reading.

``read(body)`` takes the optional ``device`` and ``location`` of a message's request body and gives the
one answer the ``location`` tool returns during its reply. The turn driver keeps it in memory with that
reply only; it is never saved, logged or shown to the model unless the assistant calls the tool, and
nothing else (address, headers, an earlier message, another client) ever fills it in.

    "device":   {"kind": one of KINDS, "client": "app" | "browser" | "terminal"}
    "location": {"latitude": N, "longitude": N, "accuracy_m": N, "at": RFC 3339 time, "time_zone": IANA name}
             or {"unavailable": "off" | "not_allowed" | "not_ready" | "failed"}

A field that is not in this form counts as absent and never refuses the message; an unknown time zone
is left out of an otherwise good reading.
"""
import datetime
from zoneinfo import ZoneInfo

KINDS = {"iphone": "iPhone", "ipad": "iPad", "mac": "Mac", "windows": "Windows computer",
         "linux": "Linux computer", "android": "Android device", "other": "other device"}
CLIENTS = {"app": "{}", "browser": "{} (browser)", "terminal": "Terminal on the {}"}
UNKNOWN_DEVICE = "unknown device"
MAX_ACCURACY_M = 100_000
# Why there is no reading: the client's own reasons, and ``not_sent`` for a message without a usable one.
REASONS = {
    "off": "Location sharing is off on the {} that sent this message.",
    "not_allowed": "The {} that sent this message is not allowed to use its location.",
    "not_ready": "The {} that sent this message had not found its location yet.",
    "failed": "The {} that sent this message could not find its location.",
    "not_sent": "No location came with this message.",
}


def _device(value) -> str:
    try:
        return CLIENTS[value["client"]].format(KINDS[value["kind"]])
    except (KeyError, TypeError):
        return UNKNOWN_DEVICE


def _number(value, low: float, high: float):
    if type(value) not in (int, float) or not low <= value <= high:
        raise ValueError
    return value


def _utc(moment: datetime.datetime) -> str:
    return moment.astimezone(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _coordinate(value: float) -> str:
    """A plain decimal, as the route tool's coordinate fields take it."""
    return f"{value:.7f}".rstrip("0").rstrip(".")


def _reading(value) -> dict | None:
    try:
        latitude, longitude = _number(value["latitude"], -90, 90), _number(value["longitude"], -180, 180)
        measured = datetime.datetime.fromisoformat(value["at"])
        if measured.tzinfo is None:
            return None
        reading = {"latitude": latitude, "longitude": longitude,
                   "coordinates": f"{_coordinate(latitude)},{_coordinate(longitude)}",
                   "accuracy_m": _number(value["accuracy_m"], 0, MAX_ACCURACY_M), "measured_at": _utc(measured)}
    except (KeyError, TypeError, ValueError, OverflowError):
        return None
    try:
        reading["time_zone"] = ZoneInfo(value["time_zone"]).key
    except (KeyError, TypeError, ValueError, OSError):
        pass
    return reading


def read(body: dict, now: datetime.datetime | None = None) -> dict:
    """The ``location`` tool's answer for the message in ``body``, received ``now``."""
    device, location = _device(body.get("device")), body.get("location")
    reading = _reading(location)
    if reading is not None:
        received = _utc(now or datetime.datetime.now(datetime.timezone.utc))
        return {"available": True, "device": device, **reading, "message_received_at": received}
    given = location.get("unavailable") if isinstance(location, dict) else None
    reason = given if given in tuple(REASONS) else "not_sent"
    return {"available": False, "device": device, "reason": reason,
            "message": f"{REASONS[reason].format(device)} Ask for a place."}
