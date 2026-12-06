# Private utility execution

Audience: developers maintaining the fixed utility catalog, classifier and
execution helpers used by the domain-task backend.

Personal assistants use the [domain task tools](../domain_api/README.md).
This package is a private implementation dependency. Do not register a generic
command runner, forward model command strings to it, or expose job, diagnostic,
file-reader, login or cancellation modes through the task API.

## Catalog and boundary

[Catalog declarations](catalog/) identify maintained repository launchers and
their command words, options, payload delivery, conditional requirements,
effects and deliberate exclusions. The classifier checks argument vectors built
by trusted adapters against these declarations before launching a utility.

The domain definitions are the maintained public tool schemas. They select a
private utility mapping and build fixed argument vectors from validated task
data; they do not accept a model-selected executable, shell program or provider
tool name. The domain executor awaits the selected utility without a shell.
Provider parsing, credential access and recovery remain with the utility.

Catalog declarations also cover operator maintenance that is absent from the
task API. A private declaration is not permission to expose that operation to
the personal assistant. Read permission cannot authorize a write, and provider
discovery cannot extend the public catalog.

Native development hosts retain their coding tools and direct utility commands.
This classifier is an application boundary, not an operating-system sandbox or
a global restriction on those hosts.

## Maintain declarations

When a utility's parser or exported TypeScript options change, update its private
declaration and the corresponding domain mapping, then run:

```bash
uv run --frozen python -m packages.run_cli.check
```

The check compares the maintained declarations with Python parsers and exported
TypeScript tables. It exits 0 when consistent, 1 on divergence and 2 when it
cannot run. Node and the repository's locked dependencies must be installed.

Run focused engine checks when changing the classifier or retained launch code:

```bash
uv run --frozen python -m unittest discover -s packages/run_cli/tests -t .
```

Host bindings, raw-model decoding, pushed lifecycle events, concise errors and
private trace lookup belong to the domain API. Canonical skills describe task
decisions and result interpretation; they do not contain private command lines.
