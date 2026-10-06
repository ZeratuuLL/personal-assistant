import { validProof, type AccountProof } from '../../../account-protocol.js';
import { exactKeys } from '../../../protocol.js';
import { marriottSignedOutReasons, validMarriottUnavailableDetail, type MarriottUnavailableRead, type MarriottUnavailableFailure, type MarriottReadShape } from './account-page.js';
// v2: the host sends an explicit execution budget (including cleanup) derived
// from the caller's remaining timeout, so the extension never overruns it.
// v3 (shared Marriott capability): adds the credential-free `probe-form` recovery
// operation and fixed `marriott-form-*` stages on the form phase.
// v4: sign-in readiness is structural; a disabled submit is awaited for at most
// 1500ms after the fill and clicked once only if the site enabled it.
// v5: a signed-out result names its fixed branch (`branch`): which proof read and
// which fixed endpoint read produced it. Diagnostic only; outcomes are unchanged.
// v6 (shared Marriott capability): a recovery that ends in `password-effect-unknown`
// at phase `response` names the fixed observation exit (`marriott-response-*`).
// v7: after the one credential click, an unknown read of the same pinned login
// document is re-read for at most 8s before the unknown-effect result.
// v8: an `unavailable` result names which proof read, which fixed endpoint read
// and which fixed failure class (`unavailable`). Diagnostic only; outcomes unchanged.
// v9: that detail also carries the finite shape of the bodies read before the failure.
// v10: the account identity is the site's session `consumerID` (both session
// reads, userDetails `status` success corroboration); member number unused.
export const marriottAccountProofVersion = 10;
export const marriottAccountProofBudgetMs = { min: 15000, max: 68500 } as const;
// Transport margin kept between the caller's remaining timeout and the budget.
export const marriottAccountProofMarginMs = 1500;
export const marriottAccountProofLimit = 8192;
export const marriottAccountEntryURL = 'https://www.marriott.com/';
export const marriottAccountProofAction = 'read-marriott-account-proof-v1' as const;
export interface MarriottAccountProofRequest {
    source: 'marriott';
    profile: string;
    action: typeof marriottAccountProofAction;
    salt: string;
}
export type MarriottAccountProofOutcome = 'authenticated' | 'signed-out' | 'access-denied' | 'unavailable' | 'context-changed' | 'invalid-response' | 'permission-required' | 'browser-required' | 'cancelled' | 'timeout' | 'network-error' | 'cleanup-failed';
export type MarriottAccountProofStage = 'initialize' | 'navigation' | 'settle' | 'first-read' | 'wait' | 'second-read' | 'cleanup' | 'complete';
export type MarriottAccountSettleObservation = 'none' | 'blank' | 'pending' | 'exact-loading' | 'exact-ready' | 'same-origin-other' | 'other-origin' | 'script-unavailable';
export const marriottAccountProofOutcomes = ['authenticated', 'signed-out', 'access-denied', 'unavailable', 'context-changed', 'invalid-response', 'permission-required', 'browser-required', 'cancelled', 'timeout', 'network-error', 'cleanup-failed'] as const satisfies readonly MarriottAccountProofOutcome[];
export const marriottAccountProofStages = ['initialize', 'navigation', 'settle', 'first-read', 'wait', 'second-read', 'cleanup', 'complete'] as const satisfies readonly MarriottAccountProofStage[];
const outcomes: readonly MarriottAccountProofOutcome[] = marriottAccountProofOutcomes;
const stages: readonly MarriottAccountProofStage[] = marriottAccountProofStages;
const settleObservations: MarriottAccountSettleObservation[] = ['none', 'blank', 'pending', 'exact-loading', 'exact-ready', 'same-origin-other', 'other-origin', 'script-unavailable'];
// Fixed signed-out branches: proof read x endpoint read (10 values).
export const marriottAccountProofBranches = (['first-read', 'second-read'] as const).flatMap(read => marriottSignedOutReasons.map(reason => `${read}:${reason}` as const));
export type MarriottAccountProofBranch = typeof marriottAccountProofBranches[number];
export interface MarriottAccountProofResult {
    kind: 'marriott-account-proof-v1';
    source: 'marriott';
    profile: string;
    outcome: MarriottAccountProofOutcome;
    stage: MarriottAccountProofStage;
    elapsedMs: number;
    settleObservation: MarriottAccountSettleObservation;
    proof: AccountProof | null;
    cleanupComplete: boolean;
    // Non-null only on a signed-out outcome; null when the branch is unknown.
    branch: MarriottAccountProofBranch | null;
    // v8: non-null only on an unavailable outcome; null when the detail is unknown.
    unavailable: MarriottAccountUnavailable | null;
}
export const marriottAccountProofReads = ['first-read', 'second-read'] as const;
export interface MarriottAccountUnavailable {
    proofRead: typeof marriottAccountProofReads[number];
    read: MarriottUnavailableRead;
    failure: MarriottUnavailableFailure;
    shape: MarriottReadShape;
}
export function validMarriottAccountUnavailable(value: unknown): value is MarriottAccountUnavailable {
    if (!exactKeys(value, ['proofRead', 'read', 'failure', 'shape']) || !marriottAccountProofReads.includes(value.proofRead as typeof marriottAccountProofReads[number]))
        return false;
    const { proofRead: _, ...detail } = value;
    return validMarriottUnavailableDetail(detail);
}
export function emptyMarriottAccountProof(request: MarriottAccountProofRequest, outcome: Exclude<MarriottAccountProofOutcome, 'authenticated'> = 'invalid-response', cleanupComplete = true): MarriottAccountProofResult {
    const normalized = cleanupComplete ? outcome : 'cleanup-failed';
    return { kind: 'marriott-account-proof-v1', source: 'marriott', profile: request.profile, outcome: normalized,
        stage: normalized === 'cleanup-failed' ? 'cleanup' : ['signed-out', 'access-denied', 'unavailable'].includes(normalized) ? 'complete' : 'initialize', elapsedMs: 0, settleObservation: 'none', proof: null, cleanupComplete: normalized !== 'cleanup-failed', branch: null, unavailable: null };
}
export function validMarriottAccountDocumentURL(value: string): boolean {
    try {
        const url = new URL(value);
        if (url.origin !== 'https://www.marriott.com' || url.username || url.password || url.search || url.hash)
            return false;
        return ['/', '/default.mi'].includes(url.pathname) || /^\/[a-z]{2}[-_][a-z]{2}\/default\.mi$/i.test(url.pathname);
    }
    catch {
        return false;
    }
}
export function validMarriottAccountProofRequest(value: unknown): value is MarriottAccountProofRequest {
    return exactKeys(value, ['source', 'profile', 'action', 'salt']) && value.source === 'marriott' &&
        typeof value.profile === 'string' && /^[a-z0-9_-]{1,32}$/.test(value.profile) &&
        value.action === marriottAccountProofAction && typeof value.salt === 'string' && /^[a-f0-9]{64}$/.test(value.salt);
}
// The wire command: the unchanged caller request plus the host-derived budget.
export interface MarriottAccountProofCommand extends MarriottAccountProofRequest {
    budgetMs: number;
}
export function validMarriottAccountProofCommand(value: unknown): value is MarriottAccountProofCommand {
    if (!exactKeys(value, ['source', 'profile', 'action', 'salt', 'budgetMs']))
        return false;
    const { budgetMs, ...request } = value as Record<string, unknown>;
    return validMarriottAccountProofRequest(request) && Number.isSafeInteger(budgetMs) && Number(budgetMs) >= marriottAccountProofBudgetMs.min && Number(budgetMs) <= marriottAccountProofBudgetMs.max;
}
// Cleanup is reserved inside the budget: 68500 -> 9785, 20500 -> 4000.
export function marriottAccountProofCleanupMs(budgetMs: number): number { return Math.min(10000, Math.max(4000, Math.floor(budgetMs / 7))); }
export function validMarriottAccountProofResult(value: unknown, request: MarriottAccountProofRequest): value is MarriottAccountProofResult {
    if (!(validMarriottAccountProofRequest(request) || validMarriottAccountProofCommand(request)) || !exactKeys(value, ['kind', 'source', 'profile', 'outcome', 'stage', 'elapsedMs', 'settleObservation', 'proof', 'cleanupComplete', 'branch', 'unavailable']))
        return false;
    if (value.branch !== null && (value.outcome !== 'signed-out' || !marriottAccountProofBranches.includes(value.branch as MarriottAccountProofBranch)))
        return false;
    if (value.unavailable !== null && (value.outcome !== 'unavailable' || !validMarriottAccountUnavailable(value.unavailable)))
        return false;
    if (value.kind !== 'marriott-account-proof-v1' || value.source !== 'marriott' || value.profile !== request.profile ||
        !outcomes.includes(value.outcome as MarriottAccountProofOutcome) || !stages.includes(value.stage as MarriottAccountProofStage) ||
        !settleObservations.includes(value.settleObservation as MarriottAccountSettleObservation) ||
        !Number.isSafeInteger(value.elapsedMs) || Number(value.elapsedMs) < 0 || Number(value.elapsedMs) > 70000 || typeof value.cleanupComplete !== 'boolean')
        return false;
    if (value.proof !== null && (!validProof(value.proof) || value.proof.salt !== request.salt))
        return false;
    if (value.outcome === 'authenticated') {
        if (value.stage !== 'complete' || value.settleObservation !== 'exact-ready' || value.proof === null || !value.cleanupComplete)
            return false;
    }
    else {
        if (value.proof !== null)
            return false;
        if (value.outcome === 'cleanup-failed') {
            if (value.stage !== 'cleanup' || value.cleanupComplete)
                return false;
        }
        else if (['signed-out', 'access-denied', 'unavailable'].includes(value.outcome as string)) {
            if (value.stage !== 'complete' || !value.cleanupComplete)
                return false;
        }
        else if (!value.cleanupComplete || value.stage === 'complete')
            return false;
    }
    return new TextEncoder().encode(JSON.stringify(value)).byteLength <= marriottAccountProofLimit;
}
