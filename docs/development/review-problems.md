# Problems to avoid

Audience: local and pull-request reviewers.

- **Incomplete replacement:** superseded implementations and their supporting
  machinery remain after their last consumer moves. Retained compatibility needs
  a current consumer and a clear retirement condition.
- **Obsolete scaffolding:** tests, fixtures, documentation or infrastructure serve
  requirements that have been withdrawn, with no remaining purpose.
- **Duplicate authority:** the same facts require independent maintenance in
  several declarations or validation layers. Derive other representations from
  one source; retain generated copies only for an actual consumer.
- **Speculative complexity:** abstractions, configuration or recovery mechanisms
  support hypothetical needs beyond the required behavior. Prefer a simple,
  explicit failure when it satisfies the contract.
- **Unsafe simplification:** uncommon checks are removed without establishing
  redundancy. Preserve required validation, identity, permissions, deadlines and
  uncertain-write handling; rarity alone does not justify removal.
- **Premature completion:** a local signal is treated as completion of the whole
  operation while work can remain queued, running or unreported. Completion must
  cover the operation's full lifecycle, with clear ownership.
- **Lost result meaning:** a known failure or partial result loses its meaning
  between layers, becomes a generic error or is reported as success.
- **Tests that cannot detect the defect:** tests mirror implementation structure,
  assume convenient ordering or pass accidentally through a timeout. They must
  distinguish required behavior from a plausible broken implementation.
- **Locally correct but unnecessary design:** passing component checks substitutes
  for assessing the complete change. Reconsider necessity, duplication and
  unfinished removal when requirements or architecture change.
- **Misleading size reduction:** formatting or weakened behavior meets a line
  target while unnecessary concepts remain. Use size to locate complexity;
  preserve readable code and required behavior.
