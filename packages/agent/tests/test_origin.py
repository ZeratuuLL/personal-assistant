"""What the ``location`` tool answers for a message, and how an API chat gets that answer."""
import datetime
import unittest

from packages.agent import origin
from packages.agent.api import wire
from packages.agent.api.loop import AnthropicRuntime, OpenAIRuntime
from packages.agent.runtimes.base import Cancellation, ManagedCallbacks, ToolCall
from packages.domain_api.invoke import Registry

NOW = datetime.datetime(2026, 12, 29, 8, 15, 4, tzinfo=datetime.timezone.utc)
# A public landmark, the Space Needle.
READING = {"latitude": 47.6205, "longitude": -122.3493, "accuracy_m": 35,
           "at": "2026-12-29T08:15:02Z", "time_zone": "America/Los_Angeles"}
IPHONE = {"kind": "iphone", "client": "app"}


class OriginTests(unittest.TestCase):
    def test_a_reading_is_answered_with_its_device_and_times(self):
        self.assertEqual(origin.read({"text": "hi", "device": IPHONE, "location": READING}, NOW), {
            "available": True, "device": "iPhone", "latitude": 47.6205, "longitude": -122.3493,
            "coordinates": "47.6205,-122.3493", "accuracy_m": 35, "time_zone": "America/Los_Angeles",
            "measured_at": "2026-12-29T00:15:02-08:00", "message_received_at": "2026-12-29T00:15:04-08:00"})

    def test_device_names(self):
        for kind, client, name in (("iphone", "browser", "iPhone (browser)"), ("mac", "browser", "Mac (browser)"),
                                   ("mac", "terminal", "Terminal on the Mac"), ("toaster", "app", "unknown device")):
            self.assertEqual(origin.read({"device": {"kind": kind, "client": client}})["device"], name)

    def test_no_location_gives_the_clients_reason(self):
        for reason in ("off", "not_allowed", "not_ready", "failed"):
            answer = origin.read({"device": IPHONE, "location": {"unavailable": reason}})
            self.assertEqual((answer["available"], answer["device"], answer["reason"]), (False, "iPhone", reason))
        self.assertEqual(origin.read({"device": IPHONE, "location": {"unavailable": "off"}})["message"],
                         "Location sharing is off on the iPhone that sent this message. Its switch is in this assistant "
                         "itself, not in the device's settings: in the iPhone app under the app's own Settings, on the "
                         "web page under the chat list. Ask for a place.")
        self.assertEqual(origin.read({"device": IPHONE, "location": {"unavailable": "not_allowed"}})["message"],
                         "The iPhone that sent this message is not allowed to use its location. Tell the person where to "
                         "allow it. In the iPhone app: tap 'Allow it in iOS Settings' in the app's own Settings or, if "
                         "that is not there, tap a message box and iOS asks. On the web page: allow location for this page in the browser's "
                         "settings, then turn on the switch under the chat list. Ask for a place.")

    def test_an_old_style_or_malformed_message_has_no_location(self):
        bad = [{**READING, "latitude": 90.1}, {**READING, "longitude": "-122"}, {**READING, "accuracy_m": -1},
               {**READING, "at": "2026-12-29T08:15:02"}, {**READING, "at": None}, {"unavailable": ["off"]}, {}, [], "x"]
        for body in ({}, *({"location": location, "device": "x"} for location in bad)):
            with self.subTest(body=body):
                self.assertEqual(origin.read(body), {
                    "available": False, "device": "unknown device", "reason": "not_sent",
                    "message": "No location came with this message. Ask for a place."})

    def test_an_unknown_time_zone_is_left_out_and_the_times_are_utc(self):
        for zone in ("Mars/Olympus", "../etc/passwd", "", 5, None):
            answer = origin.read({"device": IPHONE, "location": {**READING, "time_zone": zone}})
            self.assertTrue(answer["available"])
            self.assertNotIn("time_zone", answer)
            self.assertEqual(answer["measured_at"], "2026-12-29T08:15:02Z")

    def test_coordinates_are_plain_decimals(self):
        answer = origin.read({"location": {**READING, "latitude": 0.00001, "longitude": -120}})
        self.assertEqual(answer["coordinates"], "0.00001,-120")


    def test_the_note_of_a_call_that_found_no_location(self):
        for reason, text in (("off", "Location is off"), ("not_allowed", "Location is not allowed"),
                             ("not_ready", "Location was not ready"), ("failed", "Location was not found"),
                             ("not_sent", "No location was sent"), ("unavailable", "Location is unavailable")):
            result = {"status": "ok", "data": {"available": False, "reason": reason}}
            self.assertEqual(origin.note("location", result), {"note": text})
            self.assertEqual(origin.note("weather", result), {})
        reading = {"status": "ok", "data": origin.read({"device": IPHONE, "location": READING})}
        for result in (reading, {"status": "rejected", "error": "invalid_parameter"}, "text", None):
            self.assertEqual(origin.note("location", result), {})


class APIChatTests(unittest.TestCase):
    def test_the_tool_is_offered_before_any_skill_is_loaded_and_takes_nothing(self):
        for provider, schema in (("openai", "parameters"), ("anthropic", "input_schema")):
            tools = {tool["name"]: tool for tool in wire.request_tools(provider, [])}
            self.assertEqual(list(tools), ["expand_skill_details", "location"])
            self.assertEqual(tools["location"][schema], {"type": "object", "additionalProperties": False, "properties": {}})

    def test_a_call_returns_the_answer_of_this_reply(self):
        for runtime in (OpenAIRuntime(), AnthropicRuntime()):
            for body in ({"device": IPHONE, "location": READING}, {}):
                answer = origin.read(body, NOW)
                callbacks = ManagedCallbacks(None, None, None, lambda: answer)
                self.assertEqual(runtime._invoke(ToolCall("c", "location", {}), callbacks, Cancellation(), Registry()),
                                 {"status": "ok", "data": answer})


if __name__ == "__main__":
    unittest.main()
