# Hotel background rendering baseline

Revision: hotel-render-probe-r1. Status: Codex and Claude Code explicitly aligned before implementation. This is a temporary diagnostic, not hotel-search acceptance.

## Objective and evidence
The user can use Marriott and Hyatt manually with or without login. Ordinary Hotels058 Hyatt search still times out in its guest reader and yields no prices. A cached Hyatt component runtime schedules work through animation frames; its identity on the failing document is not established. Chrome documents different timer/frame scheduling in background tabs. We need a small delivery baseline before changing more parser or wait logic. It cannot diagnose the later heavy-reader condition by itself.

## Design and scope
Build a separate developer diagnostic worker into `dist/hotel-render-probe`. Reuse the production `HotelTabs` owned inactive tab lifecycle and validated Hyatt public query URL. No production worker, host, reader, schema, manifest source or ordinary command changes. No login, credentials, clicks, focus, browser restart, debugger permission, fingerprint changes or provider prices. No user-owned tab inspection.

Temporary device installation changes only the Hotels worker and manifest version to0.1.59. Preserve every manifest field including key, permissions and optional origins. Preserve connection/config/account files and shared flight/helper runtime. Record hashes and an exact private058 backup before installation. Restore original bytes in finally on success/failure, reload through the existing scoped extension page, verify disk hashes and running ordinary Hyatt capability10 before further work. Build output never contains device credentials/config. No concurrent ordinary hotel job while installed.

A dedicated authenticated loopback host, selected by explicit existing connection source/profile, accepts only the temporary diagnostic handshake and one finite validated Hyatt request. Reuse existing profile locking and connection loading. Validate Origin, Host, path, token, one peer/operation and bounded response. Never return secrets or accept arbitrary URLs/scripts. The temporary worker aborts and closes its owned tab on disconnect/cancel; controller45s and host70s watchdogs bound work, with explicit cleanup acknowledgement.

After result navigation settles, pin URL and document ID. Execute one synchronous arm function in ISOLATED. Store a random-operation-keyed private state with one independent rAF callback and one timer0 callback, each recording its first elapsed time. Return immediately. Worker-controlled synchronous reads at requested+2s and+10s report actual dispatch/return times, presence, finite visibility/ready states, independent delivery flags/times. Clear callbacks/state only at final read. Each read pins the original document and verifies URL before/after; missing state or document change invalidates measurement. Failure closes the owned tab, destroying any residue. No expensive DOM traversal, text, form values, URLs, account data or deliberate synthetic workload. Controller deadlines are observations/bounds, not guarantees of exact browser scheduling.

## Interpretation and acceptance
A valid measurement requires successful arm, both samples with state present on the original document, and confirmed owned cleanup. Zero observed callbacks is a valid measured result. One callback establishes delivery only within this baseline window, not continued delivery or the cause of058 failure. A missing script response does not establish that the renderer stopped. No outcome provides a hotel price, passes ordinary acceptance, relaxes price proof, or completes the four-provider goal.

## Implementation and verification
Separate pure page/flow and transport code for meaningful serialized kernel and mocked lifecycle tests: independent frame/timer delivery, state absent, no first-sample clearing, final cleanup, changed document, failed dispatch, timeout, no focus and only owned cleanup. Typecheck and build diagnostic bundle. Claude reviews actual diff against this revision. One controlled live baseline via documented developer runner; collect finite result and restore058 even if failed. Fresh price acceptance remains through `skills/hotel-search/SKILL.md` and ordinary tool after an actual fix.

## Alternatives and recovery
Optional fields inside the public-price schema would change the frozen production path. A permanent new diagnostic action adds host/worker surface for a one-run experiment. Both deferred in favor of an explicit temporary bundle. Extra+30s read and deliberate heavy traversal deferred; single early callback cannot show later continuous scheduling. Restore exact058 backup and verify ordinary capability even after failed measurement. Missing baseline state invalidates this approach without claiming provider behavior. Both providers explicitly aligned on this exact revision. Critique resolutions: unchanged manifest grants, dedicated diagnostic handshake, callback-only baseline, two requested samples, mandatory exact058 restoration and provider-free capability verification. No unresolved design decisions.

## First live baseline attempt
The temporary059 worker returned context-changed during settling after88ms,
before arming or sampling. Owned cleanup was confirmed. The runner restored
exact058 bytes with protected state unchanged and verified ordinary Hyatt
capability10 without a provider page. This is an invalid measurement; no callback
behavior or provider cause is established.

Source comparison found the diagnostic omitted the ordinary flow's initial
missing-tab-URL waiting state. Chrome may withhold URL while the newly navigating
tab has not committed an allowed origin. The diagnostic now treats an absent or
empty initial URL as pending inside the existing12s settling bound; it remains
terminal after a document is pinned. A realistic missing-URL fixture covers this
case. This corrects a diagnostic implementation gap, not an established cause of
the observed88ms failure. One corrected baseline is planned after verification.

## Corrected live baseline
The corrected temporary059 diagnostic obtained a valid measurement and confirmed
owned cleanup. Arm dispatched8202ms after flow start; it returned in9ms with the
document hidden and complete. Independent timer fired18ms after arm execution.
No animation-frame callback was observed. The requested+2s and+10s samples actually
dispatched15131ms and15142ms after arm dispatch (round-trips6ms and1ms), so this
is approximately a15s observation window, not two punctual scheduled samples.
Overall flow23413ms. The delay's cause is not established: controller pacing and
pre/post pin work are not separately timed.

The runner restored exact058 worker/manifest bytes, verified protected device
state unchanged, verified ordinary Hyatt capability10 without a provider tab,
and confirmed both scoped reload pages gone. This proves delivery observations
in this quiet baseline only. It does not prove a specific component caused the
ordinary058 price failure or establish hotel prices. Subsequent investigation
should use this measured rendering limitation rather than another blind timeout
increase or login request.
