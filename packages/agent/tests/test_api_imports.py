"""Catalog registration must work without installing or importing task providers."""
import subprocess
import sys
import unittest
from pathlib import Path


class CatalogImportTests(unittest.TestCase):
    def test_catalog_construction_never_imports_domain_implementation(self):
        script = '''
import importlib.abc
import sys
class NoDomain(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname == "packages.domain_api" or fullname.startswith("packages.domain_api."):
            raise AssertionError("catalog eagerly imported task providers")
sys.meta_path.insert(0, NoDomain())
from packages.agent import runtimes
for name in ("openai-api", "anthropic-api"):
    runtime = runtimes.get(name)
    assert runtime.name == name and runtime.catalog and runtime.efforts
    assert runtime.registry is None
assert not any(name.startswith("packages.domain_api") for name in sys.modules)
'''
        process = subprocess.run([sys.executable, "-c", script],
                                 cwd=Path(__file__).resolve().parents[3], capture_output=True, text=True, timeout=10)
        self.assertEqual(process.returncode, 0, process.stderr)


if __name__ == "__main__":
    unittest.main()
