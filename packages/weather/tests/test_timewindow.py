"""Local-day windows, relative dates and time classification."""
from datetime import date, datetime, timedelta, timezone
import unittest

from packages.weather import timewindow
from packages.weather.timewindow import InvalidInput, day_window, epoch

from helpers import NOW, hourly_instants

UTC = timezone.utc


def window(tz, day, now=NOW):
    return day_window(date.fromisoformat(day), tz, now=now)


def span(day):
    """Elapsed time of a window as a timedelta, measured on the fold-aware epoch."""
    return timedelta(seconds=epoch(day.end) - epoch(day.start))


class LocalDayTests(unittest.TestCase):
    def test_dst_short_and_long_days(self):
        short = window("America/New_York", "2026-03-08")
        self.assertEqual(("2026-03-08T00:00:00-05:00", "2026-03-09T00:00:00-04:00", 23),
                         (short.start.isoformat(), short.end.isoformat(), short.expected_hours))
        self.assertEqual(timedelta(hours=23), span(short))
        long = window("America/New_York", "2026-11-01")
        self.assertEqual(25, long.expected_hours)
        self.assertEqual(timedelta(hours=25), span(long))
        instants = hourly_instants(long)
        self.assertEqual(25, len({epoch(t) for t in instants}))
        # The repeated 01:00 hour appears twice with distinct offsets, not as duplicate labels.
        first, second = [t for t in instants if t.hour == 1]
        self.assertEqual(["2026-11-01T01:00:00-04:00", "2026-11-01T01:00:00-05:00"],
                         [first.isoformat(), second.isoformat()])
        # Same-zone datetimes compare by wall clock, which is why the contract orders by epoch.
        self.assertEqual(first, second)
        self.assertEqual(3600, epoch(second) - epoch(first))
        self.assertTrue(long.contains(first) and long.contains(second))

    def test_window_bounds_are_half_open(self):
        day = window("America/New_York", "2026-11-05")
        self.assertTrue(day.contains(day.start))
        self.assertFalse(day.contains(day.end))
        self.assertTrue(day.contains(day.end - timedelta(seconds=1)))
        self.assertFalse(day.contains(day.start - timedelta(seconds=1)))
        self.assertEqual({"local_date": "2026-11-05", "relation": "future",
                          "start": "2026-11-05T00:00:00-05:00", "end": "2026-11-06T00:00:00-05:00",
                          "expected_hours": 24}, day.as_dict())

    def test_fractional_offset_zones_keep_exact_instants(self):
        kathmandu = window("Asia/Kathmandu", "2026-11-05")
        self.assertEqual(24, kathmandu.expected_hours)
        instants = hourly_instants(kathmandu)
        self.assertEqual("2026-11-05T00:45:00+05:45", instants[0].isoformat())
        self.assertEqual("2026-11-05T23:45:00+05:45", instants[-1].isoformat())
        self.assertEqual(0, instants[0].astimezone(UTC).minute)
        kolkata = window("Asia/Kolkata", "2026-11-05")
        self.assertEqual("2026-11-05T00:30:00+05:30", hourly_instants(kolkata)[0].isoformat())


class RelativeDateTests(unittest.TestCase):
    def test_relative_dates_follow_the_location_at_a_utc_boundary(self):
        now = datetime(2026, 11, 4, 3, 0, tzinfo=UTC)
        honolulu = timewindow.zone("Pacific/Honolulu")
        kiritimati = timewindow.zone("Pacific/Kiritimati")
        self.assertEqual(date(2026, 11, 3), timewindow.local_today(now, honolulu))
        self.assertEqual(date(2026, 11, 4), timewindow.local_today(now, kiritimati))
        self.assertEqual(date(2026, 11, 4), timewindow.resolve_date("tomorrow", date(2026, 11, 3)))
        self.assertEqual("future", window("Pacific/Honolulu", "2026-11-04", now).relation)
        self.assertEqual("today", window("Pacific/Kiritimati", "2026-11-04", now).relation)
        self.assertEqual("past", window("Pacific/Kiritimati", "2026-11-03", now).relation)

    def test_only_iso_dates_and_two_keywords(self):
        today = date(2026, 11, 4)
        self.assertEqual(date(2026, 11, 5), timewindow.resolve_date("2026-11-05", today))
        for text in ("20261105", "2026-11-5", "2026-13-01", "2026-02-30", "yesterday", "Today", "", None, 20261105):
            with self.subTest(text=text), self.assertRaises(InvalidInput):
                timewindow.resolve_date(text, today)

    def test_supported_range_is_1940_through_fifteen_days_ahead(self):
        today = date(2026, 11, 4)
        for ok in (date(1940, 1, 1), today, date(2026, 11, 19)):
            timewindow.check_supported(ok, today)
        for bad in (date(1939, 12, 31), date(2026, 11, 20)):
            with self.subTest(bad=bad), self.assertRaises(InvalidInput):
                timewindow.check_supported(bad, today)


