"""Local-day windows, relative dates and time classification for one weather request.

Audience: weather adapters and the coordinator.

A requested day is the span between two local-midnight instants under IANA rules.
A point row belongs to the day when ``start <= time < end``; a period belongs to it
when its interval overlaps the day. Instants are exact: nothing is rounded to a
label, so half-hour and quarter-hour zones keep ``:30``/``:45`` row times.
``expected_hours`` counts the whole UTC hours inside the day (23, 24 or 25 for
integer-offset zones; the true count elsewhere) and ``hourly_periods`` the whole
UTC hours fully contained in it (one fewer in fractional-offset zones, whose two
straddling hours overlap a day boundary). When a local midnight does not exist or
occurs twice, the earlier IANA resolution is used and the instant is re-expressed
in its real local offset.

Compare instants with ``epoch()`` (or ``DayWindow.contains``), never with ``<`` or
subtraction between two datetimes that share a ZoneInfo: Python compares those by
wall clock, so the repeated hour of a DST fold would look like no time at all.
"""
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
import math
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

UTC = timezone.utc
EARLIEST_DATE = date(1940, 1, 1)
MAX_FUTURE_DAYS = 15
RELATIONS = ("past", "today", "future")
_ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
# Placeable epoch range. The floor is one UTC day below the product's date floor because the
# first supported local day begins on 1939-12-31 UTC in positive-offset zones (Tokyo
# 1940-01-01T00:00+09:00 is -946803600); the ceiling is the last instant datetime can hold.
_MIN_EPOCH = int(datetime.combine(EARLIEST_DATE - timedelta(days=1), time.min, tzinfo=UTC).timestamp())  # -946857600
_MAX_EPOCH = 253402300799  # 9999-12-31T23:59:59Z


class InvalidInput(ValueError):
    """A request the contract rejects before any network activity."""


def utc_now() -> datetime:
    return datetime.now(UTC)


def zone(name) -> ZoneInfo:
    """Resolve an IANA zone name or raise InvalidInput."""
    if not isinstance(name, str) or not name or len(name) > 100 or name != name.strip():
        raise InvalidInput("Use an IANA timezone name, such as America/New_York.")
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, OSError) as exc:
        raise InvalidInput("Use an IANA timezone name, such as America/New_York.") from exc


def local_today(now: datetime, tz) -> date:
    return now.astimezone(tz).date()


def resolve_date(text, today: date) -> date:
    """Turn ``today``, ``tomorrow`` or ``YYYY-MM-DD`` into a local calendar date."""
    if text == "today":
        return today
    if text == "tomorrow":
        return today + timedelta(days=1)
    if isinstance(text, str) and _ISO_DATE.fullmatch(text):
        try:
            return date.fromisoformat(text)
        except ValueError:
            pass
    raise InvalidInput("Date must be YYYY-MM-DD, today, or tomorrow.")


def check_supported(local_date: date, today: date) -> None:
    """Reject dates outside the product range before any request is made."""
    latest = today + timedelta(days=MAX_FUTURE_DAYS)
    if local_date < EARLIEST_DATE or local_date > latest:
        raise InvalidInput(
            f"Supported dates: {EARLIEST_DATE.isoformat()} through {latest.isoformat()} "
            f"({MAX_FUTURE_DAYS} days after local today).")


def midnight(local_date: date, tz) -> datetime:
    """The first instant of a local date, expressed in its real local offset."""
    naive = datetime.combine(local_date, time.min, tzinfo=tz)
    return naive.astimezone(UTC).astimezone(tz)


def epoch(instant: datetime) -> float:
    """Fold-aware POSIX seconds of an aware datetime; the safe key for ordering instants."""
    return instant.timestamp()


def hourly_instants(start: datetime, end: datetime) -> int:
    """Count the whole UTC hours T with ``start <= T < end``: the day's point instants."""
    return math.ceil(end.timestamp() / 3600) - math.ceil(start.timestamp() / 3600)


def hourly_periods(start: datetime, end: datetime) -> int:
    """Count the whole UTC hours ``[T - 1 h, T]`` with ``start <= T - 1 h`` and ``T <= end``.

    These are the day's ``within_day`` accumulation periods: 23/24/25 in
    integer-offset zones, one fewer in fractional-offset zones.
    """
    return math.floor(end.timestamp() / 3600) - math.ceil(start.timestamp() / 3600)


def closing_endpoint(instant: datetime) -> datetime:
    """The first whole UTC hour at or after ``instant``, as an aware UTC datetime.

    An hourly provider's period that overlaps ``instant`` ends here, so a request
    must reach this endpoint to fetch a day's closing period, even when it falls on
    the next UTC date (fractional-offset zones).
    """
    return datetime.fromtimestamp(math.ceil(instant.timestamp() / 3600) * 3600, UTC)


def relation(local_date: date, today: date) -> str:
    if local_date < today:
        return "past"
    return "today" if local_date == today else "future"


