"""Shared structured invocation; fixture results are not native-host acceptance."""
import copy
import unittest
from unittest.mock import patch

from packages.domain_api import generate, invoke, results
from .test_dispatch import DispatchCase


class InvocationTest(DispatchCase):
    def setUp(self):
        super().setUp()
        self.registry = invoke.Registry(definitions=self.definitions, root=self.root)

    def call(self, name, arguments, **options):
        return self.registry.begin(name, arguments, self.seen.append, **options).wait()

    def test_wait_reuses_the_same_execution_result(self):
        call = self.registry.begin("probe", {"operation": "read", "stdout_text": "once"})
        self.assertEqual(call.wait(), {"status": "ok", "data": "once"})
        self.assertEqual(call.wait(), {"status": "ok", "data": "once"})
        self.assertEqual(len(self.launches()), 1)

    def test_loader_only_accepts_canonical_names_and_does_not_read_on_refusal(self):
        for name in ("../weather", "weather/SKILL.md", "Weather", "r11/weather", None, ["weather"]):
            with patch("pathlib.Path.read_bytes", side_effect=AssertionError("unexpected read")):
                self.assertEqual(self.call("expand_skill_details", {"name": name}), results.invalid_parameter("name"))
        self.assertEqual(self.call("expand_skill_details", {"name": "weather", "path": "private"}),
                         results.invalid_parameter("path"))
        self.assertEqual(self.call("expand_skill_details", {"name": "weather", None: "private"}),
                         results.invalid_parameter(None))
        self.assertEqual(self.call("expand_skill_details", None), results.invalid_parameter(None))
        with patch("pathlib.Path.read_bytes", side_effect=OSError("private/path")):
            self.assertEqual(self.call("expand_skill_details", {"name": "weather"})["error"], "unknown_error")
        self.assertEqual(self.launches(), [])

    def test_auth_readiness_is_app_only_and_terminal_error_is_preserved(self):
        result = self.call("probe", {"operation": "read", "stdout_text":
                           'PA_READY sign in in the opened tab\n{"facts":[1]}',
                           "stderr_text": "LOGIN_TIMEOUT: provider detail", "exit_code": 1})
        self.assertEqual(result["error"], "LOGIN_TIMEOUT")
        self.assertEqual(result["partial"], {"facts": [1]})
        self.assertNotIn("PA_READY", str(result))
        self.assertEqual([event["kind"] for event in self.seen].count("readiness"), 1)

    def test_private_hook_failure_is_a_terminal_error_without_utility_work(self):
        def reject(identity):
            raise RuntimeError("private ownership persistence failed")
        result = self.call("probe_write", {"operation": "write"}, on_child=reject)
        self.assertEqual(result["error"], "unknown_error")
        self.assertNotIn("private", str(result))
        self.assertEqual(self.launches(), [])


class VisibilityTest(unittest.TestCase):
    def test_authoritative_skill_union_keeps_full_schemas_in_canonical_order(self):
        entries = {entry["name"]: entry for entry in generate.tools_document()["tools"]}
        loader = invoke.loader_definition()
        self.assertEqual(invoke.visible_definitions([]), [loader])
        self.assertEqual(invoke.visible_definitions(["weather"]), [loader, entries["weather"]])
        self.assertEqual(invoke.visible_definitions(["weather", "place-info", "weather"]),
                         [loader, entries["map"], entries["weather"]])
        self.assertEqual(invoke.visible_definitions(["meeting-scheduling"]),
                         [loader, entries["calendar"], entries["calendar_write"], entries["gmail"]])
        self.assertEqual(invoke.visible_definitions(["place-info", "route-planning"]), [loader, entries["map"]])
        self.assertEqual(invoke.visible_definitions(generate.SKILLS), [loader, *entries.values()])

    def test_direct_bindings_and_independent_fresh_results(self):
        all_entries = generate.tools_document()["tools"]
        direct = copy.deepcopy(all_entries[-1])
        direct.update(name="direct_fixture", tool="direct_fixture")
        with patch.object(generate, "tools_document", return_value={"tools": [direct, *all_entries]}):
            self.assertEqual(invoke.visible_definitions([]), [invoke.loader_definition(), direct])
            self.assertEqual(invoke.visible_definitions(["weather"])[1], direct)
        visible = invoke.visible_definitions(["weather"])
        visible[0]["input_schema"]["properties"]["name"]["enum"].clear()
        visible[1]["input_schema"]["properties"].clear()
        self.assertEqual(invoke.visible_definitions([]), [invoke.loader_definition()])
        self.assertEqual(invoke.visible_definitions(["weather"])[1], all_entries[-1])
        with self.assertRaises(generate.UnknownSkill):
            invoke.visible_definitions(["not-a-skill"])
