from datetime import datetime, timezone
import unittest
from packages.route_planning.cli import parser, request_data
from packages.route_planning.models import RouteError, parse_request, parse_time, straight_line

NOW = datetime(2026, 9, 13, 5, tzinfo=timezone.utc)
BASE = {"origin": {"lat_lng": {"latitude": 47.62, "longitude": -122.35}}, "destination": "17801 International Blvd, SeaTac, WA"}


class InputTests(unittest.TestCase):
    def test_southern_coordinates_are_read_as_values(self):
        args = parser().parse_args(["plan", "--origin-coordinates", "-33.8568,151.2153",
                                    "--destination-coordinates", "-33.9399,151.1753", "--mode", "drive", "--json"])
        self.assertEqual({"origin": {"lat_lng": {"latitude": -33.8568, "longitude": 151.2153}},
                          "destination": {"lat_lng": {"latitude": -33.9399, "longitude": 151.1753}},
                          "modes": ["drive"]}, request_data(args))

    def test_dst_gap_fold_and_explicit_offsets(self):
        for local in ("2026-03-08T02:30", "2026-11-01T01:30"):
            with self.assertRaises(RouteError) as cm:
                parse_time(local, "America/Los_Angeles")
            self.assertEqual(cm.exception.code, "needs_clarification")
        self.assertEqual(parse_time("2026-11-01T01:30-07:00").hour, 8)
        self.assertEqual(parse_time("2026-11-01T01:30-08:00").hour, 9)
        self.assertEqual(parse_time("2026-09-14T08:00", "America/Los_Angeles"), parse_time("2026-09-14T15:00Z"))

    def test_timezone_never_implicitly_inherited(self):
        with self.assertRaises(RouteError):
            parse_time("2026-09-14T08:00")
        with self.assertRaises(RouteError):
            parse_time("2026-09-14")
        self.assertEqual(parse_request(BASE, NOW).as_dict()["time_zone"], "UTC")

    def test_defaults_and_buffer_cutoff(self):
        request = parse_request({**BASE, "arrive_by": "2026-09-14T09:00-07:00", "buffer_minutes": 15}, NOW)
        self.assertEqual(request.cutoff, parse_time("2026-09-14T08:45-07:00"))
        self.assertEqual(request.modes, ("drive",))
        self.assertIsNone(request.depart_at)

    def test_contradictions_and_unknown_inputs(self):
        for patch in ({"arrive_by": "2026-09-14T09:00Z", "depart_at": "now"},
                      {"earliest_departure": "2026-09-14T07:00Z"}, {"rail_only": True},
                      {"modes": ["drive", "drive"]}, {"mode": "drive"},
                      {"buffer_minutes": float("nan")}, {"buffer_minutes": True}, {"buffer_minutes": -1},
                      {"origin": {"address": "a", "query": "b"}}, {"depart_at": "2020-01-01T00:00Z"}):
            with self.subTest(patch=patch), self.assertRaises(RouteError):
                parse_request({**BASE, **patch}, NOW)

    def test_coordinates_and_haversine(self):
        a = {"latitude": 0, "longitude": 179.9}
        b = {"latitude": 0, "longitude": -179.9}
        self.assertAlmostEqual(straight_line(a, a), 0)
        self.assertAlmostEqual(straight_line(a, b), 22239, delta=2)
        for coord in ({"latitude": 91, "longitude": 0}, {"latitude": float("inf"), "longitude": 0}, {"latitude": True, "longitude": 0}):
            with self.assertRaises(RouteError):
                parse_request({**BASE, "origin": {"lat_lng": coord}}, NOW)
