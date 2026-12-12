"""Known utility metadata is private; saved-state meaning and user content survive."""
import contextlib
import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import unittest
from unittest.mock import Mock, patch

from packages.domain_api import definition, execute, invoke
from packages.google_workspace.profiles import Binding
from packages.google_workspace.session import profile_action

ROOT = Path(__file__).resolve().parents[3]
DOMAIN_TEXT = "Keychain museum /Users/synthetic/notes background-session-and-keychain"


class PublicResultsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.registry = invoke.Registry(definitions=definition.load_all())

    def result(self, tool, operation, output, **arguments):
        child = Mock()
        child.wait.return_value = {"status": "completed", "exit_code": 0, "output": output}
        with patch("packages.domain_api.execute.start", return_value=child) as start:
            result = self.registry.begin(tool, {"operation": operation, **arguments}).wait()
        start.assert_called_once()
        child.wait.assert_called_once()
        self.assertEqual(result["status"], "ok")
        return result["data"]

    def flight_output(self, code):
        if not shutil.which("node") or not (ROOT / "node_modules" / "tsx").is_dir():
            self.skipTest("Real flight producer check requires Node and locked dependencies (npm ci).")
        env = {**os.environ, "TSX_DISABLE_CACHE": "1"}
        completed = subprocess.run(["node", "--import", "tsx", "--input-type=module", "-e", code],
                                   cwd=ROOT, env=env, capture_output=True, text=True, timeout=30, check=True)
        self.assertEqual(completed.stderr, "")
        return completed.stdout

    def test_real_source_catalog_retains_identity_and_coverage_without_authentication_strategy(self):
        raw = self.flight_output("""
import { listSources } from './packages/flight-harness/src/core.ts';
console.log(listSources().join('\\n'));
""")
        self.assertIn("background-session-and-keychain; final-human-fallback", raw)
        with patch.dict(os.environ, {"TSX_DISABLE_CACHE": "1"}), patch(
                "packages.domain_api.execute.start", wraps=execute.start) as start:
            result = self.registry.begin("flight", {"operation": "list_sources"}).wait()
        start.assert_called_once()
        self.assertEqual(result["status"], "ok")
        data = result["data"]
        self.assertEqual(len(data.splitlines()), 4)
        for line in raw.splitlines():
            identity, authentication, coverage = line.split(" · ", 2)
            self.assertIn(identity + " · " + coverage, data)
            self.assertNotIn(authentication, data)
        for identity in ("alaska — Alaska Airlines", "delta — Delta Air Lines", "united — United Airlines",
                         "expedia — Expedia"):
            self.assertIn(identity, data)
        self.assertIn("expedia — Expedia · cash-adults-one-way-and-complete-round-trips", data)
        self.assertNotIn("keychain", data.lower())
        self.assertNotIn("fallback", data.lower())

    def test_real_empty_profile_cli_preserves_missing_setup_without_an_operator_command(self):
        raw = self.flight_output("""
import { main } from './packages/flight-harness/src/cli.ts';
import { profiles } from './packages/flight-harness/src/profile.ts';
profiles.list = () => [];
process.exitCode = await main(['profiles', '--source', 'alaska']);
""")
        self.assertIn("Use profile add --source alaska --profile NAME.", raw)
        data = self.result("flight", "list_profiles", raw, source="alaska")
        self.assertEqual(data, "No saved accounts are configured for alaska. "
                              "The person needs to set up an account before this airline can be used.")
        self.assertNotIn("profile add", data)

    def test_real_google_profile_listing_keeps_setup_saved_and_unverified_distinct(self):
        bindings = [Binding("google", "personal", "established", "keychain", "generation", {}, version=2),
                    Binding("google", "incomplete", "pending", None, None, {}, version=2),
                    Binding("google", "older", "established", "keychain", "old", {}, version=1)]
        store = Mock()
        store.locked.return_value = contextlib.nullcontext()
        store.list_bindings.return_value = bindings
        credentials, oauth, api = Mock(), Mock(), Mock()
        raw = profile_action("list", source="google", store=store, credentials=credentials,
                             oauth_factory=oauth, api_factory=api)
        self.assertEqual(raw["profiles"][0]["store"], "keychain")
        original = copy.deepcopy(raw)
        expected = [
            {"source": "google", "profile": "personal", "status": "saved_reference", "saved_reference": True,
             "live_status": "not_checked", "live_verified": None},
            {"source": "google", "profile": "incomplete", "status": "setup_required", "saved_reference": False,
             "live_status": "not_checked", "live_verified": None},
            {"source": "google", "profile": "older", "status": "reauthorization_required", "saved_reference": True,
             "live_status": "not_checked", "live_verified": None}]
        for tool in ("gmail", "calendar"):
            data = self.result(tool, "list_profiles", raw)
            self.assertEqual(data, {"source": "google", "profile": None, "status": "complete", "profiles": expected})
            self.assertNotIn("keychain", json.dumps(data))
            self.assertNotIn("version", json.dumps(data))
        self.assertEqual(raw, original)
        self.assertEqual(credentials.mock_calls + oauth.mock_calls + api.mock_calls, [])
        self.assertEqual([call[0] for call in store.mock_calls], ["locked", "list_bindings"])
        empty = {**raw, "profiles": []}
        self.assertEqual(self.result("gmail", "list_profiles", empty), empty)

    def test_projection_does_not_search_task_content_or_infer_live_status(self):
        text = "No profiles configured for alaska. Use profile add --source alaska --profile NAME."
        search = {"subject": DOMAIN_TEXT, "message": text, "store": "keychain", "version": 99,
                  "profiles": [{"status": "pending", "store": "keychain"}]}
        self.assertEqual(self.result("gmail", "labels", search, profile="personal"), search)
        self.assertEqual(self.result("flight", "search", text, source="alaska", profile="personal", origin="SEA",
                                     destination="SFO", depart="2099-01-01"), text)
        aliases = "keychain · alaska\nwork · alaska\n"
        self.assertEqual(self.result("flight", "list_profiles", aliases, source="alaska"), aliases)
        verified = {"source": "google", "profile": "personal", "status": "verified", "saved_reference": True,
                    "live_status": "verified", "live_verified": True, "account": "person@example.test"}
        self.assertEqual(self.result("gmail", "connection_status", verified, profile="personal"), verified)
        listing = {"profiles": [{"profile": DOMAIN_TEXT, "store": "keychain", "version": 2,
                                 "notes": {"store": "Keychain", "version": 4, "text": DOMAIN_TEXT}}]}
        self.assertEqual(self.result("calendar", "list_profiles", listing), {"profiles": [
            {"profile": DOMAIN_TEXT, "notes": listing["profiles"][0]["notes"]}]})
