"""Generate a private Claude mod from maintained definitions; never model context."""
import json
import os
import re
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
    values = {'/* ADDRESS */ ""': address, '/* TOKEN */ ""': token,
              '/* INPUT_BINDING */ {}': input_binding, '/* DEFINITIONS */ []': definitions}
    # Match only the typed initializer placeholders in the original template.
    # Values may themselves contain another placeholder's spelling.
    pattern = re.compile("|".join(re.escape(marker) for marker in values))
    if any(module.count(marker) != 1 for marker in values):
        raise ValueError("invalid native plugin template")
    module = pattern.sub(lambda match: json.dumps(values[match.group()], ensure_ascii=False), module)
    _write(root / "hooks/register.ts", module)
    return root
