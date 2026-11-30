"""Acceptance tooling for the ``run_cli`` standard.

Audience: whoever runs or maintains the acceptance tests of the frozen baseline.

- ``data/`` holds the baseline's inventory, probes and rows as data.
- ``probe_copy`` builds the baseline's probe copy (recording stubs) and observes requests in it.
- ``decoder_standin`` is the stand-in decoder of the future-decoder test.
- ``run_fixture_tests`` runs the fixture tests and writes their evidence.

Nothing here is imported by the backend.
"""
