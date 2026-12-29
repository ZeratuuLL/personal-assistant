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
END = ("Tell the person why and ask for a place. Do not call this tool again before the next message: "
       "the answer would be the same.")


class OriginTests(unittest.TestCase):
    def test_a_reading_is_answered_with_its_device_and_times(self):
        self.assertEqual(origin.read({"text": "hi", "device": IPHONE, "location": READING}, NOW), {
            "status": "ok", "data": {
                "device": "iPhone", "latitude": 47.6205, "longitude": -122.3493, "coordinates": "47.6205,-122.3493",
                "accuracy_m": 35, "time_zone": "America/Los_Angeles",
                "measured_at": "2026-12-29T00:15:02-08:00", "message_received_at": "2026-12-29T00:15:04-08:00"}})

    def test_device_names(self):
        for kind, client, name in (("iphone", "browser", "iPhone (browser)"), ("mac", "browser", "Mac (browser)"),
                                   ("mac", "terminal", "Terminal on the Mac"), ("toaster", "app", "unknown device")):
            self.assertEqual(origin.read({"device": {"kind": kind, "client": client}, "location": READING})["data"]["device"], name)

    def test_no_location_is_an_error_with_the_clients_reason(self):
        for reason in ("off", "not_allowed", "not_ready", "failed", "not_sent"):
            answer = origin.read({"device": {"kind": "mac", "client": "terminal"}, "location": {"unavailable": reason}})
            self.assertEqual((answer["status"], answer["error"]), ("error", f"location_{reason}"))
            self.assertIn("Terminal on the Mac that sent this message", answer["message"])
        self.assertEqual(origin.read({"device": IPHONE, "location": {"unavailable": "off"}})["message"],
                         "Location sharing is off on the iPhone that sent this message. Tell the person where its switch is: "
                         "in this assistant itself, not in the device's settings. In the iPhone app it is under the app's "
                         "own Settings, on the web page under the chat list. " + END)
        self.assertEqual(origin.read({"device": IPHONE, "location": {"unavailable": "not_allowed"}})["message"],
                         "The iPhone that sent this message is not allowed to use its location. Tell the person where to "
                         "allow it. In the iPhone app: tap 'Allow it in iOS Settings' in the app's own Settings or, if "
                         "that is not there, tap a message box and iOS asks. On the web page: allow location for this page in the browser's "
                         "settings, then turn on the switch under the chat list. " + END)

    def test_an_old_style_or_malformed_message_has_no_location(self):
        bad = [{**READING, "latitude": 90.1}, {**READING, "longitude": "-122"}, {**READING, "accuracy_m": -1},
               {**READING, "at": "2026-12-29T08:15:02"}, {**READING, "at": None}, {"unavailable": ["off"]}, {}, [], "x"]
        for body in ({}, *({"location": location, "device": "x"} for location in bad)):
            with self.subTest(body=body):
                self.assertEqual(origin.read(body), {
                    "status": "error", "error": "location_not_sent",
                    "message": "The unknown device that sent this message gave no location. " + END})

    def test_an_unknown_time_zone_is_left_out_and_the_times_are_utc(self):
        for zone in ("Mars/Olympus", "../etc/passwd", "", 5, None):
            answer = origin.read({"device": IPHONE, "location": {**READING, "time_zone": zone}})["data"]
            self.assertNotIn("time_zone", answer)
            self.assertEqual(answer["measured_at"], "2026-12-29T08:15:02Z")

    def test_coordinates_are_plain_decimals(self):
        answer = origin.read({"location": {**READING, "latitude": 0.00001, "longitude": -120}})["data"]
        self.assertEqual(answer["coordinates"], "0.00001,-120")


class APIChatTests(unittest.TestCase):
    def test_the_tool_is_offered_before_any_skill_is_loaded_and_takes_nothing(self):
        for provider, schema in (("openai", "parameters"), ("anthropic", "input_schema")):
            tools = {tool["name"]: tool for tool in wire.request_tools(provider, [])}
            self.assertEqual(list(tools), ["expand_skill_details", "location"])
            self.assertEqual(tools["location"][schema], {"type": "object", "additionalProperties": False, "properties": {}})

    def test_a_call_returns_the_result_of_this_reply(self):
        for runtime in (OpenAIRuntime(), AnthropicRuntime()):
            for body in ({"device": IPHONE, "location": READING}, {}):
                answer = origin.read(body, NOW)
                callbacks = ManagedCallbacks(None, None, None, lambda: answer)
                self.assertEqual(runtime._invoke(ToolCall("c", "location", {}), callbacks, Cancellation(), Registry()),
                                 answer)


if __name__ == "__main__":
    unittest.main()
