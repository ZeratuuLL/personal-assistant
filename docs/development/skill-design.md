# Skill-design practices

Audience: contributors designing skills and their supporting utilities.

Development workflow belongs in [development practices](workflow.md).

- **Use the shared execution interface.** Assistant operations use
  [`run_cli`](../../packages/run_cli/README.md) with documented command inputs and
  JSON payloads. Utilities own provider parsing, authentication and recovery;
  repository development retains the native coding tools and direct CLIs.
- **Keep interfaces simple.** Use explicit inputs, useful defaults, consistent
  results, and actionable errors. Skills express the task; utilities own provider
  parsing, authentication, recovery, and diagnostics.
- **Minimize disruption.** Prefer background operation. Keep setup and recovery
  inside the normal interface; involve the user for required consent or verification.
- **Return useful facts.** Give concise results with units, price meanings,
  freshness, and limitations. Keep raw pages and internal diagnostics out of
  ordinary responses.
- **Avoid unnecessary work.** Apply requirements once the relevant facts are
  verified. Fetch details only for relevant options; reuse saved results only
  when they cover the requested scope.
- **Preserve state and uncertainty.** Verify the requested account and workspace.
  Distinguish access, network, and session failures. Do not silently use stale
  results or repeat an uncertain write before checking its outcome.
- **Support claims with evidence.** Credential storage, authentication, and
  information retrieval are separate claims. Test them independently; a successful
  connection does not establish every operation works.
- **Keep skills reusable.** Support different assistants and devices. Keep device
  credentials local and use locked dependencies, including uv for Python.
