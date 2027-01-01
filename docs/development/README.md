# Developing Personal Assistant

Notes for changing this repository. The root `CLAUDE.md` and `AGENTS.md` describe
the assistant that this repository provides; keep development instructions out of
them, so that opening the repository always starts the assistant.

## Component guides

For affected components, read the linked guides and follow their links to narrower
contracts. Include the relevant links in assignments and review briefs.

| Work | Read |
| --- | --- |
| Device installation and setup | [Initial setup](../setup.md), [device-local state](../device-local-state.md) |
| Task tools, schemas and skills | [Skill design](skill-design.md), [domain tools](../../packages/domain_api/README.md) |
| Saved connections and credentials | [Device-local state](../device-local-state.md), [credential accessor](../../packages/credential-accessor/README.md) |
| Airline accounts and browser access | [Flight accounts](../flight-accounts.md), [browser integration](../../packages/browser-extension/README.md) |
| Hotels and connector lifecycle | [Hotel component](../../packages/hotel-harness/README.md), [browser integration](../../packages/browser-extension/README.md#hotels) |
| Expedia hotel and flight source | [Expedia component](../../packages/expedia/README.md), [credential setup](../flight-accounts.md) |
| Gmail and Calendar | [Google Workspace](../google-workspace.md) |
| Notion | [Notion connection](../notion.md) |
| Slack | [Slack connection](../slack.md) |
| Monarch Money | [Monarch component](../../packages/monarch/README.md) |
| Routes and place information | [Route utility](../route-planning.md), [place utility](../place-info.md), [place component](../../packages/place_info/README.md) |
| Tasks and saved notes | [Todo component](../../packages/todo/README.md) |
| Weather | [Weather component](../../packages/weather/README.md) |
| Local assistant runtime and frontend | [Agent setup](../../packages/agent/README.md), [browser app](../../packages/app/README.md), [iPhone app](../../packages/ios/README.md) |

Read the relevant [lessons](lessons-learned.md) before editing. For skills or
utilities, also read [skill design](skill-design.md).

## Constraints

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
   says so in its result. Expedia instead asks for its email check when none or
   several are saved. Only a sign-in proven for the requested profile is
   labelled signed in. Site blocks, network failures and cancelled calls stay errors. Keychain
   is the current macOS choice. Keep passwords, verification codes, tokens, and
   other secrets out of chat, logs, and Git. Authenticated state is set up per
   device and never copied between devices. See [saved state](../device-local-state.md).

2. **Private state stays outside checkouts.** Credentials, authenticated sessions,
   user records, caches, captures, and generated user results
   belong in protected device or cloud storage, not a branch or worktree. Tests use
   isolated state in working folders. Ignored `.dev/` may contain disposable non-sensitive
   drafts and development session records; it is not secure storage. Keep
   credentials, authenticated state, and private user data out of those records.

## Current credential setup

A single credential manager across all integrations is a design principle, not
universally implemented current behavior. Browser sessions use protected device
storage; Keychain is the current macOS choice for saved passwords and supported
API/OAuth credentials. Follow the existing enrollment owners:
[airlines](../flight-accounts.md),
[Google](../google-workspace.md), [Notion](../notion.md),
[Slack](../slack.md) and [Monarch](../../packages/monarch/README.md#connect-this-mac).
Provider-specific fallback availability is documented in those guides.

## Checking a change

Real-world checks exercise the normal assistant flow against the actual services
and data, including tool-owned login fallback when needed. Start a fresh worker in
the checkout under test and give it only the user's request. Monarch Money is the exception:
[no development agent sees real figures](../../packages/monarch/README.md#no-development-agent-sees-real-figures).

Worktrees, plans and run records stay in the ignored `.dev/`.

## Information ownership

| Information | Authoritative owner |
| --- | --- |
| Component guides, product constraints and this table | This document |
| Agent bootstrap and reading routes | Identical root `AGENTS.md` and `CLAUDE.md`, describing the assistant only |
| Human introduction | Root `README.md`, an introduction, its links and the ways to use the assistant |
| Product design, scope and backend boundaries | `docs/product.md` |
| Initial device installation and connection setup entry point | `docs/setup.md`; integration guides own their detailed credential procedures |
| Cross-integration design principles | `docs/development/skill-design.md` |
| Task execution, authorization, preferences, and task-time limits | `skills/<capability>/SKILL.md` and its references |
| Shared assistant tool contract, task-tool integration, events and errors | `packages/domain_api/README.md` |
| Supported task tools, parameters, effects and private adapter mappings | `packages/domain_api/definitions/*.json`; schemas and the skill index are built in memory, and the parameter reference is generated from these definitions |
| Repository-app assistant-mode instructions | `packages/agent/assistant-mode.md`, loaded only for personal-assistant sessions |
| Concise capability and provider overview | `docs/capabilities.md` |
| Detailed setup, storage, recovery, and public utility contracts | One designated integration or storage guide |
| Component architecture, interfaces, maintenance invariants, build, and verification | Component README; implementation-local rationale beside code |
| Executable expectations and curated regression input | Tests and fixtures beside their consumers |
| Generalized historical learning | `docs/development/lessons-learned.md` only |

Keep the root README to an introduction, its links and the ways to use the
assistant. Describe each generic capability in about 20 plain-language words, then
list supported providers. Update descriptions when behavior changes.
