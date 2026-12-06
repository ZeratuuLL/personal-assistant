"""After the assistant-facing command line was retired: the private engine that remains.

The retained parts import cleanly, the retired ones are gone, the launch helper builds
fixed argument vectors, and the declaration check still runs on this tree.
"""
import ast
import contextlib
import importlib
import importlib.util
import io
import unittest

from packages.run_cli import backend, catalog, check, classify, encoding, form, results

from . import FIXTURE_CATALOG, REPO_ROOT

PACKAGE = REPO_ROOT / "packages" / "run_cli"
RETAINED = ("backend", "catalog", "check", "classify", "encoding", "form", "results")
RETIRED = ("cli", "describe", "diagnostics", "jobs", "store", "supervisor", "acceptance.decoder_standin")


class RetainedEngineTest(unittest.TestCase):
    def test_retained_modules_import_and_retired_ones_are_gone(self):
        for name in RETAINED:
            with self.subTest(name):
                importlib.import_module(f"packages.run_cli.{name}")
        for name in RETIRED:
            with self.subTest(name):
                self.assertIsNone(importlib.util.find_spec(f"packages.run_cli.{name}"))
        self.assertFalse((REPO_ROOT / "bin" / "run_cli").exists())
        self.assertEqual(sorted(path.stem for path in PACKAGE.glob("*.py")), ["__init__", *RETAINED])
        self.assertTrue((PACKAGE / "tools" / "describe-ts.ts").is_file())

    def test_retained_modules_import_no_retired_module(self):
        for name in RETAINED:
            tree = ast.parse((PACKAGE / f"{name}.py").read_text(encoding="utf-8"))
            for node in ast.walk(tree):
                if isinstance(node, ast.ImportFrom):
                    names = [node.module or "", *(alias.name for alias in node.names)]
                elif isinstance(node, ast.Import):
                    names = [alias.name for alias in node.names]
                else:
                    continue
                for imported in names:
                    self.assertNotIn(imported.rsplit(".", 1)[-1], RETIRED[:6], f"{name} imports {imported}")

    def test_no_request_entry_remains(self):
        for name in ("handle", "handle_words", "Backend"):
            self.assertFalse(hasattr(backend, name), name)
        self.assertFalse(hasattr(results, "completed"))
        self.assertEqual(classify.classify(["bin/run_cli", "bin/weather", "search", "x"], None, catalog.load()),
                         results.unsupported_command())

    def test_launch_helper_builds_fixed_argument_vectors(self):
        loaded = catalog.load(FIXTURE_CATALOG, repo_root=REPO_ROOT)

        def argv(text, payload=None):
            return backend.command_argv(classify.classify(form.split(text), payload, loaded), loaded)

        self.assertEqual(argv("./bin/fixture-tool plan --origin 'A St; $(x)' --json"),
                         [str(REPO_ROOT / "bin" / "fixture-tool"), "plan", "--origin", "A St; $(x)", "--json"])
        self.assertEqual(argv("npm run fixture-npm -- search --source alpha --stops 'a b'"),
                         ["npm", "run", "--silent", "fixture-npm", "--", "search", "--source", "alpha", "--stops", "a b"])
        self.assertEqual(argv("npm run setup"), ["npm", "run", "--silent", "setup"])
        self.assertEqual(argv("npm run setup:credentials"), ["npm", "run", "--silent", "setup:credentials"])

    def test_the_declaration_check_runs_on_this_tree(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            status = check.main([])
        self.assertEqual(status, 0, output.getvalue())
        self.assertIn("CHECKED inventory", output.getvalue())

    def test_the_encoding_names_no_default_tool(self):
        with self.assertRaises(TypeError):
            encoding.format_call({})


if __name__ == "__main__":
    unittest.main()
