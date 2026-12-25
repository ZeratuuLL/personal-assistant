"""Official API metadata, verified 2026-12-24 (independent of host aliases)."""
from dataclasses import dataclass
from decimal import Decimal

from ..runtimes.base import CatalogModel

# USD per million tokens, short-prompt standard tier. Each provider names its own cache-write lifetimes.
_RATE_NAMES = {"openai": ("input", "read", "write_30m", "write_12h", "output"),
               "anthropic": ("input", "read", "write_5m", "write_1h", "output")}


@dataclass(frozen=True)
class Model:
    provider: str
    id: str
    efforts: tuple[str, ...]
    default_effort: str
    max_output_tokens: int
    rates: dict[str, Decimal]
    # A request whose whole input exceeds the threshold pays these multiples of ``rates`` throughout.
    long_input_threshold: int | None = None
    long_input_multiplier: Decimal = Decimal(1)   # input, cache reads and cache writes
    long_output_multiplier: Decimal = Decimal(1)

    def catalog(self):
        return CatalogModel(self.id, resolved_id=self.id, efforts=self.efforts,
                            default_effort=self.default_effort)


def _rates(provider, *prices):
    return dict(zip(_RATE_NAMES[provider], map(Decimal, prices), strict=True))


_EFFORTS = ("low", "medium", "high", "xhigh", "max")
_OPENAI_LONG = (272_000, Decimal(2), Decimal("1.5"))

# OpenAI limits, prices and long-input rates: one page per model, and the price table:
# https://developers.openai.com/api/docs/models/gpt-6.3-astra (also gpt-6.2-astra, gpt-6.2-sol)
# https://developers.openai.com/api/docs/pricing
# OpenAI efforts and defaults:
# https://developers.openai.com/api/docs/guides/deployment-checklist#set-up-reasoningeffort
# https://developers.openai.com/api/docs/guides/reasoning#reasoning-effort
# For both GPT-6.2 models medium is OpenAI's recommended starting point, not a documented default:
# https://developers.openai.com/api/docs/guides/latest-model/gpt-6.2-astra
# Anthropic limits, prices (Haiku 5.5 is the one priced by prompt length), efforts and defaults:
# https://platform.claude.com/docs/en/models/overview
# https://platform.claude.com/docs/en/about-claude/pricing
# https://platform.claude.com/docs/en/build-with-claude/effort
# model_catalog.MINIMUM_VERSIONS decides which of these a new selection may use. One that falls below
# it stays here for the saved chats that run on it: their effort check, output limit and costs.
MODELS = (
    Model("openai", "gpt-6.3-astra", _EFFORTS, "medium", 128_000,
          _rates("openai", "8", ".40", "10", "20", "40"), *_OPENAI_LONG),
    Model("openai", "gpt-6.2-astra", _EFFORTS, "medium", 128_000,
          _rates("openai", "8", ".40", "10", "20", "40"), *_OPENAI_LONG),
    Model("openai", "gpt-6.2-sol", _EFFORTS, "medium", 128_000,
          _rates("openai", "2", ".10", "2.50", "5", "10"), *_OPENAI_LONG),
    Model("anthropic", "claude-fable-5-2", _EFFORTS, "high", 128_000,
          _rates("anthropic", "8", ".20", "10", "16", "40")),
    Model("anthropic", "claude-opus-5-6", _EFFORTS, "medium", 128_000,
          _rates("anthropic", "4", ".20", "5", "8", "20")),
    Model("anthropic", "claude-sonnet-5-6", _EFFORTS, "medium", 128_000,
          _rates("anthropic", "2", ".10", "2.50", "4", "10")),
    Model("anthropic", "claude-haiku-5-5", _EFFORTS, "medium", 128_000,
          _rates("anthropic", ".10", ".01", ".125", ".20", ".50"), 100_000, Decimal(5), Decimal(5)),
    Model("anthropic", "claude-sonnet-5-5", _EFFORTS, "high", 128_000,
          _rates("anthropic", "2", ".10", "2.50", "4", "10")),
)
