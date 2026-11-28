# Development principles

Audience: contributors designing or changing this repository.

1. **Centralized credentials and tool-owned fallback.** Use shared, replaceable
   credential management. For browser access, prefer a logged-in session, then
   saved credentials with automated login, then manual login. The tool owns that
   fallback; the calling agent does not build a competing recovery loop. Keychain
   is the current macOS choice. Keep passwords, verification codes, tokens, and
   other secrets out of chat, logs, and Git. Authenticated state is set up per
   device and never copied between devices. See [saved state](../device-local-state.md).

2. **Private state stays outside checkouts.** Credentials, authenticated sessions,
   user records, caches, captures, and generated user results
   belong in protected device or cloud storage, not a branch or worktree. Tests use
   isolated state in working folders. Ignored `.dev/` may contain disposable non-sensitive
   drafts and development session records; it is not secure storage. Keep
   credentials, authenticated state, and private user data out of those records.

3. **Isolate changes and preserve uncertainty.** Work on a separate branch or
   worktree. Never silently substitute identities, select conflicting state by
   timestamp, replay an uncertain write or credential submission, infer success
   from incomplete evidence, or erase an established user preference merely to
   simplify implementation. Storage, authentication, retrieval, delivery, and
   acceptance are separate claims.

4. **Match orchestration to task complexity.** Use the simplest process that
   provides the required evidence. Agents own routine decisions and bring reviewed
   recommendations to the human, not unresolved option lists. See
   [decision recommendations](acceptance-and-review.md#decision-recommendations)
   and [change workflow](workflow.md#choose-the-change-process).

5. **Match validation to the change.** Use the checks required by the
   [change workflow](workflow.md#choose-the-change-process). Code changes require
   independent evidence; documentation changes use direct
   [documentation checks](acceptance-and-review.md#documentation-checks).

6. **Never create or use temporary folders.** Use ordinary working folders for
   development, testing, and debugging under the active development checkout's
   ignored `.dev/`. Do not use system temporary directories or temporary-directory
   APIs. Worktree checkouts themselves live under the main checkout's
   `.dev/worktrees/`; see [worktree setup](workflow.md#branch-or-worktree).
   Plans and runs follow [working plans](working-plans.md) and
   [agent sessions](agent-sessions.md). The retained
   [task event log](working-plans.md#task-event-log) lives under the main
   checkout's `.dev/tasks/`. Private state follows principle 2.

For capability and utility design, read [skill-design practices](skill-design.md).

## Current credential setup

A single credential manager across all integrations is a design principle, not
universally implemented current behavior. Browser sessions use protected device
storage; Keychain is the current macOS choice for saved passwords and supported
API/OAuth credentials. Follow the existing enrollment owners:
[airlines](../../skills/flight-search/references/keychain.md),
[Google](../google-workspace.md), [Notion](../notion.md), and
[Slack](../../skills/slack/references/setup.md). Provider-specific fallback
availability is documented in those guides.
