# Documentation structure

Revision: D7. Status: PR filed and post-PR review passed.

## Objective and scope

Keep the repository documentation small and useful. README links to capabilities,
development practices, and reusable lessons; assistant entry files stay brief.
The user now requests deletion of documents devoted to how individual abilities
were implemented. Earlier revisions retained those histories; D7 removes them.
This changes documentation, not assistant behavior, credentials, or test programs.

## Intended result

- Keep the three core documents, concise agent entry files, development CLI
  reference, general skill-design principles, and operational setup/usage guides.
- Delete 21 implementation/history documents: the old root flight checkpoint,
  architecture/research writeups, superseded browser-session notes, feature plans,
  past review logs, and the Firefox experiment report.
- Keep skill instructions and required setup, migration, troubleshooting, and
  test-running instructions. The older browser-session guide duplicates migration
  instructions already in the flight skill and shared device-state guide.
- Keep reusable lessons self-contained. Git history retains detailed evidence;
  do not create replacement implementation archives in the repository.
- Keep plans/specs for current work; remove implementation-only records after
  their work is incorporated. This file remains the reference for the active
  documentation changes. Update the writing norm in development practices.
- Repair references to removed documents, including the source comment linking
  to a deleted spec. Preserve operational caveats without claiming new acceptance.

The four development principles remain centralized credential management and
tool-triggered fallback, branch/worktree isolation, joint planning only for
complex work with main-session execution and counterpart review, and fresh
task-only E2E before PR. Keychain remains a replaceable current macOS choice.
Capabilities keep generic descriptions of about 20 words and provider lists.

## Acceptance and verification

Check the deletion inventory against remaining operational references, verify all
remaining tracked Markdown links/anchors and references to deleted paths, confirm
the four principles, three README links, and identical assistant entry files.
Check whitespace and confirm no executable behavior changes. Obtain the other
provider's review of the actual PR before final submission. Runtime tests and new
provider acceptance are outside this documentation-only change.

## Live CLI verification

On 2026-09-19, Codex 0.153.4 and Claude Code 2.1.270 passed ten live turns across
four fresh sessions in disposable Git worktrees. Branch/worktree creation passed.

| Session | Start and resume | Same-session mode change |
| --- | --- | --- |
| Codex Astra / medium, `read-only` | PASS | `workspace-write`: PASS |
| Codex Astra / medium, `--approve-for-me` | PASS | Not tested |
| Claude Fable / xhigh requested, `plan` | PASS | `acceptEdits`: PASS |
| Claude Fable / xhigh requested, `acceptEdits` | PASS | Not tested |

Exact IDs and conversation-only markers survived resumption without tool reads.
Planning left files unchanged; execution created the exact requested files.
All turns completed with no errors or permission denials. Codex metadata confirmed
Astra/medium; Claude confirmed Fable 5.1 and permission modes but did not expose
applied effort. Raw evidence and session IDs remain outside Git. These are CLI
smoke tests, not acceptance of assistant capabilities or permission-boundary tests.

## Review record

D6 credential clarification and the D5 CLI guide/evidence passed Claude Code Fable
review against base `7923bad`. D7 removed 21 documents (11,734 lines); 28 Markdown
files remain. All 48 local links/anchors resolve, no references to removed paths
remain, and whitespace checks pass. Only one source comment changed; executable
content is unchanged. Claude Code Fable reviewed D7 against base `7923bad`: PASS,
no blockers. Its two suggestions were applied: identify historical extension
revision labels and preserve the instruction against copying authenticated browser
profiles between devices.

PR: [#11 — Restructure repository documentation](https://github.com/ZeratuuLL/personal-assistant/pull/11).
Claude Code Fable reviewed head `c15f607` against `main` at `7923bad` and D7:
PASS, no blockers. It found three non-blocking documentation gaps at the previous
head: a stale pre-PR sentence, two undocumented browser regression commands, and
the missing login-required E2E nuance. All were fixed in `c15f607`; the same
reviewer verified the delta and returned PASS with no new findings. No blockers
remain. This metadata-only record follows the reviewed head.
