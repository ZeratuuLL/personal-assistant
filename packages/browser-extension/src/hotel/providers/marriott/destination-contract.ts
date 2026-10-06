import { exactKeys } from '../../../protocol.js';
import { hotelFailures, type HotelBrowserFailure } from '../../protocol.js';
export interface MarriottDestinationEvidence {
    relationships: {
        owner: 'input' | 'combobox';
        attribute: 'aria-controls' | 'aria-owns' | 'aria-activedescendant' | 'list';
        status: 'malformed' | 'unresolved' | 'excluded' | 'mismatched' | 'resolved';
        ids: string[];
    }[];
    options: {
        id: string;
        label: string;
    }[];
    scopeStatus: 'captured' | 'unresolved' | 'too-large' | 'excluded' | 'ambiguous';
    catalogCount: number;
    formControls: {
        kind: 'destination' | 'date-opener' | 'submit';
        tag: 'input' | 'button';
        role: 'textbox' | 'searchbox' | 'combobox' | 'button' | null;
        id: string | null;
        label: string | null;
    }[];
    candidates: {
        tag: 'input' | 'button' | 'a' | 'li' | 'div' | 'span' | 'option';
        role: 'option' | 'button' | 'link' | 'menuitem' | null;
        id: string | null;
        label: string;
        affordance: 'option' | 'button' | 'link';
        relation: 'document-appeared' | 'aria-target' | 'scope-descendant';
        appeared: boolean;
    }[];
}
export const marriottDestinationDiagnosticStages = ['initial-pin', 'pre-fill-pin', 'page-execution', 'input-readiness', 'opener-click', 'focus', 'pre-fill-reacquisition', 'refocus', 'fill', 'input-event', 'input-reacquisition', 'catalog-read', 'final-pin', 'result-validation'] as const;
export const marriottDestinationDiagnosticReasons = ['origin-mismatch', 'url-changed', 'document-changed', 'document-not-ready', 'document-unavailable', 'invalid-input', 'input-missing', 'input-ambiguous', 'input-hidden', 'input-disabled', 'input-readonly', 'input-aria-disabled', 'context-account', 'context-history', 'context-footer', 'context-auth-form', 'context-sensitive-control', 'context-oversized', 'ancestor-limit', 'input-detached', 'input-changed', 'dom-limit', 'refusal-marker-limit', 'catalog-limit', 'baseline-limit', 'evidence-limit', 'setter-unavailable', 'script-failed', 'page-result-invalid', 'unexpected-exception'] as const;
export type MarriottDestinationDiagnosticStage = typeof marriottDestinationDiagnosticStages[number];
export type MarriottDestinationDiagnosticReason = typeof marriottDestinationDiagnosticReasons[number];
export interface MarriottDestinationDiagnostic {
    stage: MarriottDestinationDiagnosticStage;
    reason: MarriottDestinationDiagnosticReason;
}
export function validMarriottDestinationDiagnostic(value: unknown): value is MarriottDestinationDiagnostic {
    return exactKeys(value, ['stage', 'reason']) && typeof value.stage === 'string' && marriottDestinationDiagnosticStages.includes(value.stage as MarriottDestinationDiagnosticStage) && typeof value.reason === 'string' && marriottDestinationDiagnosticReasons.includes(value.reason as MarriottDestinationDiagnosticReason);
}
// Output redaction is deliberately stricter than page context classification.
const privateText = /[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?in|log[\s_-]?in|member|loyalty|bonvoy|worldofhyatt|confirmation|payment|receipt|recent|history|saved/i;
export const safeMarriottText = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !privateText.test(value) && !/[<>]|https?:\/\//i.test(value);
export type MarriottNativeSelectionReason = 'no-option' | 'ambiguous' | 'option-unusable' | 'post-click';
const selectionReasons = ['no-option', 'ambiguous', 'option-unusable', 'post-click'];
export interface MarriottNativeSelectionEvidence {
    reason: 'input-unavailable' | 'catalog-invalid' | 'value-mismatch' | 'catalog-not-dismissed';
    acceptedDestination: string | null;
}
// Match the serialized page's narrower export guards, including sign-out,
// registration and checkout words not covered by safeMarriottText alone.
const accountContext = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|confirmation|payment|receipt|checkout/i;
const historyContext = /recent|history|saved/i;
export function validMarriottNativeSelectionEvidence(value: unknown): value is MarriottNativeSelectionEvidence {
    if (!exactKeys(value, ['reason', 'acceptedDestination']) || typeof value.reason !== 'string' || !['input-unavailable', 'catalog-invalid', 'value-mismatch', 'catalog-not-dismissed'].includes(value.reason))
        return false;
    return value.acceptedDestination === null || value.reason === 'value-mismatch' && safeMarriottText(value.acceptedDestination, 160) && !accountContext.test(value.acceptedDestination) && !historyContext.test(value.acceptedDestination);
}
export interface MarriottNativeSearchPageResult {
    outcome: HotelBrowserFailure | 'challenge' | 'rate-limited' | 'selection-verified' | 'selection-unverified' | 'submission-acknowledged';
    diagnostic: MarriottDestinationDiagnostic | null;
    selectionReason: MarriottNativeSelectionReason | null;
    selectionEvidence: MarriottNativeSelectionEvidence | null;
}
export function validMarriottNativeSearchPageResult(value: unknown, mode: 'select' | 'submit'): value is MarriottNativeSearchPageResult {
    if (!exactKeys(value, ['outcome', 'diagnostic', 'selectionReason', 'selectionEvidence']) || typeof value.outcome !== 'string' || ![...hotelFailures, 'challenge', 'rate-limited', ...(mode === 'select' ? ['selection-verified', 'selection-unverified'] : ['submission-acknowledged'])].includes(value.outcome))
        return false;
    if (value.outcome === 'selection-unverified' ? typeof value.selectionReason !== 'string' || !selectionReasons.includes(value.selectionReason) : value.selectionReason !== null)
        return false;
    if (value.outcome === 'selection-unverified' && value.selectionReason === 'post-click' ? !validMarriottNativeSelectionEvidence(value.selectionEvidence) : value.selectionEvidence !== null)
        return false;
    return value.outcome === 'site-changed' ? validMarriottDestinationDiagnostic(value.diagnostic) : value.diagnostic === null;
}
