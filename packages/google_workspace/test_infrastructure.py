from __future__ import annotations

from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import Mock, patch

import httpx

from packages.google_workspace.bridge import CredentialSnapshot, GwsBridge, ProcessResult, _authorization_url
from packages.google_workspace.errors import GoogleError
from packages.google_workspace.profiles import ProfileStore
from packages.google_workspace.session import Session, profile_action, run_raw, with_session
from packages.google_workspace.transport import (
    ApiClient,
    Deadline,
    GMAIL_SCOPES,
    CALENDAR_EDIT_SCOPES,
    CALENDAR_READ_SCOPES,
    OAuthClient,
    AccessGrant,
)


ALL_SCOPES = frozenset(
    {
        next(iter(GMAIL_SCOPES)),
        next(iter(CALENDAR_READ_SCOPES)),
        next(iter(CALENDAR_EDIT_SCOPES)),
    }
)


def private_write(path: Path, data: bytes) -> None:
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "wb") as stream:
        stream.write(data)


def desktop_client(path: Path) -> None:
    private_write(path, json.dumps({"installed": {
        "client_id": "client.apps.googleusercontent.com",
        "client_secret": "secret",
        "project_id": "project",
        "auth_uri": "https://accounts.google.com/o/oauth2/auth",
        "token_uri": "https://oauth2.googleapis.com/token",
    }}).encode())


class FakeOAuth:
    def __init__(self, scopes=ALL_SCOPES, failure: GoogleError | None = None):
        self.scopes = scopes
        self.failure = failure
        self.closed = False

    def refresh(self, values):
        if self.failure:
            raise self.failure
        from packages.google_workspace.transport import AccessGrant

        return AccessGrant("access-" + values["refresh_token"], self.scopes)

    def close(self):
        self.closed = True


class FakeApi:
    def __init__(self, token, accounts):
        self.token = token
        self.accounts = accounts
        self.closed = False
        self.calls = []

    def request(self, method, path, **kwargs):
        self.calls.append((method, path, kwargs))
        return {"emailAddress": self.accounts[self.token]}

    def close(self):
        self.closed = True


class FakeBridge:
    def __init__(self):
        self.refresh_by_config = {}
        self.login_account = None
        self.raw = []
        self.rejections = 0

    def reject_ambient(self):
        self.rejections += 1

    def export_credentials(self, config):
        refresh = self.refresh_by_config.get(str(config))
        if refresh is None:
            # Login creates a candidate path that the test does not know ahead of time.
            refresh = self.login_account
            self.refresh_by_config[str(config)] = refresh
        return CredentialSnapshot({"client_id": "client", "client_secret": "secret", "refresh_token": refresh})

    def login(self, config, scopes):
        private_write(Path(config) / "credentials.enc", b"ciphertext")
        self.refresh_by_config[str(config)] = self.login_account
        return {"status": "consent_completed", "authorization_url": None}

    def run_raw(self, config, args, token, *, timeout=120):
        self.raw.append((str(config), list(args), token, timeout))
        return 0


class InfrastructureTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name) / "device" / "google-workspace"
        self.legacy = Path(self.temporary.name) / "legacy"
        self.legacy.mkdir(mode=0o700)

    def tearDown(self):
        self.temporary.cleanup()

    def store(self):
        return ProfileStore(self.root, legacy_root=self.legacy)

    def establish(self, store, profile, account):
        binding = store.reserve(profile, account)
        candidate = store.create_candidate(profile)
        private_write(candidate.path / "credentials.enc", b"ciphertext-" + profile.encode())
        desktop_client(candidate.path / "client_secret.json")
        return store.promote(profile, candidate, account)

    def factories(self, accounts, oauth=None):
        oauth = oauth or FakeOAuth()
        return (lambda deadline: oauth), (lambda token, deadline: FakeApi(token, accounts))

    def test_metadata_permissions_paths_and_lock_lifecycle(self):
        store = self.store()
        store.reserve("alpha_1", "Alpha@example.com")
        manifest = self.root / "profiles" / "google" / "alpha_1" / "profile.json"
        self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(manifest.parent.stat().st_mode), 0o700)
        with store.locked():
            with self.assertRaises(GoogleError) as caught:
                with ProfileStore(self.root, legacy_root=self.legacy).locked():
                    pass
            self.assertEqual(caught.exception.code, "BUSY")
        lock = self.root / ".locks" / "google.lock"
        self.assertTrue(lock.exists(), "stable lock files remain after release")
        self.assertEqual(stat.S_IMODE(lock.stat().st_mode), 0o600)
        with self.assertRaises(GoogleError):
            store.reserve("UPPER", "a@example.com")

        manifest.chmod(0o644)
        with self.assertRaises(GoogleError) as caught:
            store.read("alpha_1")
        self.assertEqual(caught.exception.code, "STATE_ERROR")

    def test_profile_symlink_is_rejected(self):
        store = self.store()
        outside = Path(self.temporary.name) / "outside"
        outside.mkdir(mode=0o700)
        os.symlink(outside, self.root / "profiles" / "google" / "linked")
        with self.assertRaises(GoogleError) as caught:
            store.list_bindings()
        self.assertEqual(caught.exception.code, "STATE_ERROR")

    def test_malformed_manifest_types_report_state_error(self):
        store = self.store()
        store.reserve("alpha", "alpha@example.com")
        manifest = self.root / "profiles" / "google" / "alpha" / "profile.json"
        original = json.loads(manifest.read_text())
        for field, value in [("state", []), ("mode", {}), ("version", True)]:
            with self.subTest(field=field):
                manifest.write_text(json.dumps({**original, field: value}))
                with self.assertRaises(GoogleError) as caught:
                    store.read("alpha")
                self.assertEqual(caught.exception.code, "STATE_ERROR")

    def test_full_profile_chain_and_checkout_targets_are_rejected(self):
        store = self.store()
        binding = self.establish(store, "alpha", "alpha@example.com")
        profile_dir = self.root / "profiles" / "google" / "alpha"
        generations = profile_dir / "generations"
        moved = profile_dir / "saved-generations"
        generations.rename(moved)
        os.symlink(moved, generations)
        with self.assertRaises(GoogleError) as caught:
            store.selected_config(binding)
        self.assertEqual(caught.exception.code, "STATE_ERROR")

        checkout_child = Path(__file__).resolve().parents[2] / "must-not-create-google-state"
        with self.assertRaises(GoogleError) as caught:
            ProfileStore(checkout_child, legacy_root=self.legacy)
        self.assertEqual(caught.exception.code, "STATE_ERROR")
        self.assertFalse(checkout_child.exists())

        with tempfile.TemporaryDirectory() as temporary:
            guarded_root = Path(temporary) / "device" / "google-workspace"
            guarded_legacy = Path(temporary) / "legacy"
            guarded_legacy.mkdir(mode=0o700)
            guarded = ProfileStore(guarded_root, legacy_root=guarded_legacy)
            guarded.reserve("alpha", "alpha@example.com")
            candidate = guarded.create_candidate("alpha")
            private_write(candidate.path / "credentials.enc", b"ciphertext")
            desktop_client(candidate.path / "client_secret.json")
            generations = guarded_root / "profiles" / "google" / "alpha" / "generations"
            moved = generations.with_name("moved-generations")
            generations.rename(moved)
            os.symlink(moved, generations)
            with self.assertRaises(GoogleError) as caught:
                guarded.promote("alpha", candidate, "alpha@example.com")
            self.assertEqual(caught.exception.code, "STATE_ERROR")
            self.assertTrue(candidate.path.exists(), "unsafe destination must not move the candidate")

    def test_legacy_symlink_target_inside_checkout_is_rejected(self):
        nested = Path(self.temporary.name) / "nested-checkout"
        nested.mkdir(mode=0o700)
        (nested / ".git").mkdir(mode=0o700)
        target = nested / "gws"
        target.mkdir(mode=0o700)
        link = Path(self.temporary.name) / "legacy-link"
        os.symlink(target, link)
        with self.assertRaises(GoogleError) as caught:
            ProfileStore(self.root, legacy_root=link)
        self.assertEqual(caught.exception.code, "STATE_ERROR")

    def test_identity_is_immutable_and_generations_are_preserved(self):
        store = self.store()
        first = self.establish(store, "alpha", "alpha@example.com")
        first_path = store.selected_config(first)
        with self.assertRaises(GoogleError) as caught:
            store.reserve("alpha", "other@example.com")
        self.assertEqual(caught.exception.code, "PROFILE_ACCOUNT_MISMATCH")
        second_candidate = store.create_candidate("alpha")
        private_write(second_candidate.path / "credentials.enc", b"new")
        with self.assertRaises(GoogleError) as caught:
            store.promote("alpha", second_candidate, "other@example.com")
        self.assertEqual(caught.exception.code, "ACCOUNT_MISMATCH")
        self.assertEqual(store.selected_config(store.require("alpha")), first_path)
        self.assertTrue(first_path.exists())
        store.cleanup_candidate("alpha", second_candidate)

        replacement = store.create_candidate("alpha")
        private_write(replacement.path / "credentials.enc", b"replacement")
        desktop_client(replacement.path / "client_secret.json")
        selected = store.promote("alpha", replacement, "ALPHA@example.com")
        self.assertNotEqual(store.selected_config(selected), first_path)
        self.assertTrue(first_path.exists(), "a successful replacement keeps the old immutable generation")

    def test_wrong_login_cleans_candidate_and_preserves_active_generation(self):
        store = self.store()
        active = self.establish(store, "alpha", "alpha@example.com")
        active_path = store.selected_config(active)
        bridge = FakeBridge()
        bridge.login_account = "wrong"
        bridge.refresh_by_config[str(active_path)] = "alpha"
        oauth_factory, api_factory = self.factories(
            {"access-alpha": "alpha@example.com", "access-wrong": "wrong@example.com"}
        )
        with self.assertRaises(GoogleError) as caught:
            profile_action(
                "login",
                source="google",
                profile="alpha",
                store=store,
                bridge=bridge,
                oauth_factory=oauth_factory,
                api_factory=api_factory,
            )
        self.assertEqual(caught.exception.code, "ACCOUNT_MISMATCH")
        self.assertEqual(store.selected_config(store.require("alpha")), active_path)
        candidates = self.root / "profiles" / "google" / "alpha" / "candidates"
        self.assertEqual(list(candidates.iterdir()), [])

    def test_setup_promotes_one_verified_candidate_without_secret_metadata(self):
        client = Path(self.temporary.name) / "client.json"
        desktop_client(client)
        bridge = FakeBridge()
        bridge.login_account = "alpha"
        oauth_factory, api_factory = self.factories({"access-alpha": "Alpha@example.com"})
        result = profile_action(
            "setup",
            source="google",
            profile="alpha",
            account="alpha@example.com",
            client_json=client,
            root=self.root,
            legacy_root=self.legacy,
            bridge=bridge,
            oauth_factory=oauth_factory,
            api_factory=api_factory,
        )
        self.assertEqual(result["status"], "established")
        self.assertEqual(result["account"], "alpha@example.com")
        binding = ProfileStore(self.root, legacy_root=self.legacy).require("alpha")
        self.assertEqual(binding.mode, "isolated")
        public = json.dumps(result)
        manifest = (self.root / "profiles" / "google" / "alpha" / "profile.json").read_text()
        for secret in ("secret", "access-alpha", "refresh_token"):
            self.assertNotIn(secret, public)
        self.assertNotIn("alpha@example.com", manifest)

    def test_client_import_canonicalizes_config_and_rejects_account_credentials(self):
        store = self.store()
        store.reserve("alpha", "alpha@example.com")
        candidate = store.create_candidate("alpha")
        source = Path(self.temporary.name) / "desktop.json"
        desktop_client(source)
        source.chmod(0o644)  # Normal browser downloads need not already be private.
        store.install_client(candidate, source)
        installed = json.loads((candidate.path / "client_secret.json").read_text())["installed"]
        self.assertEqual(installed["token_uri"], "https://oauth2.googleapis.com/token")
        self.assertEqual(installed["redirect_uris"], ["http://localhost"])
        self.assertNotIn("refresh_token", installed)
        self.assertEqual(stat.S_IMODE((candidate.path / "client_secret.json").stat().st_mode), 0o600)

        unsafe = Path(self.temporary.name) / "unsafe.json"
        private_write(unsafe, json.dumps({"installed": {
            "client_id": "client.apps.googleusercontent.com",
            "client_secret": "secret",
            "project_id": "project",
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "refresh_token": "must-not-copy",
        }}).encode())
        other = store.create_candidate("alpha")
        with self.assertRaises(GoogleError) as caught:
            store.install_client(other, unsafe)
        self.assertEqual(caught.exception.code, "GOOGLE_CLIENT_REQUIRED")

    def test_status_and_list_do_not_touch_consent_or_credentials(self):
        store = self.store()
        store.reserve("alpha", "alpha@example.com")

        class UntouchableBridge:
            def reject_ambient(self):
                raise AssertionError("status must not inspect the subprocess environment")

            def export_credentials(self, config):
                raise AssertionError("status must not decrypt credentials")

            def login(self, config, scopes):
                raise AssertionError("status must not start consent")

        status = profile_action("status", source="google", profile="alpha", store=store, bridge=UntouchableBridge())
        listing = profile_action("list", source="google", store=store, bridge=UntouchableBridge())
        self.assertEqual(status["status"], "pending")
        self.assertFalse(status["live_verified"])
        self.assertEqual(listing["profiles"][0]["status"], "pending")

    def test_adopt_is_verified_idempotent_and_one_alias_only(self):
        private_write(self.legacy / "credentials.enc", b"legacy")
        bridge = FakeBridge()
        bridge.refresh_by_config[str(self.legacy)] = "legacy"
        oauth_factory, api_factory = self.factories({"access-legacy": "owner@example.com"})
        kwargs = dict(
            source="google",
            account="owner@example.com",
            root=self.root,
            legacy_root=self.legacy,
            bridge=bridge,
            oauth_factory=oauth_factory,
            api_factory=api_factory,
        )
        first = profile_action("adopt", profile="owner", **kwargs)
        second = profile_action("adopt", profile="owner", **kwargs)
        self.assertEqual(first["store"], "legacy")
        self.assertEqual(second["status"], "established")
        with self.assertRaises(GoogleError) as caught:
            profile_action("adopt", profile="another", **kwargs)
        self.assertEqual(caught.exception.code, "LEGACY_ALREADY_ADOPTED")
        self.assertIsNone(ProfileStore(self.root, legacy_root=self.legacy).read("another"))

    def test_adopt_with_insufficient_scopes_remains_pending(self):
        private_write(self.legacy / "credentials.enc", b"legacy")
        bridge = FakeBridge()
        bridge.refresh_by_config[str(self.legacy)] = "legacy"
        failure = GoogleError("SCOPE_REQUIRED", "This profile lacks required Gmail or Calendar grants; run auth login for it.")
        oauth_factory, api_factory = self.factories({}, FakeOAuth(failure=failure))
        with self.assertRaises(GoogleError) as caught:
            profile_action(
                "adopt",
                source="google",
                profile="owner",
                account="owner@example.com",
                root=self.root,
                legacy_root=self.legacy,
                bridge=bridge,
                oauth_factory=oauth_factory,
                api_factory=api_factory,
            )
        self.assertEqual(caught.exception.code, "SCOPE_REQUIRED")
        self.assertEqual(ProfileStore(self.root, legacy_root=self.legacy).require("owner", established=False).state, "pending")

    def test_a_b_a_session_and_raw_token_isolation(self):
        store = self.store()
        a = self.establish(store, "alpha", "alpha@example.com")
        b = self.establish(store, "bravo", "bravo@example.com")
        bridge = FakeBridge()
        bridge.refresh_by_config[str(store.selected_config(a))] = "a"
        bridge.refresh_by_config[str(store.selected_config(b))] = "b"
        oauth_factory, api_factory = self.factories(
            {"access-a": "alpha@example.com", "access-b": "bravo@example.com"}
        )
        command = ["calendar", "events", "insert", "--params", "{}", "--json", "{}"]
        for profile in ("alpha", "bravo", "alpha"):
            self.assertEqual(
                run_raw(
                    "google",
                    profile,
                    command,
                    store=store,
                    bridge=bridge,
                    oauth_factory=oauth_factory,
                    api_factory=api_factory,
                ),
                0,
            )
        self.assertEqual([entry[2] for entry in bridge.raw], ["access-a", "access-b", "access-a"])
        self.assertEqual([Path(entry[0]) for entry in bridge.raw], [store.selected_config(a), store.selected_config(b), store.selected_config(a)])

    def test_with_session_uses_one_snapshot_and_token(self):
        store = self.store()
        binding = self.establish(store, "alpha", "alpha@example.com")
        bridge = FakeBridge()
        bridge.refresh_by_config[str(store.selected_config(binding))] = "a"
        oauth_factory, api_factory = self.factories({"access-a": "alpha@example.com"})
        observed = with_session(
            "google",
            "alpha",
            lambda session: (session.account, session.api.token),
            store=store,
            bridge=bridge,
            oauth_factory=oauth_factory,
            api_factory=api_factory,
        )
        self.assertEqual(observed, ("alpha@example.com", "access-a"))

    def test_session_rejects_missing_linked_or_weak_credentials_before_export(self):
        for kind in ("missing", "symlink", "weak", "oversized"):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary) / "device" / "google-workspace"
                legacy = Path(temporary) / "legacy"
                legacy.mkdir(mode=0o700)
                store = ProfileStore(root, legacy_root=legacy)
                binding = self.establish(store, "alpha", "alpha@example.com")
                encrypted = store.selected_config(binding) / "credentials.enc"
                encrypted.unlink()
                if kind == "symlink":
                    target = Path(temporary) / "ciphertext"
                    private_write(target, b"ciphertext")
                    os.symlink(target, encrypted)
                elif kind == "weak":
                    private_write(encrypted, b"ciphertext")
                    encrypted.chmod(0o644)
                elif kind == "oversized":
                    private_write(encrypted, b"x")
                    with encrypted.open("r+b") as stream:
                        stream.truncate(1024 * 1024 + 1)

                class NoExport(FakeBridge):
                    def export_credentials(self, config):
                        raise AssertionError("unsafe credential metadata reached gws")

                with self.assertRaises(GoogleError) as caught:
                    with_session("google", "alpha", lambda session: None, store=store, bridge=NoExport())
                self.assertEqual(caught.exception.code, "LOGIN_REQUIRED" if kind == "missing" else "STATE_ERROR")

    def test_bridge_rejects_ambient_and_neutralizes_dotenv(self):
        with self.assertRaises(GoogleError) as caught:
            GwsBridge(binary=Path("/fake/gws"), environ={"GOOGLE_APPLICATION_CREDENTIALS": "/secret"}, username="tester").run_public(["--version"])
        self.assertEqual(caught.exception.code, "AMBIENT_AUTH_OVERRIDE")

        seen = {}

        def runner(args, env, cwd, timeout, capture):
            seen.update(args=args, env=env, cwd=cwd, timeout=timeout, capture=capture, dotenv=(cwd / ".env").read_bytes())
            return ProcessResult(0)

        parent = Path(self.temporary.name) / ".env"
        parent.write_text("GOOGLE_WORKSPACE_CLI_TOKEN=poison\n")
        bridge = GwsBridge(
            binary=Path("/fake/gws"),
            runner=runner,
            environ={"HOME": str(Path.home()), "PATH": "/bin", "UNRELATED_SECRET": "nope"},
            username="actual-user",
        )
        self.assertEqual(bridge.run_public(["--version"]), 0)
        self.assertEqual(seen["dotenv"], b"")
        self.assertNotIn("UNRELATED_SECRET", seen["env"])
        self.assertNotIn("GOOGLE_WORKSPACE_CLI_TOKEN", seen["env"])
        self.assertNotEqual(seen["env"]["GOOGLE_WORKSPACE_CLI_CONFIG_DIR"], str(Path.home() / ".config" / "gws"))
        self.assertEqual(seen["env"]["USER"], "actual-user")

    def test_raw_bridge_injects_token_privately_and_blocks_auth(self):
        observed = []

        def runner(args, env, cwd, timeout, capture):
            observed.append((args, dict(env), capture))
            return ProcessResult(0)

        bridge = GwsBridge(binary=Path("/fake/gws"), runner=runner, environ={"PATH": "/bin"}, username="tester")
        output, errors = io.StringIO(), io.StringIO()
        with redirect_stdout(output), redirect_stderr(errors):
            self.assertEqual(bridge.run_raw(self.legacy, ["calendar", "events", "list"], "top-secret-token"), 0)
        self.assertEqual(output.getvalue() + errors.getvalue(), "")
        self.assertEqual(observed[0][1]["GOOGLE_WORKSPACE_CLI_TOKEN"], "top-secret-token")
        self.assertNotIn("top-secret-token", observed[0][0])
        with self.assertRaises(GoogleError) as caught:
            bridge.run_raw(self.legacy, ["--api-version", "v1", "auth", "export", "--unmasked"], "top-secret-token")
        self.assertEqual(caught.exception.code, "AUTH_COMMAND_UNAVAILABLE")

    def test_export_errors_are_redacted_and_keychain_is_distinct(self):
        secret = "refresh-super-secret"

        def runner(args, env, cwd, timeout, capture):
            return ProcessResult(2, b"", f"Keychain decrypt failed: {secret}".encode())

        bridge = GwsBridge(binary=Path("/fake/gws"), runner=runner, environ={"PATH": "/bin"}, username="tester")
        with self.assertRaises(GoogleError) as caught:
            bridge.export_credentials(self.legacy)
        self.assertEqual(caught.exception.code, "KEYCHAIN_ERROR")
        self.assertNotIn(secret, str(caught.exception))
        self.assertNotIn(secret, json.dumps(caught.exception.details))

    def test_raw_and_public_commands_reject_unknown_prefix_flags(self):
        runner = Mock(return_value=ProcessResult(0))
        bridge = GwsBridge(binary=Path("/fake/gws"), runner=runner, environ={"PATH": "/bin"}, username="tester")
        for prefix in [["--format", "json"], ["--future-global=value"], ["-x", "value"],
                       ["--api-version="], ["--api-version", "--format"]]:
            for public in (False, True):
                args = [*prefix, "auth", "export", "--unmasked"]
                if public:
                    args.append("--help")
                with self.subTest(prefix=prefix, public=public), self.assertRaises(GoogleError) as caught:
                    if public:
                        bridge.run_public(args)
                    else:
                        bridge.run_raw(self.legacy, args, "private-token")
                self.assertEqual(caught.exception.code, "INVALID_ARGUMENTS")
        runner.assert_not_called()
        for prefix in [["--api-version", "v1"], ["--api-version=v1"]]:
            self.assertEqual(bridge.run_public([*prefix, "gmail", "--help"]), 0)
            with self.assertRaises(GoogleError) as caught:
                bridge.run_raw(self.legacy, [*prefix, "auth", "export", "--unmasked"], "private-token")
            self.assertEqual(caught.exception.code, "AUTH_COMMAND_UNAVAILABLE")

    def test_schema_help_is_actionable_without_a_provider_process(self):
        runner = Mock(return_value=ProcessResult(0))
        bridge = GwsBridge(binary=Path("/fake/gws"), runner=runner, environ={}, username="tester")
        for args in [["schema", "--help"], ["schema", "-h"], ["--api-version=v3", "schema", "--help"]]:
            with self.subTest(args=args), redirect_stdout(io.StringIO()) as output:
                self.assertEqual(bridge.run_public(args), 0)
            self.assertIn("calendar.events.insert", output.getvalue())
            self.assertIn("calendar.EventDateTime", output.getvalue())
            self.assertIn("--resolve-refs", output.getvalue())
        runner.assert_not_called()

    def test_only_fixed_google_consent_urls_are_displayable(self):
        good = "https://accounts.google.com/o/oauth2/auth?client_id=public"
        self.assertEqual(_authorization_url("open " + good), good)
        self.assertIsNone(_authorization_url("https://evil.example/auth"))
        self.assertIsNone(_authorization_url("https://user@accounts.google.com/auth"))

    def test_login_timeout_returns_retry_command_without_expired_consent_url(self):
        from packages.google_workspace.cli import _error_result

        runner = Mock(return_value=ProcessResult(124, stderr=b"https://accounts.google.com/o/oauth2/auth?client_id=expired"))
        bridge = GwsBridge(binary=Path("/fake/gws"), runner=runner, environ={}, username="tester")
        with self.assertRaises(GoogleError) as caught:
            bridge.login(self.legacy, tuple(ALL_SCOPES))
        result = _error_result(caught.exception, {"source": "google", "profile": "alpha"})
        self.assertEqual(result['error']['code'], 'LOGIN_TIMEOUT')
        self.assertEqual(result['error']['details']['nextStep'], './bin/google auth login --source google --profile alpha')
        self.assertNotIn('authorization_url', result['error']['details'])

    def test_secret_bearing_dataclasses_hide_secrets_from_repr(self):
        snapshot = CredentialSnapshot({"refresh_token": "refresh-secret"})
        grant = AccessGrant("access-secret", frozenset())
        process = ProcessResult(0, b"client-secret", b"refresh-secret")
        session = Session("google", "alpha", "alpha@example.com", object(), "session-secret", Path("/safe"), Deadline())
        rendered = " ".join(map(repr, (snapshot, grant, process, session)))
        for secret in ("refresh-secret", "access-secret", "client-secret", "session-secret"):
            self.assertNotIn(secret, rendered)

    def test_missing_managed_cli_reports_install_failure_not_login(self):
        bridge = GwsBridge(environ={"HOME": str(Path.home()), "PATH": "/bin"}, username="tester", install_root=self.root)
        readiness = Mock(side_effect=[False, False])
        with patch.object(bridge, "_binary_ready", readiness), patch(
            "packages.google_workspace.bridge.subprocess.run",
            return_value=ProcessResult(1),
        ) as install, redirect_stderr(io.StringIO()):
            with self.assertRaises(GoogleError) as caught:
                bridge.export_credentials(self.legacy)
        self.assertEqual(caught.exception.code, "GWS_INSTALL_FAILED")
        self.assertEqual(install.call_args.args[0][:4], ["npm", "ci", "--prefix", str(Path(__file__).resolve().parents[2] / "tools" / "google-workspace")])

    def test_managed_cli_install_is_locked_and_runs_only_once(self):
        bridge = GwsBridge(environ={"HOME": str(Path.home()), "PATH": "/bin"}, username="tester", install_root=self.root)
        readiness = Mock(side_effect=[False, False, True, True])
        with patch.object(bridge, "_binary_ready", readiness), patch(
            "packages.google_workspace.bridge.subprocess.run",
            return_value=ProcessResult(0),
        ) as install, redirect_stderr(io.StringIO()):
            bridge._ensure_binary()
            bridge._ensure_binary()
        install.assert_called_once()
        self.assertTrue((self.root / ".locks" / "gws-install.lock").exists())


