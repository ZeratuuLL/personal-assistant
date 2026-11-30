"""The ``run_cli`` standard: one controlled way to run the repository's documented commands.

Audience: the backend, executable and check modules of this package, and their tests.

- ``form`` splits a command line written in the standard's command-line form.
- ``catalog`` loads the maintained command definitions (one JSON file per launcher).
- ``classify`` decides whether a request is unsupported, has an invalid parameter, or is a
  valid invocation. It starts nothing and reads only the catalog.
- ``results`` builds and serializes the model-facing result objects.
"""

# The documented wait limit W, in seconds: a command still running after this long is
# answered with a Running result. It never exceeds 60.
WAIT_LIMIT_SECONDS = 20
