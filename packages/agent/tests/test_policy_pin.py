"""The pinned digest of the policy that new API chats are saved with.

A chat resumes only under its own policy or one listed in ``BOOTSTRAP_UPGRADES``. When this fails,
``assistant-mode.md``, the skill list or a skill description changed: move ``latest`` into the
earlier digests and pin the computed one.
"""
import unittest

from packages.agent import assistant_mode
from packages.agent.api import wire


class PolicyPinTest(unittest.TestCase):
    def test_the_current_policy_is_the_pinned_one(self):
        for provider in wire.PROTOCOLS:
            with self.subTest(provider=provider):
                _, latest = wire.BOOTSTRAP_UPGRADES[provider]
                self.assertEqual(latest, wire.digest(wire.bootstrap(provider, assistant_mode.text_with_skills())))


if __name__ == "__main__":
    unittest.main()