class TransportTest(unittest.TestCase):
    def client(self, handler, deadline=None):
        return ApiClient("access-token", transport=httpx.MockTransport(handler), deadline=deadline)

    def test_fixed_path_if_match_and_no_redirect(self):
        def handler(request):
            self.assertEqual(request.url.host, "www.googleapis.com")
            self.assertEqual(request.headers["if-match"], '"etag-1"')
            self.assertEqual(request.headers["authorization"], "Bearer access-token")
            return httpx.Response(200, json={"id": "event"})

        with self.client(handler) as client:
            self.assertEqual(
                client.request(
                    "PATCH",
                    "/calendar/v3/calendars/primary/events/event",
                    json_body={"summary": "Changed"},
                    headers={"If-Match": '"etag-1"'},
                )["id"],
                "event",
            )
            with self.assertRaises(GoogleError) as caught:
                client.request("PATCH", "/calendar/v3/calendars/primary/events/event", json_body={})
            self.assertEqual(caught.exception.code, "INVALID_REQUEST")
            with self.assertRaises(GoogleError) as caught:
                client.request(
                    "PATCH",
                    "/calendar/v3/calendars/primary/events/event",
                    json_body={},
                    headers={1: "etag"},
                )
            self.assertEqual(caught.exception.code, "INVALID_REQUEST")
            for path in ("https://evil.example/gmail/v1/users/me/profile", "/calendar/v3/x?access_token=bad", "/gmail/v1//evil"):
                with self.assertRaises(GoogleError) as caught:
                    client.request("GET", path)
                self.assertEqual(caught.exception.code, "INVALID_ENDPOINT")

        redirect = self.client(lambda request: httpx.Response(302, headers={"location": "https://evil.example/"}))
        with redirect:
            with self.assertRaises(GoogleError) as caught:
                redirect.request("GET", "/gmail/v1/users/me/profile")
        self.assertEqual(caught.exception.code, "PROVIDER_ERROR")

    def test_patch_conflict_and_uncertain_outcomes(self):
        cases = [
            (lambda request: httpx.Response(412, json={"error": {}}), "CONFLICT"),
            (lambda request: httpx.Response(412, content=b"malformed"), "CONFLICT"),
            (lambda request: httpx.Response(503, json={"error": {}}), "WRITE_OUTCOME_UNKNOWN"),
            (lambda request: httpx.Response(200, content=b"not-json"), "WRITE_OUTCOME_UNKNOWN"),
            (lambda request: (_ for _ in ()).throw(httpx.ConnectError("secret provider detail")), "WRITE_OUTCOME_UNKNOWN"),
        ]
        for handler, code in cases:
            with self.subTest(code=code):
                with self.client(handler) as client:
                    with self.assertRaises(GoogleError) as caught:
                        client.request("PATCH", "/calendar/v3/calendars/c/events/e", json_body={}, headers={"If-Match": "etag"})
                self.assertEqual(caught.exception.code, code)
                self.assertNotIn("secret", caught.exception.message)

        with self.client(lambda request: httpx.Response(403, headers={"content-length": str(9 * 1024 * 1024)}, content=b"{}")) as client:
            with self.assertRaises(GoogleError) as caught:
                client.request("PATCH", "/calendar/v3/calendars/c/events/e", json_body={}, headers={"If-Match": "etag"})
        self.assertEqual(caught.exception.code, "ACCESS_DENIED")

    def test_read_errors_distinguish_scope_api_login_and_network(self):
        cases = [
            (403, {"error": {"details": [{"reason": "ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}, "SCOPE_REQUIRED"),
            (403, {"error": {"details": [{"reason": "SERVICE_DISABLED"}]}}, "API_DISABLED"),
            (401, {"error": {}}, "TOKEN_REJECTED"),
        ]
        for status, payload, code in cases:
            with self.subTest(code=code):
                with self.client(lambda request, s=status, p=payload: httpx.Response(s, json=p)) as client:
                    with self.assertRaises(GoogleError) as caught:
                        client.request("GET", "/gmail/v1/users/me/profile")
                self.assertEqual(caught.exception.code, code)
        with self.client(lambda request: (_ for _ in ()).throw(httpx.ConnectError("private"))) as client:
            with self.assertRaises(GoogleError) as caught:
                client.request("GET", "/gmail/v1/users/me/profile")
        self.assertEqual(caught.exception.code, "NETWORK_ERROR")

    def test_response_size_and_deadline_are_enforced(self):
        with self.client(lambda request: httpx.Response(200, headers={"content-length": str(9 * 1024 * 1024)}, content=b"{}")) as client:
            with self.assertRaises(GoogleError) as caught:
                client.request("GET", "/gmail/v1/users/me/profile")
        self.assertEqual(caught.exception.code, "INVALID_RESPONSE")

        now = [0.0]
        deadline = Deadline(seconds=1, clock=lambda: now[0])

        class LateStream(httpx.SyncByteStream):
            def __iter__(self):
                now[0] = 2.0
                yield b'{}'

        def late(request):
            return httpx.Response(200, stream=LateStream())

        with self.client(late, deadline) as client:
            with self.assertRaises(GoogleError) as caught:
                client.request("PATCH", "/calendar/v3/calendars/c/events/e", json_body={}, headers={"If-Match": "etag"})
        self.assertEqual(caught.exception.code, "WRITE_OUTCOME_UNKNOWN")

    def test_deep_provider_errors_use_safe_status_fallback(self):
        payload = {"reason": "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "message": "private-provider-detail"}
        for _ in range(80):
            payload = {"error": payload}
        with self.client(lambda request: httpx.Response(403, json=payload)) as client:
            with self.assertRaises(GoogleError) as caught:
                client.request("GET", "/gmail/v1/users/me/profile")
        self.assertEqual(caught.exception.code, "ACCESS_DENIED")
        self.assertNotIn("private-provider-detail", str(caught.exception))

    def test_oauth_refresh_uses_body_and_header_tokeninfo(self):
        requests = []

        def handler(request):
            requests.append(request)
            if request.url.path == "/token":
                self.assertNotIn("client_secret", str(request.url))
                self.assertIn(b"client_secret=secret", request.content)
                return httpx.Response(200, json={"access_token": "fresh-token", "token_type": "Bearer"})
            self.assertEqual(request.url.path, "/tokeninfo")
            self.assertEqual(request.url.query, b"")
            self.assertEqual(request.headers["authorization"], "Bearer fresh-token")
            self.assertEqual(request.headers["content-type"], "application/x-www-form-urlencoded;charset=UTF-8")
            return httpx.Response(200, json={"scope": " ".join(ALL_SCOPES)})

        with OAuthClient(transport=httpx.MockTransport(handler)) as oauth:
            grant = oauth.refresh({"client_id": "client", "client_secret": "secret", "refresh_token": "refresh"})
        self.assertEqual(grant.access_token, "fresh-token")
        self.assertEqual(len(requests), 2)

    def test_invalid_grant_is_login_required_without_raw_error(self):
        secret = "secret-refresh"

        def handler(request):
            return httpx.Response(400, json={"error": "invalid_grant", "error_description": secret})

        with OAuthClient(transport=httpx.MockTransport(handler)) as oauth:
            with self.assertRaises(GoogleError) as caught:
                oauth.refresh({"client_id": "client", "client_secret": "secret", "refresh_token": "refresh"})
        self.assertEqual(caught.exception.code, "LOGIN_REQUIRED")
        self.assertNotIn(secret, caught.exception.message)


if __name__ == "__main__":
    unittest.main()
