"""Frozen data that the declaration check and the unit tests read.

Audience: maintainers of the command catalog and its tests.

- ``data/inventory.json`` is the frozen command inventory that ``check.py`` and the launcher
  tests read; ``data/rows.json`` and ``data/probes.json`` are read by the unit tests.

Nothing here is imported by the engine. The reference decoder is
``packages.domain_api.decoder``.
"""
