# Marriott visible destination choices

Revision: **3.14-marriott-visible-choices-r2**. Status: implemented; offline checks and live diagnostic acceptance passed. This supplements the hotel reference spec in
`docs/plans/multi-hotel-search.md`; it does not replace the all-four-provider goal.

## Objective and evidence

The user can use Marriott manually with or without login. A current existing-tab
read found Destination, date-picker and Find Hotels controls. A separate normal
owned-tab Miami observation filled the destination but returned no options or
candidates: its ARIA target mismatched and its form scope was unresolved. These
were different documents. The code only collects candidates through those two
gates, so public controls elsewhere cannot appear in its evidence. Cached public
application reading separately returned zero usable files; that path is unchanged.

Expose newly appearing public choices from the existing bounded DOM scan so the
next native selection implementation can use observed evidence. This change alone
does not accept a destination, select dates or return hotel prices.

## Behavior and constraints

- Keep the same fixed official homepage, owned inactive tab, one destination fill
  and input event, ten-second observation, URL/document pinning, refusal handling,
  privacy/visibility/label guards, operation deadlines and owned cleanup.
- Before filling, build a baseline of all eligible public affordance descriptors
  in the existing bounded light-DOM scan, independent of ARIA/form scope and of
  the twelve-row output cap. Keep it in memory. Cap unique keys at 2048; overflow
  fails with finite `baseline-limit`, never a truncated baseline.
- Descriptor identity excludes `relation` and `appeared`. Moving a control between
  scope and ARIA catalogs must not manufacture novelty.
- Emit newly eligible descriptors absent from that baseline with relation
  `document-appeared` and `appeared: true`. Then emit `aria-target`, then
  `scope-descendant`, under one twelve-row limit. Deduplicate all output rows by
  relation-free identity. Preserve independent catalog options and form evidence.
- Exact protocol validation accepts document-appeared outside captured scope but
  rejects appeared:false, duplicate identities and existing invalid shapes. Add
  baseline-limit to finite diagnostic reasons. Negotiate operation version6
  before any provider action; package Hotels0.1.32. Global hello and native apps
  stay unchanged.
- No selection, clicks, values, private application state, credential action,
  additional navigation or programmatic requests. Null evidence is inconclusive:
  affordance/privacy filters and hydration timing remain possible explanations.

## Implementation and verification

Modify the Marriott page function, exact evidence validator, operation version and
focused tests; update the existing observation instructions and Hotels manifest.
Tests cover suggestions outside both recognized containers, baseline entries
past the twelve-row output cap, relation movement, late visibility, deduplication,
baseline overflow, private/history/auth exclusions and existing catalog behavior.
Run Marriott, host, worker and CLI regressions, typecheck, Hotels build and diff
check. Review the actual diff with Claude. Install only Hotels with protected
account/config/native hashes checked; use the established guarded update path.

A fresh subagent must use the documented destination observation for Miami through
the normal interface and report the real returned choices/failure and cleanup.
Fixtures do not establish live success. Usable observed choices are the acceptance
for this diagnostic repair; ordinary dated prices for every provider and a fresh
cross-provider comparison remain required for the overall goal.

## Alternatives, recovery and alignment

Keeping only declared ARIA/form scope repeats the observed blind spot. A broad
new action harness and another cache retry are deferred until evidence identifies
the required native controls. Preserve the prior extension bundle for rollback.
Do not infer authentication failure from empty candidates or change browser modes.

Codex accepted Claude's three refinements: an explicit baseline cap with failure,
fixed candidate priority, and relation-free output deduplication. Codex aligns on
this r2. Claude explicitly aligned on the exact r2 before implementation, with no blockers.
Session IDs, machine paths and raw provider outputs remain local scratch.

## Implementation verification

The implementation passed56 Marriott page/protocol tests and167 host, worker,
failure-context and CLI tests, with no failures, skips or cancellations. The host
fixtures needed normal local-socket permission; the initial sandbox EPERM is not
a provider result or a passing run. Final typecheck, Hotels-only build and diff
check passed. Claude reviewed the actual frozen implementation and found no
blockers. The document-wide path also preserves the existing exclusion of
listbox/DATALIST containers with sensitive descendant controls.

Hotels0.1.32 was installed and reloaded with saved connection, account, extension
configuration and native worker/helper hashes unchanged. The owned reload tab
closed. The fresh documented live result is recorded below; offline checks alone do not
establish live choices or hotel prices.

## Fresh live result

One real-site invocation by a fresh skill/doc consumer returned catalog/completed,
exit0 and empty stderr after normal scoped local permissions. It reported successful
owned-tab cleanup. It returned five current options: MiamiFL, USA; Miami
International Airport (MIA)Northwest42nd Avenue, Miami, FL, USA; Miami BeachFL, USA;
Miami PlatjaSpain; MiamisburgOH, USA. The artifact retains their exact labels and
IDs. Eight candidate controls included the five options plus Clear Destination,
1 Room,1 Guest, and Lowest Regular Rate. All were document-appeared/true.

This run also had one resolved combobox aria-controls relationship and one
catalog, unlike the previous mismatched relationship. Therefore it proves usable
live output with the new implementation, not that the new fallback alone caused
the success. Form scope remains unresolved with no exported form controls. No
option was selected, dates opened or search submitted. Account readiness and
prices remain unverified; the overall four-provider goal remains incomplete.
