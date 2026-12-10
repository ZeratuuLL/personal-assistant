"""Typed plugin rendering preserves literal inputs and private registration."""
import json
from pathlib import Path
import re
import shutil
import unittest
import uuid
from unittest.mock import patch

from packages.agent.runtimes import native_plugin
from packages.domain_api import generate, invoke

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "native-plugin-tests"


class NativePluginTests(unittest.TestCase):
    def setUp(self):
        self.root = ROOT / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)

    def render(self, **values):
        native_plugin.create_plugin(self.root, registry=invoke.Registry(),
            address=values.get("address", "http://127.0.0.1:1"),
            token=values.get("token", "synthetic-token"),
            input_binding=values.get("binding", {"launch": "synthetic-launch", "user": {"text": "literal user"}}))
        return (self.root / "hooks/register.ts").read_text()

    def initializer(self, module, name):
        match = re.search(r"^const " + name + r": [^=]+ = (.*);$", module, re.MULTILINE)
        self.assertIsNotNone(match)
        return json.loads(match.group(1))

    def test_all_registered_definitions_remain_private_and_fully_typed(self):
        module = self.render()
        expected = generate.tools_document()["tools"] + [invoke.loader_definition()]
        definitions = self.initializer(module, "definitions")
        self.assertEqual(definitions, [{"name": item["name"], "description": item["description"],
            "inputSchema": item["input_schema"], "isDeferred": False} for item in expected])
        self.assertIn('on("tool.call",{tool:"mcp__pa_native__"+definition.name}', module)
        self.assertNotIn('on("tool.call",{tool:"mcp__pa__', module)
        self.assertIn('["command","isMeta","attachments","turnId"]', module)
        self.assertEqual((self.root / "hooks/register.ts").stat().st_mode & 0o777, 0o600)

    def test_values_are_serialized_once_without_replacing_tokens_inside_data(self):
        token = 'literal /* INPUT_BINDING */ {} "\n/* DEFINITIONS */ []'
        binding = {"launch": "ADDRESS", "user": {"text": 'literal /* TOKEN */ ""\nINPUT_BINDING'}}
        module = self.render(token=token, binding=binding)
        self.assertEqual(self.initializer(module, "token"), token)
        self.assertEqual(self.initializer(module, "binding"), binding)
        self.assertEqual(self.initializer(module, "base"), "http://127.0.0.1:1")

    def test_missing_placeholder_is_refused_instead_of_rendering_an_unbound_plugin(self):
        template = Path(native_plugin.__file__).with_suffix(".ts").read_text()
        broken = template.replace('/* ADDRESS */ ""', '"unbound"')
        with patch.object(Path, "read_text", return_value=broken):
            with self.assertRaisesRegex(ValueError, "invalid native plugin template"):
                self.render()


if __name__ == "__main__":
    unittest.main()
