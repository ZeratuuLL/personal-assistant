"""Local models: the app-owned loop against a Splash server on this Mac.

Same loop, Responses format, parser and saved continuation as ``OpenAIRuntime``. Only the
address, the model names Splash uses and the key differ; no hosted endpoint or saved key is used.

This module also owns the Splash process (``SERVER``). It holds one model at a time and starts at
a turn's first need. Every agent server on this Mac uses the same port, so a second Splash cannot
start beside the first. Splash frees an idle model's memory by itself and its process stays.
"""
import json
import os
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, replace
from pathlib import Path

import httpx

from .. import procs, store
from ..runtimes.base import Final, Refused
from .loop import OpenAIRuntime
from .models import Model
from .transport import ProviderError, Stopped, Transport

PORT = 18391
ADDRESS = f"http://127.0.0.1:{PORT}"
# This Mac's folder of model files, ``{"models_dir": "..."}``, shared by all its agent servers.
MODELS_FILE = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "local-models.json"
POLL_SECONDS = 0.1


@dataclass(frozen=True, kw_only=True)
class LocalModel(Model):
    label: str
    splash_id: str   # what Splash calls the model, in requests and in ``/status``
    weights: str     # a GGUF file or a folder of them; this and the next relative to ``models_dir``
    pictures: str    # the vision projector

    def catalog(self):
        # One declared family, so that a chat can move between the local models.
        return replace(super().catalog(), label=self.label, family="local")


def _model(id, label, splash_id, weights, pictures, efforts, default_effort):
    return LocalModel("openai", id, efforts, default_effort, 32_000, {}, label=label, splash_id=splash_id,
                      weights=weights, pictures=pictures)


# Efforts and defaults as Splash 1.9.3 serves each model.
_QWEN_EFFORTS = ("none", "low", "high", "xhigh")
_QWEN_PICTURES = "qwen4-35b-a3b-mmproj-f16/mmproj-F16.gguf"
MODELS = (
    _model("muse-glimmer-1.5-30b-int4", "Muse Glimmer 1.5 30B INT4", "meta-models/Muse-Glimmer-1.5-30B-GGUF:INT4-Q4_K",
           "muse-glimmer-15-30b-int4-q4_k/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
           "muse-glimmer-15-30b-int4-q4_k/mmproj-Muse-Glimmer-1.5-30B-INT4.gguf",
           ("low", "medium", "high", "xhigh"), "xhigh"),
    _model("qwen4-35b-a3b-ud-q4", "Qwen4 35B-A3B UD-Q4", "unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL",
           "qwen4-35b-a3b-ud-q4_k_xl/UD-Q4_K_XL", _QWEN_PICTURES, _QWEN_EFFORTS, "high"),
    _model("qwen4-35b-a3b-q8", "Qwen4 35B-A3B Q8", "unsloth/Qwen4-35B-A3B-GGUF:Q8_0",
           "qwen4-35b-a3b-q8_0/Q8_0", _QWEN_PICTURES, _QWEN_EFFORTS, "high"),
)


def model(model_id: str) -> LocalModel:
    return next(entry for entry in MODELS if entry.id == model_id)


def serve_arguments(wanted: LocalModel) -> list[str]:
    """The command that serves ``wanted``; ``Refused`` while Splash or the model's files are missing."""
    executable = shutil.which("splash")
    if executable is None:
        raise Refused("local_model_not_installed", "Splash is not installed on the Mac.")
    try:
        folder = Path(json.loads(MODELS_FILE.read_text(encoding="utf-8"))["models_dir"])
    except (OSError, ValueError, KeyError, TypeError):
        folder = None
    if folder is None or not all((folder / name).is_file() or any((folder / name).glob("*.gguf"))
                                 for name in (wanted.weights, wanted.pictures)):
        raise Refused("local_model_files_missing",
                      "Local model files were not found. Check local-models.json on the Mac.")
    return [executable, "serve", "--model", wanted.splash_id, "--model-dir", str(folder / wanted.weights),
            "--mmproj", str(folder / wanted.pictures), "--offline", "--port", str(PORT), "--no-webui",
            "--kv-format", "bf16", "--cached-states", "exact", "--activations", "bf16",
            "--max-context", "128K", "--idle-release", "10m"]


