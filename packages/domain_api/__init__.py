"""The domain task tools: typed requests to named tools, checked before anything runs.

Audience: the modules of this package, the tool owners who write definitions, and the
hosts that call the tools.

- ``definition`` documents and loads the definition format, one JSON file per tool under
  ``definitions/``: operations, fields, composition rules, effect class, error table,
  readiness markers and the private mapping to an existing command.
- ``validate`` decides from the definitions alone whether a request is an unsupported
  operation, has an invalid parameter, or may run. It starts nothing.
- ``results`` builds and serializes the two rejection objects.
"""