@dataclass(frozen=True)
class DayWindow:
    """One requested local day: ``[start, end)`` between two local midnights."""
    local_date: date
    timezone: str
    start: datetime
    end: datetime
    relation: str
    expected_hours: int

    @property
    def tz(self):
        return self.start.tzinfo

    def contains(self, instant: datetime) -> bool:
        return epoch(self.start) <= epoch(instant) < epoch(self.end)

    def period_scope(self, start: datetime, end: datetime) -> str | None:
        """``within_day`` when ``[start, end]`` lies inside the day, ``overlaps_boundary``
        when it crosses a day boundary, None when it lies wholly outside the day."""
        day_start, day_end = epoch(self.start), epoch(self.end)
        first, last = epoch(start), epoch(end)
        if day_start <= first and last <= day_end:
            return "within_day"
        if last > day_start and first < day_end:
            return "overlaps_boundary"
        return None

    @property
    def expected_periods(self) -> int:
        """Whole UTC-hour periods fully inside the day (the ``within_day`` count)."""
        return hourly_periods(self.start, self.end)

    def localize(self, instant: datetime) -> datetime:
        return instant.astimezone(self.tz)

    def as_dict(self) -> dict:
        return {"local_date": self.local_date.isoformat(), "relation": self.relation,
                "start": local_iso(self.start), "end": local_iso(self.end),
                "expected_hours": self.expected_hours}


def day_window(local_date: date, tz_name: str, *, now: datetime) -> DayWindow:
    """Build the window for ``local_date`` in ``tz_name``; ``now`` fixes local today."""
    tz = zone(tz_name)
    today = local_today(now, tz)
    start = midnight(local_date, tz)
    end = midnight(local_date + timedelta(days=1), tz)
    return DayWindow(local_date, tz_name, start, end, relation(local_date, today),
                     hourly_instants(start, end))


def local_iso(instant: datetime) -> str:
    """Local-offset ISO 8601 with second precision, e.g. ``2026-11-05T14:00:00-05:00``."""
    return instant.replace(microsecond=0).isoformat()


def utc_iso(instant: datetime) -> str:
    """UTC ISO 8601 with a ``Z`` suffix, e.g. ``2026-11-04T05:40:12Z``."""
    return instant.astimezone(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def instant_from_epoch(value) -> datetime | None:
    """An aware UTC instant from an integer epoch second in the placeable range; None for anything else.

    Negative epochs are ordinary instants: every instant a supported local day can
    contain is accepted, down to ``_MIN_EPOCH``. A stamp outside the range, a bool, a
    float, a string or None is malformed, and a platform that cannot convert an
    in-range stamp yields None rather than an exception.
    """
    if isinstance(value, bool) or not isinstance(value, int) or not _MIN_EPOCH <= value <= _MAX_EPOCH:
        return None
    try:
        return datetime.fromtimestamp(value, UTC)
    except (OverflowError, OSError, ValueError):
        return None


def instant_from_iso(text) -> datetime | None:
    """An aware instant from an ISO 8601 string with offset; None otherwise."""
    if not isinstance(text, str) or not 20 <= len(text) <= 40:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00") if text.endswith("Z") else text)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def classify_model_row(row_time: datetime, retrieved_at: datetime, day_relation: str,
                       past_kind: str) -> str:
    """``data_kind`` for a model (non-observation) point or period.

    A past day keeps the product's past kind (``past_model_data`` or ``reanalysis``).
    Every other day compares the entry's own instant with ``retrieved_at``: a point
    uses its ``time`` and a period its ``end`` (its ``reference_time`` when the bounds
    are unknown), so an elapsed instant is never called a forecast, even when the day
    was classified ``future`` at request time and midnight passed before retrieval.
    """
    if day_relation == "past":
        return past_kind
    return "past_model_data" if epoch(row_time) <= epoch(retrieved_at) else "forecast"


def probability_applies(instant: datetime, retrieved_at: datetime) -> bool:
    """Chance of precipitation exists only for a period that has not ended.

    ``instant`` is the period's ``end`` when known, otherwise its ``reference_time``.
    """
    return epoch(instant) > epoch(retrieved_at)


def section_data_kind(kinds) -> str | None:
    """One kind when every row agrees, ``mixed`` otherwise, None for no rows."""
    distinct = {kind for kind in kinds if kind is not None}
    if not distinct:
        return None
    return distinct.pop() if len(distinct) == 1 else "mixed"


def event_span(*, onset=None, effective=None, sent=None, ends=None, expires=None):
    """Alert event span: ``[onset ?? effective ?? sent, ends ?? expires]``."""
    start = onset if onset is not None else effective if effective is not None else sent
    end = ends if ends is not None else expires
    return start, end


def alert_validity(span_start, span_end, *, as_of: datetime, window: DayWindow) -> dict:
    """Frozen validity flags for one alert item.

    Both flags are None when either bound is unknown or the span is contradictory
    (end before start); ``contradictory`` reports the latter so callers can name it
    in ``unavailable_fields``. Nothing is ever dropped by these rules.
    """
    if span_start is None or span_end is None:
        return {"in_effect_now": None, "overlaps_requested_day": None, "contradictory": False}
    start, end, now = epoch(span_start), epoch(span_end), epoch(as_of)
    if end < start:
        return {"in_effect_now": None, "overlaps_requested_day": None, "contradictory": True}
    return {"in_effect_now": start <= now < end,
            "overlaps_requested_day": start < epoch(window.end) and end > epoch(window.start),
            "contradictory": False}