class PeriodGeometryTests(unittest.TestCase):
    def test_within_day_period_counts(self):
        for tz, day, points, periods in (("America/New_York", "2026-11-05", 24, 24), ("America/New_York", "2026-03-08", 23, 23),
                                         ("America/New_York", "2026-11-01", 25, 25), ("Etc/UTC", "2026-11-05", 24, 24),
                                         ("Asia/Kolkata", "2026-11-05", 24, 23), ("Asia/Kathmandu", "2026-11-05", 24, 23),
                                         ("Australia/Lord_Howe", "2026-04-05", 25, 24), ("Australia/Lord_Howe", "2026-10-04", 23, 23),
                                         ("America/St_Johns", "2026-11-05", 24, 23)):
            with self.subTest(tz=tz, day=day):
                w = window(tz, day)
                self.assertEqual((points, periods), (w.expected_hours, w.expected_periods))
                self.assertEqual(periods, timewindow.hourly_periods(w.start, w.end))
                self.assertNotIn("expected_periods", w.as_dict())     # the public day block is unchanged

    def test_closing_endpoint_is_the_first_whole_hour_at_or_after_the_instant(self):
        on_the_hour = datetime(2026, 11, 6, 5, 0, tzinfo=UTC)
        self.assertEqual(on_the_hour, timewindow.closing_endpoint(on_the_hour))
        self.assertEqual(datetime(2026, 11, 5, 19, 0, tzinfo=UTC), timewindow.closing_endpoint(window("Asia/Kolkata", "2026-11-05").end))
        self.assertEqual(datetime(2026, 11, 5, 19, 0, tzinfo=UTC), timewindow.closing_endpoint(window("Asia/Kathmandu", "2026-11-05").end))
        self.assertEqual(datetime(2026, 11, 6, 0, 0, tzinfo=UTC), timewindow.closing_endpoint(datetime(2026, 11, 5, 23, 30, tzinfo=UTC)))
        self.assertEqual(date(2026, 11, 6), timewindow.closing_endpoint(datetime(2026, 11, 5, 23, 0, 1, tzinfo=UTC)).date())
        self.assertEqual(datetime(1940, 1, 1, 15, 0, tzinfo=UTC), timewindow.closing_endpoint(window("Asia/Tokyo", "1940-01-01").end))

    def test_period_scope_by_overlap(self):
        day = window("Asia/Kolkata", "2026-11-05")              # 18:30Z .. 18:30Z
        hour = timedelta(hours=1)
        opening = datetime(2026, 11, 4, 19, 0, tzinfo=UTC)      # [18:00Z, 19:00Z] straddles the start
        self.assertEqual("overlaps_boundary", day.period_scope(opening - hour, opening))
        self.assertEqual("within_day", day.period_scope(opening, opening + hour))
        closing = datetime(2026, 11, 5, 19, 0, tzinfo=UTC)      # [18:00Z, 19:00Z] straddles the end
        self.assertEqual("overlaps_boundary", day.period_scope(closing - hour, closing))
        self.assertIsNone(day.period_scope(closing, closing + hour))
        self.assertIsNone(day.period_scope(opening - 2 * hour, opening - hour))
        aligned = window("America/New_York", "2026-11-05")
        self.assertEqual("within_day", aligned.period_scope(aligned.end - hour, aligned.end))      # closing period
        self.assertIsNone(aligned.period_scope(aligned.start - hour, aligned.start))             # yesterday's last hour
        self.assertEqual("within_day", aligned.period_scope(aligned.start, aligned.start + hour))
        self.assertEqual("overlaps_boundary", aligned.period_scope(aligned.start - timedelta(minutes=30), aligned.start + timedelta(minutes=30)))


