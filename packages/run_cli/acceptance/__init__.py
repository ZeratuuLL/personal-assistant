"""Reference decoder and acceptance data for the ``run_cli`` standard.

Audience: maintainers of the decoder path and of the unit tests that read the data.

- ``decoder_standin`` is the reference decoder: it forwards ``run_cli`` calls found in raw model
  text, unchanged, to the backend's callable contract.
- ``data/inventory.json`` is the frozen command inventory that ``check.py`` and the launcher
  tests read; ``data/rows.json`` and ``data/probes.json`` are read by the remaining unit tests.

Nothing here is imported by the backend.
"""
