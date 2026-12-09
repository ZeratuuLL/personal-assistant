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
    context_tokens: int
    max_output_tokens: int
    rates: dict[str, Decimal]
    sources: tuple[str, ...]
    verified: str = "2026-12-09"
    long_input_threshold: int | None = None
    max_input_tokens: int | None = None

    def catalog(self):
        return CatalogModel(self.id, resolved_id=self.id, efforts=self.efforts,
                            default_effort=self.default_effort)


MODELS = (
    Model("openai", "gpt-6.2-sol", ("low", "medium"), "medium",
          1_050_000, 128_000,
          {k: Decimal(v) for k, v in {"input": "2", "read": ".10", "write_30m": "2.50",
                                     "write_12h": "5", "output": "10"}.items()},
          ("https://developers.openai.com/api/docs/models/gpt-6.2-sol",
           "https://developers.openai.com/api/docs/guides/latest-model",
           "https://developers.openai.com/api/docs/guides/prompt-caching",
           "https://developers.openai.com/api/reference/resources/responses/methods/create"),
          long_input_threshold=272_000, max_input_tokens=922_000),
    Model("anthropic", "claude-sonnet-5-5", ("low", "medium", "high", "xhigh", "max"),
          "high", 1_000_000, 128_000,
          {k: Decimal(v) for k, v in {"input": "2", "read": ".10", "write_5m": "2.50",
                                     "write_1h": "4", "output": "10"}.items()},
          ("https://platform.claude.com/docs/en/models/sonnet-5-5/overview",
           "https://platform.claude.com/docs/en/build-with-claude/effort",
           "https://platform.claude.com/docs/en/build-with-claude/prompt-caching",
           "https://platform.claude.com/docs/en/api/messages/create")),
)
