import { type AccountProof } from '../../../account-protocol.js';
import { emptyIhgPriceResult, fallbackIhgPriceRewards, ihgAttemptFailureReasons, ihgOffersPagePhases, ihgPriceResponseLimit, ihgPriceResultMatchesRequest, ihgPricedHotelValidationStage, validIhgPriceRequest, validIhgPriceRewards, type IhgAttemptFailureReason, type IhgPriceCoverage, type IhgPriceRequest, type IhgPriceResult, type IhgPriceScanCoverage, type IhgPricedHotel, type IhgRewardSummary, type IhgScanStopReason } from './protocol.js';
import { ihgDestinationRedirectPage, ihgPublicRoutePhases, validIhgPublicRouteResult, ihgCatalogPage, ihgCatalogConfigWaitMs, validIhgCatalogPageResult, ihgOffersPage, validIhgOffersPageResult, type IhgOffersBatchPageResult, type IhgOffersPageResult } from './search-page.js';
import { hotelAccountProof } from '../../proof.js';
import { ihgSiteInactiveIdentity } from './account-page.js';
import { IhgTabAdapter } from './tab-adapter.js';
import { HotelFlowError, hotelBounded, hotelPause, type HotelBrowserApi, type HotelActivationPin } from '../../runtime.js';
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);
const serializedBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
// Final navigation (5s), account proof (35s), stale-anchor confirmation (5s),
// and a small framing margin must remain outside the sequential offers scan.
const ihgFinalProofReserveMs = 50000;
/**
 * Find the largest deterministic result prefix that fits the fixed wire budget.
 *
 * Each additional IHG hotel is a non-empty closed object, while the only shrinking
 * metadata is the decimal omission count. Result size is therefore monotonic. The
 * initial full-result check preserves the common one-serialization path; an
 * oversized result needs at most one empty-prefix check plus log2(count) probes.
 */
