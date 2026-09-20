# Development practices

Read this when changing the repository.

Copyable commands: [development CLI reference](development-cli.md).

## Principles

1. **Centralized credentials and fallback.** Use shared, centralized credential
   management across integrations. For browser access, follow this order:
   logged-in session → saved credentials with automated login → manual login.
   The tool triggers fallback through a shared layer; the calling agent does not.
   Keep the storage backend replaceable; Keychain is our current macOS choice.
   Keep secrets out of chat, logs, and Git. See [current storage](device-local-state.md).

2. **Isolated changes.** Always work on a separate branch or worktree.

3. **Planning, execution, and review.** Only complex tasks, features, or debugging
   require planning or joint investigation. Use **Codex Astra / medium** and
   **Claude Code Fable / xhigh** to exchange and revise saved plan/investigation
   documents until aligned; resume the same discussion sessions. Execute in the
   main session. Before final submission, ask the other provider to review the
   actual changes and resolve findings.

4. **E2E before PR.** Give a fresh subagent with no inherited conversation only a
   realistic user task description: no steps, implementation context, or hints
   about tools or skills. It must discover and complete the task independently
   against real behavior. Record the result, fix failures, and retest before
   filing a PR. A clear login-required response validates fallback; after human
   login, repeat the same task. Mocked, blocked, or unfinished tasks do not pass.

## Writing

Keep README to an introduction and three links; keep agent entry files brief.
Describe each generic capability in about 20 plain-language words, then list
supported providers. Keep setup and usage references, plus plans/specs for current
work. Once changes are incorporated, remove implementation-only writeups and
completed plans/reviews; preserve reusable lessons and let Git retain the details.
Update descriptions when supported behavior changes.

**Good — Flight search**

> Search and compare flight information across airline providers, including schedules,
> fares, connections, and options matching your travel dates and preferences.
>
> Supported airlines:
>
> - Alaska Airlines
> - Delta Air Lines
> - United Airlines

**Bad — Delta browser adapter**

> Use the flight-search tool to launch Firefox, verify account bindings, parse
> fare panels, apply local filters, and reuse cached results.

For capability implementation advice, see [skill-design practices](skill-design.md).
