"""Deadline and process-exit boundary, measured on real subprocesses.

A child interpreter binds stalling fakes in place of the adapters, runs ``cli`` as
``__main__`` through ``runpy`` and is timed from the parent: a resolver that never
returns and a socket that never answers must not keep the process alive past the
deadline. The launcher itself is exercised through ``uv``. Nothing here touches the
network or writes files; the child reports its own start time on stderr.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time
import unittest
from unittest.mock import patch

from packages.weather import cli, models, report

from helpers import SyntheticWeatherProvider

REPO = Path(__file__).resolve().parents[3]
PACKAGE = REPO / "packages" / "weather"
DEADLINE = 1.0
STARTUP_MARGIN = 2.5   # interpreter start plus httpx import on a loaded machine
EXIT_MARGIN = 0.5      # scheduling plus the serialization reserve
GET_ARGS = ["get", "--latitude", "42.3751", "--longitude", "-71.1056", "--timezone", "America/New_York",
            "--date", "tomorrow", "--country", "US", "--deadline", str(DEADLINE)]

CHILD_PRELUDE = f'''
import runpy, socket, sys, threading, time
import httpx
sys.path.insert(0, {str(PACKAGE / "tests")!r})
import helpers
from packages.weather import models, report
from packages.weather.report import Source

STALL_SECONDS = 30.0

def failing(provider, reason):
    return Source(provider, lambda client, query: models.ProviderResult.failure(provider, reason, "scripted"))

def stalled_socket_fetch():
    """A fetch whose HTTP read blocks on a local socket that accepts and never answers."""
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(5)
    port = server.getsockname()[1]
    held = []
    def serve():
        while True:
            conn, _ = server.accept()
            held.append(conn)
            time.sleep(STALL_SECONDS)
    threading.Thread(target=serve, daemon=True).start()
    def fetch(client, query):
        httpx.Client(timeout=None).get(f"http://127.0.0.1:{{port}}/stalled")
        return models.ProviderResult.failure("open-meteo", "provider_error", "unreachable")
    return fetch

def blocked_dns_fetch():
    """A fetch whose name resolution blocks: the resolver hole an executor design cannot cancel."""
    def blocked(*args, **kwargs):
        time.sleep(STALL_SECONDS)
        raise OSError("resolver blocked")
    socket.getaddrinfo = blocked
    def fetch(client, query):
        client.get("https://api.open-meteo.com/v1/forecast")
        return models.ProviderResult.failure("open-meteo", "provider_error", "unreachable")
    return fetch

def fallback_source():
    provider = helpers.SyntheticWeatherProvider()
    provider.name = "fallback"
    return Source("fallback", provider.fetch)

def unrenderable_source():
    """A primary whose finite 1e308 degC extremes have no imperial representation: its attempt must fail."""
    provider = helpers.SyntheticWeatherProvider(temperature=1e308)
    provider.name = "open-meteo"
    return Source("open-meteo", provider.fetch)
'''

CHILD_RUN = '''
report.default_sources = lambda query: CHAINS
sys.argv = ["bin/weather"] + ARGS
sys.stderr.write(f"START {time.time():.6f}\\n")
sys.stderr.flush()
runpy.run_module("packages.weather.cli", run_name="__main__", alter_sys=True)
sys.stderr.write("UNREACHABLE: cli returned to the caller\\n")
'''


def child_script(chains: str, args) -> str:
    return CHILD_PRELUDE + f"\nCHAINS = {chains}\nARGS = {list(args)!r}\n" + CHILD_RUN


def run_child(script: str, timeout=20.0):
    """Run the child, returning (exit code, stdout, stderr, wall seconds, seconds after the child's START mark)."""
    started = time.time()
    completed = subprocess.run([sys.executable, "-c", script], cwd=REPO, capture_output=True, text=True,
                               timeout=timeout)
    finished = time.time()
    mark = re.search(r"^START (\d+\.\d+)$", completed.stderr, re.MULTILINE)
    after_start = finished - float(mark.group(1)) if mark else None
    return completed.returncode, completed.stdout, completed.stderr, finished - started, after_start


def _reject_constant(name):
    raise AssertionError(f"non-finite JSON constant {name} in the document")


def one_document(stdout: str) -> dict:
    """The single stdout line parsed strictly: NaN or Infinity in the document fails here."""
    lines = stdout.splitlines()
    assert len(lines) == 1, f"expected exactly one stdout line, got {lines!r}"
    return json.loads(lines[0], parse_constant=_reject_constant)


class MeasuredExitTests(unittest.TestCase):
    def assert_bounded(self, wall, after_start, bound):
        self.assertIsNotNone(after_start, "child never reached the START mark")
        self.assertLess(after_start, bound)
        self.assertLess(wall, bound + STARTUP_MARGIN)

    def test_stalled_read_cannot_extend_process_life(self):
        chains = ('{"weather": [Source("open-meteo", stalled_socket_fetch())], '
                  '"air_quality": [failing("open-meteo", "provider_error")], '
                  '"alerts": [failing("nws", "provider_error")]}')
        code, out, err, wall, after_start = run_child(child_script(chains, GET_ARGS))
        document = one_document(out)
        self.assertEqual(1, code)
        self.assertNotIn("UNREACHABLE", err)
        self.assert_bounded(wall, after_start, DEADLINE + EXIT_MARGIN)
        self.assertGreater(after_start, DEADLINE - report.SERIALIZATION_RESERVE - 0.05)
        weather = document["weather"]
        self.assertEqual(("unavailable", "provider_timeout", []), (weather["status"], weather["reason"], weather["hourly"]))
        self.assertEqual([("open-meteo", "pending_at_deadline")], [(a["provider"], a["outcome"]) for a in weather["attempts"]])
        self.assertEqual("failed", document["status"])

    def test_blocked_dns_cannot_extend_process_life(self):
        chains = ('{"weather": [Source("open-meteo", blocked_dns_fetch())], '
                  '"air_quality": [failing("open-meteo", "provider_error")], '
                  '"alerts": [failing("nws", "provider_error")]}')
        code, out, err, wall, after_start = run_child(child_script(chains, GET_ARGS))
        document = one_document(out)
        self.assertEqual(1, code)
        self.assertNotIn("UNREACHABLE", err)
        self.assert_bounded(wall, after_start, DEADLINE + EXIT_MARGIN)
        self.assertEqual(("unavailable", "provider_timeout"), (document["weather"]["status"], document["weather"]["reason"]))
        self.assertEqual("pending_at_deadline", document["weather"]["attempts"][0]["outcome"])

    def test_stalled_primary_then_fallback_exits_before_the_deadline(self):
        chains = ('{"weather": [Source("open-meteo", stalled_socket_fetch()), fallback_source()], '
                  '"air_quality": [failing("open-meteo", "provider_error")], '
                  '"alerts": [failing("nws", "provider_error")]}')
        code, out, err, wall, after_start = run_child(child_script(chains, GET_ARGS))
        document = one_document(out)
        self.assertEqual(0, code)
        self.assertNotIn("UNREACHABLE", err)
        # The fallback starts at the primary slot and the pending primary keeps priority until the cutoff.
        self.assert_bounded(wall, after_start, DEADLINE + EXIT_MARGIN)
        self.assertGreater(after_start, DEADLINE * report.PRIMARY_SLOT_FRACTION)
        weather = document["weather"]
        self.assertEqual(("ok", "fallback", 24), (weather["status"], weather["source"]["provider"], len(weather["hourly"])))
        self.assertEqual([("open-meteo", "pending_at_deadline"), ("fallback", "selected")],
                         [(a["provider"], a["outcome"]) for a in weather["attempts"]])

    def test_fast_path_exits_promptly(self):
        chains = ('{"weather": [fallback_source()], "air_quality": [failing("open-meteo", "beyond_provider_horizon")], '
                  '"alerts": [failing("nws", "provider_error")]}')
        code, out, err, wall, after_start = run_child(child_script(chains, GET_ARGS))
        self.assertEqual(0, code)
        self.assertLess(after_start, 0.5)
        self.assertEqual("ok", one_document(out)["weather"]["status"])

    def test_unrenderable_primary_falls_back_and_the_process_emits_one_finite_document(self):
        chains = ('{"weather": [unrenderable_source(), fallback_source()], '
                  '"air_quality": [failing("open-meteo", "beyond_provider_horizon")], '
                  '"alerts": [failing("nws", "provider_error")]}')
        code, out, err, wall, after_start = run_child(child_script(chains, GET_ARGS + ["--units", "imperial"]))
        document = one_document(out)
        self.assertEqual(0, code)
        self.assertNotIn("UNREACHABLE", err)
        self.assertNotIn("Traceback", err)
        self.assertLess(after_start, 0.5)  # the failed preparation starts the fallback at once
        weather = document["weather"]
        self.assertEqual(("ok", "fallback", 24, "°F", 50.0), (weather["status"], weather["source"]["provider"],
                                                            len(weather["hourly"]), document["units"]["temperature"],
                                                            weather["hourly"][0]["temperature"]))
        self.assertEqual([("open-meteo", "failed", "invalid_payload"), ("fallback", "selected", None)],
                         [(a["provider"], a["outcome"], a["reason"]) for a in weather["attempts"]])


class LauncherTests(unittest.TestCase):
    """``bin/weather`` through ``uv``, as the skill runs it."""

    def launch(self, *args, timeout=60.0):
        return subprocess.run([str(REPO / "bin" / "weather"), *args], cwd=REPO, capture_output=True, text=True,
                              timeout=timeout)

    def test_help_works_through_uv(self):
        completed = self.launch("--help")
        self.assertEqual(0, completed.returncode, completed.stderr)
        self.assertIn("usage: bin/weather", completed.stdout)
        self.assertIn("search", completed.stdout)
        self.assertIn("get", completed.stdout)

    def test_invalid_input_through_the_launcher_is_one_document_and_exit_2(self):
        completed = self.launch("get", "--latitude", "99", "--longitude", "0", "--timezone", "UTC", "--date", "today")
        self.assertEqual(2, completed.returncode)
        self.assertEqual("", completed.stderr)
        document = one_document(completed.stdout)
        self.assertEqual(("weather.v1", "invalid_input"), (document["schema_version"], document["status"]))


class ImportableBoundaryTests(unittest.TestCase):
    def test_main_returns_normally_while_a_stalled_source_is_abandoned(self):
        gate = threading.Event()
        provider = SyntheticWeatherProvider()

        def stalled(client, query):
            gate.wait()
            return provider.fetch(client, query)

        chains = {"weather": [report.Source("open-meteo", stalled)], "air_quality": [], "alerts": []}
        started = time.monotonic()
        with patch.object(report, "default_sources", lambda query: chains), patch("sys.stdout") as stdout:
            code = cli.main(GET_ARGS)
        elapsed = time.monotonic() - started
        try:
            self.assertEqual(1, code)
            self.assertAlmostEqual(DEADLINE - report.SERIALIZATION_RESERVE, elapsed, delta=0.2)
            written = "".join(call.args[0] for call in stdout.write.call_args_list)
            self.assertEqual("provider_timeout", json.loads(written)["weather"]["reason"])
        finally:
            gate.set()

    def test_process_exit_appears_only_in_the_cli_main_block(self):
        offenders = {}
        for path in sorted(PACKAGE.glob("*.py")):
            text = path.read_text()
            hits = [m.start() for m in re.finditer(r"os\._exit\(|sys\.exit\(", text)]
            if hits:
                offenders[path.name] = hits
        self.assertEqual(["cli.py"], list(offenders))
        text = (PACKAGE / "cli.py").read_text()
        guard = text.index('if __name__ == "__main__":')
        self.assertTrue(all(position > guard for position in offenders["cli.py"]))
        self.assertEqual(1, text.count("os._exit("))
        self.assertNotIn("sys.exit(", text)
        self.assertNotIn("import sys", (PACKAGE / "report.py").read_text())

    def test_launcher_is_the_shared_uv_form(self):
        launcher = (REPO / "bin" / "weather").read_text()
        self.assertIn("exec uv run --frozen --project", launcher)
        self.assertIn("python -m packages.weather.cli", launcher)
        self.assertTrue(os.access(REPO / "bin" / "weather", os.X_OK))
        self.assertEqual(models.DEFAULT_DEADLINE, 4.0)


if __name__ == "__main__":
    unittest.main()
