"""Official API metadata, verified 2026-12-09 (independent of host aliases)."""
from dataclasses import dataclass
from decimal import Decimal

from ..runtimes.base import CatalogModel


@dataclass(frozen=True)
class Model:
    provider: str
    id: str
    efforts: tuple[str, ...]
    default_effort: str
    max_output_tokens: int
    rates: dict[str, Decimal]
    long_input_threshold: int | None = None

    def catalog(self):
        return CatalogModel(self.id, resolved_id=self.id, efforts=self.efforts,
                            default_effort=self.default_effort)


# Model limits/efforts and cache pricing:
# https://developers.openai.com/api/docs/models/gpt-6.2-sol
# https://developers.openai.com/api/docs/guides/prompt-caching
# https://platform.claude.com/docs/en/models/sonnet-5-5/overview
# https://platform.claude.com/docs/en/build-with-claude/prompt-caching
MODELS = (
    Model("openai", "gpt-6.2-sol", ("low", "medium"), "medium",
          128_000,
          {k: Decimal(v) for k, v in {"input": "2", "read": ".10", "write_30m": "2.50",
                                     "write_12h": "5", "output": "10"}.items()},
          long_input_threshold=272_000),
    Model("anthropic", "claude-sonnet-5-5", ("low", "medium", "high", "xhigh", "max"),
          "high", 128_000,
          {k: Decimal(v) for k, v in {"input": "2", "read": ".10", "write_5m": "2.50",
                                     "write_1h": "4", "output": "10"}.items()}),
)