class SplashServer:
    """The Splash process of this agent server, and which model its running turns hold."""

    def __init__(self):
        self._guard = threading.Lock()
        self._turns = 0       # running turns, all on ``_held``
        self._held: LocalModel | None = None
        self._process: subprocess.Popen | None = None
        self._loaded: LocalModel | None = None   # what ``_process`` was started with

    @property
    def folder(self) -> Path:
        """Splash's log, its cache's temporary files and the record of its process."""
        return store.home() / "splash"

    def reserve(self, wanted: LocalModel):
        """Hold ``wanted`` for one turn and return the release; ``Refused`` when it cannot run now."""
        serve_arguments(wanted)
        with self._guard:
            if self._turns and self._held != wanted:
                raise Refused("local_model_busy", "Another chat is replying with a different local model. "
                                                  "Send again when it has finished.")
            self._held = wanted
            self._turns += 1
        return self._release

    def _release(self) -> None:
        with self._guard:
            self._turns -= 1

    def ready(self, wanted: LocalModel, cancel) -> subprocess.Popen:
        """The process serving ``wanted``, which the caller has reserved, once it can answer.

        A stop ends only the wait: Splash finishes loading for the next message.
        """
        with self._guard:
            if self._loaded != wanted or self._process.poll() is not None:
                self._end()
                self._start(wanted)
            process = self._process
        while not cancel.cancelled:
            if process.poll() is not None:
                raise ProviderError("local_model_start_failed")
            if self._serves(process, wanted):
                return process
            time.sleep(POLL_SECONDS)
        raise Stopped()

    @staticmethod
    def _serves(process, wanted: LocalModel) -> bool:
        """Whether the Splash on the port is ``process``, with ``wanted`` loaded. No model request."""
        try:
            status = httpx.get(f"{ADDRESS}/status", timeout=POLL_SECONDS, trust_env=False).json()
            return status["ready"] and (status["instance"]["pid"], status["instance"]["model"]) == (
                process.pid, wanted.splash_id)
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            return False   # still starting, or another program that holds the port

    def _start(self, wanted: LocalModel) -> None:
        temporary = self.folder / "tmp"
        # Splash also takes settings from SPLASH_* variables; only the arguments decide here.
        inherited = {key: value for key, value in procs.clean_env(os.environ).items() if not key.startswith("SPLASH_")}
        for folder in (self.folder, temporary):
            folder.mkdir(mode=0o700, exist_ok=True)
        with (self.folder / "splash.log").open("wb") as log:
            self._process = subprocess.Popen(
                serve_arguments(wanted), cwd=self.folder, process_group=0, stdin=subprocess.DEVNULL,
                stdout=log, stderr=subprocess.STDOUT, env={**inherited, "TMPDIR": str(temporary)})
        self._loaded = wanted
        (self.folder / "process.json").write_text(json.dumps(procs.identity(self._process.pid)))

    def _end(self) -> None:
        if self._process is not None and self._process.poll() is None:
            procs.terminate(self._process)

    def recover(self) -> None:
        """End the Splash an earlier server of this storage folder left behind, if it still runs."""
        try:
            child = json.loads((self.folder / "process.json").read_text())
        except (OSError, ValueError):   # none, or cut short by a crash
            return
        procs.terminate_owned(child)

    def stop(self) -> None:
        """End the process, once no turn needs it, as the agent server stops."""
        with self._guard:
            self._end()


SERVER = SplashServer()


class _Key:
    """Splash asks for no key; the loop and the saved chat need a fixed, non-secret one."""

    def reveal(self):
        return "local"

    def private_binding(self, provider):
        return "local"


class SplashTransport(Transport):
    process: subprocess.Popen   # the one this turn waited for

    def endpoint(self, provider):
        # Once it has exited, whatever answers on the port is not ours and must not see the chat.
        if self.process.poll() is not None:
            raise ProviderError()
        return f"{ADDRESS}/v1/responses"

    def stream(self, provider, payload, key, cancel, on_event):
        super().stream(provider, {**payload, "model": model(payload["model"]).splash_id}, key, cancel, on_event)


class SplashRuntime(OpenAIRuntime):
    name = "local-api"   # "-api": the store reads its turns as app-owned ones
    executable = "splash"
    reasoning_summary = None   # it always sends the whole thinking

    def __init__(self):
        super().__init__(transport=SplashTransport(), key_loader=lambda provider: _Key(), models=MODELS)

    def reserve(self, model_id):
        return SERVER.reserve(model(model_id))

    def run(self, request, callbacks, cancel):
        try:
            self.transport.process = SERVER.ready(model(request.model), cancel)
        except ProviderError as error:
            return Final(False, error.code)
        return super().run(request, callbacks, cancel)

    def bootstrap(self, continuation):
        """A saved chat keeps the instructions it began with, whichever version wrote them."""
        return continuation["bootstrap"] if continuation else super().bootstrap(continuation)
