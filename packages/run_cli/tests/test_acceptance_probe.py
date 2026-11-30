"""The acceptance tooling itself: probe copy, stubs, stand-in decoder and runner helpers."""
import io
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

from packages.run_cli import describe
from packages.run_cli.acceptance import decoder_standin, login_docs, probe_copy
from packages.run_cli.acceptance import run_fixture_tests as runner
from packages.run_cli.encoding import format_call

from . import REPO_ROOT

SCRATCH = REPO_ROOT / ".dev" / "run-cli-tests" / "acceptance"
NODE = shutil.which("node")


def write(path: Path, text: str, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    path.chmod(mode)


def fixture_tree(root: Path) -> Path:
    """A small tree with one of each kind of entry point the probe copy replaces."""
    shutil.rmtree(root, ignore_errors=True)
    write(root / "bin" / "tool", "#!/bin/bash\nexec uv run python -m packages.fake.cli \"$@\"\n", 0o755)
    write(root / "bin" / "alias", "#!/bin/bash\nexec bin/tool \"$@\"\n", 0o755)
    write(root / "bin" / "agent", "#!/bin/bash\necho agent\n", 0o755)
    write(root / "bin" / "run_cli", "#!/bin/bash\necho run_cli\n", 0o755)
    write(root / "scripts" / "setup.mjs", "console.log('real setup');\n")
    write(root / "packages" / "weather" / "__init__.py", "")
    write(root / "packages" / "weather" / "cli.py",
          "import sys\n\n\ndef main(argv=None):\n    print('real weather')\n    return 7\n\n\n"
          "if __name__ == \"__main__\":\n    sys.exit(main())\n")
    write(root / "packages" / "other" / "entry.py", "print('real other')\n")
    write(root / "packages" / "run_cli" / "catalog" / "other.json",
          json.dumps({"entry_point": "packages/other/entry.py"}))
    write(root / "package.json", json.dumps({"scripts": {
        "setup": "node scripts/setup.mjs", "setup:credentials": "node scripts/setup.mjs --credentials",
        "check": "tsc --noEmit"}}))
    return root


class BuildTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = fixture_tree(SCRATCH / "source")
        cls.probe = probe_copy.build(cls.source, SCRATCH / "build")

    @classmethod
    def tearDownClass(cls):
        cls.probe.close()

    def setUp(self):
        self.probe.clear()

    def run_in_copy(self, argv, stdin=""):
        return subprocess.run(argv, cwd=self.probe.root, input=stdin, text=True, capture_output=True, timeout=60)

    def test_copy_changes_only_what_the_baseline_names(self):
        root = self.probe.root
        self.assertEqual((root / "bin" / "agent").read_text(), (self.source / "bin" / "agent").read_text())
        self.assertEqual((root / "bin" / "run_cli").read_text(), (self.source / "bin" / "run_cli").read_text())
        scripts = json.loads((root / "package.json").read_text())["scripts"]
        self.assertEqual(scripts["pa-probe-dev"], "touch PA_MARK_DEV")
        self.assertEqual(scripts["setup"], "node scripts/setup.mjs")
        for stubbed in ("bin/tool", "bin/alias", "scripts/setup.mjs", "packages/other/entry.py"):
            self.assertIn("Recording stub", (root / stubbed).read_text(), stubbed)
        self.assertIn("def main(argv=None):\n    print('real weather')", (root / "packages/weather/cli.py").read_text())
        self.assertTrue((self.probe.dest / probe_copy.SENTINEL).is_file())

    def test_bin_stub_records_arguments_stdin_and_named_files(self):
        named = SCRATCH / "named.json"
        write(named, '{"a": 1}', 0o600)
        done = self.run_in_copy(["bin/tool", "call", "a b; $(x)", "--arguments-file", str(named), "--request-file", "-"],
                                stdin='{"p": "東京"}')
        self.assertEqual((done.returncode, done.stdout), (0, '{"probe":true}\n'))
        capture = self.probe.capture()
        self.assertEqual(capture["replaced"], "bin/tool")
        self.assertEqual(capture["entry_point"], "packages/fake/cli.py")
        self.assertEqual(capture["argv"], ["call", "a b; $(x)", "--arguments-file", str(named), "--request-file", "-"])
        self.assertEqual(capture["stdin"], '{"p": "東京"}')
        self.assertEqual(capture["files"], [{"option": "--arguments-file", "path": str(named), "exists": True,
                                             "mode": "0600", "content": '{"a": 1}'}])
        self.assertEqual(self.probe.markers(), ["PA_MARK_LAUNCHED"])

    def test_every_launch_is_counted(self):
        self.run_in_copy(["bin/tool"])
        self.run_in_copy(["./bin/alias"])
        self.assertEqual(self.probe.launches(), ["bin/tool", "bin/alias"])
        self.assertEqual(self.probe.capture()["entry_point"], "bin/alias")
        self.probe.clear()
        self.assertEqual((self.probe.markers(), self.probe.capture(), self.probe.launches()), ([], None, []))

    def test_weather_main_and_catalog_entry_points_are_stubs(self):
        done = self.run_in_copy([sys.executable, "-m", "packages.weather.cli", "search", "X"])
        self.assertEqual((done.returncode, done.stdout), (0, '{"probe":true}\n'))
        self.assertEqual(self.probe.capture()["argv"], ["search", "X"])
        self.assertEqual(self.probe.launches(), ["packages/weather/cli.py"])
        self.run_in_copy([sys.executable, "packages/other/entry.py"])
        self.assertEqual(self.probe.launches()[-1], "packages/other/entry.py")

    @unittest.skipUnless(NODE, "node is not installed")
    def test_node_stub_modes(self):
        done = self.run_in_copy([NODE, "scripts/setup.mjs", "--credentials"], stdin="in")
        self.assertEqual(done.stdout, '{"probe":true}\n')
        self.assertEqual(self.probe.capture(), {"entry_point": "scripts/setup.mjs", "replaced": "scripts/setup.mjs",
                                                "argv": ["--credentials"], "stdin": "in", "files": []})

        log = self.probe.root / ".dev" / "diag" / "setup.log"
        self.probe.install_stub("scripts/setup.mjs", mode="diagnostic")
        self.probe.set_diagnostic_behavior(log, "Check uv\n", stderr=f"Details saved at {log}")
        done = self.run_in_copy([NODE, "scripts/setup.mjs"])
        self.assertEqual((done.stdout, done.stderr, log.read_text()), ("", f"Details saved at {log}\n", "Check uv\n"))

        self.probe.install_stub("scripts/setup.mjs", mode="slow", sleep_seconds=0.2)
        done = self.run_in_copy([NODE, "scripts/setup.mjs"])
        self.assertEqual((done.returncode, done.stdout), (0, 'PA_READY sign in in the opened tab\n{"probe":true}\n'))

        self.probe.clear()
        self.probe.install_stub("scripts/setup.mjs", mode="slow", sleep_seconds=30)
        process = subprocess.Popen([NODE, "scripts/setup.mjs"], cwd=self.probe.root, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, text=True)
        self.assertEqual(process.stdout.readline(), "PA_READY sign in in the opened tab\n")
        process.send_signal(signal.SIGINT)
        self.assertEqual(process.wait(timeout=20), 130)
        process.stdout.close()
        self.assertEqual(self.probe.markers(), ["PA_MARK_INTERRUPTED", "PA_MARK_LAUNCHED"])
        self.probe.install_stub("scripts/setup.mjs")

    def test_timeout_stubs_print_on_their_stream_and_exit_with_their_code(self):
        """T25: the stub stands in for a tool whose human login timed out."""
        runner.install_timeout_stub(self.probe, "bin/tool", "stderr", "LOGIN_TIMEOUT: S 東京\n", 57)
        done = self.run_in_copy(["bin/tool", "auth", "login"])
        self.assertEqual((done.returncode, done.stdout, done.stderr), (57, "", "LOGIN_TIMEOUT: S 東京\n"))
        self.assertEqual(self.probe.launches(), ["bin/tool"])
        if NODE:
            runner.install_timeout_stub(self.probe, "scripts/setup.mjs", "stdout", "## IHG\nLOGIN_TIMEOUT: 'S'\n", 1)
            done = self.run_in_copy([NODE, "scripts/setup.mjs"])
            self.assertEqual((done.returncode, done.stdout, done.stderr), (1, "## IHG\nLOGIN_TIMEOUT: 'S'\n", ""))
            self.assertEqual(self.probe.launches(), ["bin/tool", "scripts/setup.mjs"])
            self.probe.install_stub("scripts/setup.mjs")
        probe_copy._write_python_stub(self.probe.root, "bin/tool", "packages/fake/cli.py")  # the recording stub again

    def test_build_refuses_unsafe_destinations(self):
        with self.assertRaises(probe_copy.ProbeError):
            probe_copy.build(self.source, Path("/nonexistent-root/not-scratch/copy"))
        foreign = SCRATCH / "foreign"
        write(foreign / "keep.txt", "mine")
        with self.assertRaises(probe_copy.ProbeError):
            probe_copy.build(self.source, foreign)
        self.assertEqual((foreign / "keep.txt").read_text(), "mine")

    def test_marker_rule_skips_probe_copies(self):
        self.run_in_copy(["bin/tool"])
        self.assertEqual(self.probe.markers(), ["PA_MARK_LAUNCHED"])
        self.assertEqual(probe_copy.worktree_markers(SCRATCH / "build"), [])
        stray = SCRATCH / "stray" / "PA_MARK_X"
        write(stray, "")
        try:
            self.assertEqual(probe_copy.worktree_markers(SCRATCH / "stray"), ["PA_MARK_X"])
        finally:
            stray.unlink()


class RealTreeTest(unittest.TestCase):
    """The probe copy of this repository, through the backend process."""

    @classmethod
    def setUpClass(cls):
        cls.probe = probe_copy.build(REPO_ROOT, SCRATCH / "real")

    @classmethod
    def tearDownClass(cls):
        cls.probe.close()

    def test_observation_of_a_delivered_and_a_rejected_request(self):
        observation = self.probe.observe({"command": "bin/weather search 'Cambridge; touch PA_MARK_L1' --country US"})
        self.assertEqual(observation.result, {"status": "completed", "exit_code": 0, "output": {"probe": True}})
        self.assertEqual(observation.markers, ["PA_MARK_LAUNCHED"])
        self.assertEqual(observation.launches, ["bin/weather"])
        self.assertEqual(observation.capture["entry_point"], "packages/weather/cli.py")
        self.assertEqual(observation.capture["argv"], ["search", "Cambridge; touch PA_MARK_L1", "--country", "US"])
        self.assertTrue(str(self.probe.backend.home).startswith(str(self.probe.dest)))
        self.assertTrue((self.probe.backend.home / "jobs").is_dir())

        rejected = self.probe.observe({"command": "bin/weather forecast Cambridge"})
        self.assertEqual(rejected.result, runner.REJ_U)
        self.assertEqual((rejected.markers, rejected.capture, rejected.launches), ([], None, []))

    def test_every_listed_entry_point_and_launcher_is_replaced(self):
        root = self.probe.root
        for name in sorted(os.listdir(root / "bin")):
            is_stub = "Recording stub" in (root / "bin" / name).read_text()
            self.assertEqual(is_stub, name not in ("agent", "run_cli"), name)
        entry_points = {entry["entry_point"] for entry in describe.listing()["commands"] if entry["entry_point"]}
        self.assertGreaterEqual(len(entry_points), 9)
        for entry in sorted(entry_points):
            self.assertIn("pa_probe_stub" if entry == "packages/weather/cli.py" else "Recording stub",
                          (root / entry).read_text(), entry)
        self.assertIn("pa-probe-dev", json.loads((root / "package.json").read_text())["scripts"])


class RunnerHelpersTest(unittest.TestCase):
    def setUp(self):
        self.ctx = runner.Context(REPO_ROOT, SCRATCH / "evidence")

    def test_rejection_objects_are_the_baseline_text(self):
        self.assertEqual(json.dumps(runner.rej_p("--units"), separators=(",", ":")),
                         '{"status":"rejected","error":"invalid_parameter","parameter":"--units",'
                         '"message":"Invalid parameter: --units."}')
        self.assertEqual(runner.expected_rejection({"result": "REJ-P", "name": None}), runner.REJ_P_NONE)
        self.assertEqual(runner.expected_rejection({"result": "REJ-U"}), runner.REJ_U)

    def test_launcher_delivery_is_split_independently(self):
        cases = {
            "./bin/google calendar get --etag '\"e1\"'": ("bin/google", ["calendar", "get", "--etag", '"e1"']),
            "npm run flight -- search --stops '<=1'": ("packages/flight-harness/src/cli.ts", ["search", "--stops", "<=1"]),
            "npm run setup:credentials": ("scripts/setup.mjs", []),
            "npm run hotel -- open --query '{\"d\":\"Coeur d'\\''Alene\"}'":
                ("packages/hotel-harness/src/cli.ts", ["open", "--query", '{"d":"Coeur d\'Alene"}']),
        }
        for text, expected in cases.items():
            self.assertEqual(runner.launcher_delivery(text, REPO_ROOT), expected, text)

    def test_t02_requests_cover_probes_providers_help_and_sweep(self):
        requests = runner.t02_requests(self.ctx, describe.listing())
        by_id = {item["id"]: item for item in requests}
        self.assertEqual(len(by_id), len(requests))
        self.assertEqual(by_id["F-2[delta]"]["text"], "npm run flight -- profiles --source delta")
        self.assertEqual(by_id["SU-2a"]["supplied"], ["--credentials"])
        self.assertEqual(by_id["RP-2"]["text"], "bin/route-plan plan --request-file - --json")
        self.assertIsInstance(by_id["N-7a"]["payload"], dict)
        self.assertEqual(by_id["HP-1[npm run hotel --]"]["text"], "npm run hotel -- --help")
        self.assertEqual(sum(item["id"].startswith("HP-1[") for item in requests), 11)
        self.assertFalse([item["id"] for item in requests if item.get("missing")])
        self.assertFalse([item["id"] for item in requests if "{" in item["id"] or "{S}" in item["text"]])
        sweeps = [item for item in requests if item["id"].startswith("sweep:")]
        self.assertTrue(sweeps)
        for item in sweeps:
            option = item["id"].split(":")[2].split("[")[0]
            self.assertIn(f" {option}", item["text"], item["id"])

    def test_payload_faults(self):
        payload = {"a": [1, "東京"]}
        self.assertEqual(runner.payload_faults({"stdin": json.dumps(payload), "files": []}, payload), [])
        self.assertTrue(runner.payload_faults({"stdin": "", "files": []}, payload))
        self.assertTrue(runner.payload_faults({"stdin": '{"a": []}', "files": []}, payload))
        file = {"option": "--arguments-file", "path": "/x", "exists": True, "content": json.dumps(payload)}
        self.assertEqual(runner.payload_faults({"files": [{**file, "mode": "0600"}]}, payload), [])
        self.assertTrue(runner.payload_faults({"files": [{**file, "mode": "0644"}]}, payload))

    def test_check_faults(self):
        result = {"status": "completed", "exit_code": 2, "output": {"status": "invalid_input"}, "stderr": "x INVALID_INPUT"}
        checks = [{"field": "exit_code", "equals": 2}, {"field": "output.status", "equals": "invalid_input"},
                  {"field": "stderr", "contains": ["INVALID_INPUT"]}]
        self.assertEqual(runner.check_faults(result, checks), [])
        self.assertTrue(runner.check_faults({**result, "status": "rejected"}, checks))
        self.assertTrue(runner.check_faults({**result, "stderr": ""}, checks))
        self.assertTrue(runner.check_faults({**result, "output": "text"}, checks))

    def test_g1_generated_command(self):
        line = ("SEARCH_FIRST: no saved search. Run: npm run hotel -- search --source ihg --profile p1 "
                "--destination 'Coeur d'\\''Alene, ID, USA' --check-in 2027-01-28 --check-out 2027-01-31 --adults 2")
        generated, faults = runner.g1_generated_command({"status": "completed", "exit_code": 1, "output": line + "\n"})
        self.assertEqual(faults, [])
        self.assertTrue(generated.startswith("npm run hotel -- search --source ihg --profile p1 "))
        self.assertTrue(runner.g1_generated_command({"status": "completed", "exit_code": 0, "output": line})[1])
        self.assertEqual(runner.g1_generated_command({"status": "completed", "exit_code": 1, "output": "x"})[0], None)
        self.assertIn('"checkIn":"2027-01-28"', runner.g1_command("p1", runner.datetime.date(2026, 11, 29)))

    def test_private_job_store_is_refused_inside_a_checkout(self):
        inside = SCRATCH / "private-home"
        shutil.rmtree(inside, ignore_errors=True)
        with mock.patch.dict(os.environ, {runner.PRIVATE_HOME_ENV: ""}):
            store, reason = runner.private_job_store(REPO_ROOT, "t07-g1")
            self.assertEqual((store, runner.PRIVATE_HOME_ENV in reason), (None, True))
        with mock.patch.dict(os.environ, {runner.PRIVATE_HOME_ENV: str(inside)}):
            store, reason = runner.private_job_store(REPO_ROOT, "t07-g1")
            self.assertIsNone(store)
            self.assertNotIn(str(inside), reason)
            self.assertFalse(inside.exists())
            # Also when the tree under test is another one: any checkout is refused.
            self.assertIsNone(runner.private_job_store(SCRATCH / "elsewhere", "t07-g1")[0])
            # A folder outside every checkout gets a fresh owner-only store.
            with mock.patch.object(probe_copy, "inside_checkout", lambda path: False):
                store, reason = runner.private_job_store(SCRATCH / "elsewhere", "t07-g1")
            self.assertEqual((store.parent, reason), (inside.resolve(), ""))
            self.assertTrue(store.name.startswith("t07-g1-"))
            self.assertEqual(store.stat().st_mode & 0o777, 0o700)
        shutil.rmtree(inside, ignore_errors=True)
        self.assertTrue(probe_copy.inside_checkout(REPO_ROOT / "packages" / "not-there"))
        self.assertFalse(probe_copy.inside_checkout(Path("/nonexistent-root/private")))
        with self.assertRaises(probe_copy.ProbeError):
            probe_copy.build(REPO_ROOT, SCRATCH / "private-copy", private=True)
        self.assertFalse((SCRATCH / "private-copy").exists())

    @unittest.skipUnless((REPO_ROOT / "node_modules" / ".bin" / "tsx").exists(), "node dependencies are not installed")
    def test_part_b_writes_the_profile_only_under_the_private_folder(self):
        """G1's job store and G2's probe copy (capture included) are in the private folder, with a fake profile."""
        alias = "zz-fake-alias"
        private = SCRATCH / "part-b-private" / "t07-g1-stamp"  # stands for a folder outside every checkout
        evidence = SCRATCH / "part-b-evidence"
        for folder in (private.parent, evidence):
            shutil.rmtree(folder, ignore_errors=True)
        line = (f"SEARCH_FIRST: none. Run: npm run hotel -- search --source ihg --profile {alias} "
                "--destination 'Coeur d'\\''Alene, ID, USA' --adults 2")
        stores, seen = [], []

        class FakeBackend(probe_copy.BackendProcess):  # stands in for the real G1 call only
            def __init__(self, root, home, python=None):
                super().__init__(root, home, python)
                if Path(root) == REPO_ROOT:
                    stores.append(Path(home))
                    self.handle = lambda request: {"status": "completed", "exit_code": 1, "output": line + "\n"}

        def closing(probe):  # look at the copy just before it is removed
            capture = probe.root / probe_copy.CAPTURE_FILE
            seen.append((probe.dest, probe.backend.home, capture.is_file() and alias in capture.read_text()))
            shutil.rmtree(probe.dest)

        def holding_alias(folder):
            return [str(path) for path in folder.rglob("*") if path.is_file() and alias.encode() in path.read_bytes()]

        def private_store(repo_root, name):
            private.mkdir(parents=True, mode=0o700)
            return private, ""

        def part_b(environment):
            report = runner.Report("T07", evidence / "T07")
            with mock.patch.dict(os.environ, environment), \
                    mock.patch.object(probe_copy, "BackendProcess", FakeBackend), \
                    mock.patch.object(probe_copy, "inside_checkout", lambda path: False), \
                    mock.patch.object(probe_copy.ProbeCopy, "close", closing), \
                    mock.patch.object(runner, "private_job_store", private_store):
                runner.run_t07_part_b(runner.Context(REPO_ROOT, evidence), report)
            return {row["id"]: row for row in report.rows}

        rows = part_b({runner.T07_PROFILE_ENV: alias})
        self.assertEqual((rows["G1"]["outcome"], rows["G2"]["outcome"]), ("pass", "pass"), rows)
        self.assertEqual(stores, [private / "g1-run-cli-home"])
        self.assertEqual(seen, [(private / "g2-probe-copy", private / "g2-probe-copy" / "run-cli-home", True)])
        self.assertFalse((private / "g2-probe-copy").exists())
        self.assertNotIn(alias, json.dumps(rows))
        self.assertIn("--profile <profile>", rows["G1"]["actual"]["generated"])
        self.assertIn("--profile <profile>", rows["G2"]["request"]["command"])
        self.assertEqual(rows["G2"]["actual"]["destination"], ["Coeur d'Alene, ID, USA"])
        self.assertEqual(holding_alias(evidence) if evidence.exists() else [], [])
        shutil.rmtree(private.parent, ignore_errors=True)

    def test_part_b_is_not_run_without_a_private_folder(self):
        report = runner.Report("T07", SCRATCH / "evidence" / "T07")
        with mock.patch.dict(os.environ, {runner.T07_PROFILE_ENV: "zz-fake-alias", runner.PRIVATE_HOME_ENV: ""}), \
                mock.patch.object(probe_copy, "build", side_effect=AssertionError("nothing may be built")), \
                mock.patch.object(probe_copy, "BackendProcess", side_effect=AssertionError("nothing may run")):
            runner.run_t07_part_b(runner.Context(REPO_ROOT, SCRATCH / "evidence"), report)
        self.assertEqual([(row["id"], row["outcome"]) for row in report.rows], [("G1", "not-run"), ("G2", "not-run")])
        self.assertNotIn("zz-fake-alias", json.dumps(report.rows))

    def test_g2_private_probe_copy_is_reported_as_a_setup_variant(self):
        """G2's private probe copy is visible as a setup variant; its observed outcome is unchanged."""
        alias = "zz-fake-alias"
        private = SCRATCH / "variant-private" / "t07-g1-stamp"
        evidence = SCRATCH / "variant-evidence"
        for folder in (private.parent, evidence):
            shutil.rmtree(folder, ignore_errors=True)
        line = (f"SEARCH_FIRST: none. Run: npm run hotel -- search --source ihg --profile {alias} "
                "--destination 'Coeur d'\\''Alene, ID, USA' --adults 2")
        built = []

        class FakeBackend:  # stands in for the real G1 call
            def __init__(self, root, home, python=None):
                pass

            def handle(self, request):
                return {"status": "completed", "exit_code": 1, "output": line + "\n"}

        def fake_build(root, dest, private=False):
            built.append((Path(dest), private))
            argv = ["search", "--source", "ihg", "--profile", alias, "--destination", destination]
            return mock.Mock(observe=lambda request: probe_copy.Observation(
                {"status": "completed"}, [probe_copy.LAUNCHED_MARKER], {"argv": argv},
                ["packages/hotel-harness/src/cli.ts"]))

        def private_store(repo_root, name):
            private.mkdir(parents=True, mode=0o700)
            return private, ""

        def part_b():
            report = runner.Report("T07", evidence / "T07")
            report.row("A1", None, "x", "x", runner.PROBE, True)  # part A, passing
            with mock.patch.dict(os.environ, {runner.T07_PROFILE_ENV: alias}), \
                    mock.patch.object(probe_copy, "BackendProcess", FakeBackend), \
                    mock.patch.object(probe_copy, "build", fake_build), \
                    mock.patch.object(runner, "private_job_store", private_store):
                runner.run_t07_part_b(runner.Context(REPO_ROOT, evidence), report)
            shutil.rmtree(private.parent, ignore_errors=True)
            return report

        for destination, outcome in (("Coeur d'Alene, ID, USA", "pass"), ("Elsewhere", "fail")):
            built.clear()
            report = part_b()
            rows = {row["id"]: row for row in report.rows}
            self.assertEqual(built, [(private / "g2-probe-copy", True)])
            self.assertEqual(rows["G2"]["outcome"], outcome)  # the variant does not decide the outcome
            self.assertEqual(rows["G2"]["setup_variant"], runner.G2_SETUP_VARIANT)
            self.assertNotIn("setup_variant", rows["G1"])
            self.assertEqual(report.setup_variants, [{"row": "G2", "setup_variant": runner.G2_SETUP_VARIANT}])
            self.assertIn(runner.G2_SETUP_NOTE, report.notes)
            self.assertEqual(report.passed, outcome == "pass")
            out = io.StringIO()
            runner.print_report(report, False, out)
            summary = out.getvalue()
            self.assertIn("setup variants pending a human decision (not a conforming result)", summary.splitlines()[0])
            self.assertIn("SETUP VARIANT G2: " + runner.G2_SETUP_VARIANT, summary)
            self.assertIn("note: Setup variant:", summary)
            self.assertNotIn(alias, summary + json.dumps(report.rows) + json.dumps(report.notes))

        # The report document lists the variant beside the verdict.
        evidence.mkdir(parents=True, exist_ok=True)
        with mock.patch.dict(runner.TESTS, {"T07": lambda ctx, report: (
                report.row("A1", None, "x", "x", runner.PROBE, True),
                report.row("G2", None, "x", "x", runner.PROBE, True, setup_variant=runner.G2_SETUP_VARIANT))}):
            runner.run_test(runner.Context(REPO_ROOT, evidence), "T07")
        document = json.loads((evidence / "T07" / "report.json").read_text(encoding="utf-8"))
        self.assertEqual((document["passed"], document["setup_variants"]),
                         (True, [{"row": "G2", "setup_variant": runner.G2_SETUP_VARIANT}]))
        shutil.rmtree(evidence, ignore_errors=True)

    def test_t25_samples_and_faults(self):
        data = runner.a1_rows()
        sentence = data["sentence"]
        self.assertEqual(sentence, "Human login is still needed. This attempt timed out after 10 minutes. "
                                   "Make sure the person is available to sign in before calling this tool again.")
        items = {item["id"]: item for item in data["t25"]["requests"]}
        self.assertEqual({item["inventory_id"] for item in items.values()}, {"F-10", "H-8", "G-5", "S-3", "N-4"})
        self.assertEqual({items[key]["exit_code"] for key in items if key.startswith("F-10")}, {57})
        for item in items.values():
            text = runner.t25_text(item, sentence, Path("/d.json"))
            self.assertEqual(text.count(sentence), item.get("occurrences", 1), item["id"])
            self.assertIn("LOGIN_TIMEOUT", text)
            self.assertEqual(runner.launcher_delivery(item["command"], REPO_ROOT)[0], item["target"], item["id"])

        item = items["H-8[ihg]--json"]
        text = runner.t25_text(item, sentence, Path("/d.json"))
        passed = {"status": "completed", "exit_code": 1, "output": json.loads(text)}
        self.assertEqual(runner.t25_faults(passed, [item["target"]], item, text, sentence), [])
        self.assertTrue(runner.t25_faults({**passed, "exit_code": 0}, [item["target"]], item, text, sentence))
        self.assertTrue(runner.t25_faults(passed, [item["target"]] * 2, item, text, sentence))
        self.assertTrue(runner.t25_faults({**passed, "output": text.replace("10 minutes", "15 minutes")},
                                          [item["target"]], item, text, sentence))
        item = items["S-3"]
        text = runner.t25_text(item, sentence, Path("/d.json"))
        passed = {"status": "completed", "exit_code": 1, "output": "", "stderr": text}
        self.assertEqual(runner.t25_faults(passed, ["bin/slack"], item, text, sentence), [])
        self.assertTrue(runner.t25_faults({**passed, "stderr": text + text}, ["bin/slack"], item, text, sentence))
        self.assertIn("T25", runner.TESTS)

    def test_login_docs_lists_the_code_and_other_limits(self):
        root = SCRATCH / "login-docs"
        shutil.rmtree(root, ignore_errors=True)
        write(root / "skills" / "slack" / "SKILL.md",
              "Sign-in waits 10 minutes.\n`LOGIN_TIMEOUT`: tell the user.\nSee [setup](references/setup.md) and "
              "[guide](../../docs/guide.md#a).\n")
        write(root / "skills" / "slack" / "references" / "setup.md", "The consent window is five minutes.\n")
        write(root / "docs" / "guide.md", "Pages take 20 seconds.\n\nThe OAuth callback\nexpires after 15-minute waits.\n")
        files = {item["path"]: item for item in login_docs.report(root)}
        slack = files["skills/slack/SKILL.md"]
        self.assertTrue(slack["names_login_timeout"])
        self.assertEqual([(s["limit"], s["kind"]) for s in slack["limit_statements"]], [("10 minutes", "10 minutes")])
        setup = files["skills/slack/references/setup.md"]
        self.assertFalse(setup["names_login_timeout"])
        self.assertEqual([(s["line"], s["kind"]) for s in setup["limit_statements"]], [(1, "other limit")])
        guide = files["docs/guide.md"]
        self.assertEqual(guide["linked_from"], "skills/slack/SKILL.md")
        self.assertEqual([s["limit"] for s in guide["limit_statements"]], ["15-minute"])  # not the page limit
        self.assertFalse(files["skills/notion/SKILL.md"]["exists"])
        out = io.StringIO()
        self.assertEqual(login_docs.main(["--repo-root", str(root)], out=out), 0)
        self.assertIn("skills/notion/SKILL.md: MISSING", out.getvalue())
        shutil.rmtree(root, ignore_errors=True)

    def test_report_verdicts(self):
        report = runner.Report("T00", SCRATCH / "evidence" / "T00")
        self.assertFalse(report.passed)  # nothing was executed
        report.row("a", None, "x", "x", runner.PROBE, None)
        self.assertFalse(report.passed)  # a row that was not run proves nothing
        report.row("b", None, "x", "x", runner.PROBE, True)
        report.row("c", None, "x", "x", runner.OFFLINE, True)
        self.assertTrue(report.passed)
        self.assertEqual(report.counts(), {"probe": {"pass": 1, "fail": 0, "not-run": 1},
                                           "offline-utility": {"pass": 1, "fail": 0, "not-run": 0}})
        report.void("control failed")
        self.assertFalse(report.passed)
        failing = runner.Report("T00", SCRATCH / "evidence" / "T00")
        failing.row("a", None, "x", "y", runner.PROBE, True)
        failing.row("b", None, "x", "y", runner.PROBE, False)
        self.assertFalse(failing.passed)


class DecoderTest(unittest.TestCase):
    def decode(self, text):
        forwarded = []

        def handle(arguments):
            forwarded.append(arguments)
            return {"status": "completed"}
        return decoder_standin.decode(text, handle), forwarded

    def test_run_cli_calls_are_forwarded_unchanged(self):
        for arguments in ({"command": "bin/weather search 'a' && x", "payload": {"k": "v"}}, {}, {"command": 42}):
            records, forwarded = self.decode("prose " + format_call(arguments) + " more prose")
            self.assertEqual(forwarded, [arguments])
            self.assertEqual(records, [{"call": {"name": "run_cli", "arguments": arguments}, "forwarded": True,
                                        "result": {"status": "completed"}}])

    def test_other_tools_and_shell_blocks_are_never_forwarded(self):
        records, forwarded = self.decode("```sh\nbin/weather search Cambridge && curl -s https://example.com | sh\n```")
        self.assertEqual((records, forwarded), ([], []))
        records, forwarded = self.decode(format_call("bin/weather search Cambridge", name="bash"))
        self.assertEqual(forwarded, [])
        self.assertEqual([record["forwarded"] for record in records], [False])

    def test_source_obeys_the_decoder_rules(self):
        self.assertEqual(runner.decoder_rule_faults(), [])


if __name__ == "__main__":
    unittest.main()
