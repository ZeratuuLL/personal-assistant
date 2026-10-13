import { exactKeys } from '../../../protocol.js';
import { distanceScanPolicies, validAttemptCoverage, validCatalogCoverage, type AttemptCoverage } from '../../distance-scan.js';
import { hotelFailures, type HotelBrowserFailure } from '../../protocol.js';
import { validMarriottPriceUrlChange, type MarriottPriceUrlChange, validMarriottPublicQuery, type MarriottPublicQuery } from './query.js';
import { validMarriottRoomName, validMarriottRoomRows } from './room-rates-page.js';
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
// The public hotel brand suffix is not account membership data (in-flight
// e50a232). Only property names use it; all other text keeps safeMarriottText.
export const safeMarriottPropertyName = (value: unknown): value is string => typeof value === 'string' && value.length <= 256 && safeMarriottText(value.replace(/, a Member of Design Hotels(?:™)?$/i, ''), 256);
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
// v39 preserves explicit catalog-price failures and rejects recaptured property drift.
// Stale extensions must fail capability negotiation before opening a provider tab.
export const marriottPublicPriceVersion = 39, marriottPublicPriceLimit = 128 * 1024;
export interface MarriottPublicPriceRequest {
    source: 'marriott';
    profile: string;
    action: 'search-public-prices-v1' | 'search-public-prices-direct-v1';
    query: MarriottPublicQuery;
    maxDistanceKm: number;
    name: string | null;
    brand: string | null;
    rates?: true;
    roomPoints?: true;
}
// Room rates are not parsed yet: every outcome is unverified. `reader-pending` means one
// public landing was reached and captured but the room step did not run; the room-step
// reasons name where it stopped. `rates-unparsed` carries the selected card's changed,
// stable text; `expand-unverified` may carry its unchanged or unstable text.
export const marriottRoomStepReasons = ['header-mismatch', 'controls-unverified', 'points-mode-active', 'tax-toggle-unverified', 'room-missing', 'room-replaced', 'expand-unverified', 'rates-unparsed'] as const;
export const marriottRateReasons = ['cash-not-ready', 'catalog-price-missing', 'result-budget', 'link-not-found', 'link-ambiguous', 'context-changed', 'navigation-unverified', 'no-navigation', 'foreign-landing', 'sign-in-landing', 'landing-unverified', 'reader-pending', ...marriottRoomStepReasons] as const;
export const marriottRateLandingPaths = ['availability-calendar', 'reservation', 'property', 'search-results', 'search', 'sign-in', 'other'] as const;
// Raw public text of the one room card selected before the click; `name` only when that
// card held a single room heading unique on the page, otherwise null and no name is
// claimed. `change` compares the card's own text after the click with before it and is
// capture evidence only, never proof of opened rates or of a quote. Taxes and fees were
// shown; the year is not on the page and comes only from the verified cash search.
export interface MarriottRoomEvidence {
    name: string | null;
    taxes: 'shown';
    year: 'cash-search';
    change: 'changed' | 'unchanged' | 'unstable';
    rows: string[];
    omitted: number;
    observedAt: number;
}
// The room read follows the cash page read inside one request (watchdog under 2 minutes).
export const marriottRoomObservedWindowMs = 305000;
export interface MarriottRatesPart {
    status: 'unverified';
    reason: typeof marriottRateReasons[number];
    landing: {
        pathClass: typeof marriottRateLandingPaths[number];
    } | null;
    room?: MarriottRoomEvidence;
}
export const unverifiedMarriottRates = (reason: typeof marriottRateReasons[number]): MarriottRatesPart => ({ status: 'unverified', reason, landing: null });
// Room points (site points mode on the reached room page). `room` is one reward room card
// with its own unique heading: the proven cash room when present (`cash-room`), otherwise
// the first named reward room (`other-room`, never the cash room's name). A checked
// points box proves the control mode only; rows stay unparsed evidence, never a price.
export const marriottRoomPointsReasons = ['cash-not-ready', 'result-budget', 'rates-not-reached', 'header-mismatch', 'points-control-unverified', 'points-actuation-unverified', 'points-mode-unverified', 'landing-unverified', 'foreign-landing', 'room-missing', 'room-replaced', 'expand-unverified', 'context-changed', 'timeout', 'points-unparsed'] as const;
// Cash room-step outcomes that verified the room page header and taxes first.
export const marriottRoomPageReasons = ['rates-unparsed', 'expand-unverified', 'room-missing', 'room-replaced'] as const;
export interface MarriottRoomPointsEvidence {
    name: string;
    match: 'cash-room' | 'other-room';
    mode: 'points-checked';
    open: 'expanded' | 'already-open';
    change: 'changed' | 'unchanged' | 'unstable';
    rows: string[];
    omitted: number;
    observedAt: number;
}
export interface MarriottRoomPointsPart {
    status: 'unverified';
    reason: typeof marriottRoomPointsReasons[number];
    room?: MarriottRoomPointsEvidence;
}
export const unverifiedMarriottRoomPoints = (reason: typeof marriottRoomPointsReasons[number]): MarriottRoomPointsPart => ({ status: 'unverified', reason });
const roomNameKey = (name: string) => name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
export function validMarriottRoomPointsPart(v: unknown): v is MarriottRoomPointsPart {
    const withRoom = typeof v === 'object' && v !== null && Object.hasOwn(v, 'room');
    if (!exactKeys(v, ['status', 'reason', ...(withRoom ? ['room'] : [])]) || v.status !== 'unverified' || !marriottRoomPointsReasons.includes(v.reason as never))
        return false;
    if (v.reason === 'points-unparsed' && !withRoom || withRoom && !['points-unparsed', 'expand-unverified'].includes(String(v.reason)))
        return false;
    if (!withRoom)
        return true;
    const room = v.room;
    if (!exactKeys(room, ['name', 'match', 'mode', 'open', 'change', 'rows', 'omitted', 'observedAt']) || typeof room.name !== 'string' || !room.name || room.name.length > 160 || /[\x00-\x1f\x7f]/.test(room.name) || !['cash-room', 'other-room'].includes(String(room.match)) || room.mode !== 'points-checked' || !['expanded', 'already-open'].includes(String(room.open)) ||
        !validMarriottRoomRows(room.rows) || !Number.isSafeInteger(room.omitted) || Number(room.omitted) < 0 || Number(room.omitted) > 10000 || !Number.isSafeInteger(room.observedAt) || Number(room.observedAt) <= 0 || Number(room.observedAt) > Date.now())
        return false;
    return v.reason === 'points-unparsed' ? room.change === 'changed' : ['unchanged', 'unstable'].includes(String(room.change));
}
// A finite class of an already-read Marriott landing pathname; nothing else leaves.
export function marriottRateLandingPath(href: string): typeof marriottRateLandingPaths[number] {
    let path: string;
    try {
        path = new URL(href).pathname;
    }
    catch {
        return 'other';
    }
    if (path === '/search/availabilityCalendar.mi')
        return 'availability-calendar';
    if (path === '/search/findHotels.mi')
        return 'search-results';
    if (/sign-?in|log-?in/i.test(path))
        return 'sign-in';
    if (/^\/reservation\//i.test(path))
        return 'reservation';
    if (/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?hotels\//i.test(path))
        return 'property';
    return path.startsWith('/search/') ? 'search' : 'other';
}
export function validMarriottRatesPart(v: unknown): v is MarriottRatesPart {
    const withRoom = typeof v === 'object' && v !== null && Object.hasOwn(v, 'room');
    if (!exactKeys(v, ['status', 'reason', 'landing', ...(withRoom ? ['room'] : [])]) || v.status !== 'unverified' || !marriottRateReasons.includes(v.reason as never))
        return false;
    const landing = v.landing;
    if (landing !== null && (!exactKeys(landing, ['pathClass']) || !marriottRateLandingPaths.includes(landing.pathClass as never)))
        return false;
    // Room evidence always rides on `rates-unparsed` (changed) and may ride on
    // `expand-unverified` (unchanged or unstable); never on any other reason.
    if (v.reason === 'rates-unparsed' && !withRoom || withRoom && !['rates-unparsed', 'expand-unverified'].includes(String(v.reason)))
        return false;
    if (withRoom) {
        const room = v.room;
        if (!exactKeys(room, ['name', 'taxes', 'year', 'change', 'rows', 'omitted', 'observedAt']) || !validMarriottRoomName(room.name) || room.taxes !== 'shown' || room.year !== 'cash-search' || !validMarriottRoomRows(room.rows) || !Number.isSafeInteger(room.omitted) || Number(room.omitted) < 0 || Number(room.omitted) > 10000 || !Number.isSafeInteger(room.observedAt) || Number(room.observedAt) <= 0 || Number(room.observedAt) > Date.now())
            return false;
        if (v.reason === 'rates-unparsed' ? room.change !== 'changed' : !['unchanged', 'unstable'].includes(String(room.change)))
            return false;
    }
    // Only a reached landing has a class; only a reached non-sign-in landing has a capture.
    if (v.reason === 'reader-pending' || marriottRoomStepReasons.includes(v.reason as never))
        return landing !== null && (landing as {
            pathClass: string;
        }).pathClass !== 'sign-in';
    if (v.reason === 'sign-in-landing')
        return landing !== null && (landing as {
            pathClass: string;
        }).pathClass === 'sign-in';
    return landing === null;
}
export type MarriottPublicSelection = MarriottNativeSearchPageResult & {
    optionLabel: string | null;
    choices: string[];
};
export const marriottCardFailures = ['name-missing', 'name-ambiguous', 'rate-ambiguous', 'private-context', 'ancestor-limit', 'invalid-rate'] as const;
export interface MarriottPublicProperty {
    name: string;
    amount: number | null;
    reference: string | null;
    propertyCode: string;
    distanceKm: number;
    sourcePage: number;
}
export interface MarriottPaginationProof {
    from: number;
    to: number;
    total: number;
    page: number;
    terminal: boolean;
    firstDistanceKm: number | null;
    lastDistanceKm: number | null;
}
export type MarriottCatalogStopReason = typeof distanceScanPolicies.marriott.catalogStopReasons[number];
export type MarriottAttemptStopReason = typeof distanceScanPolicies.marriott.attemptStopReasons[number];
export interface MarriottCatalogCoverage {
    catalog:{hotels:number;matching:number;withinDistance:number;distanceUnknown:number;extent:'provider-pagination';stopReason:MarriottCatalogStopReason};
    catalogPrices:{priced:number};
    maxDistanceKm: number;
}
export type MarriottAttemptCoverage = Omit<AttemptCoverage,'stopReason'> & {stopReason:MarriottAttemptStopReason};
export type MarriottDestinationProof = 'verified' | 'missing' | 'ambiguous' | 'mismatch' | 'unsafe';
export const marriottDestinationReadiness = ['not-evaluated', 'absent', 'shape-mismatch', 'hidden', 'context-rejected', 'visible-empty', 'visible', 'ambiguous'] as const;
export interface MarriottPriceReadiness {
    destination: typeof marriottDestinationReadiness[number];
    destinationHint: boolean | null;
    rateHint: boolean | null;
    wait: 'not-needed' | 'hints-ready' | 'expired' | 'context-changed' | 'budget-exhausted';
    waitMs: number;
    passes: 1 | 2;
    window?: 'short' | 'ordinary';
}
export interface MarriottPublicPricePage {
    documentRead?: 'replacement';
    initialResponseStatus?: number | null;
    ratesParsed: boolean;
    readiness: MarriottPriceReadiness;
    status: 'ready' | 'query-unverified' | 'pricing-unavailable' | 'access-denied' | 'challenge' | 'rate-limited' | 'site-changed';
    destinationProof: MarriottDestinationProof | null;
    properties: MarriottPublicProperty[];
    failures: {
        reason: typeof marriottCardFailures[number];
        count: number;
    }[];
    candidateCount: number;
    propertyCount: number;
    pagination: MarriottPaginationProof;
    coverage: MarriottCatalogCoverage;
    observedAt: number;
}
export function marriottPublicStaticShellCandidate(page: MarriottPublicPricePage): boolean {
    const r = page.readiness;
    return page.status === 'query-unverified' && page.destinationProof === 'missing' && !page.ratesParsed && page.candidateCount === 0 && page.propertyCount === 0 && page.properties.length === 0 && page.failures.length === 0 && page.initialResponseStatus !== null && typeof page.initialResponseStatus === 'number' && page.initialResponseStatus >= 200 && page.initialResponseStatus < 300 && r.destination === 'absent' && r.destinationHint === null && r.rateHint === null && r.wait === 'not-needed' && r.waitMs === 0 && r.passes === 1;
}
export function marriottPublicStaticShell(page: MarriottPublicPricePage): boolean {
    const r = page.readiness;
    const noHints = r.destinationHint === false && r.rateHint === false || r.destinationHint === null && r.rateHint === null;
    return page.status === 'query-unverified' && page.destinationProof === 'missing' && !page.ratesParsed && page.candidateCount === 0 && page.propertyCount === 0 && page.properties.length === 0 && page.failures.length === 0 && page.initialResponseStatus !== null && typeof page.initialResponseStatus === 'number' && page.initialResponseStatus >= 200 && page.initialResponseStatus < 300 && r.destination === 'absent' && noHints && r.wait === 'expired' && r.waitMs >= 7000 && r.passes === 2 && r.window === 'short';
}
export const marriottPublicPriceStages = ['initialize', 'open-home', 'initial-document', 'select-execution', 'pre-submit-pin', 'submit-execution', 'default-settle', 'requested-navigation', 'requested-settle', 'direct-navigation', 'direct-settle', 'price-read', 'result-validation', 'cleanup'] as const;
export const marriottDirectSettlingStates = ['pending-navigation', 'document-loading', 'awaiting-stability', 'read-timeout', 'tab-unavailable'] as const;
export interface MarriottDirectSettlingDiagnostic {
    lastState: typeof marriottDirectSettlingStates[number] | null;
}
export const marriottPriceReadPhases = ['pre-pin', 'execution', 'page-invalid', 'post-pin'] as const;
export const marriottPricePinReasons = ['document-unavailable', 'document-not-ready', 'origin-mismatch', 'url-changed', 'script-failed', 'document-changed'] as const;
export type MarriottPricePageRead = Pick<MarriottPublicPricePage, 'status' | 'ratesParsed' | 'candidateCount' | 'propertyCount' | 'readiness' | 'initialResponseStatus' | 'documentRead'>;
export interface MarriottPriceHints {
    state: 'sampled' | 'context-changed';
    destinationHint: boolean;
    rateHint: boolean;
}
export function validMarriottPriceHints(v: unknown): v is MarriottPriceHints {
    return exactKeys(v, ['state', 'destinationHint', 'rateHint']) && ['sampled', 'context-changed'].includes(String(v.state)) && typeof v.destinationHint === 'boolean' && typeof v.rateHint === 'boolean' && (v.state !== 'context-changed' || v.destinationHint === false && v.rateHint === false);
}
export type MarriottPriceInitialRead = MarriottPricePageRead & {
    destinationProof: MarriottDestinationProof | null;
};
export type MarriottPriceExecutionPart = 'initial-snapshot' | 'hints' | 'final-snapshot';
export const marriottInjectionObservations = ['same', 'replaced', 'unavailable', 'budget-unavailable', 'tab-unavailable', 'navigation-pending', 'untrusted-or-query-changed', 'context-changed', 'probe-failed', 'timeout'] as const;
export type MarriottInjectionObservation = typeof marriottInjectionObservations[number];
const responseStatus = (v: unknown) => v === null || Number.isInteger(v) && Number(v) >= 100 && Number(v) <= 599;
const metadataKeys = (v: unknown, keys: string[]) => typeof v === 'object' && v !== null ? [...keys, ...['initialResponseStatus', 'documentRead'].filter(key => Object.hasOwn(v, key))] : keys;
const readinessKeys = (v: unknown) => typeof v === 'object' && v !== null ? [...['destination', 'destinationHint', 'rateHint', 'wait', 'waitMs', 'passes'], ...['window'].filter(key => Object.hasOwn(v, key))] : ['destination', 'destinationHint', 'rateHint', 'wait', 'waitMs', 'passes'];
const validDocumentRead = (v: Record<string, unknown>) => !Object.hasOwn(v, 'documentRead') || v.documentRead === 'replacement';
export interface MarriottPriceReadDiagnostic {
    documentRead?: 'replacement';
    injectionObservation?: MarriottInjectionObservation;
    initialRead: MarriottPriceInitialRead | null;
    executionPart: MarriottPriceExecutionPart | null;
    phase: typeof marriottPriceReadPhases[number];
    reason: typeof marriottPricePinReasons[number] | 'injection-failed' | null;
    pageRead: MarriottPricePageRead | null;
    urlChange: MarriottPriceUrlChange | null;
}
export function validMarriottPricePageRead(v: unknown): v is MarriottPricePageRead {
    if (!exactKeys(v, metadataKeys(v, ['status', 'ratesParsed', 'candidateCount', 'propertyCount', 'readiness'])) || !validDocumentRead(v) || Object.hasOwn(v, 'initialResponseStatus') && !responseStatus(v.initialResponseStatus) || !['ready', 'query-unverified', 'pricing-unavailable', 'access-denied', 'challenge', 'rate-limited', 'site-changed'].includes(String(v.status)) || typeof v.ratesParsed !== 'boolean' || !Number.isSafeInteger(v.candidateCount) || Number(v.candidateCount) < 0 || !Number.isSafeInteger(v.propertyCount) || Number(v.propertyCount) < 0 || Number(v.propertyCount) > Number(v.candidateCount))
        return false;
    const r = v.readiness;
    if (v.documentRead === 'replacement' && (!Object.hasOwn(v, 'initialResponseStatus') || typeof r !== 'object' || r === null || (r as Record<string, unknown>).wait !== 'not-needed' || (r as Record<string, unknown>).passes !== 1))
        return false;
    if (!exactKeys(r, readinessKeys(r)) || !marriottDestinationReadiness.includes(r.destination as any) || ![null, true, false].includes(r.destinationHint as any) || ![null, true, false].includes(r.rateHint as any) || (r.destinationHint === null) !== (r.rateHint === null) || !['not-needed', 'hints-ready', 'expired', 'context-changed', 'budget-exhausted'].includes(String(r.wait)) || !Number.isSafeInteger(r.waitMs) || Number(r.waitMs) < 0 || Number(r.waitMs) > 120000 || ![1, 2].includes(Number(r.passes)) || typeof r.passes !== 'number' || r.passes === 1 && Object.hasOwn(r, 'window') || r.passes === 2 && !['short', 'ordinary'].includes(String(r.window)))
        return false;
    if (r.wait === 'not-needed' && (r.passes !== 1 || r.waitMs !== 0 || r.destinationHint !== null || r.rateHint !== null) || r.wait === 'hints-ready' && (r.passes !== 2 || r.destinationHint !== true || r.rateHint !== true) || ['context-changed', 'budget-exhausted'].includes(String(r.wait)) && r.passes !== 1 || r.wait === 'context-changed' && v.status !== 'site-changed' || r.window === 'short' && (r.wait !== 'expired' || r.destinationHint === true || r.rateHint === true))
        return false;
    if (!v.ratesParsed && (v.candidateCount !== 0 || v.propertyCount !== 0) || ['ready', 'pricing-unavailable'].includes(String(v.status)) !== v.ratesParsed || v.ratesParsed && r.destination !== 'visible' || v.status === 'ready' && Number(v.propertyCount) < 1)
        return false;
    return true;
}
export function validMarriottPriceInitialRead(v: unknown): v is MarriottPriceInitialRead {
    if (!exactKeys(v, metadataKeys(v, ['status', 'ratesParsed', 'candidateCount', 'propertyCount', 'readiness', 'destinationProof'])))
        return false;
    const { destinationProof, ...pageRead } = v;
    if (!validMarriottPricePageRead(pageRead) || Object.hasOwn(v, 'documentRead') || pageRead.readiness.wait !== 'not-needed')
        return false;
    return v.status === 'query-unverified' && destinationProof === 'missing' && ['absent', 'visible-empty'].includes(pageRead.readiness.destination) || v.status === 'pricing-unavailable' && destinationProof === 'verified' && v.ratesParsed === true && v.candidateCount === 0;
}
export function validMarriottPriceReadDiagnostic(v: unknown): v is MarriottPriceReadDiagnostic {
    if (!exactKeys(v, [...['phase', 'reason', 'pageRead', 'urlChange', 'initialRead', 'executionPart'], ...['injectionObservation', 'documentRead'].filter(key => typeof v === 'object' && v !== null && Object.hasOwn(v, key))]) || !validDocumentRead(v) || !marriottPriceReadPhases.includes(v.phase as any) || v.reason !== null && (v.reason === 'injection-failed' ? v.phase !== 'execution' || !marriottInjectionObservations.includes(v.injectionObservation as any) : !['pre-pin', 'post-pin'].includes(String(v.phase)) || !marriottPricePinReasons.includes(v.reason as any)) || Object.hasOwn(v, 'injectionObservation') && v.reason !== 'injection-failed' || v.initialRead !== null && !validMarriottPriceInitialRead(v.initialRead))
        return false;
    if (v.documentRead === 'replacement' && (v.initialRead !== null || v.executionPart !== null && v.executionPart !== 'final-snapshot'))
        return false;
    if (v.phase === 'post-pin') {
        if (v.executionPart !== null || !validMarriottPricePageRead(v.pageRead) || v.pageRead.documentRead !== v.documentRead)
            return false;
    }
    else {
        if (v.pageRead !== null)
            return false;
        if (v.phase === 'pre-pin') {
            if (v.initialRead !== null || v.executionPart !== null)
                return false;
        }
        else if (!['initial-snapshot', 'hints', 'final-snapshot'].includes(String(v.executionPart)) || v.documentRead !== 'replacement' && (v.executionPart === 'initial-snapshot') !== (v.initialRead === null))
            return false;
    }
    return v.reason === 'url-changed' ? validMarriottPriceUrlChange(v.urlChange) : v.urlChange === null;
}
export interface MarriottPublicPriceDiagnostic {
    stage: typeof marriottPublicPriceStages[number];
    directSettling: MarriottDirectSettlingDiagnostic | null;
    priceRead: MarriottPriceReadDiagnostic | null;
    selection: MarriottDestinationDiagnostic | null;
}
export function validMarriottPublicPriceDiagnostic(v: unknown): v is MarriottPublicPriceDiagnostic {
    if (!exactKeys(v, ['stage', 'directSettling', 'priceRead', 'selection']) || !marriottPublicPriceStages.includes(v.stage as any) || v.selection !== null && (v.stage !== 'select-execution' || !validMarriottDestinationDiagnostic(v.selection)))
        return false;
    if (v.priceRead !== null && (v.stage !== 'price-read' || !validMarriottPriceReadDiagnostic(v.priceRead)))
        return false;
    if (v.stage !== 'direct-settle')
        return v.directSettling === null;
    const d = v.directSettling;
    return exactKeys(d, ['lastState']) && (d.lastState === null || marriottDirectSettlingStates.includes(d.lastState as any));
}
export interface MarriottPublicPriceResult {
    kind: 'marriott-public-prices-v1' | 'marriott-public-prices-direct-v1';
    source: 'marriott';
    profile: string;
    query: MarriottPublicQuery;
    status: MarriottPublicPricePage['status'] | 'destination-ambiguous' | 'selection-unverified' | 'browser-required' | 'permission-required' | 'cancelled' | 'timeout' | 'network-error' | 'cleanup-failed';
    resolvedDestination: string | null;
    choices: string[];
    page: MarriottPublicPricePage | null;
    diagnostic: MarriottPublicPriceDiagnostic | null;
    detailScope: { rates: boolean; roomPoints: boolean };
    attempts: MarriottAttemptCoverage;
    details: MarriottPropertyDetail[];
}
export interface MarriottPropertyDetail {
    propertyCode: string;
    rates?: MarriottRatesPart;
    roomPoints?: MarriottRoomPointsPart;
}
export function validMarriottPublicSelection(v: unknown): v is MarriottPublicSelection {
    if (!exactKeys(v, ['outcome', 'diagnostic', 'selectionReason', 'selectionEvidence', 'optionLabel', 'choices']))
        return false;
    const { optionLabel, choices, ...native } = v;
    return validMarriottNativeSearchPageResult(native, 'select') && (optionLabel === null || safeMarriottText(optionLabel, 160)) && Array.isArray(choices) && choices.length <= 12 && choices.every(x => safeMarriottText(x, 160)) && new Set(choices).size === choices.length && (v.outcome !== 'selection-verified' || optionLabel !== null && choices.length === 1 && choices[0] === optionLabel);
}
export function validMarriottPublicPriceRequest(v: unknown): v is MarriottPublicPriceRequest {
    const rates = typeof v === 'object' && v !== null && Object.hasOwn(v, 'rates'), roomPoints = typeof v === 'object' && v !== null && Object.hasOwn(v, 'roomPoints');
    return exactKeys(v, ['source', 'profile', 'action', 'query', 'maxDistanceKm', 'name', 'brand', ...(rates ? ['rates'] : []), ...(roomPoints ? ['roomPoints'] : [])]) && (!rates || v.rates === true) && (!roomPoints || v.roomPoints === true && rates) && v.source === 'marriott' && ['search-public-prices-v1', 'search-public-prices-direct-v1'].includes(String(v.action)) && typeof v.profile === 'string' && /^[a-z0-9_-]{1,32}$/.test(v.profile) && exactKeys(v.query, ['destination', 'checkIn', 'checkOut', 'adults']) && safeMarriottText(v.query.destination, 120) && validMarriottPublicQuery(v.query as unknown as MarriottPublicQuery) && typeof v.maxDistanceKm === 'number' && Number.isFinite(v.maxDistanceKm) && v.maxDistanceKm > 0 && v.maxDistanceKm <= distanceScanPolicies.marriott.maxDistanceKm && (v.name === null || safeMarriottText(v.name, 120)) && (v.brand === null || safeMarriottText(v.brand, 120));
}
export function validMarriottPublicPricePage(v: unknown): v is MarriottPublicPricePage {
    if (!exactKeys(v, metadataKeys(v, ['status', 'destinationProof', 'ratesParsed', 'readiness', 'properties', 'failures', 'candidateCount', 'propertyCount', 'pagination', 'coverage', 'observedAt'])) || !validDocumentRead(v) || Object.hasOwn(v, 'initialResponseStatus') && !responseStatus(v.initialResponseStatus) || !['ready', 'query-unverified', 'pricing-unavailable', 'access-denied', 'challenge', 'rate-limited', 'site-changed'].includes(String(v.status)) || !Array.isArray(v.properties) || !Array.isArray(v.failures) || v.failures.length > marriottCardFailures.length || !Number.isSafeInteger(v.candidateCount) || Number(v.candidateCount) < 0 || !Number.isSafeInteger(v.propertyCount) || Number(v.propertyCount) < 0 || Number(v.propertyCount) > Number(v.candidateCount) || !Number.isSafeInteger(v.observedAt) || Number(v.observedAt) <= 0)
        return false;
    if (v.destinationProof !== null && !['verified', 'missing', 'ambiguous', 'mismatch', 'unsafe'].includes(String(v.destinationProof)) || ['ready', 'pricing-unavailable'].includes(String(v.status)) && v.destinationProof !== 'verified' || v.destinationProof !== null && v.destinationProof !== 'verified' && v.status !== 'query-unverified')
        return false;
    const r = v.readiness;
    if (v.documentRead === 'replacement' && (!Object.hasOwn(v, 'initialResponseStatus') || typeof r !== 'object' || r === null || (r as Record<string, unknown>).wait !== 'not-needed' || (r as Record<string, unknown>).passes !== 1))
        return false;
    if (typeof v.ratesParsed !== 'boolean' || !exactKeys(r, readinessKeys(r)) || !marriottDestinationReadiness.includes(r.destination as any) || ![null, true, false].includes(r.destinationHint as any) || ![null, true, false].includes(r.rateHint as any) || !['not-needed', 'hints-ready', 'expired', 'context-changed', 'budget-exhausted'].includes(String(r.wait)) || !Number.isSafeInteger(r.waitMs) || Number(r.waitMs) < 0 || Number(r.waitMs) > 120000 || ![1, 2].includes(Number(r.passes)) || typeof r.passes !== 'number' || r.passes === 1 && Object.hasOwn(r, 'window') || r.passes === 2 && !['short', 'ordinary'].includes(String(r.window)))
        return false;
    if (r.wait === 'not-needed' && (r.passes !== 1 || r.waitMs !== 0 || r.destinationHint !== null || r.rateHint !== null) || r.wait === 'hints-ready' && (r.passes !== 2 || r.destinationHint !== true || r.rateHint !== true) || r.window === 'short' && (r.wait !== 'expired' || r.destinationHint === true || r.rateHint === true))
        return false;
    const pagination = v.pagination as Record<string, unknown>, coverage = v.coverage as Record<string, unknown>;
    if (!exactKeys(pagination, ['from', 'to', 'total', 'page', 'terminal', 'firstDistanceKm', 'lastDistanceKm']) || ![pagination.from, pagination.to, pagination.total, pagination.page].every(Number.isSafeInteger) || Number(pagination.from) < 0 || Number(pagination.to) < Number(pagination.from) || Number(pagination.total) < Number(pagination.to) || Number(pagination.page) < 0 || typeof pagination.terminal !== 'boolean' || ![pagination.firstDistanceKm, pagination.lastDistanceKm].every(value => value === null || typeof value === 'number' && Number.isFinite(value) && value >= 0) || pagination.firstDistanceKm === null !== (pagination.lastDistanceKm === null) || pagination.firstDistanceKm !== null && Number(pagination.firstDistanceKm) > Number(pagination.lastDistanceKm))
        return false;
    if (!exactKeys(coverage,['catalog','catalogPrices','maxDistanceKm']) || !exactKeys(coverage.catalog,['hotels','matching','withinDistance','distanceUnknown','extent','stopReason']) || !exactKeys(coverage.catalogPrices,['priced']) || !validCatalogCoverage(coverage.catalog as any,distanceScanPolicies.marriott) || !Number.isFinite(coverage.maxDistanceKm) || Number(coverage.maxDistanceKm)<=0 || Number(coverage.maxDistanceKm)>distanceScanPolicies.marriott.maxDistanceKm || !Number.isSafeInteger(coverage.catalogPrices.priced) || Number(coverage.catalogPrices.priced)<0 || Number(coverage.catalogPrices.priced)>Number(coverage.catalog.withinDistance))
        return false;
    if (pagination.total !== coverage.catalog.hotels)
        return false;
    if (!v.ratesParsed && (v.candidateCount !== 0 || v.propertyCount !== 0 || v.properties.length !== 0 || v.failures.length !== 0) || ['ready', 'pricing-unavailable'].includes(String(v.status)) && !v.ratesParsed || v.ratesParsed && (v.destinationProof !== 'verified' || r.destination !== 'visible'))
        return false;
    if (v.destinationProof === 'verified' && r.destination !== 'visible' || v.destinationProof === 'ambiguous' && r.destination !== 'ambiguous' || v.destinationProof === 'missing' && !['absent', 'shape-mismatch', 'hidden', 'context-rejected', 'visible-empty'].includes(String(r.destination)))
        return false;
    if (v.ratesParsed && !['ready', 'pricing-unavailable'].includes(String(v.status)) || (r.destinationHint === null) !== (r.rateHint === null) || r.wait === 'context-changed' && v.status !== 'site-changed' || ['context-changed', 'budget-exhausted'].includes(String(r.wait)) && r.passes !== 1)
        return false;
    const names = new Set<string>(), reasons = new Set<string>();
    for (const h of v.properties) {
        if (!exactKeys(h, ['name', 'amount', 'reference', 'propertyCode', 'distanceKm', 'sourcePage']) || !safeMarriottPropertyName(h.name) || names.has(h.name) || h.amount !== null && (typeof h.amount !== 'number' || !Number.isFinite(h.amount) || h.amount <= 0 || h.amount > 100000) || (h.amount === null ? h.reference !== null : h.reference !== 'https://www.marriott.com/search/availabilityCalendar.mi') || typeof h.propertyCode !== 'string' || !/^[A-Z0-9]{3,10}$/.test(h.propertyCode) || typeof h.distanceKm !== 'number' || !Number.isFinite(h.distanceKm) || h.distanceKm < 0 || h.distanceKm > Number(coverage.maxDistanceKm) || !Number.isSafeInteger(h.sourcePage) || Number(h.sourcePage) < 1)
            return false;
        names.add(h.name);
    }
    for (const f of v.failures) {
        if (!exactKeys(f, ['reason', 'count']) || !marriottCardFailures.includes(f.reason as any) || reasons.has(String(f.reason)) || !Number.isSafeInteger(f.count) || Number(f.count) <= 0)
            return false;
        reasons.add(String(f.reason));
    }
    const properties = v.properties as MarriottPublicProperty[];
    const statusMatchesCoverage = v.status === 'ready' || properties.length === 0 && (v.status !== 'pricing-unavailable' || coverage.catalog.stopReason === 'completed');
    return statusMatchesCoverage && properties.filter(h => h.amount !== null).length === coverage.catalogPrices.priced && properties.length === coverage.catalog.withinDistance && properties.length <= Number(v.propertyCount) && properties.every((h, i) => i === 0 || properties[i - 1]!.distanceKm <= h.distanceKm) && new Set(properties.map(h => h.propertyCode)).size === properties.length && new TextEncoder().encode(JSON.stringify(v)).length <= marriottPublicPriceLimit;
}
export function emptyMarriottPublicPrices(req: MarriottPublicPriceRequest, status: MarriottPublicPriceResult['status']): MarriottPublicPriceResult { return { kind: req.action === 'search-public-prices-direct-v1' ? 'marriott-public-prices-direct-v1' : 'marriott-public-prices-v1', source: 'marriott', profile: req.profile, query: req.query, status, resolvedDestination: null, choices: [], page: null, diagnostic: null, detailScope: { rates: req.rates === true, roomPoints: req.roomPoints === true }, attempts:{attempted:0,noVerifiedPrice:0,failed:0,stopReason:'completed'}, details: [] }; }
export function marriottPublicPricesMatch(v: unknown, req: MarriottPublicPriceRequest): v is MarriottPublicPriceResult {
    if (!validMarriottPublicPriceRequest(req) || !exactKeys(v, ['kind', 'source', 'profile', 'query', 'status', 'resolvedDestination', 'choices', 'page', 'diagnostic', 'detailScope', 'attempts', 'details']) || v.kind !== (req.action === 'search-public-prices-direct-v1' ? 'marriott-public-prices-direct-v1' : 'marriott-public-prices-v1') || v.source !== req.source || v.profile !== req.profile || JSON.stringify(v.query) !== JSON.stringify(req.query) || !exactKeys(v.detailScope, ['rates', 'roomPoints']) || v.detailScope.rates !== (req.rates === true) || v.detailScope.roomPoints !== (req.roomPoints === true) || !['ready', 'query-unverified', 'pricing-unavailable', 'access-denied', 'challenge', 'rate-limited', 'site-changed', 'destination-ambiguous', 'selection-unverified', 'browser-required', 'permission-required', 'cancelled', 'timeout', 'network-error', 'cleanup-failed'].includes(String(v.status)) || v.resolvedDestination !== null && !safeMarriottText(v.resolvedDestination, 160) || !Array.isArray(v.choices) || v.choices.length > 12 || v.choices.some(x => !safeMarriottText(x, 160)) || new Set(v.choices).size !== v.choices.length || v.page !== null && !validMarriottPublicPricePage(v.page) || !Array.isArray(v.details))
        return false;
    const selectedCount=v.page?.coverage.catalog.withinDistance??0,attempts=v.attempts as MarriottAttemptCoverage;
    if(!validAttemptCoverage(attempts,selectedCount,distanceScanPolicies.marriott))return false;
    if(!req.rates&&attempts.stopReason!==(selectedCount?'not-requested':'completed'))return false;
    if (v.diagnostic !== null && !validMarriottPublicPriceDiagnostic(v.diagnostic) || v.status === 'ready' && v.diagnostic !== null)
        return false;
    if (v.page !== null && v.diagnostic !== null && v.diagnostic.priceRead !== null)
        return false;
    if (req.action === 'search-public-prices-v1' && v.diagnostic !== null && ['direct-navigation', 'direct-settle'].includes((v.diagnostic as MarriottPublicPriceDiagnostic).stage))
        return false;
    if (req.action !== 'search-public-prices-direct-v1' && (v.page?.documentRead !== undefined || v.diagnostic?.priceRead?.documentRead !== undefined))
        return false;
    if (v.status === 'destination-ambiguous' && v.choices.length === 0)
        return false;
    if (req.action === 'search-public-prices-direct-v1' && (v.resolvedDestination !== null || v.choices.length !== 0 || ['destination-ambiguous', 'selection-unverified'].includes(String(v.status))))
        return false;
    if (v.status === 'ready' && ((req.action === 'search-public-prices-v1' && v.resolvedDestination === null) || v.page === null || v.page.status !== 'ready'))
        return false;
    if (v.page !== null && v.page.status !== v.status || v.status !== 'destination-ambiguous' && v.choices.length !== 0)
        return false;
    const selected = v.page?.properties ?? [], propertyByCode = new Map(selected.map((property: MarriottPublicProperty) => [property.propertyCode, property])), codes = new Set(propertyByCode.keys());
    if (v.details.length !== selected.length || new Set(v.details.map((d: MarriottPropertyDetail) => d.propertyCode)).size !== v.details.length || v.details.some((d: MarriottPropertyDetail) => !exactKeys(d, ['propertyCode', ...(req.rates ? ['rates'] : []), ...(req.roomPoints ? ['roomPoints'] : [])]) || !codes.has(d.propertyCode)))
        return false;
    for (const detail of v.details as MarriottPropertyDetail[]) {
      if (req.rates && !validMarriottRatesPart(detail.rates)) return false;
      if (req.rates) {
        const property = propertyByCode.get(detail.propertyCode)!, reason = detail.rates!.reason;
        if (property.amount === null ? !['cash-not-ready', 'catalog-price-missing'].includes(reason) : reason === 'catalog-price-missing')
            return false;
      }
      const roomRead = detail.rates?.room;
      if (roomRead && (!v.page || roomRead.observedAt < v.page.observedAt || roomRead.observedAt > v.page.observedAt + marriottRoomObservedWindowMs)) return false;
      if (req.roomPoints) {
        // Room points run only after ready cash and only on a room page the cash step reached.
        const part = detail.roomPoints, ratesPart = detail.rates as MarriottRatesPart;
        if (!validMarriottRoomPointsPart(part))
            return false;
        // A distance-selected property can remain deliberately unattempted when the
        // finite search budget expires. Both requested detail scopes must preserve
        // that state explicitly instead of pretending either reader ran.
        if (ratesPart.reason === 'cash-not-ready') {
            if (part.reason !== 'cash-not-ready')
                return false;
            continue;
        }
        if (ratesPart.reason === 'result-budget') {
            if (part.reason !== 'result-budget')
                return false;
            continue;
        }
        const reached = marriottRoomPageReasons.includes(ratesPart.reason as never);
        if (v.status === 'ready' && reached === (part.reason === 'rates-not-reached'))
            return false;
        if (part.room) {
            const page = v.page as MarriottPublicPricePage | null, after = ratesPart.room?.observedAt ?? page?.observedAt, cashName = ratesPart.room?.name ?? null;
            if (!page || after === undefined || part.room.observedAt < after || part.room.observedAt > page.observedAt + marriottRoomObservedWindowMs)
                return false;
            // `cash-room` is exactly the proven cash room; `other-room` is never named like it.
            if (part.room.match === 'cash-room' ? cashName === null || roomNameKey(cashName) !== roomNameKey(part.room.name) : cashName !== null && roomNameKey(cashName) === roomNameKey(part.room.name))
                return false;
        }
      }
    }
    const attemptedDetails = req.rates ? (v.details as MarriottPropertyDetail[]).filter(detail => detail.rates?.reason !== 'cash-not-ready').length : 0;
    if (attemptedDetails !== attempts.attempted)
        return false;
    const resultBudgetFailures = req.rates ? (v.details as MarriottPropertyDetail[]).filter(detail => detail.rates?.reason === 'result-budget').length : 0;
    if (resultBudgetFailures !== attempts.failed || attempts.noVerifiedPrice!==attemptedDetails-resultBudgetFailures)
        return false;
    return new TextEncoder().encode(JSON.stringify(v)).length <= marriottPublicPriceLimit;
}
