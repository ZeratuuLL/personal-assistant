import type {Handle, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {validHiltonNativePriceInput, type HiltonNativePriceInput, type HiltonNativePriceResult, type HiltonNativePriceQuote, type HiltonNativePriceStrategy, type HiltonNativePriceStatus, type HiltonNativePricePhase, type HiltonNativePriceReason, type HiltonNativeValidationReason, type HiltonNativeValidationEvidence} from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {hiltonReadDocuments} from './requests.js';
import {at, factOf, identityOf, rebuildTree, rootKind, truncated, type ConnectorOperation as HiltonOperation, type Observation} from '../connector-observation.js';
import {hiltonListedRateCap, hiltonRateType, type HiltonHotelListing, type HiltonListedRate} from './listing.js';

export const hiltonPriceRequestCap = 60;
/** Live (bbb50f2, lanes 3): every Hilton pricing fetch reserved the endpoint default 2 MiB body
 * (plus 32 KiB) of the operation's fixed 8 MiB budget while in flight, next to the command bytes
 * the session retains for the whole operation; three lanes then hit `buffer-exhausted` at about
 * 430 calls. Observed bodies are small (availability <= 17 room types, rooms <= 5 rates on one
 * room type, payment one rate with <= 302 points increments: projections of about 30 KiB), so
 * the registry's own Hilton guest bound is ample and three in flight reserve under 1 MiB. */
export const hiltonPricingBodyBytes = 262144;
/** The connector's pricing slot of a document (its cache-id selection) lives no longer than the
 * deadline of the fetch that opened it. Live, a hotel's pricing spanned up to 15 s sequentially and
 * longer with lanes, so with the 15 s per-request allowance its last fetches were refused
 * `unauthorized-endpoint`. The opening fetch therefore asks for the endpoint's maximum (30 s); the
 * wait is a bound only, never a delay. */
export const hiltonPricingSlotMs = 30000;
/** Hotels 1.0 all-rates listing: a hotel's room-rate reads (one per fit room type and payment
 * kind; live 2026-10-20: 4–16 room types per hotel) are dispatched this many at a time, each still
 * through the search's in-flight gate, so a hotel's reads fit its pricing slot. */
export const hiltonRoomReadsInFlight = 3;
/** Room-rate reads after a hotel's first start only within this time from the document's first
 * pricing fetch, so the payment reads that follow (live: about 0.8 s each, p90 1.5 s) still fit the
 * pricing slot's lifetime. Room types not read in time are reported as not read, never as empty. */
export const hiltonRoomReadWindowMs = hiltonPricingSlotMs - 10000;
/** Pricing calls kept free of the per-hotel cap for the payment reads (at most six per hotel). */
export const hiltonPaymentReserve = 6;
/** Per-property pricing: line-for-line port of hiltonNativePrices (search-page.ts)
 * onto fetch.read observations. The three reads are `hilton.availability`,
 * `hilton.rooms` and `hilton.payment`; guest id, cache id and request metadata are
 * bound by the connector. Page facts replace the page-side cookie and heading reads. */
/** `seen` (B3-H live) records, value-free, only what the engine observed around an
 * `unauthorized-endpoint` pricing fetch; it names no refusing side or cause. `fetch` is `first-fetch`
 * when no earlier pricing fetch on this document returned, else `after-fetch`. `metadata` is the
 * guest-metadata state the native-metadata read showed after the refusal (`metadata-ok` or
 * `metadata-unusable`), absent when that read failed. That read is later than the refusal and does
 * not show the page configuration or whether the page capture ran. */
export interface HiltonPricingSeen {fetch: 'first-fetch' | 'after-fetch'; metadata?: 'metadata-ok' | 'metadata-unusable'}
export interface HiltonPricingTrace {at?: string; code?: string; seen?: HiltonPricingSeen}
type Pause = (ms: number, signal: AbortSignal) => Promise<void>;
type TabState = Results<'tab.state'>;
/** B3-H: the owned tab that shows the priced document, the pause used while Chrome catches up,
 * and the pricing calls an earlier attempt for this hotel already spent from the 60-request cap.
 * The search engine always supplies it; without it no pre-fetch document read is made. */
export interface HiltonPricingContext {tab: Handle & {kind: 'tab'}; pause: Pause; spent?: number;
    /** Dispatch the independent strategy chains (cash refundable, cash non-refundable, points) together
     * instead of one after another. Off until the connector runs one document's reads concurrently
     * (extension-needed.md); the outcome is the sequential one either way. */
    concurrent?: boolean;
    /** Receives the hotel's listed rates when its pricing completes (or times out with its quotes). */
    listing?: {value?: HiltonHotelListing};
    /** The room-rate read window (default `hiltonRoomReadWindowMs`). */
    roomReadWindowMs?: number}
/** B3-H: a failed release. It is terminal: it crosses the pricing result boundary unchanged, so
 * no earlier fetch diagnostic can turn it into a retry. */
export class HiltonReleaseFailure extends Error {
    constructor(readonly code: string) { super('release-failed'); }
}
/** B3-H: retire one private result once its last local consumer has finished. A failure stops
 * further work (a cancellation stays a cancellation). */
export const releaseResult = async (op: HiltonOperation, result: Handle & {kind: 'private-result'}): Promise<void> => {
    try { await op.call('private.release', {result}); }
    catch (error) {
        if (error instanceof ConnectorError && error.code === 'cancelled') throw error;
        throw new HiltonReleaseFailure(error instanceof ConnectorError ? error.code : 'internal-error');
    }
};
/** The outcome of reading the pinned document: `ok` only with exact-document evidence. */
export interface PinnedDocumentCheck {ok: boolean; reason?: 'absent' | 'different'; state?: TabState}
/** B3-H settling rule (A1): a bounded read-only ready/same probe of the exact pinned document.
 * Success needs complete evidence from that document with an interactive or complete DOM,
 * replied before `end`. A `document-changed` refusal is pending only while `tab.state` shows no
 * document or the pinned one; a different document stops. A probe that timed out is no evidence
 * and polling goes on. Every other refusal is thrown. Each
 * probe, state read and pause is clamped to `end`; nothing renews it, and polling never repeats a
 * fetch, action or navigation. An absent document is never evidence of the same document. */
export async function probePinnedDocument(op: HiltonOperation, tab: Handle & {kind: 'tab'}, document: Handle & {kind: 'document'}, end: number, pause: Pause): Promise<PinnedDocumentCheck> {
    let state: TabState | undefined;
    const left = () => end - Date.now();
    while (left() > 0) {
        try {
            const probe = await op.call('document.probe', {document, facts: ['document.same', 'document.ready']}, {timeoutMs: Math.max(1, Math.min(2500, left()))});
            if (left() <= 0) break; // A reply at or after the cutoff is not accepted.
            const fact = (id: string) => probe.facts.find(f => f.id === id)?.value;
            if (probe.complete && fact('document.same') === 'true' && ['interactive', 'complete'].includes(String(fact('document.ready')))) return {ok: true};
        } catch (error) {
            // Live (lanes 3): a busy page let single probes miss their 2.5 s reply bound. A timed-out
            // read-only probe is no evidence either way; polling goes on inside the same window.
            const missed = error instanceof ConnectorError && error.code === 'timeout' && !op.signal.aborted;
            if (!missed && (!(error instanceof ConnectorError) || error.code !== 'document-changed')) throw error;
            if (!missed) {
                if (left() <= 0) break; // An exhausted window starts no state read.
                state = await op.call('tab.state', {tab}, {timeoutMs: Math.max(1, Math.min(2500, left()))});
                if (state.document && state.document.id !== document.id) return {ok: false, reason: 'different', state};
            }
        }
        if (left() <= 0) break;
        await pause(Math.max(1, Math.min(250, left())), op.signal);
    }
    return {ok: false, reason: 'absent', ...state ? {state} : {}};
}
export async function hiltonConnectorPrices(op: HiltonOperation, document: Handle & {kind: 'document'}, salt: string, rawInput: HiltonNativePriceInput, trace?: HiltonPricingTrace, context?: HiltonPricingContext): Promise<HiltonNativePriceResult> {
    let input = rawInput;
    let phase: HiltonNativePricePhase = 'validation', requestCount = 0, cacheOrigin: HiltonNativePriceResult['cacheOrigin'] = null;
    let quotes: HiltonNativePriceQuote[] = [];
    // The strategy chains (see `chain`): the last one whose quotes count, and the running sequential one.
    let reached = -1, active: {phase: HiltonNativePricePhase} | undefined, sinksOf: () => HiltonNativePriceQuote[] = () => [];
    const coverage: HiltonNativePriceResult['coverage'] = [];
    const reasons: HiltonNativePriceReason[] = ['response-metadata', 'malformed-json', 'malformed-envelope', 'graphql-errors', 'property-echo'];
    const structuralReasons: HiltonNativePriceReason[] = ['shop-avail-missing', 'shop-avail-type', 'currency-missing', 'currency-mismatch', 'room-types-missing', 'room-types-type', 'room-types-count', 'room-type-mismatch', 'room-rates-type'];
    const finish = (status: HiltonNativePriceStatus, reason?: HiltonNativePriceReason): HiltonNativePriceResult => {
        const result: HiltonNativePriceResult = {status, phase, requestCount, cacheOrigin, quotes, coverage, ...reason ? {reason} : {}};
        if (JSON.stringify(result).length > 65536) {
            result.status = 'oversized';
            delete result.reason;
            result.quotes = [];
            result.coverage = coverage.map(({strategy, status}) => ({strategy, status: status === 'quoted' ? 'unverified' : status}));
        }
        return result;
    };
    const fail = (status: HiltonNativePriceStatus, reason?: HiltonNativePriceReason): never => { throw {nativePriceFailure: status, ...reason ? {nativePriceReason: reason} : {}}; };
    const obj = (v: unknown): Record<string, any> | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : null;
    const int = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
    const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
    const code = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(v) && !/[0-9]{8,}/.test(v);
    if (!validHiltonNativePriceInput(input)) return finish('invalid-input');
    input = JSON.parse(JSON.stringify(input)) as HiltonNativePriceInput;
    const requested: HiltonNativePriceStrategy[] = [...input.payments.includes('cash') ? ['cash-refundable', 'cash-nonrefundable'] as const : [], ...input.payments.includes('points') ? ['points'] as const : [], ...input.payments.includes('cash_points') ? ['cash_points'] as const : []];
    for (const strategy of requested) coverage.push({strategy, status: 'unverified'});
    let exponent: number;
    try {
        exponent = new Intl.NumberFormat('en', {style: 'currency', currency: input.currency}).resolvedOptions().maximumFractionDigits!;
        if (!int(exponent, 0, 4)) throw Error();
    } catch { return finish('invalid-input'); }
    const deadline = Date.now() + (input.timeoutMs ?? 120000);
    const publicText = (v: unknown, max = 512): string | null => {
        if (typeof v !== 'string') return null;
        const s = v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        if (!s || s.length > max || /[\u0000-\u001f\u007f]/.test(s) || /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/.test(s) || /\b\d{8,}\b/.test(s)) return null;
        return s;
    };
    // Heading evidence uses the registered page facts; a rate-limit heading without a
    // following 429 is not detected (accepted, P-H-1 disposition).
    // B3-H: the metadata observation is released once its facts are read; a release failure stops.
    // B3-H live: each read also returns the guest-metadata state it showed (null: not read), so
    // concurrent strategy chains never see each other's state.
    const refusal = async (): Promise<{found: HiltonNativePriceStatus | null; metadataUsable: boolean | null}> => {
        let read: Observation;
        try { read = await op.call('sdk.read', {document, operation: 'hilton.native-metadata', salt}, {timeoutMs: Math.max(1, Math.min(11500, deadline - Date.now()))}); }
        catch { return {found: null, metadataUsable: null}; }
        const value = (id: string) => read.facts.find(f => f.id === id)?.value;
        const metadataUsable = value('metadata.envelope') === 'valid' && value('metadata.token-kind') === 'user' && value('metadata.corporate') === 'false' && value('metadata.guest-valid') === 'true';
        const found = value('page.refusal') === 'true' ? 'access-denied' : value('page.challenge') === 'true' ? 'challenge' : null;
        await releaseResult(op, read.result);
        return {found, metadataUsable};
    };
    const continuity = async () => {
        const {found} = await refusal();
        if (found) fail(found);
    };
    /** One strategy chain: its index in the sequential order, its own phase and fetch trace. */
    type Branch = {index: number; phase: HiltonNativePricePhase; trace: HiltonPricingTrace};
    const concurrent = context?.concurrent === true;
    /** A later chain stopped because an earlier one already failed; never the reported outcome. */
    const halted = {halted: true};
    let haltAt = Infinity;
    // Concurrent chains: the first pricing fetch on this document selects its cache id alone.
    let opened = false, opening: Promise<void> | undefined;
    const failureOf = (error: unknown): never => {
        if (obj(error)?.nativePriceFailure) throw error;
        const codeOf = error instanceof ConnectorError ? error.code : 'internal-error';
        if (codeOf === 'cancelled') throw error;
        if (codeOf === 'redirect-refused') return fail('query-unverified', 'response-metadata');
        return fail(['timeout', 'admission-timeout'].includes(codeOf) ? 'timeout' : codeOf === 'network-error' ? 'network-error' : codeOf === 'oversized' ? 'oversized' : codeOf === 'access-denied' ? 'access-denied' : codeOf === 'rate-limited' ? 'rate-limited' : 'site-changed');
    };
    // The listed rates of the reads made so far (set once the reads exist).
    let listed: (() => HiltonHotelListing) | undefined;
    try {
        phase = 'configuration';
        await continuity();
        phase = 'session';
        // B3-H live: pricing fetches on this document that returned.
        let returned = 0;
        // When this document's first pricing fetch (the one that opens its pricing slot) was sent.
        let firstSentAt: number | undefined;
        // The pinned-document probe in flight, shared by reads that start meanwhile.
        let probing: Promise<PinnedDocumentCheck> | undefined;
        const request = async (b: Branch, kind: 'availability' | 'rooms' | 'payment', variables: Record<string, unknown>): Promise<Record<string, any>> => {
            if (b.index > haltAt) throw halted;
            let opener: (() => void) | undefined;
            if (concurrent && !opened) {
                if (opening) while (!opened) await opening;
                else { let open!: () => void; opening = new Promise<void>(resolve => { open = resolve; }); opener = () => { opened = true; open(); }; }
            }
            try { return await dispatch(b, kind, variables); } finally { opener?.(); }
        };
        const dispatch = async (b: Branch, kind: 'availability' | 'rooms' | 'payment', variables: Record<string, unknown>): Promise<Record<string, any>> => {
            const trace = b.trace;
            // The cap counts every pricing call this hotel made, including an earlier attempt's.
            if (requestCount + (context?.spent ?? 0) >= hiltonPriceRequestCap || Date.now() >= deadline) fail('timeout');
            // B3-H: inside this request's 15 s allowance, read the pinned document until Chrome
            // agrees with the href a preceding capture accepted; the fetch gets the time left.
            const end = Date.now() + Math.min(15000, Math.max(1, deadline - Date.now()));
            let observation: Observation, sent = false;
            try {
                // Live (e364763, 3 lanes x 3 room reads): concurrent reads of one document each probed it,
                // three probes at once on an already busy page, and those probes missed their 2.5 s reply
                // bound. Reads that start while a probe of this document is in flight share its outcome.
                if (context && !(await (probing ??= probePinnedDocument(op, context.tab, document, end, context.pause).finally(() => { probing = undefined; }))).ok) throw new ConnectorError('document-changed');
                // An allowance the settle used up is never turned into a new one: no fetch is sent.
                const remaining = end - Date.now();
                if (remaining <= 0) throw new ConnectorError('timeout');
                // The document's first pricing fetch opens its pricing slot: it gets the slot's lifetime.
                const timeoutMs = requestCount === 0 ? Math.max(remaining, Math.min(hiltonPricingSlotMs, deadline - Date.now())) : remaining;
                if (requestCount === 0) firstSentAt = Date.now();
                requestCount++; sent = true;
                observation = await op.call('fetch.read', {document, endpoint: `hilton.${kind}`, query: hiltonReadDocuments[`hilton.${kind}`], input: variables, salt, maxBodyBytes: hiltonPricingBodyBytes}, {timeoutMs});
                returned++;
            } catch (error) {
                if (error instanceof ConnectorError && error.code === 'cancelled') throw error;
                if (trace) { trace.at = 'fetch-' + kind; trace.code = error instanceof ConnectorError ? error.code : 'internal-error'; delete trace.seen; }
                const {found, metadataUsable} = await refusal();
                if (found) fail(found);
                if (trace && sent && trace.code === 'unauthorized-endpoint') trace.seen = {fetch: returned === 0 ? 'first-fetch' : 'after-fetch', ...metadataUsable === null ? {} : {metadata: metadataUsable ? 'metadata-ok' : 'metadata-unusable'}};
                return failureOf(error);
            }
            // B3-H: no registered private source-to-sink consumer reads a pricing capture (the engine
            // sends no privateInputs), so the response is released once it is parsed, on every path.
            try { return interpret(observation); } finally { await releaseResult(op, observation.result); }
        };
        const interpret = (observation: Observation): Record<string, any> => {
            const status = factOf(observation, 'http.status');
            if (status !== 200) fail(status === 401 ? 'session-required' : status === 403 ? 'access-denied' : status === 429 ? 'rate-limited' : 'network-error');
            const meta = identityOf(observation, 'hilton.metadata');
            if (factOf(observation, 'metadata.before-after-equal') === 'different' || factOf(observation, 'metadata.user-token') === 'false' || factOf(observation, 'metadata.non-corporate') === 'false' || meta?.shape === 'conflict' || meta?.shape === 'invalid') fail('account-changed');
            const origin = factOf(observation, 'cache.origin');
            if (origin === 'existing' || origin === 'ephemeral') cacheOrigin = origin;
            if (truncated(observation)) fail('oversized');
            if (factOf(observation, 'response.complete') === 'false') fail('query-unverified', 'response-metadata');
            if (factOf(observation, 'response.json') !== 'true') fail('query-unverified', 'response-metadata');
            if (rootKind(observation) !== 'object') fail('query-unverified', 'malformed-envelope');
            const shape = factOf(observation, 'graphql.errors-shape');
            if (shape !== 'absent' && shape !== 'array') fail('query-unverified', 'malformed-envelope');
            const denial = factOf(observation, 'graphql.error-status');
            if (denial === 401) fail('session-required');
            if (denial === 403) fail('access-denied');
            if (denial === 429) fail('rate-limited');
            if (factOf(observation, 'graphql.errors') === 'true') fail('query-unverified', 'graphql-errors');
            const hotel = obj(at(rebuildTree(observation), ['data', 'hotel']));
            if (!hotel || hotel.ctyhocn !== input.ctyhocn) fail('query-unverified', 'property-echo');
            return hotel!;
        };
        const shopShape = (value: unknown, deferMissingCurrency = false): {
            shop: Record<string, any> & { roomTypes: unknown[] };
            currencyVerified: boolean;
        } => {
            if (value === undefined || value === null)
                return fail('query-unverified', 'shop-avail-missing');
            const shop = obj(value);
            if (!shop)
                return fail('query-unverified', 'shop-avail-type');
            const currencyMissing = shop.currencyCode === undefined || shop.currencyCode === null;
            if (!currencyMissing && shop.currencyCode !== input.currency)
                return fail('query-unverified', 'currency-mismatch');
            // getShopAvail may omit currencyCode. An exact empty room list contains no
            // monetary value and can close as unavailable; nonempty candidates may be
            // used only to reach a later getRoomRates/payment response that independently
            // echoes the requested currency. Missing or malformed roomTypes proves neither.
            if (currencyMissing && (!deferMissingCurrency || !Array.isArray(shop.roomTypes)))
                return fail('query-unverified', 'currency-missing');
            if (shop.roomTypes === undefined || shop.roomTypes === null)
                return fail('query-unverified', 'room-types-missing');
            if (!Array.isArray(shop.roomTypes))
                return fail('query-unverified', 'room-types-type');
            return { shop: shop as Record<string, any> & { roomTypes: unknown[] }, currencyVerified: !currencyMissing };
        };
        const specialRates = (award: boolean) => ({ hhonors: award });
        type Selection = {
            roomTypeCode: string;
            ratePlanCode: string;
            roomTypeName: string;
            ratePlanName: string;
            adults: number;
            childAges: number[];
            pamIncrementIndex: number | null;
            candidateRefundable: boolean | null;
            awardPoints: number | null;
            redemptionType: string | null;
            expectedPoints: number | null;
            retailCodes: string[];
            retailOverflow: boolean;
            /** The listed `rateAmount` of a cash candidate (null for awards). */
            rateAmount: number | null;
        };
        const tuple = (r: Selection, payment: boolean) => ({ numAdults: r.adults, numChildren: r.childAges.length, ratePlanCode: r.ratePlanCode, roomTypeCode: r.roomTypeCode, adjoiningRoom: false, addOns: null, ...payment ? { pamIncrementIndex: r.pamIncrementIndex, childAges: null } : {} });
        const occupancy = input.occupancy[0]!;
        const variables = (award: boolean) => ({ arrivalDate: input.checkIn, departureDate: input.checkOut, ctyhocn: input.ctyhocn, language: 'en', numAdults: occupancy.adults, numChildren: 0, numRooms: 1, displayCurrency: input.currency, specialRates: specialRates(award), knownGuest: true, modifyingReservation: false, childAges: null, adjoiningRoomStay: false });
        const retail = (r: Record<string, any>) => obj(r.ratePlan)?.confidentialRates === false && (r.ratePlan.specialRateType === null || r.ratePlan.specialRateType === undefined || r.ratePlan.specialRateType === '');
        const noRedemption = (v: unknown) => v === undefined || v === null || v === '';
        const cashLeg = (r: Record<string, any>) => r.totalCostPoints === 0 && noRedemption(obj(r.ratePlan)?.redemptionType) && num(r.amountBeforeTax) && r.amountBeforeTax > 0 && retail(r);
        const retailProvenance = (room: Record<string, any>, roomTypeCode: string): {
            retailCodes: string[];
            retailOverflow: boolean;
        } => {
            const codes = new Set<string>();
            if (Array.isArray(room.roomOnlyRates))
                for (const value of room.roomOnlyRates) {
                    const parent = obj(value);
                    if (!parent)
                        continue;
                    for (const r of [parent, obj(parent.hhonorsDiscountRate)]) {
                        if (!r || !code(r.ratePlanCode) || obj(r.ratePlan)?.ratePlanCode !== r.ratePlanCode || r.roomTypeCode !== roomTypeCode || !publicText(r.ratePlan.ratePlanName, 180) || !retail(r))
                            continue;
                        if (!codes.has(r.ratePlanCode) && codes.size === 128)
                            return { retailCodes: [], retailOverflow: true };
                        codes.add(r.ratePlanCode);
                    }
                }
            return { retailCodes: [...codes].sort(), retailOverflow: false };
        };
        const refundable = (g: unknown): boolean | null => {
            const v = obj(g);
            if (!v)
                return null;
            if (v.nonRefundable === true || v.isAfterCxlDeadline === true)
                return false;
            return v.nonRefundable === false && v.isAfterCxlDeadline === false ? true : null;
        };
        const payment = async (b: Branch, selection: Selection, award: boolean) => request(b, 'payment', { arrivalDate: input.checkIn, departureDate: input.checkOut, ctyhocn: input.ctyhocn, language: 'en', specialRates: specialRates(award), selectedRoomRateCodes: [tuple(selection, true)], numAdults: selection.adults, numRooms: 1, isAddOnsQtySelectorEnabled: false, displayInCurrencyCode: input.currency });
        const rejectStrategy = (strategy: HiltonNativePriceStrategy, validationReason: HiltonNativeValidationReason, validationEvidence?: HiltonNativeValidationEvidence): null => {
            const entry = coverage.find(c => c.strategy === strategy);
            if (entry) {
                entry.validationReason = validationReason;
                delete entry.validationEvidence;
                if (validationEvidence !== undefined)
                    entry.validationEvidence = validationEvidence;
            }
            return null;
        };
        const clear = (strategy: HiltonNativePriceStrategy) => {
            const entry = coverage.find(c => c.strategy === strategy);
            if (entry) {
                delete entry.reason;
                delete entry.validationReason;
                delete entry.validationEvidence;
            }
        };
        const selectionEvidence = (selection: Selection, value: unknown): HiltonNativeValidationEvidence => {
            const safe = (v: unknown): string | null => code(v) ? v : null;
            const kind = (v: unknown): 'missing' | 'null' | 'empty' | 'string' | 'other' => v === undefined ? 'missing' : v === null ? 'null' : v === '' ? 'empty' : typeof v === 'string' ? 'string' : 'other';
            const r = obj(value), counterpart = obj(r?.pamEligibleRoomRate);
            return { kind: 'room-selection', failingIndex: 0,
                selected: [{ roomTypeCode: safe(selection.roomTypeCode), ratePlanCode: safe(selection.ratePlanCode) }],
                returned: [{ roomTypeCode: safe(r?.roomTypeCode), ratePlanCode: safe(r?.ratePlanCode), nestedRoomTypeCode: safe(obj(r?.roomType)?.roomTypeCode), nestedRatePlanCode: safe(obj(r?.ratePlan)?.ratePlanCode), nativeLinkage: { currentRedemptionKind: kind(obj(r?.ratePlan)?.redemptionType), counterpartPresent: !!counterpart, counterpartRatePlanCode: safe(counterpart?.ratePlanCode), counterpartRedemptionKind: kind(obj(counterpart?.ratePlan)?.redemptionType) } }],
            };
        };
        const normalize = (hotel: Record<string, any>, selection: Selection, strategy: HiltonNativePriceStrategy): HiltonNativePriceQuote | null => {
            const reject = (reason: HiltonNativeValidationReason, evidence?: HiltonNativeValidationEvidence) => rejectStrategy(strategy, reason, evidence);
            const options = obj(hotel.shopPaymentOptions), totals = obj(options?.totals), rows = totals?.roomRates;
            if (!options || !totals || !Array.isArray(rows))
                return reject('totals-shape');
            if (rows.length !== 1)
                return reject('room-count');
            if (totals.currencyCode !== input.currency)
                return reject('currency');
            if (!int(totals.totalAmountAfterTaxInMinorUnits) || !num(totals.totalAmountAfterTax))
                return reject('cash-total');
            if (Math.abs(totals.totalAmountAfterTax * 10 ** exponent - totals.totalAmountAfterTaxInMinorUnits) > 1.000001)
                return reject('cash-reconciliation');
            if (!int(totals.totalCostPoints))
                return reject('points-total');
            if (!num(totals.totalAddOnsAmount) || totals.totalAddOnsAmount !== 0)
                return reject('add-ons');
            const r = obj(rows[0]);
            if (!r || r.roomTypeCode !== selection.roomTypeCode || r.ratePlanCode !== selection.ratePlanCode)
                return reject('room-selection', selectionEvidence(selection, rows[0]));
            if (obj(r.roomType)?.roomTypeCode !== selection.roomTypeCode || obj(r.ratePlan)?.ratePlanCode !== selection.ratePlanCode)
                return reject('room-metadata');
            if (!int(obj(r.roomType)?.roomOccupancy, selection.adults))
                return reject('occupancy');
            if (r.ratePlan.confidentialRates !== false && !(strategy === 'points' && totals.totalAmountAfterTaxInMinorUnits === 0 && totals.totalAmountAfterTax === 0))
                return reject('confidential-cash');
            if (strategy.startsWith('cash-') && !retail(r))
                return reject('retail-rate');
            const ref = refundable(options.bookGuarantee), cash = strategy.startsWith('cash-');
            if (cash && totals.totalCostPoints !== 0)
                return reject('payment-amounts');
            if (cash && ref !== (strategy === 'cash-refundable')) {
                const tri = (v: unknown): boolean | null => typeof v === 'boolean' ? v : null;
                return reject('cancellation', { kind: 'cancellation', desiredRefundable: strategy === 'cash-refundable', aggregateRefundable: ref, selectedRefundable: [selection.candidateRefundable], nonRefundable: tri(obj(options.bookGuarantee)?.nonRefundable), isAfterCxlDeadline: tri(obj(options.bookGuarantee)?.isAfterCxlDeadline) });
            }
            if (strategy === 'points' && totals.totalCostPoints <= 0)
                return reject('payment-amounts');
            if (strategy === 'cash_points' && (totals.totalCostPoints <= 0 || totals.totalAmountAfterTaxInMinorUnits <= 0))
                return reject('payment-amounts');
            if (!cash) {
                if (!selection.redemptionType || publicText(r.ratePlan.redemptionType, 96) !== selection.redemptionType || !int(r.totalCostPoints, 1) || selection.expectedPoints !== null && r.totalCostPoints !== selection.expectedPoints)
                    return reject('points-total');
                if (r.totalCostPoints !== totals.totalCostPoints)
                    return reject('points-total');
            }
            const descriptions: string[] = [];
            const addText = (value: unknown) => {
                if (value === null || value === undefined || value === '')
                    return true;
                const s = publicText(value);
                if (!s)
                    return false;
                if (!descriptions.includes(s))
                    descriptions.push(s);
                return descriptions.length <= 20;
            };
            if (!addText(options.bookGuarantee?.cxlPolicyDesc) || !addText(options.bookGuarantee?.guarPolicyDesc))
                return reject('policy-text');
            const details: {
                description: string;
                amount: number;
            }[] = [];
            if (!addText(r.guarantee?.cxlPolicyDesc) || !addText(r.guarantee?.guarPolicyDesc))
                return reject('policy-text');
            if (Array.isArray(r.ratePlan.serviceChargePeriods))
                for (const p of r.ratePlan.serviceChargePeriods) {
                    if (!Array.isArray(obj(p)?.charges)) {
                        continue;
                    }
                    for (const c of p.charges) {
                        const description = publicText(obj(c)?.description);
                        if (!description || !num(obj(c)?.amount)) {
                            continue;
                        }
                        details.push({ description, amount: c.amount });
                        if (details.length > 40)
                            return reject('fee-details');
                    }
                }
            // The observed fee-period fields lack frequency/effective dates. Preserve
            // their amounts without inferring stay scope or completeness from a sum.
            const charges = num(totals.totalServiceCharges) ? totals.totalServiceCharges : null, taxes = num(totals.totalTaxes) ? totals.totalTaxes : null;
            const fees = 'unverified' as const; // Native fee-period frequency is not selected; never infer its scope.
            // Only an explicit true on the selected rate plan proves service charges are
            // inside the quoted amount. False/absent proves neither inclusion nor
            // exclusion (the flag describes the rate), and amount arithmetic proves neither.
            const serviceChargesIncluded = r.ratePlan.serviceChargesAndTaxesIncluded === true;
            const roomTypeName = publicText(r.roomType.roomTypeName, 180), ratePlanName = publicText(r.ratePlan.ratePlanName, 180);
            if (!roomTypeName || !ratePlanName)
                return reject('room-name');
            const rooms: HiltonNativePriceQuote['rooms'] = [{ roomTypeCode: selection.roomTypeCode, ratePlanCode: selection.ratePlanCode, roomTypeName, ratePlanName, adults: selection.adults, childAges: [...selection.childAges] }];
            return { payment: cash ? 'cash' : strategy === 'points' ? 'points' : 'cash_points', strategy, ctyhocn: input.ctyhocn, checkIn: input.checkIn, checkOut: input.checkOut, occupancy: [{ adults: occupancy.adults, childAges: [...occupancy.childAges] }], scope: 'all_rooms_stay', rooms, cash: { currency: input.currency, totalMinor: totals.totalAmountAfterTaxInMinorUnits, totalMajor: totals.totalAmountAfterTaxInMinorUnits / 10 ** exponent, currencyExponent: exponent, taxes, serviceCharges: charges, mandatoryFees: fees, serviceChargeDetails: details, ...serviceChargesIncluded ? { serviceChargesIncluded: 'included' as const } : {} }, points: totals.totalCostPoints, cancellation: { refundable: ref, descriptions }, ...strategy === 'cash_points' ? { mixed: { mechanism: 'hilton-points-and-money' as const, splitCoverage: 'one-of-multiple' as const, roomAllocations: ['points-and-money' as const] } } : {} };
        };
        // Native payment modules6253/61612 orient the current redemption row and its
        // linked cash counterpart. Increment arrays always belong to the nested row.
        const prepare = (hotel: Record<string, any>, selection: Selection, strategy: 'points' | 'cash_points'): Selection | null => {
            const rejected = (reason: HiltonNativeValidationReason, evidence?: HiltonNativeValidationEvidence): null => {
                // A failed original award keeps its first rejection and bounded evidence.
                if (!coverage.find(c => c.strategy === strategy)?.validationReason)
                    rejectStrategy(strategy, reason, evidence);
                return null;
            };
            const options = obj(hotel.shopPaymentOptions), totals = obj(options?.totals), rows = totals?.roomRates;
            if (!options || !totals || !Array.isArray(rows))
                return rejected('totals-shape');
            if (rows.length !== 1)
                return rejected('room-count');
            if (totals.currencyCode !== input.currency)
                return rejected('currency');
            if (!int(totals.totalAmountAfterTaxInMinorUnits) || !num(totals.totalAmountAfterTax))
                return rejected('cash-total');
            if (Math.abs(totals.totalAmountAfterTax * 10 ** exponent - totals.totalAmountAfterTaxInMinorUnits) > 1.000001)
                return rejected('cash-reconciliation');
            if (!int(totals.totalCostPoints))
                return rejected('points-total');
            if (!num(totals.totalAddOnsAmount) || totals.totalAddOnsAmount !== 0)
                return rejected('add-ons');
            const row = obj(rows[0]), counterpart = obj(row?.pamEligibleRoomRate);
            let pam: Record<string, any> | null;
            if (strategy === 'cash_points') {
                if (selection.retailOverflow)
                    return rejected('room-selection');
                if (!row || !code(row.roomTypeCode) || !code(row.ratePlanCode) || obj(row.roomType)?.roomTypeCode !== row.roomTypeCode || obj(row.ratePlan)?.ratePlanCode !== row.ratePlanCode)
                    return rejected('room-metadata');
                const plan = obj(row.ratePlan)!;
                if (row.roomTypeCode !== selection.roomTypeCode || !int(obj(row.roomType)?.roomOccupancy, selection.adults))
                    return rejected('room-selection', selectionEvidence(selection, rows[0]));
                const linked = row.ratePlanCode === selection.ratePlanCode || noRedemption(plan.redemptionType) && counterpart?.ratePlanCode === selection.ratePlanCode;
                if (linked) {
                    const isPAM = !noRedemption(plan.redemptionType), cash = isPAM ? counterpart : row;
                    pam = isPAM ? row : counterpart;
                    if (!selection.redemptionType || !pam || !code(pam.ratePlanCode) || pam.ratePlanCode !== selection.ratePlanCode || publicText(obj(pam.ratePlan)?.redemptionType, 96) !== selection.redemptionType || cash && (!code(cash.ratePlanCode) || cash.ratePlanCode === pam.ratePlanCode))
                        return rejected('room-selection', selectionEvidence(selection, rows[0]));
                }
                else if (selection.retailCodes.includes(row.ratePlanCode) && cashLeg(row)) {
                    // Recognized cash-only rows still reach the points-total check before
                    // being rejected as a mixed payment; unknown cash codes fail linkage.
                    pam = null;
                }
                else
                    return rejected('room-selection', selectionEvidence(selection, rows[0]));
            }
            else {
                if (!row || row.roomTypeCode !== selection.roomTypeCode || !(row.ratePlanCode === selection.ratePlanCode || !obj(row.ratePlan)?.redemptionType && counterpart?.ratePlanCode === selection.ratePlanCode))
                    return rejected('room-selection', selectionEvidence(selection, rows[0]));
                const plan = obj(row.ratePlan);
                if (!code(row.roomTypeCode) || !code(row.ratePlanCode) || obj(row.roomType)?.roomTypeCode !== row.roomTypeCode || plan?.ratePlanCode !== row.ratePlanCode)
                    return rejected('room-metadata');
                if (!int(obj(row.roomType)?.roomOccupancy, selection.adults))
                    return rejected('occupancy');
                const isPAM = !!plan.redemptionType, cash = isPAM ? counterpart : row;
                pam = isPAM ? row : counterpart;
                if (!selection.redemptionType || !pam || !code(pam.ratePlanCode) || pam.ratePlanCode !== selection.ratePlanCode || publicText(obj(pam.ratePlan)?.redemptionType, 96) !== selection.redemptionType || cash && (!code(cash.ratePlanCode) || cash.ratePlanCode === pam.ratePlanCode) || !isPAM && !noRedemption(plan.redemptionType))
                    return rejected('room-selection', selectionEvidence(selection, rows[0]));
            }
            if (!int(row.totalCostPoints) || row.totalCostPoints !== totals.totalCostPoints)
                return rejected('points-total');
            if (!pam)
                return rejected('payment-amounts');
            const increments = counterpart?.pamIncrements;
            if (!Array.isArray(increments) || increments.length === 0) {
                if (strategy === 'cash_points' && (row.pamEligibleRoomRate === null || Array.isArray(increments) && increments.length === 0)) {
                    const c = coverage.find(c => c.strategy === strategy);
                    if (c)
                        c.status = 'unavailable';
                }
                return null;
            }
            let maximum = 0;
            for (const raw of increments) {
                const p = obj(raw);
                if (!p || !num(p.amountBeforeTax) || !int(p.totalCostPoints))
                    return rejected('payment-amounts');
                maximum = Math.max(maximum, p.totalCostPoints);
            }
            const index = increments.findIndex((p: Record<string, any>) => strategy === 'points' ? p.amountBeforeTax === 0 && p.totalCostPoints > 0 && p.totalCostPoints === maximum && p.totalCostPoints === selection.awardPoints : p.amountBeforeTax > 0 && p.totalCostPoints > 0);
            if (index < 0)
                return rejected('payment-amounts');
            return { ...selection, ratePlanCode: pam.ratePlanCode, pamIncrementIndex: index, expectedPoints: increments[index].totalCostPoints };
        };
        const optionalPayment = async (b: Branch, selection: Selection, strategy: 'points' | 'cash_points'): Promise<Record<string, any> | null> => {
            b.phase = strategy === 'points' ? 'payment-totals' : 'mixed-totals';
            try {
                return await payment(b, selection, true);
            }
            catch (error) {
                const failure = obj(error), reason = failure?.nativePriceReason;
                if (failure?.nativePriceFailure !== 'query-unverified' || !reasons.includes(reason) || await quotesThrough(b.index) === 0)
                    throw error;
                await continuity();
                clear(strategy);
                coverage.find(c => c.strategy === strategy)!.reason = reason;
                return null; // Caller must stop every later strategy and property.
            }
        };
        // Hotels 1.0 (2026-10-20): every occupancy-fit room type in the native availability response
        // has its rates read (both cash strategies share one set of cash reads; the points chain has
        // its own award reads), so every rate plan can be listed and the cheapest candidate of each
        // strategy across all read room types is the one payment-verified. The reads are kept as
        // promises; `tried` stays per cash strategy and holds room/rate keys whose final payment
        // guarantee already rejected an unknown candidate.
        type Reads = {
            shop?: Promise<Record<string, any>>;
            rates: Map<string, Promise<Record<string, any>>>;
            /** Validated room objects of the read fit room types, by room type code. */
            rooms: Map<string, Record<string, any>>;
            fit?: Record<string, any>[];
            read: number;
            /** The room-rate reads in progress (concurrent cash chains share them). */
            reading?: Promise<void>;
            /** Read room types whose response was unusable: left unverified, never the hotel's failure. */
            failed: Set<string>;
        };
        const cashReads: Reads = {rates: new Map(), rooms: new Map(), read: 0, failed: new Set()}, awardReads: Reads = {rates: new Map(), rooms: new Map(), read: 0, failed: new Set()};
        // Live (142a99d, hotel 4): two of a hotel's concurrent room-rate reads came back HTTP 200 with a
        // body that was not JSON (response.json false, 4 KiB, about 0.2 s), so the whole search ended
        // query-unverified. Such a response, an unusable shape, an oversized body or a network error of
        // one room type's read leaves only that room type unverified; access, session, rate-limit,
        // challenge and account outcomes still end the hotel as before.
        const roomTypeOnly = (error: unknown) => ['query-unverified', 'network-error', 'oversized'].includes(obj(error)?.nativePriceFailure);
        const candidateKey = (roomTypeCode: string, ratePlanCode: string) => JSON.stringify([roomTypeCode, ratePlanCode]);
        const maxCashPaymentAttempts = 3;
        /** Whether one more room-rate read may start: the first always does; later ones only while the
         * document's pricing slot leaves room for the payment reads and the request cap keeps theirs. */
        const roomReadAllowed = (index: number) => index === 0 || firstSentAt !== undefined && Date.now() - firstSentAt < (context?.roomReadWindowMs ?? hiltonRoomReadWindowMs) && requestCount + (context?.spent ?? 0) + hiltonPaymentReserve < hiltonPriceRequestCap && Date.now() < deadline;
        /** Read the fit room types' rates in native order, `hiltonRoomReadsInFlight` at a time; a failed
         * read stops further dispatch and, once every started read settled, fails the strategy chain. */
        const readRooms = async (b: Branch, award: boolean, reads: Reads, fit: Record<string, any>[]): Promise<void> => {
            const base = variables(award);
            const started: Promise<Record<string, any>>[] = [];
            let next = reads.read, stopped = false;
            if (next >= fit.length) return;
            b.phase = 'room-rates';
            const worker = async () => {
                while (!stopped && next < fit.length && roomReadAllowed(next)) {
                    const chosen = fit[next++]!;
                    let read = reads.rates.get(chosen.roomTypeCode);
                    if (!read) {
                        read = request(b, 'rooms', { ...base, selectedRoomTypeCode: chosen.roomTypeCode, ratePlanDescEnhance: true });
                        reads.rates.set(chosen.roomTypeCode, read);
                    }
                    started.push(read.catch(error => { if (!roomTypeOnly(error)) throw error; reads.failed.add(chosen.roomTypeCode); return null as unknown as Record<string, any>; }));
                    try { await started.at(-1); } catch { stopped = true; }
                }
            };
            await Promise.all(Array.from({length: Math.min(hiltonRoomReadsInFlight, fit.length - next)}, worker));
            reads.read = next;
            const failed = (await Promise.allSettled(started)).find(r => r.status === 'rejected');
            if (failed) throw (failed as PromiseRejectedResult).reason;
            for (const chosen of fit.slice(0, reads.read)) {
                if (reads.rooms.has(chosen.roomTypeCode) || reads.failed.has(chosen.roomTypeCode)) continue;
                try {
                    const avail = shopShape((await reads.rates.get(chosen.roomTypeCode)!).shopAvail).shop;
                    if (avail.roomTypes.length !== 1)
                        fail('query-unverified', 'room-types-count');
                    if (obj(avail.roomTypes[0])?.roomTypeCode !== chosen.roomTypeCode)
                        fail('query-unverified', 'room-type-mismatch');
                    const r = obj(avail.roomTypes[0])!;
                    if (!Array.isArray(award ? r.redemptionRoomRates : r.roomOnlyRates))
                        fail('query-unverified', 'room-rates-type');
                    reads.rooms.set(chosen.roomTypeCode, r);
                } catch (error) {
                    if (!roomTypeOnly(error)) throw error;
                    reads.failed.add(chosen.roomTypeCode);
                }
            }
            // An unusable response may be a refusal page: the page's own refusal and challenge
            // headings still end the hotel.
            if (reads.failed.size) await continuity();
        };
        // `exhausted` means every fit room type in the native response was examined.
        const run = async (b: Branch, strategy: HiltonNativePriceStrategy, reads: Reads, tried?: Set<string>): Promise<{
            selection: Selection;
            hotel: Record<string, any>;
        } | {
            exhausted: boolean;
        }> => {
            const award = strategy === 'points';
            let availability: Record<string, any>;
            if (reads.shop)
                availability = await reads.shop;
            else {
                b.phase = 'shop-availability';
                reads.shop = request(b, 'availability', { ...variables(award), currentlySelectedRoomTypeCode: null, currentlySelectedRatePlanCode: null, roomTypeSortInput: [] });
                availability = await reads.shop;
            }
            const availabilityShape = shopShape(availability.shopAvail, true), available = availabilityShape.shop;
            if (available.roomTypes.length === 0)
                return { exhausted: true };
            const fit: Record<string, any>[] = [];
            for (const v of available!.roomTypes) {
                const r = obj(v);
                if (r && code(r.roomTypeCode) && publicText(r.roomTypeName, 180) && int(r.roomOccupancy, occupancy.adults) && !fit.some(f => f.roomTypeCode === r.roomTypeCode))
                    fit.push(r);
            }
            reads.fit = fit;
            if (!fit.length) {
                if (!availabilityShape.currencyVerified)
                    fail('query-unverified', 'currency-missing');
                return { exhausted: true };
            }
            await (reads.reading ??= readRooms(b, award, reads, fit).finally(() => { reads.reading = undefined; }));
            // Every candidate of every read room type, in native order; the cheapest one is selected.
            const candidates: {rate: Record<string, any>; chosen: Record<string, any>; room: Record<string, any>; order: number}[] = [];
            for (const chosen of fit.slice(0, reads.read)) {
                const room = reads.rooms.get(chosen.roomTypeCode);
                if (!room)
                    continue;
                for (const value of (award ? room.redemptionRoomRates : room.roomOnlyRates) as unknown[]) {
                    const rate = obj(value);
                    if (!rate)
                        continue;
                    const options = award ? (int(rate.totalCostPoints, 1) ? [rate] : []) : [rate, obj(rate.hhonorsDiscountRate)].filter((r): r is Record<string, any> => !!r && retail(r));
                    for (const option of options)
                        if (code(option.ratePlanCode) && option.roomTypeCode === chosen.roomTypeCode && publicText(option.ratePlan?.ratePlanName, 180) && !tried?.has(candidateKey(chosen.roomTypeCode, option.ratePlanCode)))
                            candidates.push({ rate: option, chosen, room, order: candidates.length });
                }
            }
            let ranked = candidates;
            if (award)
                ranked = [...candidates].sort((a, b) => a.rate.totalCostPoints - b.rate.totalCostPoints || a.order - b.order);
            else {
                const desired = strategy === 'cash-refundable';
                const amount = (candidate: typeof candidates[number]) => num(candidate.rate.rateAmount) ? candidate.rate.rateAmount : Infinity;
                ranked = candidates.filter(c => refundable(c.rate.guarantee) === desired || refundable(c.rate.guarantee) === null).sort((a, b) => amount(a) - amount(b) || Number(refundable(a.rate.guarantee) === null) - Number(refundable(b.rate.guarantee) === null) || a.order - b.order);
            }
            const best = ranked[0];
            if (!best)
                return { exhausted: reads.read === fit.length && reads.failed.size === 0 };
            const { rate, chosen, room } = best;
            const selection: Selection = { roomTypeCode: chosen.roomTypeCode, ratePlanCode: rate.ratePlanCode, roomTypeName: chosen.roomTypeName, ratePlanName: rate.ratePlan.ratePlanName, adults: occupancy.adults, childAges: [], pamIncrementIndex: null, candidateRefundable: refundable(rate.guarantee), awardPoints: award && int(rate.totalCostPoints, 1) ? rate.totalCostPoints : null, redemptionType: award ? publicText(rate.ratePlan?.redemptionType, 96) : null, expectedPoints: null, rateAmount: !award && num(rate.rateAmount) ? rate.rateAmount : null, ...award ? retailProvenance(room, chosen.roomTypeCode) : { retailCodes: [], retailOverflow: false } };
            b.phase = 'payment-totals';
            return { selection, hotel: await payment(b, selection, award) };
        };
        // The listed cash amounts' unit, from the verified cash rate's pre-tax stay amount.
        let cashUnit: HiltonHotelListing['cashUnit'] = 'unverified';
        const nights = Math.round((Date.parse(input.checkOut) - Date.parse(input.checkIn)) / 86400000);
        const calibrate = (hotel: Record<string, any>, selection: Selection) => {
            const row = obj(obj(obj(hotel.shopPaymentOptions)?.totals)?.roomRates?.[0]), listed = selection.rateAmount;
            if (cashUnit !== 'unverified' || !row || !num(row.amountBeforeTax) || listed === null || listed <= 0)
                return;
            if (Math.abs(row.amountBeforeTax - listed * nights) <= 0.011 * nights)
                cashUnit = 'night';
            else if (nights > 1 && Math.abs(row.amountBeforeTax - listed) <= 0.011)
                cashUnit = 'stay';
        };
        /** Every rate plan of every read fit room type, as listed; confidential rates are left out. */
        const listing = (): HiltonHotelListing => {
            const rates: HiltonListedRate[] = [], seen = new Set<string>();
            const add = (rate: HiltonListedRate) => {
                const key = JSON.stringify([rate.payment, rate.roomTypeCode, rate.ratePlanCode]);
                if (seen.has(key) || rates.length >= hiltonListedRateCap)
                    return;
                seen.add(key);
                rates.push(rate);
            };
            if (input.payments.includes('cash'))
                for (const chosen of cashReads.fit?.slice(0, cashReads.read) ?? []) {
                    const room = cashReads.rooms.get(chosen.roomTypeCode), roomTypeName = publicText(chosen.roomTypeName, 180);
                    if (!room || !roomTypeName)
                        continue;
                    for (const value of room.roomOnlyRates as unknown[]) {
                        const parent = obj(value);
                        for (const [rate, honorsChild] of [[parent, false], [obj(parent?.hhonorsDiscountRate), true]] as const) {
                            const plan = obj(rate?.ratePlan), ratePlanName = publicText(plan?.ratePlanName, 180);
                            if (!rate || !plan || plan.confidentialRates !== false || !code(rate.ratePlanCode) || rate.roomTypeCode !== chosen.roomTypeCode || !ratePlanName || !num(rate.rateAmount) || rate.rateAmount <= 0)
                                continue;
                            add({ payment: 'cash', roomTypeCode: chosen.roomTypeCode, roomTypeName, ratePlanCode: rate.ratePlanCode, ratePlanName, rateType: hiltonRateType(plan, { honorsChild }), amount: rate.rateAmount, refundable: refundable(rate.guarantee) });
                        }
                    }
                }
            if (input.payments.includes('points'))
                for (const chosen of awardReads.fit?.slice(0, awardReads.read) ?? []) {
                    const room = awardReads.rooms.get(chosen.roomTypeCode), roomTypeName = publicText(chosen.roomTypeName, 180);
                    if (!room || !roomTypeName)
                        continue;
                    for (const value of room.redemptionRoomRates as unknown[]) {
                        const rate = obj(value), plan = obj(rate?.ratePlan), ratePlanName = publicText(plan?.ratePlanName, 180);
                        if (!rate || !code(rate.ratePlanCode) || rate.roomTypeCode !== chosen.roomTypeCode || !ratePlanName || !int(rate.totalCostPoints, 1))
                            continue;
                        add({ payment: 'points', roomTypeCode: chosen.roomTypeCode, roomTypeName, ratePlanCode: rate.ratePlanCode, ratePlanName, rateType: hiltonRateType(plan, { redemption: true }), amount: rate.totalCostPoints, refundable: refundable(rate.guarantee) });
                    }
                }
            const coverageOf = (reads: Reads) => reads.fit ? { fit: reads.fit.length, read: reads.read - reads.failed.size, ...reads.failed.size ? { unusable: reads.failed.size } : {} } : undefined;
            const cash = input.payments.includes('cash') ? coverageOf(cashReads) : undefined, points = input.payments.includes('points') ? coverageOf(awardReads) : undefined;
            return { rates, roomTypes: { ...cash ? { cash } : {}, ...points ? { points } : {} }, cashUnit };
        };
        listed = listing;
        const order = ['cash-refundable', 'cash-nonrefundable', 'points'] as const;
        // Quotes per chain, joined in the sequential order; `reached` is the last chain whose
        // quotes (and coverage) the outcome keeps.
        const sinks: HiltonNativePriceQuote[][] = order.map(() => []);
        const runs: Promise<void>[] = [];
        sinksOf = () => sinks.slice(0, reached + 1).flat();
        /** The quotes the sequential order would hold here: every earlier chain's and this one's so far. */
        const quotesThrough = async (index: number): Promise<number> => {
            if ((await Promise.allSettled(runs.slice(0, index))).some(r => r.status === 'rejected')) throw halted;
            return sinks.slice(0, index + 1).reduce((n, sink) => n + sink.length, 0);
        };
        const chain = async (b: Branch, strategy: typeof order[number]): Promise<void> => {
            const quotes = sinks[b.index]!;
            if (strategy === 'points' ? !input.payments.some(p => p === 'points' || p === 'cash_points') : !input.payments.includes('cash'))
                return;
            const reads = strategy === 'points' ? awardReads : cashReads, tried = strategy !== 'points' ? new Set<string>() : undefined;
            const c = coverage.find(c => c.strategy === strategy);
            let completed = await run(b, strategy, reads, tried);
            // Unexamined fit room types leave the strategy unverified, never unavailable.
            if (!('selection' in completed)) {
                if (completed.exhausted) {
                    if (c)
                        c.status = 'unavailable';
                    if (strategy === 'points') {
                        const mixed = coverage.find(c => c.strategy === 'cash_points');
                        if (mixed)
                            mixed.status = 'unavailable';
                    }
                }
                return;
            }
            let quote = normalize(completed.hotel, completed.selection, strategy);
            // A one-room cash candidate of unknown refundability that its final payment
            // guarantee contradicts is replaced by the next distinct candidate. Known
            // candidates, other rejections and hard failures never retry; a quote still
            // needs the final guarantee to prove the requested refundability.
            for (let payments = 1; tried && !quote && payments < maxCashPaymentAttempts && c?.validationReason === 'cancellation' && completed.selection.candidateRefundable === null; payments++) {
                tried.add(candidateKey(completed.selection.roomTypeCode, completed.selection.ratePlanCode));
                const next = await run(b, strategy, reads, tried);
                if (!('selection' in next))
                    break;
                completed = next;
                quote = normalize(completed.hotel, completed.selection, strategy);
            }
            if (quote && c) {
                clear(strategy);
                quotes.push(quote);
                c.status = 'quoted';
                if (strategy !== 'points')
                    calibrate(completed.hotel, completed.selection);
            }
            if (strategy !== 'points')
                return;
            if (!quote && input.payments.includes('points')) {
                const corrected = prepare(completed.hotel, completed.selection, 'points');
                if (corrected) {
                    const hotel = await optionalPayment(b, corrected, 'points');
                    if (!hotel)
                        return;
                    clear('points');
                    const q = normalize(hotel, corrected, 'points');
                    if (q) {
                        quotes.push(q);
                        c!.status = 'quoted';
                    }
                }
            }
            if (input.payments.includes('cash_points')) {
                // The original response supplies native candidates even if its award is
                // unquoted. A corrective response never replaces this candidate source.
                const mixed = prepare(completed.hotel, completed.selection, 'cash_points');
                if (!mixed)
                    return;
                const hotel = await optionalPayment(b, mixed, 'cash_points');
                if (!hotel)
                    return;
                clear('cash_points');
                const q = normalize(hotel, mixed, 'cash_points');
                if (q) {
                    quotes.push(q);
                    coverage.find(c => c.strategy === 'cash_points')!.status = 'quoted';
                }
            }
        };
        if (!concurrent) {
            // One chain after another; each starts in the phase the previous one left.
            for (const [index, strategy] of order.entries()) {
                const b: Branch = {index, phase, trace: trace ?? {}};
                reached = index; active = b;
                const work = chain(b, strategy);
                runs.push(work);
                await work;
                phase = b.phase;
            }
            active = undefined;
        } else {
            const branches = order.map((_, index): Branch => ({index, phase, trace: {}}));
            for (const [index, strategy] of order.entries())
                runs.push(chain(branches[index]!, strategy).catch(error => { haltAt = Math.min(haltAt, index); throw error; }));
            const settled = await Promise.allSettled(runs);
            const failed = settled.findIndex(r => r.status === 'rejected');
            const last = failed >= 0 ? failed : order.length - 1;
            // The outcome is the sequential one: the first failing chain, with its own phase and
            // trace; a later chain's quotes and coverage are not kept (its requests were sent).
            reached = last;
            phase = branches[last]!.phase;
            if (trace) Object.assign(trace, branches[last]!.trace);
            const owned: HiltonNativePriceStrategy[][] = [['cash-refundable'], ['cash-nonrefundable'], ['points', 'cash_points']];
            for (const c of coverage) if (owned.findIndex(group => group.includes(c.strategy)) > last) { c.status = 'unverified'; delete c.reason; delete c.validationReason; delete c.validationEvidence; }
            if (failed >= 0) throw (settled[failed] as PromiseRejectedResult).reason;
        }
        quotes = sinksOf();
        await continuity();
        phase = 'completed';
        if (context?.listing) context.listing.value = listing();
        return finish(quotes.length === 0 ? (coverage.every(c => c.status === 'unavailable') ? 'unavailable' : 'partial') : coverage.every(c => c.status === 'quoted') && !input.payments.includes('cash_points') ? 'complete' : 'partial');
    }
    catch (error) {
        if (error instanceof ConnectorError && error.code === 'cancelled' || error instanceof HiltonReleaseFailure) throw error;
        // A failure inside a strategy chain reports that chain's phase and keeps its quotes in order.
        if (active) phase = active.phase;
        quotes = sinksOf();
        const status = obj(error)?.nativePriceFailure;
        const allowed: HiltonNativePriceStatus[] = ['config-unsupported', 'session-required', 'account-changed', 'access-denied', 'rate-limited', 'challenge', 'site-changed', 'timeout', 'network-error', 'query-unverified', 'oversized'];
        const safeStatus = allowed.includes(status) ? status as HiltonNativePriceStatus : 'site-changed';
        if (safeStatus !== 'timeout') {
            quotes = [];
            coverage.forEach(c => {
                delete c.reason;
                delete c.validationReason;
                delete c.validationEvidence;
                if (c.status === 'quoted')
                    c.status = 'unverified';
            });
        }
        // A timeout keeps its quotes; the rates read before it stay listed with them.
        if (safeStatus === 'timeout' && context?.listing && listed) context.listing.value = listed();
        const reason = obj(error)?.nativePriceReason;
        return finish(safeStatus, safeStatus === 'query-unverified' && (reasons.includes(reason) || structuralReasons.includes(reason)) ? reason : undefined);
    }
}
