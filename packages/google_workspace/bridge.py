"""Narrow subprocess bridge to the pinned gws credential owner."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import threading
from typing import Callable
from urllib.parse import urlsplit

from packages.device_state import files

from .errors import GoogleError


GWS_TOOL_DIR = Path(__file__).resolve().parents[2] / "tools" / "google-workspace"
GWS_BINARY = GWS_TOOL_DIR / "node_modules" / ".bin" / ("gws.cmd" if os.name == "nt" else "gws")
GWS_VERSION = "0.22.5"
MAX_CAPTURE = 128 * 1024
MAX_ARGS = 256
MAX_ARG_BYTES = 256 * 1024
AMBIENT_SELECTORS = frozenset(
    {
        "GOOGLE_WORKSPACE_CLI_TOKEN",
        "GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE",
        "GOOGLE_WORKSPACE_CLI_CONFIG_DIR",
        "GOOGLE_WORKSPACE_CLI_CLIENT_ID",
        "GOOGLE_WORKSPACE_CLI_CLIENT_SECRET",
        "GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND",
        "GOOGLE_WORKSPACE_CLI_ACCOUNT",
        "GOOGLE_WORKSPACE_CLI_PROFILE",
        "GOOGLE_WORKSPACE_CLI_LOG",
        "GOOGLE_WORKSPACE_CLI_LOG_FILE",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "CLOUDSDK_AUTH_ACCESS_TOKEN",
        "CLOUDSDK_CORE_ACCOUNT",
        "CLOUDSDK_CONFIG",
    }
)
_PASSTHROUGH = frozenset(
    {
        "HOME",
        "PATH",
        "SHELL",
        "TMPDIR",
        "TEMP",
        "TMP",
        "LANG",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "REQUESTS_CA_BUNDLE",
        "CURL_CA_BUNDLE",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "no_proxy",
        "SYSTEMROOT",
        "COMSPEC",
        "PATHEXT",
        "APPDATA",
        "LOCALAPPDATA",
        "USERPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        "DBUS_SESSION_BUS_ADDRESS",
        "XDG_RUNTIME_DIR",
    }
)


@dataclass(frozen=True)
class ProcessResult:
    returncode: int
    stdout: bytes = field(default=b"", repr=False)
    stderr: bytes = field(default=b"", repr=False)
    oversized: bool = False
    start_error: bool = False


@dataclass(frozen=True)
class CredentialSnapshot:
    values: dict[str, str] = field(repr=False)


Runner = Callable[[list[str], dict[str, str], Path, float, bool], ProcessResult]


def _authorization_url(text: str) -> str | None:
    for match in re.finditer(r"https://accounts\.google\.com/[^\s<>'\"]{1,8192}", text):
        value = match.group(0)
        try:
            parsed = urlsplit(value)
            if (
                parsed.scheme == "https"
                and parsed.hostname == "accounts.google.com"
                and parsed.port in {None, 443}
                and not parsed.username
                and not parsed.password
                and not any(ord(char) < 32 or ord(char) == 127 for char in value)
            ):
                return value
        except ValueError:
            continue
    return None


def _actual_username() -> str:
    try:
        import pwd

        return pwd.getpwuid(os.getuid()).pw_name
    except (ImportError, KeyError, AttributeError):
        value = os.environ.get("USERNAME") or os.environ.get("USER")
        if not value:
            raise GoogleError("KEYCHAIN_ERROR", "The operating-system username required for Google credential access is unavailable.")
        return value


def _safe_args(args: list[str]) -> list[str]:
    if not isinstance(args, list) or not args or len(args) > MAX_ARGS:
        raise GoogleError("INVALID_ARGUMENTS", "Provide a bounded non-empty gws argument list.")
    if any(not isinstance(value, str) or not value or "\0" in value or len(value.encode("utf-8")) > 65536 for value in args):
        raise GoogleError("INVALID_ARGUMENTS", "The gws arguments contain an invalid value.")
    if sum(len(value.encode("utf-8")) for value in args) > MAX_ARG_BYTES:
        raise GoogleError("INVALID_ARGUMENTS", "The gws argument list is too large.")
    return list(args)


def _service(args: list[str]) -> str | None:
    index = 0
    while index < len(args):
        value = args[index]
        if value == "--api-version":
            if index + 1 >= len(args) or args[index + 1].startswith("-"):
                raise GoogleError("INVALID_ARGUMENTS", "--api-version requires a version before the service name.")
            index += 2
            continue
        if value.startswith("--api-version="):
            version = value.partition("=")[2]
            if not version or version.startswith("-"):
                raise GoogleError("INVALID_ARGUMENTS", "--api-version requires a version before the service name.")
            index += 1
            continue
        if value.startswith("-") and value not in {"--help", "-h", "--version"}:
            raise GoogleError("INVALID_ARGUMENTS", "Put the gws service name first; only --api-version may precede it.")
        return value
    return None


def _kill_process_tree(process: subprocess.Popen) -> None:
    # The pinned npm launcher spawns the native gws binary with inherited pipes.
    # Killing only the launcher leaves that child and its consent listener alive.
    if os.name == "nt":
        try:
            subprocess.run(
                [str(Path(os.environ["SystemRoot"]) / "System32" / "taskkill.exe"),
                 "/T", "/F", "/PID", str(process.pid)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=5,
                check=False,
            )
        except (KeyError, OSError, subprocess.TimeoutExpired):
            pass
    else:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    if process.poll() is None:
        process.kill()


def _wait_process(process: subprocess.Popen, timeout: float) -> int:
    try:
        return process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_process_tree(process)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        return 124


def _default_runner(args: list[str], env: dict[str, str], cwd: Path, timeout: float, capture: bool) -> ProcessResult:
    try:
        process = subprocess.Popen(
            args,
            env=env,
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE if capture else None,
            stderr=subprocess.PIPE if capture else None,
            close_fds=True,
            start_new_session=os.name != "nt",
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
        )
    except OSError:
        return ProcessResult(126, start_error=True)
    if not capture:
        return ProcessResult(_wait_process(process, timeout))
    buffers = {"stdout": bytearray(), "stderr": bytearray()}
    oversized = threading.Event()
    url_emitted = threading.Event()
    show_consent_url = len(args) >= 3 and args[1:3] == ["auth", "login"]

    def drain(name, stream):
        pending = bytearray()
        while True:
            # BufferedReader.read() may wait for its full size or EOF. read1()
            # returns currently available pipe bytes so consent guidance is
            # visible while gws is still waiting for the browser callback.
            chunk = stream.read1(8192) if hasattr(stream, "read1") else stream.read(8192)
            if not chunk:
                lines = [bytes(pending)] if pending else []
            else:
                lines = []
                if show_consent_url and name == "stderr" and not url_emitted.is_set():
                    pending.extend(chunk)
                    while b"\n" in pending:
                        line, _, remainder = pending.partition(b"\n")
                        pending = bytearray(remainder)
                        lines.append(line)
                    if len(pending) > 16384:
                        pending.clear()
            for line in lines:
                if show_consent_url and not url_emitted.is_set():
                    url = _authorization_url(line.decode("utf-8", "ignore"))
                    if url:
                        url_emitted.set()
                        print(f"Open this URL in your browser to authenticate:\n\n  {url}\n", file=sys.stderr, flush=True)
            if not chunk:
                return
            room = MAX_CAPTURE + 1 - len(buffers[name])
            if room > 0:
                buffers[name].extend(chunk[:room])
            if len(buffers[name]) > MAX_CAPTURE or len(chunk) > room:
                oversized.set()

    threads = [
        threading.Thread(target=drain, args=("stdout", process.stdout), daemon=True),
        threading.Thread(target=drain, args=("stderr", process.stderr), daemon=True),
    ]
    for thread in threads:
        thread.start()
    returncode = _wait_process(process, timeout)
    for thread in threads:
        thread.join(timeout=2)
    if any(thread.is_alive() for thread in threads):
        _kill_process_tree(process)
        returncode = 124
        for thread in threads:
            thread.join(timeout=2)
    for thread, stream in zip(threads, (process.stdout, process.stderr)):
        # Never close a BufferedReader while another thread owns its read lock.
        # An unexpectedly detached descendant must not defeat the deadline.
        if stream and not thread.is_alive():
            stream.close()
    return ProcessResult(returncode, bytes(buffers["stdout"][:MAX_CAPTURE]), bytes(buffers["stderr"][:MAX_CAPTURE]), oversized.is_set())


class GwsBridge:
    def __init__(
        self,
        *,
        binary: Path | None = None,
        runner: Runner | None = None,
        environ: dict[str, str] | None = None,
        username: str | None = None,
        install_root: Path | None = None,
    ):
        self.binary = Path(binary) if binary is not None else GWS_BINARY
        self._runner = runner or _default_runner
        self._environ = dict(os.environ if environ is None else environ)
        self._username = username or _actual_username()
        self._managed_binary = binary is None and runner is None
        self._install_root = Path(install_root) if install_root is not None else files.device_root() / "google-workspace"

    def _binary_ready(self) -> bool:
        if not self._managed_binary:
            return True
        package = GWS_TOOL_DIR / "node_modules" / "@googleworkspace" / "cli" / "package.json"
        try:
            if not self.binary.exists() or not os.access(self.binary, os.X_OK):
                return False
            target = self.binary.resolve(strict=True)
            modules = (GWS_TOOL_DIR / "node_modules").resolve(strict=True)
            if not target.is_file() or not target.is_relative_to(modules):
                return False
            with package.open("rb") as stream:
                raw = stream.read(128 * 1024 + 1)
            if len(raw) > 128 * 1024:
                return False
            value = json.loads(raw)
            return isinstance(value, dict) and value.get("version") == GWS_VERSION
        except (OSError, ValueError, UnicodeError, RecursionError):
            return False

    def _ensure_binary(self) -> None:
        if not self._managed_binary or self._binary_ready():
            return
        try:
            root = files.outside_checkout(self._install_root)
            files.private_directory(root, boundary=root)
            files.private_directory(root / ".locks", boundary=root)
            with files.locked(root / ".locks" / "gws-install.lock"):
                if self._binary_ready():
                    return
                print("Installing the repository's pinned Google Workspace tool…", file=sys.stderr, flush=True)
                try:
                    result = subprocess.run(
                        ["npm", "ci", "--prefix", str(GWS_TOOL_DIR), "--no-audit", "--no-fund"],
                        cwd=GWS_TOOL_DIR,
                        env=self._environment(None),
                        stdin=subprocess.DEVNULL,
                        timeout=180,
                        check=False,
                    )
                except (OSError, subprocess.TimeoutExpired):
                    raise GoogleError(
                        "GWS_INSTALL_FAILED",
                        "Could not install the pinned Google Workspace CLI; check npm, network access, and checkout permissions, then retry.",
                    ) from None
                if result.returncode != 0 or not self._binary_ready():
                    raise GoogleError(
                        "GWS_INSTALL_FAILED",
                        "Could not install the pinned Google Workspace CLI; check npm, network access, and checkout permissions, then retry.",
                    )
        except GoogleError:
            raise
        except (files.StateError, OSError):
            raise GoogleError(
                "GWS_INSTALL_FAILED",
                "Could not prepare the device lock for installing the pinned Google Workspace CLI; repair device-state permissions and retry.",
            ) from None

    def reject_ambient(self) -> None:
        present = sorted(AMBIENT_SELECTORS & self._environ.keys())
        if present:
            raise GoogleError(
                "AMBIENT_AUTH_OVERRIDE",
                "Remove ambient Google credential, account, config, keyring, or logging overrides before using a saved profile.",
                {"variables": present},
            )

    def _environment(self, config_dir: Path | None, *, token: str | None = None) -> dict[str, str]:
        self.reject_ambient()
        result = {key: value for key, value in self._environ.items() if key in _PASSTHROUGH or key.startswith("LC_")}
        result["USER"] = self._username
        result["USERNAME"] = self._username
        if "HOME" not in result:
            result["HOME"] = str(Path.home())
        if "PATH" not in result:
            result["PATH"] = os.defpath
        if config_dir is not None:
            result["GOOGLE_WORKSPACE_CLI_CONFIG_DIR"] = str(Path(config_dir))
        if token is not None:
            if not isinstance(token, str) or not token or len(token) > 16384 or not token.isascii() or any(char.isspace() for char in token):
                raise GoogleError("LOGIN_REQUIRED", "The verified Google access token is unavailable; sign in again.")
            result["GOOGLE_WORKSPACE_CLI_TOKEN"] = token
        return result

    @contextmanager
    def _cwd(self):
        with tempfile.TemporaryDirectory(prefix="pa-google-") as temporary:
            directory = Path(temporary)
            env_file = directory / ".env"
            descriptor = os.open(env_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            os.close(descriptor)
            yield directory

    def _invoke(self, args: list[str], config_dir: Path | None, timeout: float, capture: bool, *, token: str | None = None) -> ProcessResult:
        args = _safe_args(args)
        if not self.binary.is_absolute():
            raise GoogleError("GWS_UNAVAILABLE", "The pinned Google Workspace CLI path is invalid; restore repository dependencies.")
        self._ensure_binary()
        with self._cwd() as cwd:
            if config_dir is None:
                selected_config = cwd / "config"
                selected_config.mkdir(mode=0o700)
            else:
                selected_config = Path(config_dir)
            env = self._environment(selected_config, token=token)
            try:
                result = self._runner([str(self.binary), *args], env, cwd, timeout, capture)
            except GoogleError:
                raise
            except Exception:
                raise GoogleError("GWS_UNAVAILABLE", "The pinned Google Workspace CLI could not be started; restore repository dependencies.") from None
        if not isinstance(result, ProcessResult):
            raise GoogleError("GWS_UNAVAILABLE", "The pinned Google Workspace CLI returned an invalid process result.")
        if result.start_error:
            raise GoogleError("GWS_UNAVAILABLE", "The pinned Google Workspace CLI could not be started; restore repository dependencies.")
        return result

    def export_credentials(self, config_dir: Path) -> CredentialSnapshot:
        result = self._invoke(["auth", "export", "--unmasked"], config_dir, 30, True)
        if result.oversized:
            raise GoogleError("CREDENTIAL_ERROR", "The saved Google credential export was unexpectedly large; sign in again.")
        if result.returncode != 0:
            error_text = result.stderr.decode("utf-8", "ignore").casefold()
            if any(term in error_text for term in ("keychain", "keyring", "decrypt", "credential manager")):
                raise GoogleError("KEYCHAIN_ERROR", "The operating-system credential store could not unlock this Google profile; allow Keychain access and retry.")
            raise GoogleError("LOGIN_REQUIRED", "No usable encrypted Google login was found for this profile; run auth login for it.")
        try:
            value = json.loads(result.stdout)
        except (ValueError, UnicodeError, RecursionError):
            raise GoogleError("CREDENTIAL_ERROR", "The encrypted Google credential store returned an unsupported format; sign in again.") from None
        allowed = {"type", "client_id", "client_secret", "refresh_token", "quota_project_id", "universe_domain"}
        if not isinstance(value, dict) or set(value) - allowed or value.get("type") != "authorized_user":
            raise GoogleError("CREDENTIAL_ERROR", "Only encrypted OAuth authorized-user credentials are supported; sign in with a user profile.")
        values = {}
        for key in ("client_id", "client_secret", "refresh_token"):
            item = value.get(key)
            if not isinstance(item, str) or not item or len(item) > 16384 or not item.isascii() or any(char.isspace() for char in item):
                raise GoogleError("CREDENTIAL_ERROR", "The encrypted Google credential store is incomplete; sign in again.")
            values[key] = item
        return CredentialSnapshot(values)

    def login(self, config_dir: Path, scopes: tuple[str, ...]) -> dict:
        if not isinstance(scopes, tuple) or not scopes or any(not isinstance(scope, str) or not scope.startswith("https://www.googleapis.com/auth/") for scope in scopes):
            raise GoogleError("INVALID_REQUEST", "The Google consent scope set is invalid.")
        result = self._invoke(["auth", "login", "--scopes", ",".join(scopes)], config_dir, 300, True)
        combined = (result.stdout + b"\n" + result.stderr).decode("utf-8", "ignore")
        guidance = {"authorization_url": _authorization_url(combined)}
        if result.oversized:
            raise GoogleError("LOGIN_FAILED", "Google login returned too much output; no profile was changed.")
        if result.returncode == 124:
            raise GoogleError("LOGIN_TIMEOUT", "Google login was not completed within five minutes; the consent link has expired. Retry auth login when ready.")
        if result.returncode != 0:
            error_text = result.stderr.decode("utf-8", "ignore").casefold()
            if any(term in error_text for term in ("keychain", "keyring", "encrypt", "credential manager")):
                raise GoogleError("KEYCHAIN_ERROR", "Google login could not save credentials in the operating-system credential store; allow access and retry.")
            if any(term in error_text for term in ("failed to connect", "connection error", "dns", "network", "timed out", "error sending request")):
                raise GoogleError("NETWORK_ERROR", "Google login could not reach the consent service; check connectivity and retry without changing the profile.", guidance)
            raise GoogleError("LOGIN_FAILED", "Google login did not complete; retry and choose the account reserved for this profile.", guidance)
        return {"status": "consent_completed", **guidance}

    def run_raw(self, config_dir: Path, args: list[str], token: str, *, timeout: float = 120) -> int:
        args = _safe_args(args)
        if not 0 < timeout <= 120:
            raise GoogleError("DEADLINE_EXCEEDED", "The Google operation reached its 120-second deadline; retry it.")
        if _service(args) == "auth":
            raise GoogleError("AUTH_COMMAND_UNAVAILABLE", "Raw gws authentication commands are disabled; use the typed profile or auth commands.")
        result = self._invoke(args, config_dir, timeout, False, token=token)
        return result.returncode

    def run_public(self, args: list[str]) -> int:
        args = _safe_args(args)
        service = _service(args)
        if service == "schema" and any(value in {"--help", "-h"} for value in args):
            print("Usage: ./bin/gws schema SERVICE.RESOURCE.METHOD [--resolve-refs]\n"
                  "       ./bin/gws schema SERVICE.TYPE [--resolve-refs]\n\n"
                  "Inspect public API schemas without selecting an account.\n"
                  "Examples: calendar.events.insert; calendar.EventDateTime\n"
                  "Use --resolve-refs to expand referenced types in the returned schema.")
            return 0
        allowed = (
            args in (["--version"], ["--help"], ["-h"])
            or service == "schema"
            or (service != "auth" and any(value in {"--help", "-h"} for value in args))
        )
        if not allowed:
            raise GoogleError("PROFILE_REQUIRED", "Account data and authentication require --source google and an explicit --profile.")
        result = self._invoke(args, None, 30, False)
        return result.returncode
