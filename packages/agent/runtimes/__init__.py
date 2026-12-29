"""Runtime descriptions by name, imported on first use.

Each named module in this package exposes its description as ``RUNTIME`` (see
``base.Runtime``). A module that is not present is simply not offered. ``use``
replaces the whole set, which is how tests serve stand-in descriptions.
"""
import importlib

from .base import ManagedRuntime, Runtime

_MODULES = {"codex-local": "codex_local", "claude-code-local": "claude_code_local"}
_API = {"openai-api": "OpenAIRuntime", "anthropic-api": "AnthropicRuntime", "local-api": "SplashRuntime"}
_replaced: dict[str, Runtime | ManagedRuntime] | None = None


def use(*descriptions: Runtime | ManagedRuntime) -> None:
    global _replaced
    _replaced = {description.name: description for description in descriptions}


def get(name: str) -> Runtime | ManagedRuntime | None:
    if _replaced is not None:
        return _replaced.get(name)
    if name in _API:
        from .. import api
        return getattr(api, _API[name])()
    if name not in _MODULES:
        return None
    module_name = f"{__name__}.{_MODULES[name]}"
    try:
        return importlib.import_module(module_name).RUNTIME
    except ModuleNotFoundError as error:
        if error.name != module_name:
            raise
        return None


def available() -> list[Runtime | ManagedRuntime]:
    names = _replaced if _replaced is not None else (*_MODULES, *_API)
    return [runtime for runtime in map(get, names) if runtime is not None]