export function fitIhgResultPrefix<T>(count: number, assemble: (kept: number) => T, limit: number, measure: (value: T) => number = serializedBytes): T {
    let candidate = assemble(count);
    if (measure(candidate) <= limit || count === 0)
        return candidate;
    let low = 1, high = count - 1, best = assemble(0);
    if (measure(best) > limit)
        return best;
    while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        candidate = assemble(middle);
        if (measure(candidate) <= limit) {
            best = candidate;
            low = middle + 1;
        }
        else
            high = middle - 1;
    }
    return best;
}
// A fixed, provider-text-free explanation of the reward capture state.
export function ihgRewardDetail(summary: IhgRewardSummary): string {
    if (summary.status === 'captured')
        return 'IHG Reward Night data was captured; points are shown only after validation.';
    return `IHG Reward Night data was not captured (${summary.status}${summary.reasons.length ? ': ' + summary.reasons.join(', ') : ''}).`;
}
// A page reward part that fails validation is replaced by a summary-only error,
// so it can never discard otherwise valid cash.
export function sanitizeIhgOffersRewards(value: unknown, request: IhgPriceRequest): unknown {
    if (!object(value) || value.status !== 'ready' || !object(value.hotel) || validIhgPriceRewards(value.hotel.rewards, request))
        return value;
    const rewards = fallbackIhgPriceRewards(request);
    return { ...value, hotel: { ...value.hotel, rewards }, rewardSummary: rewards.summary };
}
type AccountCheck = {
    kind: 'authenticated';
    proof: AccountProof;
} | {
    kind: 'failure';
    result: IhgPriceResult;
};
function failed(request: IhgPriceRequest, status: IhgPriceResult['status'], phase: IhgPriceResult['phase'], accountStage: IhgPriceResult['accountStage'] = null): IhgPriceResult {
    const result = { ...emptyIhgPriceResult(request, status, phase), accountStage };
    return ihgPriceResultMatchesRequest(result, request) ? result : emptyIhgPriceResult(request, 'site-changed', phase);
}
function flowStatus(reason: string): IhgPriceResult['status'] {
    const map: Record<string, IhgPriceResult['status']> = { 'access-denied': 'access-denied', 'permission-required': 'permission-required', 'browser-required': 'browser-required', challenge: 'challenge', cancelled: 'cancelled', timeout: 'timeout', 'network-error': 'network-error', 'cleanup-failed': 'cleanup-failed', 'site-changed': 'site-changed', 'signed-out': 'signed-out' };
    return map[reason] ?? 'site-changed';
}
function resultsUrlMatches(href: string, request: IhgPriceRequest, destination: string): boolean {
    let url: URL;
    try {
        url = new URL(href);
    }
    catch {
        return false;
    }
    const month = (date: string) => String(Number(date.slice(5, 7)) - 1).padStart(2, '0') + date.slice(0, 4);
    const one = (key: string, value: string) => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value;
    const day = (key: string, date: string) => { const values = url.searchParams.getAll(key); return values.length === 1 && /^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!) && Number(values[0]) === Number(date.slice(8)); };
    return url.origin === 'https://www.ihg.com' && !url.username && !url.password && !url.hash && url.pathname === '/hotels/us/en/find-hotels/hotel-search' && url.search.length <= 4096 &&
        one('qDest', destination) && day('qCiD', request.query.checkIn) && day('qCoD', request.query.checkOut) && one('qCiMy', month(request.query.checkIn)) && one('qCoMy', month(request.query.checkOut)) && one('qAdlt', String(request.query.adults)) && one('qRms', '1') && one('qChld', '0') && one('qRtP', '6CBARC');
}
/** Silent distance-bounded IHG search in one owned inactive everyday-Chrome tab. */
export async function performIhgPriceSearch(request: IhgPriceRequest, api: HotelBrowserApi, signal: AbortSignal): Promise<{
    result: IhgPriceResult;
    cleanupComplete: boolean;
}> {
    if (!validIhgPriceRequest(request))
        throw new HotelFlowError('site-changed');
    const controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    let timedOut = false;
    // Every distance-selected hotel can receive one proven one-mnemonic provider
    // request within the shared bounded operation, one initial proof and one final
    // proof. The host allows 255s so this 240s flow still owns cleanup and framing.
    const deadline = Date.now() + 240000, timer = setTimeout(() => { timedOut = true; controller.abort(); }, 240000), tabs = new IhgTabAdapter(api, controller.signal);
    let phase: IhgPriceResult['phase'] = 'initialization', result = emptyIhgPriceResult(request, 'site-changed', phase);
    // v23: the last finite pending stage of the current account check only. It is set
    // from already-read inspections, cleared at entry, on any non-pending state and on
    // every normal exit, and kept through a thrown timeout for the outer catch (which
    // attaches it only to a timeout while that account phase is still current).
    let accountPending: IhgPriceResult['accountStage'] = null;
    const account = async (id: number, which: 'initial-account' | 'final-account'): Promise<AccountCheck> => {
        phase = which;
        accountPending = null;
        const end = Math.min(deadline, Date.now() + 35000);
        let silentRestoreAttempted = false, silentRestorePending = false;
        const exit = (check: AccountCheck): AccountCheck => { accountPending = null; return check; };
        while (Date.now() < end) {
            // `inspect` contains several individually bounded continuity reads. Bound
            // the aggregate call as well, so those nested waits cannot overrun the
            // account window or consume the final-proof reserve.
            const state = await hotelBounded(tabs.inspect(id), Math.max(1, end - Date.now()), controller.signal);
            accountPending = state.state === 'pending' ? state.stage : null;
            if (state.state === 'authenticated') {
                if (which === 'initial-account' && silentRestorePending) {
                    silentRestorePending = false;
                    await tabs.navigate(id, 'home');
                    await hotelPause(350, controller.signal);
                    continue;
                }
                const proof = await hotelAccountProof(request.expected.salt, state.identity);
                return exit(proof.identityDigest === request.expected.identityDigest ? { kind: 'authenticated', proof } : { kind: 'failure', result: failed(request, 'identity-mismatch', which) });
            }
            if (state.state === 'signed-out') {
                // v12: never click Sign In for a different registered SDK account.
                const sdk = ihgSiteInactiveIdentity(state);
                if (sdk !== undefined && (await hotelAccountProof(request.expected.salt, sdk)).identityDigest !== request.expected.identityDigest)
                    return exit({ kind: 'failure', result: failed(request, 'identity-mismatch', which) });
                if (which === 'initial-account' && !silentRestoreAttempted) {
                    silentRestoreAttempted = true;
                    silentRestorePending = true;
                    await tabs.navigate(id, 'login');
                    await hotelPause(350, controller.signal);
                    continue;
                }
                return exit({ kind: 'failure', result: failed(request, 'signed-out', which, state.stage ?? null) });
            }
            if (state.state === 'access-denied')
                return exit({ kind: 'failure', result: failed(request, state.stage === 'ihg-human-verification' ? 'challenge' : 'access-denied', which, state.stage ?? null) });
            if (state.state === 'network-error')
                return exit({ kind: 'failure', result: failed(request, 'network-error', which, state.stage ?? null) });
            if (state.state === 'site-changed')
                return exit({ kind: 'failure', result: failed(request, 'site-changed', which, state.stage ?? null) });
            await hotelPause(250, controller.signal);
        }
        return exit({ kind: 'failure', result: signal.aborted ? failed(request, 'cancelled', which) : failed(request, 'timeout', which, accountPending) });
    };
    const pin = async (id: number, acceptHref?: (href: string) => boolean, budgetMs = 12000): Promise<HotelActivationPin> => {
        const end = Math.min(deadline, Date.now() + budgetMs);
        let previous: HotelActivationPin | undefined;
        while (Date.now() < end) {
            const current = await tabs.ihgRecoveryPin(id);
            if (current && (!acceptHref || acceptHref(current.href))) {
                if (previous && previous.href === current.href && previous.documentId === current.documentId)
                    return current;
                previous = current;
            }
            else
                previous = undefined;
            await hotelPause(250, controller.signal);
        }
        throw new HotelFlowError(controller.signal.aborted ? (signal.aborted ? 'cancelled' : 'timeout') : 'timeout');
    };
    try {
        await tabs.initialize();
        const scope = { source: 'ihg' as const, profile: request.profile, action: 'check' as const, expected: request.expected };
        const id = await tabs.openIhgAccount(scope, { staleAnchor: 'ephemeral' });
        const initial = await account(id, 'initial-account');
        if (initial.kind === 'failure')
            result = initial.result;
        else {
            await tabs.ensureIhgSessionAnchor(id, scope);
            const entry = await pin(id);
            phase = 'destination-injection';
            const inject = (target: HotelActivationPin) => hotelBounded(api.scripting.executeScript({ target: { tabId: id, documentIds: [target.documentId] }, injectImmediately: true, world: 'MAIN', func: ihgDestinationRedirectPage, args: [target.href, request.query] }), 20000, controller.signal);
            // A Chrome rejection of the route injection (not a flow error: timeout,
            // cancellation and refusals keep their meaning) is retried at most once, and
            // only when a fresh stable pin proves the same href now holds a different
            // document. The helper only makes read-only public GETs. A same-document
            // rejection, a moved href or a second rejection is a fixed terminal phase.
            let routeTarget = entry, routeRows: Awaited<ReturnType<typeof inject>> | undefined, routeFailure: IhgPriceResult['phase'] | undefined;
            try {
                routeRows = await inject(entry);
            }
            catch (error) {
                if (error instanceof HotelFlowError)
                    throw error;
                phase = 'destination-injection-repin';
                let replacement: HotelActivationPin;
                try {
                    replacement = await pin(id, undefined, 6000);
                }
                catch (pinError) {
                    if (pinError instanceof HotelFlowError) {
                        if (pinError.stage === 'origin-mismatch')
                            phase = 'destination-injection-repin-origin';
                        else if (pinError.stage === 'document-discovery')
                            phase = 'destination-injection-repin-document';
                    }
                    throw pinError;
                }
                if (replacement.href !== entry.href)
                    routeFailure = 'destination-injection-moved';
                else if (replacement.documentId === entry.documentId)
                    routeFailure = 'destination-injection-rejected';
                else {
                    routeTarget = replacement;
                    phase = 'destination-injection-retry';
                    try {
                        routeRows = await inject(replacement);
                    }
                    catch (retryError) {
                        if (retryError instanceof HotelFlowError)
                            throw retryError;
                        routeFailure = 'destination-injection-replaced';
                    }
                }
            }
            const routeRow = routeRows && routeRows.length === 1 ? routeRows[0] : undefined;
            if (routeFailure) {
                phase = routeFailure;
                result = failed(request, 'site-changed', phase);
            }
            else if (!routeRow) {
                phase = 'destination-shape';
                result = failed(request, 'site-changed', phase);
            }
            else if (routeRow.documentId !== routeTarget.documentId) {
                phase = 'destination-response-document';
                result = failed(request, 'site-changed', phase);
            }
            else if (!validIhgPublicRouteResult(routeRow.result, request.query)) {
                const reported = routeRow.result && typeof routeRow.result === 'object' && !Array.isArray(routeRow.result) ? (routeRow.result as {
                    phase?: unknown;
                }).phase : undefined;
                phase = typeof reported === 'string' && ihgPublicRoutePhases.includes(reported as typeof ihgPublicRoutePhases[number]) ? reported as IhgPriceResult['phase'] : 'destination-shape';
                result = failed(request, 'site-changed', phase);
            }
            else if (routeRow.result.status !== 'ready') {
                phase = routeRow.result.phase === 'ready' ? 'destination-clarify' : routeRow.result.phase;
                result = failed(request, routeRow.result.status === 'destination-ambiguous' || routeRow.result.status === 'query-unverified' ? 'query-unverified' : routeRow.result.status, phase);
            }
            else {
                const resolvedDestination = routeRow.result.resolvedDestination!, redirectUrl = routeRow.result.redirectUrl!;
                phase = 'redirect';
                await hotelBounded(api.tabs.update(id, { url: redirectUrl }), 5000, controller.signal);
                phase = 'results-navigation';
                const resultsPin = await pin(id, href => resultsUrlMatches(href, request, resolvedDestination), 30000);
                phase = 'property-projection';
                const catalogRows = await hotelBounded(api.scripting.executeScript({ target: { tabId: id, documentIds: [resultsPin.documentId] }, injectImmediately: true, world: 'MAIN', func: ihgCatalogPage, args: [resultsPin.href, request.query, resolvedDestination, request.name, request.brand, ihgCatalogConfigWaitMs, request.maxDistanceKm] }), 45000, controller.signal), catalogRow = catalogRows.length === 1 ? catalogRows[0] : undefined;
                if (catalogRow?.documentId !== resultsPin.documentId || !validIhgCatalogPageResult(catalogRow.result, request.query, resolvedDestination, request.name, request.brand, request.maxDistanceKm))
                    result = failed(request, 'site-changed', phase);
                else if (catalogRow.result.status !== 'ready') {
                    phase = catalogRow.result.phase;
                    result = failed(request, catalogRow.result.status === 'query-unverified' || catalogRow.result.status === 'destination-ambiguous' ? 'query-unverified' : catalogRow.result.status === 'unavailable' ? 'pricing-unavailable' : catalogRow.result.status, phase);
                }
                else {
                    const properties = catalogRow.result.properties, catalogCoverage = catalogRow.result.coverage!, priced: IhgPricedHotel[] = [], failureCounts = new Map<IhgAttemptFailureReason, number>();
                    let attempted = 0, terminalStatus: IhgPriceResult['status'] | null = null, terminalPhase: IhgPriceResult['phase'] = 'offers', lastFailurePhase: IhgPriceResult['phase'] = 'offers', stoppedAfterVerifiedPrefix = false, stopReason: IhgScanStopReason = 'completed';
                    const record = (reason: IhgAttemptFailureReason, count = 1) => { attempted += count; failureCounts.set(reason, (failureCounts.get(reason) ?? 0) + count); };
                    const statusReason = (status: Exclude<IhgOffersPageResult['status'], 'ready'>): IhgAttemptFailureReason => status === 'unavailable' ? 'pricing-unavailable' : status;
                    const reportedPhase = (value: unknown, fallback: IhgPriceResult['phase'] = 'offers-validation'): IhgPriceResult['phase'] => {
                        const reported = object(value) ? value.phase : undefined;
                        return typeof reported === 'string' && (ihgOffersPagePhases as readonly string[]).includes(reported) ? reported as IhgPriceResult['phase'] : fallback;
                    };
                    // Pin every attempt to the original results document. The live offers
                    // contract is one public hotel mnemonic per request; all selected hotels
                    // are still attempted in deterministic catalog order. Cookies stay in the
                    // browser and no key, headers or raw provider body cross the boundary.
                    batches: for (let offset = 0; offset < properties.length; offset++) {
                        if (deadline - Date.now() <= ihgFinalProofReserveMs) {
                            stopReason = 'time-budget';
                            break;
                        }
                        const batch = properties.slice(offset, offset + 1), offerPin = await tabs.ihgRecoveryPin(id);
                        if (!offerPin || offerPin.documentId !== resultsPin.documentId || !resultsUrlMatches(offerPin.href, request, resolvedDestination)) {
                            terminalStatus = 'site-changed'; terminalPhase = 'offers-response-document'; stopReason = 'site-changed';
                            break;
                        }
                        const offersBudget = deadline - Date.now() - ihgFinalProofReserveMs;
                        if (offersBudget <= 0) {
                            stopReason = 'time-budget';
                            break;
                        }
                        phase = 'offers';
                        let offerRows: Awaited<ReturnType<typeof api.scripting.executeScript<IhgOffersBatchPageResult>>>;
                        try {
                            offerRows = await hotelBounded(api.scripting.executeScript({ target: { tabId: id, documentIds: [offerPin.documentId] }, injectImmediately: true, world: 'MAIN', func: ihgOffersPage, args: [offerPin.href, catalogRow.result.resultsHref!, request.query, resolvedDestination, batch] }), Math.min(70000, offersBudget), controller.signal);
                        }
                        catch (error) {
                            // The offers-only deadline is deliberately earlier than the
                            // operation deadline. The dispatched singleton was attempted;
                            // record its timeout, then stop cleanly so already verified
                            // hotels can still receive the mandatory final account proof.
                            if (error instanceof HotelFlowError && error.reason === 'timeout' && !controller.signal.aborted) {
                                record('timeout', batch.length);
                                lastFailurePhase = 'offers';
                                stopReason = 'time-budget';
                                break batches;
                            }
                            throw error;
                        }
                        phase = 'offers-execution';
                        const row = offerRows.length === 1 ? offerRows[0] : undefined, raw = row?.result as unknown;
                        if (!row || row.documentId !== offerPin.documentId) {
                            record('site-changed', batch.length); terminalStatus = 'site-changed'; terminalPhase = 'offers-response-document';
                            stopReason = 'site-changed';
                            break;
                        }
                        if (!object(raw) || !['ready', 'unavailable', 'access-denied', 'rate-limited', 'network-error', 'site-changed', 'query-unverified'].includes(String(raw.status)) || typeof raw.phase !== 'string' || !(ihgOffersPagePhases as readonly string[]).includes(raw.phase) || !Array.isArray(raw.outcomes)) {
                            record('site-changed', batch.length); lastFailurePhase = 'offers-validation';
                            continue;
                        }
                        if (raw.status !== 'ready') {
                            const reason = statusReason(raw.status as Exclude<IhgOffersPageResult['status'], 'ready'>);
                            record(reason, batch.length); lastFailurePhase = reportedPhase(raw);
                            if (raw.status === 'access-denied' || raw.status === 'rate-limited') {
                                stopReason = raw.status;
                                if (priced.length === 0) {
                                    terminalStatus = raw.status as IhgPriceResult['status']; terminalPhase = lastFailurePhase;
                                }
                                else
                                    stoppedAfterVerifiedPrefix = true;
                                break batches;
                            }
                            if (raw.status === 'site-changed' && raw.phase === 'offers-response-4xx' && priced.length === 0) {
                                terminalStatus = raw.status as IhgPriceResult['status']; terminalPhase = lastFailurePhase;
                                stopReason = raw.status as IhgScanStopReason;
                                break batches;
                            }
                            continue;
                        }
                        if (raw.outcomes.length !== batch.length) {
                            record('site-changed', batch.length); lastFailurePhase = 'offers-validation-envelope';
                            continue;
                        }
                        for (let index = 0; index < batch.length; index++) {
                            const property = batch[index]!, outcome = raw.outcomes[index];
                            attempted++;
                            if (!object(outcome) || Object.keys(outcome).sort().join(',') !== 'code,result' || outcome.code !== property.code) {
                                failureCounts.set('site-changed', (failureCounts.get('site-changed') ?? 0) + 1); lastFailurePhase = 'offers-validation-envelope';
                                continue;
                            }
                            let page = sanitizeIhgOffersRewards(outcome.result, request) as IhgOffersPageResult;
                            if (page !== outcome.result && object(page) && object(page.hotel) && Array.isArray(page.hotel.quotes) && page.hotel.quotes.length === 0)
                                page = { status: 'unavailable', phase: 'offers-definitions', hotel: null, rewardSummary: fallbackIhgPriceRewards(request).summary };
                            if (!validIhgOffersPageResult(page, request.query, resolvedDestination, property)) {
                                const rawPage = page as unknown as { status?: unknown; hotel?: unknown };
                                if (rawPage?.status === 'ready') {
                                    const stage = ihgPricedHotelValidationStage(rawPage.hotel, request);
                                    lastFailurePhase = stage === 'valid' ? 'offers-validation-envelope' : stage.startsWith('property-') ? `offers-validation-${stage}` as IhgPriceResult['phase'] : stage === 'room-link' ? 'offers-validation-room-link' : stage === 'quotes' ? 'offers-validation-quotes' : stage === 'quote' ? 'offers-validation-quote' : stage === 'rewards' ? 'offers-validation-rewards' : 'offers-validation-identity';
                                }
                                else lastFailurePhase = reportedPhase(page);
                                failureCounts.set('site-changed', (failureCounts.get('site-changed') ?? 0) + 1);
                            }
                            else if (page.status === 'ready')
                                priced.push(page.hotel!);
                            else {
                                const reason = statusReason(page.status); failureCounts.set(reason, (failureCounts.get(reason) ?? 0) + 1); lastFailurePhase = page.phase;
                            }
                        }
                    }
                    await tabs.navigate(id, 'home');
                    const final = await account(id, 'final-account');
                    if (final.kind === 'failure')
                        result = final.result;
                    else {
                        await tabs.confirmIhgStaleAnchor();
                        const observedAt = Date.now(), requested = (payment: 'cash' | 'points' | 'cash_points') => request.query.payments.includes(payment);
                        const assemble = (kept: number): IhgPriceResult => {
                            const returned = priced.slice(0, kept), resultBudgetOmissions = priced.length - kept;
                            const failures = ihgAttemptFailureReasons.flatMap(reason => {
                                const count = (failureCounts.get(reason) ?? 0) + (reason === 'result-budget' ? resultBudgetOmissions : 0);
                                return count > 0 ? [{ reason, count }] : [];
                            });
                            const scanUnattemptedHotels = properties.length - attempted;
                            const scanCoverage: IhgPriceScanCoverage = { ...catalogCoverage, scannedHotels: attempted, pricedHotels: returned.length, failedHotels: attempted - returned.length, scanUnattemptedHotels, stopReason: scanUnattemptedHotels === 0 ? 'completed' : stopReason, failures };
                            const cashOk = requested('cash') && returned.some(hotel => hotel.quotes.length > 0), captured = returned.find(hotel => hotel.rewards.summary.status === 'captured')?.rewards.summary, reward = captured ? ihgRewardDetail(captured) : 'IHG Reward Night data was not captured for any priced property.';
                            const partialDetail = scanUnattemptedHotels ? `${scanUnattemptedHotels} selected hotel(s) were not attempted because the scan stopped for ${scanCoverage.stopReason}.` : null;
                            const paymentCoverage: IhgPriceCoverage = {
                                cash: { status: requested('cash') ? (cashOk ? 'available' : 'unverified') : 'not-requested', detail: requested('cash') ? partialDetail ?? (!cashOk ? 'IHG returned no verified room-only cash quote for the attempted properties.' : null) : null },
                                points: { status: requested('points') ? 'unverified' : 'not-requested', detail: requested('points') ? [partialDetail, reward].filter(Boolean).join(' ') : null },
                                cash_points: { status: requested('cash_points') ? 'unverified' : 'not-requested', detail: requested('cash_points') ? [partialDetail, reward].filter(Boolean).join(' ') : null },
                            };
                            const cashOnly = request.query.payments.length === 1 && requested('cash');
                            const status: IhgPriceResult['status'] = terminalStatus ?? (properties.length === 0 ? 'complete' : returned.length && cashOnly && scanUnattemptedHotels === 0 && !stoppedAfterVerifiedPrefix ? 'complete' : 'partial');
                            return { kind: 'hotel-ihg-prices-v1', status, phase: terminalStatus ? terminalPhase : 'completed', proof: request.expected, query: request.query, observedAt, resolvedDestination, hotels: [...returned], maxDistanceKm: request.maxDistanceKm, scanCoverage, paymentCoverage, accountStage: null };
                        };
                        // Keep whole hotels in deterministic catalog order. If their
                        // aggregate cannot cross the fixed wire boundary, omit only the
                        // deterministic tail and disclose each omission explicitly. A
                        // bounded binary search avoids reserializing the whole shrinking
                        // aggregate once per hotel at the 120-property ceiling.
                        const completed = fitIhgResultPrefix(priced.length, assemble, ihgPriceResponseLimit);
                        if (JSON.stringify(initial.proof) !== JSON.stringify(request.expected))
                            result = emptyIhgPriceResult(request, 'identity-mismatch', 'initial-account');
                        else if (JSON.stringify(final.proof) !== JSON.stringify(request.expected))
                            result = emptyIhgPriceResult(request, 'identity-mismatch', 'final-account');
                        else result = ihgPriceResultMatchesRequest(completed, request) ? completed : emptyIhgPriceResult(request, 'site-changed', 'property');
                    }
                }
            }
        }
    }
    catch (error) {
        // Provider page helpers classify expected network failures themselves. An
        // unexpected scripting rejection means the observed page/runtime contract
        // changed, so fail closed as site-changed rather than claiming connectivity.
        const status: IhgPriceResult['status'] = timedOut ? 'timeout' : signal.aborted ? 'cancelled' : error instanceof HotelFlowError ? flowStatus(error.reason) : 'site-changed';
        // A timeout thrown inside an account check keeps that check's last pending stage.
        result = failed(request, status, phase, status === 'timeout' && (phase === 'initial-account' || phase === 'final-account') ? accountPending : null);
    }
    finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
    }
    phase = 'cleanup';
    const cleanupComplete = await tabs.close();
    return { result: cleanupComplete ? result : failed(request, 'cleanup-failed', 'cleanup'), cleanupComplete };
}
