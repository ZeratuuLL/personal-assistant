"""Generate a private Claude mod from maintained definitions; never model context."""
import json
import os
from pathlib import Path
from ...domain_api import generate, invoke

PLUGIN = "pa_native"


def _write(path, value):
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
        stream.write(value)


def create_plugin(root, *, address, token, registry, input_binding):
    root = Path(root)
    tools = generate.tools_document(registry.definitions)["tools"] + [invoke.loader_definition()]
    definitions = [{"name": t["name"], "description": t["description"],
                    "inputSchema": t["input_schema"], "isDeferred": False} for t in tools]
    _write(root / ".claude-plugin/plugin.json", json.dumps({"name": PLUGIN, "version": "1.0.0"}))
    _write(root / "hooks/hooks.json", '{"modules":["./register.ts"]}')
    module = Path(__file__).with_suffix(".ts").read_text()
    module = module.replace("ADDRESS", json.dumps(address)).replace("TOKEN", json.dumps(token))
    module = module.replace("INPUT_BINDING", json.dumps(input_binding))
    module = module.replace("DEFINITIONS", json.dumps(definitions, ensure_ascii=False))
    _write(root / "hooks/register.ts", module)
    return root
