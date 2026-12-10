"""Synthetic secure-store/session regressions; no device credentials are read."""
from __future__ import annotations

import json
import os
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from packages.device_state import files
from packages.google_workspace.credentials import CredentialSnapshot, CredentialStore, reject_ambient, secure_backend
from packages.google_workspace.errors import GoogleError
from packages.google_workspace.oauth import AccessGrant
from packages.google_workspace.profiles import ProfileStore
from packages.google_workspace.session import Session, profile_action, with_session
from packages.google_workspace.transport import Deadline, REQUESTED_SCOPES

ALL_SCOPES = frozenset(REQUESTED_SCOPES)


def private_write(path, data):
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "wb") as stream:
        stream.write(data)


def desktop_client(path):
    private_write(path, json.dumps({"installed": {
        "client_id": "client.apps.googleusercontent.com", "client_secret": "secret", "project_id": "project",
        "auth_uri": "https://accounts.google.com/o/oauth2/auth", "token_uri": "https://oauth2.googleapis.com/token",
    }}).encode())


def material(refresh="alpha"):
    return {"refresh_token": refresh, "client_id": "client", "client_secret": "secret", "scopes": list(REQUESTED_SCOPES)}


class FakeBackend:
    def __init__(self):
        self.values, self.reads, self.writes, self.deletes = {}, [], [], []
        self.failure = None

    def get_password(self, service, user):
        self.reads.append((service, user))
        if self.failure == "read":
            raise RuntimeError("private-keychain-secret")
        return self.values.get((service, user))

    def set_password(self, service, user, value):
        self.writes.append((service, user))
        self.values[service, user] = value
        if self.failure == "write":
            raise RuntimeError("private-keychain-secret")

    def delete_password(self, service, user):
        self.deletes.append((service, user))
        self.values.pop((service, user), None)


class FakeOAuth:
    def __init__(self, *, refresh=None, scopes=ALL_SCOPES, failure=None):
        self.new_refresh, self.scopes, self.failure = refresh, scopes, failure
        self.closed = False
        self.deadline = Deadline()
        self.refreshed = []

    def refresh(self, values):
        self.refreshed.append(dict(values))
        if self.failure:
            raise self.failure
        values = {**values, "refresh_token": self.new_refresh or values["refresh_token"]}
        return AccessGrant("access-" + values["refresh_token"], self.scopes, values)

    def login(self, config):
        if self.failure:
            raise self.failure
        return AccessGrant("access-" + (self.new_refresh or "alpha"), self.scopes, material(self.new_refresh or "alpha"))

    def close(self):
        self.closed = True


class FakeApi:
    def __init__(self, token, accounts):
        self.token, self.accounts, self.closed, self.calls = token, accounts, False, []
        self.gmail = SimpleNamespace(users=lambda: SimpleNamespace(getProfile=lambda **kwargs: ("getProfile", kwargs)))
        self.calendar = object()

    def read(self, request):
        self.calls.append(request)
        return {"emailAddress": self.accounts[self.token]}

    def close(self):
        self.closed = True


class InfrastructureTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name) / "device" / "google-workspace"
        self.legacy = Path(self.temporary.name) / "legacy"
        self.legacy.mkdir(mode=0o700)
        self.backend = FakeBackend()
        self.credentials = CredentialStore(backend=self.backend)
        self.store = ProfileStore(self.root, legacy_root=self.legacy)

    def tearDown(self):
        self.temporary.cleanup()

    def establish(self, profile="alpha", account="alpha@example.com"):
        self.store.reserve(profile, account)
        candidate = self.store.create_candidate(profile)
        desktop_client(candidate.path / "client_secret.json")
        self.credentials.write(profile, candidate.identifier, material(profile))
        return self.store.promote(profile, candidate, account)

    def kwargs(self, oauth=None, accounts=None):
        oauth = oauth or FakeOAuth()
        accounts = accounts or {"access-alpha": "alpha@example.com", "access-bravo": "bravo@example.com"}
        return {"store": self.store, "credentials": self.credentials, "oauth_factory": lambda deadline: oauth,
                "api_factory": lambda token, deadline: FakeApi(token, accounts)}

    def manifest(self, profile="alpha"):
        return self.root / "profiles" / "google" / profile / "profile.json"

    def make_v1(self, binding, *, mode="isolated"):
        manifest = self.manifest(binding.profile)
        value = json.loads(manifest.read_text())
        value.update(version=1, mode=mode, generation=binding.generation if mode == "isolated" else None)
        manifest.write_text(json.dumps(value))
        return manifest.read_bytes()

    def test_metadata_permissions_paths_and_lock_lifecycle(self):
        self.store.reserve("alpha_1", "Alpha@example.com")
        manifest = self.manifest("alpha_1")
        self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(manifest.parent.stat().st_mode), 0o700)
        with self.store.locked():
            with self.assertRaises(GoogleError) as caught:
                with ProfileStore(self.root, legacy_root=self.legacy).locked():
                    pass
            self.assertEqual(caught.exception.code, "BUSY")
        lock = self.root / ".locks" / "google.lock"
        self.assertTrue(lock.exists())
        self.assertEqual(stat.S_IMODE(lock.stat().st_mode), 0o600)
        with self.assertRaises(GoogleError):
            self.store.reserve("UPPER", "a@example.com")
        manifest.chmod(0o644)
        with self.assertRaises(GoogleError) as caught:
            self.store.read("alpha_1")
        self.assertEqual(caught.exception.code, "STATE_ERROR")

    def test_dotted_profiles_are_isolated_aliases_and_unsafe_dots_are_rejected(self):
        dotted = self.establish("lifeng.wei", "alpha@example.com")
        underscored = self.establish("lifeng_wei", "bravo@example.com")
        self.assertEqual([binding.profile for binding in self.store.list_bindings()], ["lifeng.wei", "lifeng_wei"])
        self.assertEqual((self.store.require("lifeng.wei"), self.store.require("lifeng_wei")), (dotted, underscored))
        self.assertIn(("personal-assistant.google.lifeng.wei", dotted.generation), self.backend.values)
        self.assertIn(("personal-assistant.google.lifeng_wei", underscored.generation), self.backend.values)
        for name in [".a", "a.", "a..b", ".", "..", "a/b", "A.b", "", "a" * 33, "a.b\n"]:
            with self.subTest(name=name):
                with self.assertRaises(GoogleError) as caught:
                    self.store.reserve(name, "carol@example.com")
                self.assertEqual(caught.exception.code, "INVALID_PROFILE")
        self.assertEqual(sorted(entry.name for entry in (self.root / "profiles" / "google").iterdir()),
                         ["lifeng.wei", "lifeng_wei"])

    def test_profile_symlink_and_malformed_types_are_rejected(self):
        self.store.reserve("alpha", "alpha@example.com")
        original = json.loads(self.manifest().read_text())
        for name, value in [("state", []), ("mode", {}), ("version", True), ("version", 3)]:
            self.manifest().write_text(json.dumps({**original, name: value}))
            with self.assertRaises(GoogleError) as caught:
                self.store.read("alpha")
            self.assertEqual(caught.exception.code, "STATE_ERROR")
        outside = Path(self.temporary.name) / "outside"
        outside.mkdir(mode=0o700)
        os.symlink(outside, self.root / "profiles" / "google" / "linked")
        with self.assertRaises(GoogleError):
            self.store.list_bindings()

    def test_full_profile_chain_and_checkout_targets_are_rejected(self):
        binding = self.establish()
        candidate = self.store.create_candidate("alpha")
        desktop_client(candidate.path / "client_secret.json")
        generations = self.manifest().parent / "generations"
        moved = generations.with_name("saved-generations")
        generations.rename(moved)
        os.symlink(moved, generations)
        with self.assertRaises(GoogleError) as caught:
            self.store.selected_config(binding)
        self.assertEqual(caught.exception.code, "STATE_ERROR")
        checkout_child = Path(__file__).resolve().parents[2] / "must-not-create-google-state"
        with self.assertRaises(GoogleError):
            ProfileStore(checkout_child, legacy_root=self.legacy)
        self.assertFalse(checkout_child.exists())
        with self.assertRaises(GoogleError):
            self.store.promote("alpha", candidate, "alpha@example.com")
        self.assertTrue(candidate.path.exists())

    def test_legacy_symlink_target_inside_checkout_is_rejected(self):
        nested = Path(self.temporary.name) / "nested-checkout"
        nested.mkdir(mode=0o700)
        (nested / ".git").mkdir(mode=0o700)
        target = nested / "gws"
        target.mkdir(mode=0o700)
        link = Path(self.temporary.name) / "legacy-link"
        os.symlink(target, link)
        with self.assertRaises(GoogleError):
            ProfileStore(self.root, legacy_root=link)

    def test_identity_is_immutable_and_generations_are_preserved(self):
        first = self.establish()
        with self.assertRaises(GoogleError) as caught:
            self.store.reserve("alpha", "other@example.com")
        self.assertEqual(caught.exception.code, "PROFILE_ACCOUNT_MISMATCH")
        candidate = self.store.create_candidate("alpha")
        desktop_client(candidate.path / "client_secret.json")
        with self.assertRaises(GoogleError):
            self.store.promote("alpha", candidate, "other@example.com")
        second = self.store.promote("alpha", candidate, "ALPHA@example.com")
        self.assertEqual(first.expected, second.expected)
        self.assertNotEqual(first.generation, second.generation)
        self.assertTrue(self.store.selected_config(first).exists())

    def test_a_b_a_uses_one_snapshot_and_frozen_token_per_operation(self):
        a, b = self.establish(), self.establish("bravo", "bravo@example.com")
        selected = []
        for profile in ("alpha", "bravo", "alpha"):
            result = with_session("google", profile, lambda s: (s.account, s.api.token, s.executor is s.api), **self.kwargs())
            selected.append(result)
        self.assertEqual([row[1] for row in selected], ["access-alpha", "access-bravo", "access-alpha"])
        self.assertTrue(all(row[2] for row in selected))
        self.assertEqual([entry[1] for entry in self.backend.reads], [a.generation, b.generation, a.generation])

    def test_rotation_checks_identity_then_promotes_new_secret(self):
        first = self.establish()
        oauth = FakeOAuth(refresh="rotated")
        result = with_session("google", "alpha", lambda s: s.api.token, **self.kwargs(oauth, {"access-rotated": "alpha@example.com"}))
        self.assertEqual(result, "access-rotated")
        second = self.store.require("alpha")
        self.assertNotEqual(first.generation, second.generation)
        self.assertEqual(first.expected, second.expected)
        self.assertEqual(len(self.backend.reads), 1)
        self.assertEqual(len(self.backend.values), 2)
        self.assertTrue(self.store.selected_config(first).exists())

    def test_wrong_account_scope_and_keychain_failure_preserve_selection(self):
        first = self.establish()
        for failure in ("account", "scope", "write"):
            oauth = FakeOAuth(refresh="rotated", scopes=frozenset() if failure == "scope" else ALL_SCOPES)
            self.backend.failure = "write" if failure == "write" else None
            expected = {"account": "ACCOUNT_MISMATCH", "scope": "SCOPE_REQUIRED", "write": "KEYCHAIN_ERROR"}[failure]
            callback = Mock()
            with self.assertRaises(GoogleError) as caught:
                with_session("google", "alpha", callback, **self.kwargs(oauth, {"access-rotated": "wrong@example.com" if failure == "account" else "alpha@example.com"}))
            self.assertEqual(caught.exception.code, expected)
            callback.assert_not_called()
            self.assertEqual(self.store.require("alpha"), first)
            self.assertEqual(len(self.backend.values), 1)
            self.assertEqual(list((self.manifest().parent / "candidates").iterdir()), [])

    def test_status_and_list_never_lookup_secure_store(self):
        binding = self.establish()
        self.backend.failure = "read"
        for state in ("v2", "v1", "pending"):
            if state == "v1":
                self.make_v1(binding)
            elif state == "pending":
                value = json.loads(self.manifest().read_text())
                value.update(state="pending", generation=None, mode=None)
                self.manifest().write_text(json.dumps(value))
            status = profile_action("status", source="google", profile="alpha", **self.kwargs())
            listing = profile_action("list", source="google", **self.kwargs())
            self.assertIsNone(status["live_verified"])
            self.assertEqual(status["live_status"], "not_checked")
            self.assertEqual(status["saved_reference"], state != "pending")
            self.assertEqual(listing["profiles"][0], status)
        self.assertEqual(self.backend.reads, [])

    def test_missing_and_locked_secret_are_distinct_redacted_errors(self):
        binding = self.establish()
        self.backend.values.clear()
        for failure, expected in ((None, "LOGIN_REQUIRED"), ("read", "KEYCHAIN_ERROR")):
            self.backend.failure = failure
            with self.assertRaises(GoogleError) as caught:
                with_session("google", "alpha", Mock(), **self.kwargs())
            self.assertEqual(caught.exception.code, expected)
            self.assertNotIn("private-keychain-secret", str(caught.exception))
        self.assertEqual(self.store.require("alpha"), binding)

    def test_v1_requires_explicit_reauth_and_adopt_never_changes_state(self):
        first = self.establish()
        previous = self.make_v1(first)
        for action in ("check", "setup"):
            with self.assertRaises(GoogleError) as caught:
                profile_action(action, source="google", profile="alpha", **({"account": "alpha@example.com"} if action == "setup" else {}), **self.kwargs())
            self.assertEqual(caught.exception.code, "REAUTHORIZATION_REQUIRED")
        with self.assertRaises(GoogleError) as caught:
            profile_action("adopt", source="google", profile="new", account="new@example.com", **self.kwargs())
        self.assertEqual(caught.exception.code, "REAUTHORIZATION_REQUIRED")
        self.assertIsNone(self.store.read("new"))
        self.assertEqual(self.manifest().read_bytes(), previous)
        self.assertEqual(self.backend.reads, [])

    def test_v1_login_preserves_old_files_and_identity_on_success_or_failure(self):
        first = self.establish()
        old_dir = self.store.selected_config(first)
        private_write(old_dir / "credentials.enc", b"untouched-v1-private")
        previous = self.make_v1(first)
        with self.assertRaises(GoogleError):
            profile_action("login", source="google", profile="alpha", **self.kwargs(FakeOAuth(refresh="wrong"), {"access-wrong": "wrong@example.com"}))
        self.assertEqual(self.manifest().read_bytes(), previous)
        self.assertEqual((old_dir / "credentials.enc").read_bytes(), b"untouched-v1-private")
        result = profile_action("login", source="google", profile="alpha", **self.kwargs())
        self.assertEqual(result["store"], "keychain")
        self.assertEqual(self.store.require("alpha").expected, first.expected)
        self.assertEqual(self.store.require("alpha").version, 2)
        self.assertEqual((old_dir / "credentials.enc").read_bytes(), b"untouched-v1-private")
        self.assertEqual(self.backend.reads, [])

    def test_v1_pending_setup_becomes_v2_without_rebinding(self):
        first = self.store.reserve("alpha", "alpha@example.com")
        value = json.loads(self.manifest().read_text())
        value["version"] = 1
        self.manifest().write_text(json.dumps(value))
        client = Path(self.temporary.name) / "client.json"
        desktop_client(client)
        profile_action("setup", source="google", profile="alpha", account="alpha@example.com", client_json=client, **self.kwargs())
        binding = self.store.require("alpha")
        self.assertEqual(binding.expected, first.expected)
        self.assertEqual(binding.version, 2)

    def test_failed_manifest_before_or_after_replace_preserves_safe_generations(self):
        first = self.establish()
        original = files.write_json
        for after_replace in (False, True):
            def fail(path, value):
                if Path(path) == self.manifest() and value["state"] == "established":
                    if after_replace:
                        original(path, value)
                    raise OSError("private-fsync-secret")
                return original(path, value)
            with patch("packages.google_workspace.profiles.files.write_json", side_effect=fail):
                with self.assertRaises(GoogleError) as caught:
                    profile_action("login", source="google", profile="alpha", **self.kwargs())
            self.assertEqual(caught.exception.code, "STATE_ERROR")
            selected = self.store.require("alpha")
            self.assertIn(("personal-assistant.google.alpha", selected.generation), self.backend.values)
            self.assertTrue(self.store.selected_config(first).exists())
            self.assertEqual(len(self.backend.values), 2 if after_replace else 1)

    def test_uncertain_selection_read_preserves_candidate_secret_and_files(self):
        self.establish()
        original_write, original_read = files.write_json, self.store.read
        uncertain = [False]
        def fail_write(path, value):
            if Path(path) == self.manifest():
                original_write(path, value)
                uncertain[0] = True
                raise OSError("private-fsync-detail")
            return original_write(path, value)
        def read(profile):
            if uncertain[0]:
                raise GoogleError("STATE_ERROR", "State requires repair.")
            return original_read(profile)
        with patch("packages.google_workspace.profiles.files.write_json", side_effect=fail_write), patch.object(self.store, "read", side_effect=read):
            with self.assertRaises(GoogleError):
                profile_action("login", source="google", profile="alpha", **self.kwargs())
        selected = self.store.require("alpha")
        self.assertIn(("personal-assistant.google.alpha", selected.generation), self.backend.values)
        self.assertEqual(len(self.backend.values), 2)
        self.assertTrue(self.store.selected_config(selected).exists())
        self.assertEqual(self.backend.deletes, [])

    def test_candidate_identifier_collision_never_reuses_or_cleans_old_data(self):
        self.store.reserve("alpha", "alpha@example.com")
        first = self.store.create_candidate("alpha")
        private_write(first.path / "keep", b"preserved")
        with patch("packages.google_workspace.profiles.secrets.token_hex", return_value=first.identifier):
            with self.assertRaises(GoogleError) as caught:
                self.store.create_candidate("alpha")
        self.assertEqual(caught.exception.code, "STATE_ERROR")
        self.assertEqual((first.path / "keep").read_bytes(), b"preserved")
        established = self.establish("bravo", "bravo@example.com")
        with patch("packages.google_workspace.profiles.secrets.token_hex", return_value=established.generation):
            with self.assertRaises(GoogleError):
                self.store.create_candidate("bravo")
        self.assertEqual(self.store.require("bravo"), established)

    def test_secure_backend_uses_fixed_classes_without_discovery(self):
        import sys
        for platform, module, name in (("darwin", "keyring.backends.macOS", "Keyring"),
                                       ("win32", "keyring.backends.Windows", "WinVaultKeyring"),
                                       ("linux", "keyring.backends.SecretService", "Keyring")):
            backend = SimpleNamespace(keychain="ambient")
            factory = Mock(return_value=backend)
            with patch.dict(sys.modules, {module: SimpleNamespace(**{name: factory})}), patch("keyring.get_keyring") as discover:
                self.assertIs(secure_backend(platform), backend)
                factory.assert_called_once_with()
                discover.assert_not_called()
                if platform == "darwin":
                    self.assertIsNone(backend.keychain)

    def test_client_import_is_private_canonical_and_rejects_credentials(self):
        self.store.reserve("alpha", "alpha@example.com")
        candidate = self.store.create_candidate("alpha")
        client = Path(self.temporary.name) / "client.json"
        desktop_client(client)
        client.chmod(0o644)
        self.store.install_client(candidate, client)
        target = candidate.path / "client_secret.json"
        self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)
        self.assertEqual(json.loads(target.read_text())["installed"]["redirect_uris"], ["http://localhost"])
        for change in ({"refresh_token": "private"}, {"token_uri": "https://evil.example/token"}, {"client_secret": "secret\n"}):
            value = json.loads(client.read_text())
            value["installed"].update(change)
            client.write_text(json.dumps(value))
            with self.assertRaises(GoogleError) as caught:
                self.store.install_client(candidate, client)
            self.assertEqual(caught.exception.code, "GOOGLE_CLIENT_REQUIRED")

    def test_only_refresh_material_is_saved_and_secrets_hidden_from_repr(self):
        binding = self.establish()
        self.credentials.write("alpha", binding.generation, {**material(), "access_token": "access-private", "expiry": "tomorrow", "email": "private@example.com", "digest": "private-digest"})
        raw = self.backend.values["personal-assistant.google.alpha", binding.generation]
        self.assertEqual(set(json.loads(raw)), {"client_id", "client_secret", "refresh_token", "scopes"})
        rendered = repr(CredentialSnapshot(material("refresh-private"))) + repr(AccessGrant("access-private", ALL_SCOPES, material())) + repr(Session("google", "alpha", "alpha@example.com", "api-secret"))
        for secret in ("refresh-private", "access-private", "api-secret"):
            self.assertNotIn(secret, rendered)

    def test_ambient_backend_and_logging_overrides_rejected_without_values(self):
        for name in ("GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_WORKSPACE_CLI_TOKEN", "PYTHON_KEYRING_BACKEND", "KEYCHAIN_PATH", "KEYRING_PROPERTY_keychain", "PREFIX_KEYRING_PROPERTY_keychain", "GOOGLE_SDK_PYTHON_LOGGING_SCOPE", "OAUTHLIB_INSECURE_TRANSPORT"):
            for value in ("private-secret", ""):
                with self.assertRaises(GoogleError) as caught:
                    reject_ambient({name: value})
                self.assertEqual(caught.exception.code, "AMBIENT_AUTH_OVERRIDE")
                self.assertNotIn("private-secret", str(caught.exception))
        with self.assertRaises(GoogleError) as caught:
            secure_backend("unknown-platform")
        self.assertEqual(caught.exception.code, "KEYCHAIN_ERROR")


if __name__ == "__main__":
    unittest.main()