class ClassificationTests(unittest.TestCase):
    def test_model_entries_follow_their_instant_against_retrieval_not_the_request(self):
        retrieved = datetime(2026, 11, 4, 14, 30, tzinfo=UTC)
        before, after = retrieved - timedelta(hours=1), retrieved + timedelta(hours=1)
        self.assertEqual("reanalysis", timewindow.classify_model_row(before, retrieved, "past", "reanalysis"))
        self.assertEqual("past_model_data", timewindow.classify_model_row(before, retrieved, "past", "past_model_data"))
        self.assertEqual("reanalysis", timewindow.classify_model_row(after, retrieved, "past", "reanalysis"))
        self.assertEqual("forecast", timewindow.classify_model_row(after, retrieved, "future", "past_model_data"))
        self.assertEqual("past_model_data", timewindow.classify_model_row(before, retrieved, "today", "past_model_data"))
        self.assertEqual("past_model_data", timewindow.classify_model_row(retrieved, retrieved, "today", "past_model_data"))
        self.assertEqual("forecast", timewindow.classify_model_row(after, retrieved, "today", "past_model_data"))
        # A day classified "future" at request time gets no shortcut: an instant that elapsed before retrieval
        # (midnight passed between parsing and the response) is never a forecast.
        self.assertEqual("past_model_data", timewindow.classify_model_row(before, retrieved, "future", "past_model_data"))
        self.assertEqual("past_model_data", timewindow.classify_model_row(retrieved, retrieved, "future", "past_model_data"))
        self.assertFalse(timewindow.probability_applies(retrieved, retrieved))
        self.assertTrue(timewindow.probability_applies(after, retrieved))
        self.assertFalse(timewindow.probability_applies(before, retrieved))

    def test_section_kind_is_mixed_only_when_rows_disagree(self):
        self.assertEqual("forecast", timewindow.section_data_kind(["forecast", "forecast"]))
        self.assertEqual("mixed", timewindow.section_data_kind(["past_model_data", "forecast"]))
        self.assertIsNone(timewindow.section_data_kind([]))

    def test_instant_parsers_reject_what_they_cannot_place(self):
        self.assertEqual(datetime(2026, 11, 5, 19, 0, tzinfo=UTC), timewindow.instant_from_epoch(1793905200))
        for bad in (True, 1793905200.0, "1793905200", 10 ** 12, None):
            self.assertIsNone(timewindow.instant_from_epoch(bad), bad)
        self.assertEqual(datetime(2026, 11, 4, 5, 32, 11, tzinfo=UTC),
                         timewindow.instant_from_iso("2026-11-04T05:32:11+00:00"))
        self.assertEqual(datetime(2026, 11, 4, 5, 32, 11, tzinfo=UTC), timewindow.instant_from_iso("2026-11-04T05:32:11Z"))
        self.assertEqual("-07:00", timewindow.instant_from_iso("2026-11-04T05:32:11-07:00").isoformat()[-6:])
        for bad in ("2026-11-04T05:32:11", "2026-11-04", "tomorrow", 1793905200, None, "x" * 41):
            self.assertIsNone(timewindow.instant_from_iso(bad), bad)
        self.assertEqual("2026-11-04T05:40:12Z", timewindow.utc_iso(NOW.replace(microsecond=999)))


class EpochFloorTests(unittest.TestCase):
    def test_first_supported_local_day_round_trips_in_positive_offset_zones(self):
        # Tokyo's 1940-01-01 begins on 1939-12-31 UTC, below the archive's own first stamp (-946771200).
        for tz_name, stamp in (("Asia/Tokyo", -946803600), ("Asia/Kolkata", None)):
            with self.subTest(tz=tz_name):
                day = window(tz_name, "1940-01-01")
                self.assertEqual(date(1939, 12, 31), day.start.astimezone(UTC).date())
                if stamp is not None:
                    self.assertEqual(stamp, int(epoch(day.start)))
                placed = timewindow.instant_from_epoch(int(epoch(day.start)))
                self.assertIsNotNone(placed)
                self.assertEqual(epoch(day.start), epoch(placed))
                self.assertTrue(day.contains(placed))
                self.assertEqual("1940-01-01T00:00:00", day.localize(placed).isoformat()[:19])
                self.assertEqual(int(epoch(day.end)), timewindow.instant_from_epoch(int(epoch(day.end))).timestamp())
        self.assertEqual(-946803600, timewindow.instant_from_epoch(-946803600).timestamp())


class AlertValidityTests(unittest.TestCase):
    day = window("America/New_York", "2026-11-05")
    as_of = datetime(2026, 11, 4, 12, 0, tzinfo=UTC)

    def test_event_span_prefers_onset_then_effective_then_sent(self):
        a, b, c, d, e = (datetime(2026, 11, 4, h, tzinfo=UTC) for h in (1, 2, 3, 4, 5))
        self.assertEqual((a, d), timewindow.event_span(onset=a, effective=b, sent=c, ends=d, expires=e))
        self.assertEqual((b, e), timewindow.event_span(effective=b, sent=c, expires=e))
        self.assertEqual((c, None), timewindow.event_span(sent=c))

    def test_flags_null_when_a_bound_is_unknown(self):
        self.assertEqual({"in_effect_now": None, "overlaps_requested_day": None, "contradictory": False},
                         timewindow.alert_validity(self.as_of, None, as_of=self.as_of, window=self.day))
        self.assertEqual({"in_effect_now": None, "overlaps_requested_day": None, "contradictory": True},
                         timewindow.alert_validity(self.as_of, self.as_of - timedelta(hours=1),
                                                   as_of=self.as_of, window=self.day))

    def test_flags_compare_the_span_to_as_of_and_to_the_day(self):
        current = timewindow.alert_validity(self.as_of - timedelta(hours=1), self.as_of + timedelta(hours=1),
                                            as_of=self.as_of, window=self.day)
        self.assertEqual((True, False), (current["in_effect_now"], current["overlaps_requested_day"]))
        future = timewindow.alert_validity(self.day.start + timedelta(hours=3), self.day.start + timedelta(hours=5),
                                           as_of=self.as_of, window=self.day)
        self.assertEqual((False, True), (future["in_effect_now"], future["overlaps_requested_day"]))
        ends_at_day_start = timewindow.alert_validity(self.as_of, self.day.start, as_of=self.as_of, window=self.day)
        self.assertFalse(ends_at_day_start["overlaps_requested_day"])
        self.assertTrue(ends_at_day_start["in_effect_now"])


if __name__ == "__main__":
    unittest.main()
