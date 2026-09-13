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
