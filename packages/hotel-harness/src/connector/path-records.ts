import {submissionStages, type SubmissionStage} from '../../../browser-extension/src/hotel/connector/contract.js';
import {pageKinds, type PageKind, type PageProvider} from './page-budget.js';
import {debugEvent} from './debug-log.js';

/** Value-free records of why the sign-in policy took each path (failure diagnostics only): every
 * field is a closed class from the lists below. No secret, page text, URL, identifier or account
 * value. Recording never changes an outcome. */

/** Why a page step set the saved veto (contract 4b restriction). */
export const restrictCauses = [
    // The shared page seam.
    'restrictive-fact', 'evidence-read-refused', 'candidate-read-context-changed', 'candidate-continuity-lost', 'candidate-work-failed',
    // Final prepared-document validation of credential preparation.
    'credential-document-changed',
    // Provider classifiers.
    'challenge', 'provider-stop', 'sample-contradicted', 'sample-failed', 'context-changed', 'read-timeout',
] as const;
export type RestrictCause = typeof restrictCauses[number];
/** Why the invocation's saved layer was vetoed: a page restriction, or a completed proof outcome. */
export const vetoCauses = [...restrictCauses, 'proof-challenge', 'proof-unknown', 'signed-out-ineligible', 'preparation-human-required'] as const;
export type VetoCause = typeof vetoCauses[number];
export const proofVerdicts = ['authenticated', 'signed-out', 'unknown', 'challenge'] as const;
export type ProofVerdict = typeof proofVerdicts[number];
/** The reason class beside a verdict: saved eligibility for signed-out, the unknown kind. */
export const proofReasons = ['session', 'saved-eligible', 'saved-ineligible', 'unavailable', 'context-changed', 'challenge'] as const;
export type ProofReason = typeof proofReasons[number];
/** What the saved layer did, or why it was skipped. */
export const savedOutcomes = ['skipped-no-credentials', 'skipped-vetoed', 'skipped-used', 'skipped-human-entered',
    'preparation-unavailable', 'preparation-authenticated', 'preparation-human-required', 'closed-at-reservation',
    'store-not-enrolled', 'store-vault-locked', 'store-access-denied', 'receipt-invalid', 'receipt-unknown', 'not-submitted', 'submitted'] as const;
export type SavedOutcome = typeof savedOutcomes[number];
/** The fixed code the human layer was entered with. */
export const humanReasons = ['SIGNED_OUT', 'LOGIN_UNCONFIRMED', 'SESSION_UNKNOWN', 'VERIFICATION_REQUIRED'] as const;
export type HumanReason = typeof humanReasons[number];
export type PathPurpose = 'search' | 'authentication';

export type PathRecord = {provider: PageProvider; purpose: PathPurpose} & (
    {step: 'proof'; kind: PageKind; verdict: ProofVerdict; reason: ProofReason} |
    {step: 'veto'; cause: VetoCause; kind?: PageKind} |
    {step: 'saved'; outcome: SavedOutcome; stage?: SubmissionStage} |
    {step: 'human'; reason: HumanReason});

/** A record without its provider and purpose (the policy adds both). */
export type PathStep = PathRecord extends infer R ? R extends PathRecord ? Omit<R, 'provider' | 'purpose'> : never : never;

export const maxPathRecords = 64;
const records: PathRecord[] = [];
/** This process's records, oldest first. */
export const pathRecords = (): PathRecord[] => records.map(record => ({...record}));
const member = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
/** The record rebuilt from its closed fields only, or undefined when any field is outside its class. */
function clean(record: PathRecord): PathRecord | undefined {
    const {provider, purpose} = record;
    if (!member(['hilton', 'ihg', 'marriott'] as const, provider) || !member(['search', 'authentication'] as const, purpose)) return undefined;
    switch (record.step) {
        case 'proof': return member(pageKinds, record.kind) && member(proofVerdicts, record.verdict) && member(proofReasons, record.reason) ? {provider, purpose, step: 'proof', kind: record.kind, verdict: record.verdict, reason: record.reason} : undefined;
        case 'veto': return member(vetoCauses, record.cause) && (record.kind === undefined || member(pageKinds, record.kind)) ? {provider, purpose, step: 'veto', cause: record.cause, ...record.kind ? {kind: record.kind} : {}} : undefined;
        case 'saved': return member(savedOutcomes, record.outcome) && (record.stage === undefined || member(submissionStages, record.stage)) ? {provider, purpose, step: 'saved', outcome: record.outcome, ...record.stage ? {stage: record.stage} : {}} : undefined;
        case 'human': return member(humanReasons, record.reason) ? {provider, purpose, step: 'human', reason: record.reason} : undefined;
        default: return undefined;
    }
}
/** Keeps a record of the closed grammar; anything else is dropped. Never throws. */
export function recordPath(record: PathRecord): void {
    try {
        const kept = clean(record);
        if (!kept) return;
        records.push(kept);
        debugEvent('path', {...kept});
        if (records.length > maxPathRecords) records.shift();
    } catch { /* diagnostics only */ }
}
const words = (record: PathRecord): string => {
    switch (record.step) {
        case 'proof': return `${record.kind} ${record.verdict} (${record.reason})`;
        case 'veto': return `saved vetoed (${record.cause}${record.kind ? ' in ' + record.kind : ''})`;
        case 'saved': return `saved ${record.outcome}${record.stage ? ' (stage ' + record.stage + ')' : ''}`;
        case 'human': return `human ${record.reason}`;
    }
};
/** One stderr line per provider that has records: its path in order, `search:` marking the shared
 * search operation's steps. */
export function pathLines(): string[] {
    const byProvider = new Map<PageProvider, string[]>();
    for (const record of records) {
        const list = byProvider.get(record.provider) ?? [];
        list.push((record.purpose === 'search' ? 'search: ' : '') + words(record));
        byProvider.set(record.provider, list);
    }
    return [...byProvider].map(([provider, steps]) => `hotel-auth-path ${provider}: ${steps.join('; ')}`);
}
