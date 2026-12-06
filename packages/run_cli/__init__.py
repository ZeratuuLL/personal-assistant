"""The private command engine behind the task tools.

Audience: ``packages.domain_api``, which confirms and starts every command through this
package, and maintainers who add a command. No assistant reaches this package: there is no
executable, no command-line request, no job, and no describe, list or diagnostic mode.

- ``catalog`` loads the maintained command definitions (one JSON file per launcher).
- ``form`` splits a command line written in the catalog's command-line form.
- ``classify`` decides whether words are an approved catalog command. It starts nothing and
  reads only the catalog. ``results`` holds its two rejections.
- ``backend`` is the launch helper: the fixed argument vector for a classified command.
- ``check`` is the declaration check, catalog against the utilities' real parsers
  (``python -m packages.run_cli.check``); ``tools/describe-ts.ts`` prints the TypeScript
  tables for it.
- ``encoding`` is the reference tool-call encoding the reference decoder reads.
"""
