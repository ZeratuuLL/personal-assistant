import { MarriottTabAdapter } from './tab-adapter.js';
import { HotelFlowError, MarriottDestinationFlowError, hotelBounded, hotelPause, type HotelActivationPin, MarriottPriceInjectionFlowError, type HotelBrowserApi } from '../../runtime.js';
import { matchesMarriottRequestedUrl, type MarriottPublicQuery, publicMarriottPath } from './query.js';
import { type MarriottDirectSettlingDiagnostic, marriottRoomPageReasons, unverifiedMarriottRoomPoints, emptyMarriottPublicPrices, marriottPricePinReasons, validMarriottPublicPriceRequest, marriottPublicPricesMatch, type MarriottPublicPriceRequest, type MarriottPublicPriceResult, type MarriottPublicPricePage, type MarriottPublicPriceDiagnostic, type MarriottPriceReadDiagnostic } from './protocol.js';
import { performMarriottRateLanding, performMarriottRoomPoints } from './room-search.js';
type MarriottSettlingTabs = Pick<MarriottTabAdapter, 'marriottDestinationDocument'> & Partial<Pick<MarriottTabAdapter, 'marriottUpdateRevision' | 'waitForMarriottUpdate'>>;
// Post-action observation only. No submit or navigation is replayed here.
export async function settleMarriottResult(tabs: Pick<MarriottTabAdapter, 'marriottDestinationDocument'>, id: number, original: HotelActivationPin, deadline: number, signal: AbortSignal): Promise<{
    pin: HotelActivationPin;
    navigation: 'observed' | 'retained-form';
}> {
    const until = Math.min(deadline, Date.now() + 8000);
    let candidate: HotelActivationPin | null = null, originalSamples = 0, transitionSeen = false;
    while (Date.now() < until) {
        const current = await tabs.marriottDestinationDocument(id);
        if (Date.now() >= until)
            throw new HotelFlowError('timeout');
        if (current) {
            const url = new URL(current.href);
            if (url.origin !== 'https://www.marriott.com' || url.username || url.password || !publicMarriottPath(url.pathname))
                throw new MarriottDestinationFlowError({ stage: 'final-pin', reason: 'context-account' });
            if (current.href === original.href && current.documentId === original.documentId) {
                candidate = null;
                originalSamples++;
            }
            else {
                transitionSeen = true;
                originalSamples = 0;
                if (candidate?.href === current.href && candidate.documentId === current.documentId)
                    return { pin: current, navigation: 'observed' };
                candidate = current;
            }
        }
        else {
            candidate = null;
            originalSamples = 0;
        }
        await hotelPause(Math.min(250, Math.max(1, until - Date.now())), signal);
    }
    if (!transitionSeen && originalSamples >= 2)
        return { pin: original, navigation: 'retained-form' };
    if (!transitionSeen)
        throw new HotelFlowError('timeout');
    throw new HotelFlowError('site-changed');
}
// Direct entry has no native original pin or retained-form outcome.
export async function settleMarriottDirectResult(tabs: MarriottSettlingTabs, id: number, query: MarriottPublicQuery, deadline: number, signal: AbortSignal, observe?: (value: MarriottDirectSettlingDiagnostic) => void): Promise<HotelActivationPin> {
    const until = Math.min(deadline, Date.now() + 8000);
    const observation: MarriottDirectSettlingDiagnostic = { lastState: null, iterations: 0, maxReadMs: 0, maxPauseMs: 0 }, duration = (started: number) => Math.min(120000, Math.max(0, Date.now() - started)), report = () => observe?.({ ...observation });
    report();
    while (Date.now() < until) {
        const revision = tabs.marriottUpdateRevision?.(id);
        // One ready pin gets one immediate confirmation. Never retain a candidate
        // across a polling pause or spin without a pause when documents keep changing.
        let candidate: HotelActivationPin | null = null;
        for (let sample = 0; sample < 2; sample++) {
            if (signal.aborted)
                throw new HotelFlowError('cancelled');
            if (Date.now() >= until)
                throw new HotelFlowError('timeout');
            observation.iterations = Math.min(64, observation.iterations + 1);
            const readStarted = Date.now();
            let reading = true, current: HotelActivationPin | null;
            try {
                current = await hotelBounded(tabs.marriottDestinationDocument(id, undefined, 'initial-pin', state => {
                    if (reading)
                        observation.lastState = state;
                }), until - Date.now(), signal);
            }
            catch (error) {
                if (error instanceof HotelFlowError && error.reason === 'timeout')
                    observation.lastState = 'read-timeout';
                throw error;
            }
            finally {
                reading = false;
                observation.maxReadMs = Math.max(observation.maxReadMs, duration(readStarted));
                report();
            }
            if (Date.now() >= until)
                throw new HotelFlowError('timeout');
            if (!current)
                break;
            if (!matchesMarriottRequestedUrl(current.href, query.destination, query))
                throw new HotelFlowError('site-changed');
            if (candidate?.href === current.href && candidate.documentId === current.documentId)
                return current;
            candidate = current;
            observation.lastState = 'awaiting-stability';
            report();
        }
        const pauseStarted = Date.now();
        try {
            const pause = Math.min(250, Math.max(1, until - Date.now()));
            if (revision !== undefined && tabs.waitForMarriottUpdate)
                await tabs.waitForMarriottUpdate(id, revision, pause);
            else
                await hotelBounded(hotelPause(pause, signal), until - Date.now(), signal);
        }
        finally {
            observation.maxPauseMs = Math.max(observation.maxPauseMs, duration(pauseStarted));
            report();
        }
        if (Date.now() >= until)
            throw new HotelFlowError('timeout');
    }
    throw new HotelFlowError('timeout');
}
function publicFailure(status: string): MarriottPublicPriceResult['status'] {
    switch (status) {
        case 'access-denied':
        case 'challenge':
        case 'rate-limited':
        case 'site-changed':
        case 'browser-required':
        case 'permission-required':
        case 'cancelled':
        case 'timeout':
        case 'network-error':
        case 'cleanup-failed': return status;
        default: return 'site-changed';
    }
}
class PublicFailure extends Error {
    constructor(readonly status: MarriottPublicPriceResult['status']) { super(status); }
}
export async function performMarriottPublicPriceSearch(request: MarriottPublicPriceRequest, api: HotelBrowserApi, signal: AbortSignal): Promise<{
    result: MarriottPublicPriceResult;
    cleanupComplete: boolean;
}> {
    if (!validMarriottPublicPriceRequest(request))
        throw new HotelFlowError('site-changed');
    const controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    const started = Date.now();
    let stage: MarriottPublicPriceDiagnostic['stage'] = 'initialize', stageStarted = started;
    let priceRead: MarriottPriceReadDiagnostic | null = null;
    let selection: MarriottPublicPriceDiagnostic['selection'] = null;
    const observePriceRead = (phase: MarriottPriceReadDiagnostic['phase'], pageRead: MarriottPriceReadDiagnostic['pageRead'] = null, executionPart: MarriottPriceReadDiagnostic['executionPart'] = null, initialRead?: MarriottPriceReadDiagnostic['initialRead'], documentRead?: 'replacement') => { priceRead = { ...(documentRead ? { documentRead } : {}), phase, reason: null, pageRead, urlChange: null, executionPart, initialRead: phase === 'pre-pin' ? null : initialRead === undefined ? priceRead?.initialRead ?? null : initialRead }; };
    const retainedPriceRead = (error?: unknown): MarriottPriceReadDiagnostic | null => {
        if (stage !== 'price-read' || priceRead === null)
            return null;
        if (priceRead.phase === 'execution' && error instanceof MarriottPriceInjectionFlowError)
            return { ...priceRead, reason: 'injection-failed', injectionObservation: error.observation };
        if (['pre-pin', 'post-pin'].includes(priceRead.phase) && error instanceof MarriottDestinationFlowError && marriottPricePinReasons.includes(error.diagnostic.reason as any))
            return { ...priceRead, reason: error.diagnostic.reason as MarriottPriceReadDiagnostic['reason'], urlChange: error.urlChange };
        return priceRead;
    };
    let directSettling: MarriottDirectSettlingDiagnostic = { lastState: null, iterations: 0, maxReadMs: 0, maxPauseMs: 0 };
    const enter = (next: typeof stage) => { stage = next; stageStarted = Date.now(); };
    const diagnostic = (error?: unknown): MarriottPublicPriceDiagnostic => { const now = Date.now(), elapsedMs = Math.min(120000, Math.max(0, now - started)); return { stage, elapsedMs, stageElapsedMs: Math.min(elapsedMs, Math.max(0, now - stageStarted)), directSettling: stage === 'direct-settle' ? { ...directSettling } : null, priceRead: retainedPriceRead(error), selection: stage === 'select-execution' ? (selection ?? (error instanceof MarriottDestinationFlowError ? error.diagnostic : null)) : null }; };
    // Each optional enrichment stays within its own absolute deadline and cannot
    // replace verified cash evidence. The final five seconds belong to cleanup.
    const cashBudgetMs = 60000, ratesBudgetMs = 85000, rewardBudgetMs = 115000;
    const deadline = started + cashBudgetMs, ratesDeadline = started + ratesBudgetMs, roomPointsDeadline = started + rewardBudgetMs;
    const watchdogMs = request.roomPoints ? 120000 : request.rates ? 90000 : cashBudgetMs;
    const timer = setTimeout(abort, watchdogMs), tabs = new MarriottTabAdapter(api, controller.signal);
    let result = emptyMarriottPublicPrices(request, 'site-changed');
    // Either ready branch (direct or home-form): the first verified hotel's own rate link on
    // that branch's proven cash document `cashPin`, then room points only after the cash
    // room step verified its room page. Cash parts are already final and never touched;
    // the absolute deadlines above apply unchanged.
    const enrich = async (id: number, cashPin: HotelActivationPin, page: MarriottPublicPricePage) => {
        if (page.status !== 'ready')
            return;
        const reached: {
            pin: HotelActivationPin | null;
        } = { pin: null };
        if (request.rates)
            result.rates = await performMarriottRateLanding(tabs, api, id, cashPin, page.properties[0]!.name, page.properties[0]!.amount, request.query, ratesDeadline, controller.signal, reached);
        if (request.roomPoints) {
            const rates = result.rates!, cashRoom = rates.room;
            result.roomPoints = reached.pin && marriottRoomPageReasons.includes(rates.reason as never) ? await performMarriottRoomPoints(tabs, api, id, reached.pin, { checkIn: request.query.checkIn, checkOut: request.query.checkOut, adults: request.query.adults }, page.properties[0]!.name, { name: cashRoom?.name ?? null, rows: cashRoom ? [...cashRoom.rows] : null }, roomPointsDeadline, controller.signal) : unverifiedMarriottRoomPoints('rates-not-reached');
        }
    };
    try {
        await tabs.initialize();
        if (request.action === 'search-public-prices-direct-v1') {
            enter('direct-navigation');
            const id = await tabs.openMarriottResults(request.query);
            enter('direct-settle');
            const queryPin = await settleMarriottDirectResult(tabs, id, request.query, deadline, controller.signal, observation => { directSettling = observation; });
            // `cashPin` is the verified document the cash page was read from (a replacement
            // when one was adopted), never the settled queryPin it may have superseded.
            enter('price-read');
            const { page, pin: cashPin } = await tabs.marriottPublicPrices(id, queryPin, request.query.destination, request.query, request.scanLimit, deadline, observePriceRead, true);
            priceRead = null;
            result = { ...emptyMarriottPublicPrices(request, page.status), page };
            // Points only on this proven cash document; every points outcome keeps cash.
            await enrich(id, cashPin, page);
            if (page.status === 'query-unverified' || page.status === 'pricing-unavailable')
                result.diagnostic = diagnostic();
        }
        else {
            enter('open-home');
            const id = await tabs.openMarriottHome();
            enter('initial-document');
            let original: Awaited<ReturnType<MarriottTabAdapter['marriottDestinationDocument']>> = null;
            while (!original && Date.now() < deadline) {
                original = await tabs.marriottDestinationDocument(id);
                if (!original)
                    await hotelPause(250, controller.signal);
            }
            if (!original || Date.now() >= deadline)
                throw new HotelFlowError('timeout');
            enter('select-execution');
            const selected = await tabs.marriottPublicSelect(id, original, request.query.destination, deadline);
            selection = selected.diagnostic;
            if (selected.outcome !== 'selection-verified' || !selected.optionLabel) {
                result = emptyMarriottPublicPrices(request, selected.outcome === 'selection-unverified' ? (['no-option', 'ambiguous'].includes(selected.selectionReason ?? '') && selected.choices.length > 0 ? 'destination-ambiguous' : 'selection-unverified') : selected.outcome === 'submission-acknowledged' ? 'site-changed' : publicFailure(selected.outcome));
                if (result.status === 'destination-ambiguous')
                    result.choices = selected.choices;
            }
            else {
                const label = selected.optionLabel;
                enter('pre-submit-pin');
                await tabs.marriottDestinationDocument(id, original, 'final-pin');
                if (Date.now() >= deadline)
                    throw new HotelFlowError('timeout');
                enter('submit-execution');
                const ack = await tabs.marriottNativePage(id, original, request.query.destination, label, deadline);
                if (ack && ack.outcome !== 'submission-acknowledged')
                    throw new PublicFailure(publicFailure(ack.outcome));
                enter('default-settle');
                const defaultResult = await settleMarriottResult(tabs, id, original, deadline, controller.signal);
                if (defaultResult.navigation !== 'observed')
                    throw new HotelFlowError('site-changed');
                let queryPin = defaultResult.pin;
                if (!matchesMarriottRequestedUrl(queryPin.href, label, request.query)) {
                    enter('requested-navigation');
                    await tabs.marriottRequestedNavigation(id, queryPin, label, request.query, deadline);
                    enter('requested-settle');
                    const final = await settleMarriottResult(tabs, id, queryPin, deadline, controller.signal);
                    if (final.navigation !== 'observed' || !matchesMarriottRequestedUrl(final.pin.href, label, request.query))
                        throw new HotelFlowError('site-changed');
                    queryPin = final.pin;
                }
                enter('price-read');
                const { page, pin: cashPin } = await tabs.marriottPublicPrices(id, queryPin, label, request.query, request.scanLimit, deadline, observePriceRead);
                priceRead = null;
                result = { ...emptyMarriottPublicPrices(request, page.status), resolvedDestination: label, page };
                await enrich(id, cashPin, page);
            }
        }
        if (result.status !== 'ready' && result.diagnostic === null)
            result.diagnostic = diagnostic();
        if (!marriottPublicPricesMatch(result, request)) {
            enter('result-validation');
            result = { ...emptyMarriottPublicPrices(request, 'site-changed'), diagnostic: diagnostic() };
        }
    }
    catch (error) {
        result = emptyMarriottPublicPrices(request, Date.now() >= deadline ? 'timeout' : error instanceof PublicFailure ? error.status : error instanceof HotelFlowError ? publicFailure(error.reason) : 'network-error');
        result.diagnostic = diagnostic(error);
    }
    finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
    }
    enter('cleanup');
    const cleanupComplete = await tabs.close();
    return { result: cleanupComplete ? result : { ...emptyMarriottPublicPrices(request, 'cleanup-failed'), diagnostic: diagnostic() }, cleanupComplete };
}
