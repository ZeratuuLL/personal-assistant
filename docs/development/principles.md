# Development principles

1. **Centralized credentials and tool-owned fallback.** Use shared, replaceable
   credential management. For browser access, prefer a logged-in session, then
   saved credentials with automated login, then manual login. The tool owns that
   fallback; the calling agent does not build a competing recovery loop. The
   person has two minutes for a manual sign-in, counted from when its tab is
   actually shown, and at most three minutes from the handoff; closing the tab
   ends the wait at once. A search that names no profile uses the source's one
   saved profile; with several saved, the tool asks for one instead of choosing.
   When none is saved, a visitor search is asked for, or the fallback ends
   without a sign-in, the tool searches as a visitor who is not signed in and
   says so in its result. Only a sign-in proven for the requested profile is labelled signed
   in. Site blocks, network failures and cancelled calls stay errors. Keychain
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
   provides the required evidence. Bring reviewed
   [recommendations](acceptance-and-review.md#decision-recommendations) to the human.
   See [change workflow](workflow.md#choose-the-change-process).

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

7. **Combine compatible requests and replan before affected work.** When a feature
   request arrives during active work, combine it with that effort when it serves
   the same objective and can be delivered and validated together. Maintain one
   current scope and working plan. Reassess the combined change's process, update
   its success criteria and execution dependencies as applicable, and obtain the
   required reviews and human baseline approval before affected work starts or
   resumes. Earlier approval does not automatically cover added requirements.
   Unaffected work may continue only while its prerequisites and approved scope
   still hold. Record the reason when a request must remain separate. Follow the
   [change workflow](workflow.md#choose-the-change-process) for the combined scope.

8. **Human acceptance covers real user outcomes.** Give the human a Markdown file
   containing exactly one table of user-facing, real-world E2E tests: what to
   test, why, and the observation that verifies success. List all other
   requirements in the planning document and PR description for the review agent;
   keep architecture, assignments and execution plans in agent-owned documents.
   Follow the
   [human review format](acceptance-and-review.md#human-review-file).

9. **Fall back to Opus when Fable hits a limit.** Whenever a development task
   calls for Fable and a budget, usage, or rate limit prevents its use, try Opus
   (`opus`) at `xhigh` effort in the same role before applying any other fallback.

For capability and utility design, read [skill-design practices](skill-design.md).

## Current credential setup

A single credential manager across all integrations is a design principle, not
universally implemented current behavior. Browser sessions use protected device
storage; Keychain is the current macOS choice for saved passwords and supported
API/OAuth credentials. Follow the existing enrollment owners:
[airlines](../flight-accounts.md),
[Google](../google-workspace.md), [Notion](../notion.md), and
[Slack](../slack.md). Provider-specific fallback
availability is documented in those guides.
