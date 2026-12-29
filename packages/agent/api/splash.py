"""Local models: the app-owned loop against a Splash server on this Mac.

Same loop, Responses format, parser and saved continuation as ``OpenAIRuntime``. Only the
address, the model names Splash uses and the key differ; no hosted endpoint or saved key is used.
"""
from dataclasses import dataclass, replace

from .loop import OpenAIRuntime
from .models import Model
from .transport import Transport

PORT = 18391
ADDRESS = f"http://127.0.0.1:{PORT}"


@dataclass(frozen=True, kw_only=True)
class LocalModel(Model):
    label: str
    splash_id: str   # what Splash calls the model, in requests and in ``/status``

    def catalog(self):
        # One declared family, so that a chat can move between the local models.
        return replace(super().catalog(), label=self.label, family="local")


def _model(id, label, splash_id, efforts, default_effort):
    return LocalModel("openai", id, efforts, default_effort, 32_000, {}, label=label, splash_id=splash_id)


# Efforts and defaults as Splash 1.9.3 serves each model.
_QWEN_EFFORTS = ("none", "low", "high", "xhigh")
MODELS = (
    _model("muse-glimmer-1.5-30b-int4", "Muse Glimmer 1.5 30B INT4", "meta-models/Muse-Glimmer-1.5-30B-GGUF:INT4-Q4_K",
           ("low", "medium", "high", "xhigh"), "xhigh"),
    _model("qwen4-35b-a3b-ud-q4", "Qwen4 35B-A3B UD-Q4", "unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL",
           _QWEN_EFFORTS, "high"),
    _model("qwen4-35b-a3b-q8", "Qwen4 35B-A3B Q8", "unsloth/Qwen4-35B-A3B-GGUF:Q8_0", _QWEN_EFFORTS, "high"),
)


def model(model_id: str) -> LocalModel:
    return next(entry for entry in MODELS if entry.id == model_id)


class _Key:
    """Splash asks for no key; the loop and the saved chat need a fixed, non-secret one."""

    def reveal(self):
        return "local"

    def private_binding(self, provider):
        return "local"


class SplashTransport(Transport):
    def endpoint(self, provider):
        return f"{ADDRESS}/v1/responses"

    def stream(self, provider, payload, key, cancel, on_event):
        super().stream(provider, {**payload, "model": model(payload["model"]).splash_id}, key, cancel, on_event)


class SplashRuntime(OpenAIRuntime):
    name = "local-api"   # "-api": the store reads its turns as app-owned ones
    executable = "splash"

    def __init__(self):
        super().__init__(transport=SplashTransport(), key_loader=lambda provider: _Key(), models=MODELS)

    def bootstrap(self, continuation):
        """A saved chat keeps the instructions it began with, whichever version wrote them."""
        return continuation["bootstrap"] if continuation else super().bootstrap(continuation)
