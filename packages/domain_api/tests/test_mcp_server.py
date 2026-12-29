"""The tool list a host gets from the tool server."""
import os
import unittest
from unittest import mock

from packages.domain_api import invoke, mcp_server


class ToolListTests(unittest.TestCase):
    def test_only_a_server_the_app_launched_asks_for_whole_long_results(self):
        def declared(address):
            environment = {} if address is None else {mcp_server.SINK_ENV: address}
            with mock.patch.dict(os.environ, environment):
                if address is None:
                    os.environ.pop(mcp_server.SINK_ENV, None)
                tools = mcp_server.ToolServer().tools()
            self.assertIn("weather", [tool.name for tool in tools])
            return [tool.model_dump(by_alias=True, exclude_none=True).get("_meta") for tool in tools]

        with_app, without_app = declared("127.0.0.1:1"), declared(None)
        self.assertEqual(with_app, [{"anthropic/maxResultSizeChars": 500_000}] * len(with_app))
        self.assertEqual(without_app, [None] * len(with_app))


    def test_without_an_app_the_location_tool_says_none_is_available(self):
        def call(arguments):
            return invoke.Registry().begin("location", arguments, location=lambda: None).wait()

        self.assertEqual(call({}), {"status": "ok", "data": {
            "available": False, "device": "unknown device", "reason": "unavailable",
            "message": "No location is available here. Ask for a place."}})
        self.assertEqual(call({"device": "x"})["error"], "invalid_parameter")


if __name__ == "__main__":
    unittest.main()
