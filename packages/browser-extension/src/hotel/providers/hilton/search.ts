import { type HotelAccountStage } from '../../protocol.js';
import { HiltonTabAdapter, hiltonStabilityPause, hiltonLoginURL } from './tab-adapter.js';
import { HotelFlowError, hotelBounded, hotelPause, type HotelBrowserApi } from '../../runtime.js';
import { hiltonDocument } from './account-page.js';
import { hotelAccountProof } from '../../proof.js';
import { hiltonCatalogPage, type HiltonCatalog, type HiltonCatalogFailureReason, type HiltonCatalogProgress, type HiltonCatalogContinuityReason, type HiltonCatalogLanding, hiltonNativePrices } from './search-page.js';
import { validHiltonNativePriceResult, validHiltonPriceRequest, priceResultMatchesRequest, priceResponseLimit, type HiltonPriceRequest, type HiltonPriceResult } from './protocol.js';
import { ScanLedger } from '../../distance-scan.js';
export function emptyPriceResult(req: HiltonPriceRequest, status: HiltonPriceResult['status'], phase: HiltonPriceResult['phase'] = 'initialization'): HiltonPriceResult {
    return { kind: 'hotel-prices-v2', status, phase, proof: req.expected, query: req.query, observedAt: Date.now(), resolvedDestination: null, hotels: [], scan: { catalog: { hotels: 0, matching: 0, withinDistance: 0, distanceUnknown: 0, extent: 'provider-defined', stopReason: 'completed' }, attempts: { attempted: 0, noVerifiedPrice: 0, failed: 0, stopReason: 'completed' }, maxDistanceKm: req.maxDistanceKm }, requestCount: 0, bounded: true, nativeFailure: null, accountStage: null, catalogProgress: null, catalogFailure: null };
}
export function hiltonBookingURL(code: string, q: HiltonPriceRequest['query']): string {
    const url = new URL('https://www.hilton.com/en/book/reservation/rooms/');
    url.searchParams.set('ctyhocn', code);
    url.searchParams.set('arrivalDate', q.checkIn);
    url.searchParams.set('departureDate', q.checkOut);
    q.occupancy.forEach((r, i) => url.searchParams.set('room' + (i + 1) + 'NumAdults', String(r.adults)));
    url.searchParams.set('displayCurrency', q.currency);
    return url.href;
}
export function hiltonPriceURLMatches(actual: string | undefined, expected: string): boolean {
    try {
        if (!actual)
            return false;
        const current = new URL(actual), wanted = new URL(expected);
        if (current.origin !== wanted.origin || current.origin !== 'https://www.hilton.com' || current.pathname !== wanted.pathname || current.username || current.password)
            return false;
        for (const [key, value] of wanted.searchParams)
            if (current.searchParams.getAll(key).length !== 1 || current.searchParams.get(key) !== value)
                return false;
        return true;
    }
    catch {
        return false;
    }
}
export async function performHiltonPriceSearch(req: HiltonPriceRequest, api: HotelBrowserApi, signal: AbortSignal): Promise<{
    result: HiltonPriceResult;
    cleanupComplete: boolean;
}> {
    if (!validHiltonPriceRequest(req))
        throw new HotelFlowError('site-changed');
    const controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    const deadline = Date.now() + 240000, timer = setTimeout(abort, 240000), tabs = new HiltonTabAdapter(api, controller.signal);
    let phase: HiltonPriceResult['phase'] = 'initialization', result = emptyPriceResult(req, 'site-changed'), catalogProgress: HiltonCatalogProgress | null = null, catalogFailure: HiltonCatalogFailureReason | null = null, catalogLanding = null as HiltonCatalogLanding | null;
    const within = () => Math.max(1, deadline - Date.now());
    async function identity(id: number) {
        const end = Math.min(deadline, Date.now() + 20000);
        let lastStage: HotelAccountStage | undefined;
        while (Date.now() < end) {
            let state;
            try {
                state = await hotelBounded(tabs.inspect(id), Math.min(20000, end - Date.now()), controller.signal);
            }
            catch (error) {
                if (error instanceof HotelFlowError && error.reason === 'timeout')
                    throw new HotelFlowError('timeout', lastStage);
                throw error;
            }
            if (state.state === 'pending')
                lastStage = state.stage;
            if (state.state === 'authenticated') {
                const proof = await hotelAccountProof(req.expected.salt, state.identity);
                if (proof.identityDigest !== req.expected.identityDigest)
                    throw new HotelFlowError('identity-mismatch');
                return;
            }
            if (state.state !== 'pending')
                throw new HotelFlowError(state.state, state.stage);
            await hotelPause(150, controller.signal);
        }
        throw new HotelFlowError('timeout', lastStage);
    }
    // Finite reason the last pin did not confirm its document; reported only by the
    // catalog loop. Outcomes are unchanged: the same cases return null or throw.
    let pinMiss = null as HiltonCatalogContinuityReason | null;
    async function pin(id: number, expectedURL: string, expectedDocument?: string) {
        pinMiss = null;
        const t = await hotelBounded(api.tabs.get(id), 2000, controller.signal);
        if (t.pendingUrl) {
            pinMiss = 'continuity-navigation-pending';
            return null;
        }
        if (t.url === 'about:blank') {
            pinMiss = 'continuity-blank';
            return null;
        }
        if (!hiltonPriceURLMatches(t.url, expectedURL)) {
            pinMiss = 'continuity-route-changed';
            throw new HotelFlowError('site-changed');
        }
        const found = await hotelBounded(api.scripting.executeScript({ target: { tabId: id, ...(expectedDocument ? { documentIds: [expectedDocument] } : {}) }, injectImmediately: true, world: 'ISOLATED', func: hiltonDocument, args: [] }), 2500, controller.signal).catch((error: unknown) => {
            if (!(error instanceof HotelFlowError))
                pinMiss = 'continuity-injection-rejected';
            throw error;
        });
        if (found.length !== 1 || !found[0]?.documentId || expectedDocument && found[0].documentId !== expectedDocument) {
            pinMiss = 'continuity-document-changed';
            throw new HotelFlowError('site-changed');
        }
        if (found[0].result === 'loading') {
            pinMiss = 'continuity-document-loading';
            return null;
        }
        if (found[0].result !== 'ready') {
            pinMiss = 'continuity-document-changed';
            throw new HotelFlowError('site-changed');
        }
        const again = await hotelBounded(api.tabs.get(id), 2000, controller.signal);
        if (again.pendingUrl) {
            pinMiss = 'continuity-late-pending';
            return null;
        }
        if (!hiltonPriceURLMatches(again.url, expectedURL)) {
            pinMiss = 'continuity-late-route';
            return null;
        }
        return found[0].documentId;
    }
    // After a catalog continuity failure: one bounded (<=3 s, inside the existing
    // deadline) read-only look at where the search tab went. Tab reads only, plus the
    // existing ISOLATED document pin on the exact search route. Keeps one fixed class,
    // never a URL; any failure, cancellation or exhausted budget is `unavailable`.
    async function landing(id: number, expectedURL: string, expectedDocument: string): Promise<HiltonCatalogLanding> {
        try {
            const end = Math.min(Date.now() + 3000, deadline - 25000), left = (cap: number) => Math.max(1, Math.min(cap, end - Date.now()));
            if (end <= Date.now())
                return 'unavailable';
            let t = await hotelBounded(api.tabs.get(id), left(2000), controller.signal);
            while (t.pendingUrl || t.url === 'about:blank') {
                if (Date.now() + 250 >= end)
                    return 'pending';
                await hotelPause(250, controller.signal);
                t = await hotelBounded(api.tabs.get(id), left(2000), controller.signal);
            }
            let url: URL;
            try {
                url = new URL(t.url ?? '');
            }
            catch {
                return 'unavailable';
            }
            if (url.origin !== 'https://www.hilton.com')
                return 'other-origin';
            if (hiltonPriceURLMatches(t.url, expectedURL)) {
                const found: {
                    documentId?: string;
                }[] = await hotelBounded(api.scripting.executeScript({ target: { tabId: id }, injectImmediately: true, world: 'ISOLATED', func: hiltonDocument, args: [] }), left(2500), controller.signal).catch(() => []);
                const document = found.length === 1 ? found[0]?.documentId : undefined;
                return !document ? 'same-route-document-unknown' : document === expectedDocument ? 'same-route-same-document' : 'same-route-new-document';
            }
            if (url.pathname === new URL(expectedURL).pathname)
                return 'search-other-query';
            return url.pathname === new URL(hiltonLoginURL).pathname ? 'hilton-sign-in' : 'hilton-other';
        }
        catch {
            return 'unavailable';
        }
    }
    async function navigate(id: number, url: string) {
        await hotelBounded(api.tabs.update(id, { url }), 5000, controller.signal);
        const end = Math.min(deadline - 25000, Date.now() + 30000);
        while (Date.now() < end) {
            const document = await pin(id, url);
            if (document)
                return document;
            await hotelPause(150, controller.signal);
        }
        throw new HotelFlowError('timeout');
    }
    try {
        await tabs.initialize();
        const tab = await tabs.open('home');
        phase = 'initial-account';
        await identity(tab);
        phase = 'catalog';
        const searchURL = 'https://www.hilton.com/en/search/?query=' + encodeURIComponent(req.query.destination);
        const searchDocument = await navigate(tab, searchURL);
        let catalog: HiltonCatalog | undefined;
        const readyEnd = Math.min(deadline - 25000, Date.now() + 45000);
        const catalogKey = [...crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
        try {
            while (Date.now() < readyEnd) {
                const rows = await hotelBounded(api.scripting.executeScript({ target: { tabId: tab, documentIds: [searchDocument] }, injectImmediately: true, world: 'MAIN', func: hiltonCatalogPage, args: [req.query.destination, { action: 'run', key: catalogKey }] }), 5000, controller.signal).catch(async (error: unknown) => {
                    if (!(error instanceof HotelFlowError)) {
                        catalogFailure = 'continuity-injection-rejected';
                        catalogLanding = await landing(tab, searchURL, searchDocument);
                    }
                    throw error;
                });
                if (rows.length !== 1 || rows[0]?.documentId !== searchDocument || !rows[0].result) {
                    catalogFailure = 'driver-contract';
                    throw new HotelFlowError('site-changed');
                }
                // This poll's request progress, independently checked, is kept before the re-pin.
                const rowProgress = typeof rows[0].result === 'object' ? (rows[0].result as {
                    progress?: unknown;
                }).progress : undefined;
                if (rowProgress === 'fetch-sent' || rowProgress === 'response-received')
                    catalogProgress = rowProgress;
                let confirmed: string | null;
                try {
                    confirmed = await pin(tab, searchURL, searchDocument);
                }
                catch (error) {
                    if (pinMiss) {
                        catalogFailure = pinMiss;
                        catalogLanding = await landing(tab, searchURL, searchDocument);
                    }
                    throw error;
                }
                if (confirmed !== searchDocument) {
                    catalogFailure = pinMiss ?? 'document-continuity';
                    catalogLanding = await landing(tab, searchURL, searchDocument);
                    throw new HotelFlowError('site-changed');
                }
                catalog = rows[0].result;
                if (catalog.progress)
                    catalogProgress = catalog.progress;
                if (catalog.failure)
                    catalogFailure = catalog.failure;
                if (catalog.status === 'pending' && !catalog.progress)
                    catalogFailure = 'environment-unavailable';
                if (catalog.status !== 'pending')
                    break;
                await hiltonStabilityPause(api, 750, controller.signal);
            }
        }
        finally {
            try {
                const current = await hotelBounded(api.tabs.get(tab), 2000);
                if (!current.pendingUrl && hiltonPriceURLMatches(current.url, searchURL))
                    await hotelBounded(api.scripting.executeScript({ target: { tabId: tab, documentIds: [searchDocument] }, injectImmediately: true, world: 'MAIN', func: hiltonCatalogPage, args: [req.query.destination, { action: 'stop', key: catalogKey }] }), 2500);
            }
            catch { }
        }
        if (!catalog || catalog.status === 'pending')
            throw new HotelFlowError('timeout');
        if (catalog.status !== 'ok') {
            result = emptyPriceResult(req, catalog.status, phase);
            result.catalogProgress = catalog.progress ?? catalogProgress;
            result.catalogFailure = catalog.failure ?? catalogFailure;
            if (catalog.status === 'destination-unverified')
                result.resolvedDestination = catalog.resolvedDestination;
        }
        else {
            result = { ...emptyPriceResult(req, 'complete', 'completed'), resolvedDestination: catalog.resolvedDestination };
            const candidates = catalog.hotels.filter(h => (!req.name || h.name.toLowerCase().includes(req.name.toLowerCase())) && (!req.brand || h.brand.toLowerCase().includes(req.brand.toLowerCase())));
            const selected = candidates.filter(h => h.distanceKm !== null && h.distanceKm <= req.maxDistanceKm).sort((a, b) => a.distanceKm! - b.distanceKm! || a.code.localeCompare(b.code));
            result.scan.catalog = { hotels: catalog.hotels.length, matching: candidates.length, withinDistance: selected.length, distanceUnknown: candidates.filter(h => h.distanceKm === null).length, extent: 'provider-defined', stopReason: 'completed' };
            const ledger = new ScanLedger();
            for (let hotelIndex = 0; hotelIndex < selected.length; hotelIndex++) {
                const hotel = selected[hotelIndex]!;
                if (within() < 45000) {
                    result.status = 'partial';
                    result.scan.attempts = ledger.coverage('time-budget');
                    break;
                }
                phase = 'booking';
                const booking = hiltonBookingURL(hotel.code, req.query);
                const document = await navigate(tab, booking);
                phase = 'pricing';
                const { destination, ...query } = req.query;
                const read = await hotelBounded(api.scripting.executeScript({ target: { tabId: tab, documentIds: [document] }, injectImmediately: true, world: 'MAIN', func: hiltonNativePrices, args: [{ ...query, ctyhocn: hotel.code, timeoutMs: Math.max(1000, within() - 25000) }] }), Math.max(1000, within() - 23000), controller.signal);
                if (read.length !== 1 || read[0]?.documentId !== document || !validHiltonNativePriceResult(read[0].result) || await pin(tab, booking, document) !== document)
                    throw new HotelFlowError('site-changed');
                const prices = read[0].result!;
                const fatal: {
                    [key: string]: HiltonPriceResult['status'];
                } = { 'session-required': 'signed-out', 'account-changed': 'identity-mismatch', 'access-denied': 'access-denied', 'rate-limited': 'rate-limited', 'challenge': 'challenge', 'site-changed': 'site-changed', 'query-unverified': 'site-changed', 'oversized': 'site-changed', 'config-unsupported': 'site-changed', 'invalid-input': 'site-changed' };
                if (fatal[prices.status]) {
                    result = emptyPriceResult(req, fatal[prices.status]!, phase);
                    result.nativeFailure = { status: prices.status, phase: prices.phase, ...prices.reason ? { reason: prices.reason } : {} };
                    break;
                }
                const priced = { ...hotel, prices };
                if (new TextEncoder().encode(JSON.stringify({ ...result, hotels: [...result.hotels, priced] })).byteLength > priceResponseLimit - 8192) {
                    (result.resultBudgetFailures ??= []).push({ code: hotel.code, requestCount: prices.requestCount });
                    ledger.record('failed');
                    result.requestCount += prices.requestCount;
                    result.status = 'partial';
                    result.scan.attempts = ledger.coverage(ledger.attempted === selected.length ? 'completed' : 'result-budget');
                    break;
                }
                result.hotels.push(priced);
                ledger.record(prices.quotes.length ? 'priced' : ['complete', 'unavailable'].includes(prices.status) ? 'no-verified-price' : 'failed');
                result.scan.attempts = ledger.coverage('completed');
                result.requestCount += prices.requestCount;
                if (!['complete', 'unavailable'].includes(prices.status))
                    result.status = 'partial';
                if (prices.status === 'timeout' || prices.coverage.some(c => c.reason !== undefined)) {
                    if (hotelIndex + 1 < selected.length) {
                        result.status = 'partial';
                        result.scan.attempts = ledger.coverage('provider-failure');
                    }
                    break;
                }
            }
            if (['complete', 'partial'].includes(result.status)) {
                phase = 'final-account';
                await tabs.navigate(tab, 'home');
                await identity(tab);
                phase = 'completed';
                result.phase = 'completed';
                result.observedAt = Date.now();
                if (!priceResultMatchesRequest(result, req))
                    throw new HotelFlowError('site-changed');
            }
        }
    }
    catch (error) {
        result = emptyPriceResult(req, signal.aborted ? 'cancelled' : Date.now() >= deadline ? 'timeout' : error instanceof HotelFlowError ? error.reason : 'site-changed', phase);
        result.accountStage = error instanceof HotelFlowError ? error.stage ?? null : null;
        if (phase === 'catalog') {
            result.catalogProgress = catalogProgress;
            result.catalogFailure = catalogFailure ?? 'driver-contract';
            if (catalogLanding)
                result.catalogLanding = catalogLanding;
        }
    }
    finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
    }
    const cleanupComplete = await tabs.close();
    return { result: cleanupComplete ? result : emptyPriceResult(req, 'cleanup-failed', 'cleanup'), cleanupComplete };
}
