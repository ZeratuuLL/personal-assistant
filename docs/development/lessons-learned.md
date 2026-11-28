# Lessons learned

Audience: contributors investigating or changing this repository.

Keep lessons that prevent recurring mistakes or improve future decisions.
Detailed implementation history remains in Git.

## Validate each claim independently

Saved-session searches were mistaken for successful password recovery, and
fixtures repeated an incorrect assumption about an airline's response. Verify
storage, login, and retrieval separately. Use independently observed provider
behavior and fresh consumer acceptance; fixtures alone cannot prove live support.

## Keep saved connections independent of code

Checkout-local profiles forced repeated setup across worktrees. Connections now
live in device storage, with verified migration and preserved originals. Branch
changes should not reset an account or choose between conflicting saved identities.
See [saved state](../device-local-state.md).

## Check the account at each boundary

Shared setup initially applied Alaska's account proof to other airlines, and
simple recovery flags could not establish whether another password attempt was
safe. Use provider-specific identity checks, account-bound results, and explicit
recovery outcomes. Missing or contradictory evidence must not authorize another
attempt.

## Filter early without inventing missing facts

Late filtering loaded irrelevant fares and let unsupported, excluded flights
break useful searches. Applying airline restrictions without operating-carrier
data also removed every result. Filter when the required facts are verified,
reject unsupported restrictions clearly, and record which requests a saved result
can satisfy.

## Wait for the state the operation needs

Waiting for a whole page to finish blocked usable forms; reading too soon after
navigation sometimes inspected the previous search. Check the expected document
and meaningful readiness within a bounded wait. Retrying a read must not repeat a
selection or password submission.

## Verify access in the process that needs it

Interactive Keychain approval succeeded while later background access was still
denied. Rebuilding the helper also disrupted its trusted identity. Preserve a
stable signed helper across routine worker updates, and verify background access
from a separate noninteractive process before reporting success.
See [credential helper design](../../packages/credential-accessor/README.md).

The same rule applies to nested development CLIs: an outer sandbox can hide a
valid host login without invalidating the account or saved session. Start with the
sandbox, compare authentication through approved host execution when necessary,
and preserve the session ID. Do not copy credentials, change authentication
methods, or bypass the sandbox as an automatic recovery step.
See [Claude authentication guidance](agent-sessions.md#claude-authentication-from-codex).

## Measure complete outcomes

Fewer browser calls did not consistently shorten searches. Comparisons that
excluded failures or used different surviving scenarios could not establish a
speed advantage. Measure comparable end-to-end tasks, keeping recovery, failures,
and empty results visible. One successful run is an example, not a reliability or
performance guarantee.
