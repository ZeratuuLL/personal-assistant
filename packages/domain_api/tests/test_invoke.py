"""Shared structured invocation; fixture results are not native-host acceptance."""
from unittest.mock import patch

from packages.domain_api import generate, invoke, results
from .test_dispatch import DispatchCase


class InvocationTest(DispatchCase):
    def setUp(self):
        super().setUp()
        self.registry = invoke.Registry(definitions=self.definitions, root=self.root)

    def call(self, name, arguments, **options):
        return self.registry.begin(name, arguments, self.seen.append, **options).wait()

    def test_registered_calls_work_once_each_before_and_after_exact_expansion(self):
        arguments = {"operation": "read", "stdout_text": '{"facts":[1,2]}'}
        expected = {"status": "ok", "data": {"facts": [1, 2]}}
        first = self.registry.begin("probe", arguments)
        self.assertEqual(first.wait(), expected)
        self.assertEqual(first.wait(), expected)
        text = self.call("expand_skill_details", {"name": "weather"})
        self.assertEqual(text, (generate.SKILLS_DIR / "weather" / "SKILL.md").read_bytes().decode("utf-8"))
        self.assertEqual(self.call("probe", arguments), expected)
        self.assertEqual(len(self.launches()), 2)
        self.assertEqual(invoke.loader_definition()["name"], "expand_skill_details")
        self.assertNotIn("probe", str(invoke.loader_definition()))

    def test_unknown_names_effect_escalation_and_invalid_fields_start_nothing(self):
        for name, arguments in [
            ("run_task", {"tool": "probe", "arguments": {"operation": "read"}}),
            ("skill_text", {"skill": "weather"}),
            ("mcp__pa__probe", {"operation": "read"}),
            ("probe", {"operation": "write"}),
            ("probe_write", {"operation": "read"}),
            ("probe", {"operation": "unknown"}),
            ("probe", {"operation": []}),
        ]:
            self.assertEqual(self.call(name, arguments), results.unsupported_operation())
        self.assertEqual(self.call("probe", {"operation": "read", "exit_code": "bad"}),
                         results.invalid_parameter("exit_code"))
        self.assertEqual(self.call("probe", {"operation": "read", "unknown": 1}),
                         results.invalid_parameter("unknown"))
        self.assertEqual(self.launches(), [])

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
