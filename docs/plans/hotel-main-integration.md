# Hotel branch integration with main

Revision 1 — Codex and Claude Code aligned before resolving shared recovery code.

Preserve current main airline behavior while rebasing the hotel feature onto the
merged airline routing and Google changes. Keep main's flight credential client,
route options, cancellation and version-2 recovery receipts; keep the existing
general credential client for hotel callers without an unrelated source restriction
or deduplication refactor. Add existing IHG/Hilton/Marriott worker dispatch alongside
flight-only routed recovery. Keep native helper protocol 2 and merge hotel capability
metadata separately from per-recovery receipts. Preserve device-local profile paths.
No installed native app, Keychain entry, permission or account state is changed by
this source integration. Hotel price acceptance remains defined by the multi-hotel
plan and is not satisfied by a successful rebase.

Verification: typecheck, shared credential client/worker and affected flight/hotel
regressions, Hotels-only build and diff checks; inspect integration changes against
both main and the saved hotel checkpoint, then Claude review. Verify legacy hotel
stage receipts and routed flight receipts both remain valid. Do not make live
credential attempts to validate source integration. Keep a local pre-rebase recovery
reference until checks pass; abort the rebase if preservation cannot be established.

Critique resolved: main deliberately permits non-routed airline recovery, so using
the general helper client does not newly bypass a routed-only requirement. No source
allowlist change is required. Manifest capability metadata is not a recovery receipt.
The hotel client's lack of a per-call abort signal is pre-existing and stays unchanged.
Future client consolidation is outside this integration.

The expanded regression run exposed stale hotel fixtures, including old Hilton
pre-implementation expectations and an unstubbed routed-worker import. Fix those
test boundaries while retaining account, cleanup, cache and receipt assertions;
production hotel behavior remains unchanged. The existing-tab CLI also needs an
actionable read-error hint when its tab is unavailable, without inferring a login
failure or automatically opening a replacement.

## Verification result

Rebase onto current main completed. The final shared credential/flight recovery,
hotel harness, host and worker compatibility run passed476 tests with zero failures
or cancellations;35 opt-in browser fixtures were skipped, not counted as live
acceptance. The final targeted test/CLI run passed20 with one browser fixture skip.
Typecheck, Hotels-only build and diff checks passed. No production runtime defect
was found in the eleven initial failures: the fixtures now match the existing
interfaces and preserve or strengthen their account/cleanup/cache/receipt checks.

Claude Code reviewed the integration at91f02c8 and the final fixture/CLI delta with
no blockers, contingent on the completed suite passing; that condition is now met.
The main flight credential client and native helper source/build script are retained.
The hotel implementation and general credential client stayed unchanged during the
rebase. Read-only installed metadata already reports helper/worker protocol2 and
all six recovery sources, including ordinary Hilton extension recovery; no native
upgrade or Keychain changes were performed. This verifies source integration only.
The unavailable Marriott tab and four-provider live-price acceptance remain open.
