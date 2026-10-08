import { type AccountProof } from '../../../account-protocol.js';
import { emptyIhgPriceResult, fallbackIhgPriceRewards, ihgPriceResultMatchesRequest, ihgPricedHotelValidationStage, validIhgPricedHotel, validIhgPriceRequest, validIhgPriceRewards, type IhgPriceRequest, type IhgPriceResult, type IhgRewardSummary } from './protocol.js';
import { ihgDestinationRedirectPage, ihgPublicRoutePhases, validIhgPublicRouteResult, ihgCatalogPage, ihgCatalogConfigWaitMs, validIhgCatalogPageResult, ihgOffersPage, validIhgOffersPageResult, type IhgOffersPageResult } from './search-page.js';
import { hotelAccountProof } from '../../proof.js';
import { ihgSiteInactiveIdentity } from './account-page.js';
import { IhgTabAdapter } from './tab-adapter.js';
import { HotelFlowError, hotelBounded, hotelPause, type HotelBrowserApi, type HotelActivationPin } from '../../runtime.js';
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);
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
/** Silent one-property IHG search in one owned inactive everyday-Chrome tab. */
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
    const deadline = Date.now() + 150000, timer = setTimeout(() => { timedOut = true; controller.abort(); }, 150000), tabs = new IhgTabAdapter(api, controller.signal);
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
            const state = await tabs.inspect(id);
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
                const catalogRows = await hotelBounded(api.scripting.executeScript({ target: { tabId: id, documentIds: [resultsPin.documentId] }, injectImmediately: true, world: 'MAIN', func: ihgCatalogPage, args: [resultsPin.href, request.query, resolvedDestination, request.name, request.brand, ihgCatalogConfigWaitMs] }), 45000, controller.signal), catalogRow = catalogRows.length === 1 ? catalogRows[0] : undefined;
                if (catalogRow?.documentId !== resultsPin.documentId || !validIhgCatalogPageResult(catalogRow.result, request.query, resolvedDestination, request.name, request.brand))
                    result = failed(request, 'site-changed', phase);
                else if (catalogRow.result.status !== 'ready') {
                    phase = catalogRow.result.phase;
                    result = failed(request, catalogRow.result.status === 'query-unverified' || catalogRow.result.status === 'destination-ambiguous' ? 'query-unverified' : catalogRow.result.status === 'unavailable' ? 'pricing-unavailable' : catalogRow.result.status, phase);
                }
                else {
                    const projected = catalogRow.result.property!, offerPin = await tabs.ihgRecoveryPin(id);
                    if (!offerPin || offerPin.documentId !== resultsPin.documentId || !resultsUrlMatches(offerPin.href, request, resolvedDestination))
                        throw new HotelFlowError('site-changed');
                    phase = 'offers';
                    const offerRows = await hotelBounded(api.scripting.executeScript({ target: { tabId: id, documentIds: [offerPin.documentId] }, injectImmediately: true, world: 'MAIN', func: ihgOffersPage, args: [offerPin.href, offerPin.href, request.query, resolvedDestination, projected] }), Math.min(45000, Math.max(1, deadline - Date.now())), controller.signal);
                    phase = 'offers-execution';
                    const rawOfferRow = offerRows.length === 1 ? offerRows[0] : undefined;
                    // Invalid reward data becomes a summary-only error; a hotel left without cash
                    // is then an unavailable reward request (explained after the final proof).
                    let offerRow: {
                        documentId?: string;
                        result: IhgOffersPageResult;
                    } | undefined = rawOfferRow && { documentId: rawOfferRow.documentId, result: sanitizeIhgOffersRewards(rawOfferRow.result, request) as IhgOffersPageResult };
                    if (offerRow && rawOfferRow!.result !== offerRow.result) {
                        const priced = (offerRow.result as {
                            hotel?: {
                                quotes?: unknown[];
                            };
                        }).hotel;
                        if (Array.isArray(priced?.quotes) && priced.quotes.length === 0)
                            offerRow = { ...offerRow, result: { status: 'unavailable', phase: 'offers-definitions', hotel: null, rewardSummary: fallbackIhgPriceRewards(request).summary } };
                    }
                    if (!offerRow)
                        result = failed(request, 'site-changed', phase);
                    else if (!validIhgOffersPageResult(offerRow.result, request.query, resolvedDestination, projected)) {
                        const raw = offerRow.result as unknown as {
                            status?: unknown;
                            phase?: unknown;
                            hotel?: unknown;
                        } | null, reported = raw?.phase;
                        if (raw?.status === 'ready') {
                            const stage = ihgPricedHotelValidationStage(raw.hotel, request);
                            phase = stage === 'valid' ? 'offers-validation-envelope' : stage.startsWith('property-') ? `offers-validation-${stage}` as IhgPriceResult['phase'] : stage === 'room-link' ? 'offers-validation-room-link' : stage === 'quotes' ? 'offers-validation-quotes' : stage === 'quote' ? 'offers-validation-quote' : stage === 'rewards' ? 'offers-validation-rewards' : 'offers-validation-identity';
                        }
                        else if (typeof reported === 'string' && ['offers-input-query', 'offers-input-document', 'offers-input-property', 'offers-correlation', 'offers-config', 'offers-fetch', 'offers-response-document', 'offers-response-href', 'offers-response-4xx', 'offers-response-5xx', 'offers-response-status', 'offers-response-length', 'offers-response-body', 'offers-response-size-lt4m', 'offers-response-size-ge4m', 'offers-response-html', 'offers-response-json', 'offers-shape', 'offers-projection', 'offers-definitions', 'offers-room', 'offers-occupancy', 'offers-policy', 'offers-money', 'offers-charges'].includes(reported))
                            phase = reported as IhgPriceResult['phase'];
                        else
                            phase = 'offers-validation';
                        result = failed(request, 'site-changed', phase);
                    }
                    else if (offerRow.result.status !== 'ready') {
                        const status = offerRow.result.status, page = offerRow.result, explained = page.rewardSummary;
                        const reported: IhgPriceResult['phase'] = rawOfferRow!.result !== offerRow.result ? 'offers-validation-rewards' : page.phase;
                        phase = reported;
                        result = failed(request, status === 'query-unverified' ? 'query-unverified' : status === 'unavailable' ? 'pricing-unavailable' : status, phase);
                        // A reward explanation is returned only after the final selected-account proof.
                        if (explained && page.status === 'unavailable') {
                            await tabs.navigate(id, 'home');
                            const final = await account(id, 'final-account');
                            if (final.kind === 'failure')
                                result = final.result;
                            else {
                                await tabs.confirmIhgStaleAnchor();
                                const explainedResult = { ...failed(request, 'pricing-unavailable', reported), rewardSummary: explained };
                                if (ihgPriceResultMatchesRequest(explainedResult, request))
                                    result = explainedResult;
                            }
                        }
                    }
                    else {
                        await tabs.navigate(id, 'home');
                        const final = await account(id, 'final-account');
                        if (final.kind === 'failure')
                            result = final.result;
                        else {
                            // The final proof is returned only while a stale anchor stays untouched.
                            await tabs.confirmIhgStaleAnchor();
                            const hotel = offerRow.result.hotel!, observedAt = Date.now();
                            if (catalogRow.result.candidateCount < 1 || !validIhgPricedHotel(hotel, request) || !Number.isSafeInteger(observedAt) || observedAt <= 0)
                                result = emptyIhgPriceResult(request, 'site-changed', 'property');
                            else if (JSON.stringify(initial.proof) !== JSON.stringify(request.expected))
                                result = emptyIhgPriceResult(request, 'identity-mismatch', 'initial-account');
                            else if (JSON.stringify(final.proof) !== JSON.stringify(request.expected))
                                result = emptyIhgPriceResult(request, 'identity-mismatch', 'final-account');
                            else {
                                const hotelName = hotel.name.toLowerCase().startsWith(hotel.brand.toLowerCase()) ? hotel.name : `${hotel.brand} ${hotel.name}`;
                                if (request.name && !hotelName.toLowerCase().includes(request.name.toLowerCase()) || request.brand && !hotel.brand.toLowerCase().includes(request.brand.toLowerCase()))
                                    result = emptyIhgPriceResult(request, 'query-unverified', 'property');
                                else {
                                    // Reward payments stay unverified here: only the harness's arithmetic validation
                                    // can make them available.
                                    const requested = (payment: 'cash' | 'points' | 'cash_points') => request.query.payments.includes(payment), summary = hotel.rewards.summary, cashOk = requested('cash') && hotel.quotes.length > 0, cashOnly = request.query.payments.length === 1 && requested('cash');
                                    const reward = ihgRewardDetail(summary);
                                    const completed: IhgPriceResult = { kind: 'hotel-ihg-prices-v1', status: cashOnly ? 'complete' : 'partial', phase: 'completed', proof: request.expected, query: request.query, observedAt, resolvedDestination, hotels: [hotel], candidateHotels: catalogRow.result.candidateCount, scannedHotels: 1, scanLimit: 1, paymentCoverage: {
                                            cash: { status: requested('cash') ? (cashOk ? 'available' : 'unverified') : 'not-requested', detail: requested('cash') && !cashOk ? 'IHG returned no verified room-only cash quote for this property.' : null },
                                            points: { status: requested('points') ? 'unverified' : 'not-requested', detail: requested('points') ? reward : null },
                                            cash_points: { status: requested('cash_points') ? 'unverified' : 'not-requested', detail: requested('cash_points') ? (summary.mixedDropped ? 'IHG Points & Cash options exceeded the reward budget and were omitted. ' : '') + reward : null },
                                        }, accountStage: null, rewardSummary: summary };
                                    result = ihgPriceResultMatchesRequest(completed, request) ? completed : emptyIhgPriceResult(request, 'site-changed', 'property');
                                }
                            }
                        }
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
