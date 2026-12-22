"""The model family the catalog gives each listed model."""
import unittest

from packages.agent.model_catalog import _clean
from packages.agent.runtimes.base import CatalogModel


class FamilyTests(unittest.TestCase):
    def test_family_uses_exact_canonical_identity_never_display_or_id_prefix(self):
        for model, resolved, expected in (("gpt-6.2-sol", None, "gpt"),
                ("sonnet", "claude-sonnet-5-5", "claude"), ("opus", "claude-opus-5-5", "claude"),
                ("gpt-6.2-sol-custom", None, None), ("sonnet", "custom-deployment", None),
                ("o3", None, None), ("custom", None, None)):
            with self.subTest(model=model, resolved=resolved):
                row = _clean([CatalogModel(model, label="claude-sonnet-5-5", resolved_id=resolved)])[0]
                self.assertEqual((row["resolved_id"], row["family"]), (resolved, expected))


if __name__ == "__main__":
    unittest.main()
