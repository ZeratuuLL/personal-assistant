import { type HiltonNativePriceInput, type HiltonNativePriceResult, type HiltonNativePriceQuote, type HiltonNativePriceStrategy, type HiltonNativePriceStatus, type HiltonNativePricePhase, type HiltonNativePriceReason, type HiltonNativeValidationReason, type HiltonNativeValidationEvidence } from './protocol.js';
export interface HiltonCatalogHotel {
    code: string;
    name: string;
    brand: string;
    address: string;
    open: boolean | null;
    reservationEnabled: boolean | null;
}
export type HiltonCatalogProgress = 'fetch-sent' | 'response-received';
// Diagnostics only: why the price flow's catalog loop did not confirm the search
// document (its re-pin, or a non-flow rejection of an injection). The older
// combined `document-continuity` stays valid for earlier results.
export const hiltonCatalogContinuityReasons = ['continuity-navigation-pending', 'continuity-blank', 'continuity-route-changed', 'continuity-injection-rejected', 'continuity-document-changed', 'continuity-document-loading', 'continuity-late-pending', 'continuity-late-route'] as const;
export type HiltonCatalogContinuityReason = typeof hiltonCatalogContinuityReasons[number];
export const hiltonCatalogFailureReasons = ['input-contract', 'operation-contract', 'environment-unavailable', 'environment-contract', 'identity-invalid', 'identity-missing', 'request-failed', 'http-response', 'response-contract', 'continuity-changed', 'destination-mismatch', 'catalog-contract', 'state-contract', 'driver-contract', 'document-continuity', ...hiltonCatalogContinuityReasons] as const;
export type HiltonCatalogFailureReason = typeof hiltonCatalogFailureReasons[number];
// Fixed class of where the search tab was after a continuity failure, from one
// bounded read-only look. Never a URL; evidence only, never a cause or a status.
export const hiltonCatalogLandings = ['same-route-same-document', 'same-route-new-document', 'same-route-document-unknown', 'search-other-query', 'hilton-sign-in', 'hilton-other', 'other-origin', 'pending', 'unavailable'] as const;
export type HiltonCatalogLanding = typeof hiltonCatalogLandings[number];
export interface HiltonCatalog {
    status: 'ok' | 'pending' | 'signed-out' | 'access-denied' | 'rate-limited' | 'site-changed' | 'network-error' | 'destination-unverified';
    resolvedDestination: string | null;
    hotels: HiltonCatalogHotel[];
    bounded: true;
    progress?: HiltonCatalogProgress;
    failure?: HiltonCatalogFailureReason;
}
export interface HiltonCatalogOperation {
    action: 'run' | 'stop';
    key: string;
}
// Native useGeocodeHSO address branch. Literal query/caller observed 2026-09-14.
// Serialized in MAIN; account metadata and the full response stay in this page.
export async function hiltonCatalogPage(destination: string, operation?: HiltonCatalogOperation): Promise<HiltonCatalog> {
    let progress: HiltonCatalogProgress | undefined;
    const empty = (status: HiltonCatalog['status'], failure?: HiltonCatalogFailureReason, resolvedDestination: string | null = null): HiltonCatalog => ({ status, resolvedDestination, hotels: [], bounded: true, ...progress ? { progress } : {}, ...failure ? { failure } : {} });
    const own = (o: any, k: string) => {
        if (!o || typeof o !== 'object')
            return;
        const d = Object.getOwnPropertyDescriptor(o, k);
        return d && Object.hasOwn(d, 'value') ? d.value : undefined;
    };
    if (typeof destination !== 'string' || !destination.trim() || destination.length > 75 || /[\x00-\x1f\x7f]/.test(destination) || location.origin !== 'https://www.hilton.com')
        return empty('site-changed', 'input-contract');
    const scope = globalThis as unknown as {
        __personalAssistantHiltonCatalogV1?: {
            key: string;
            href: string;
            read: () => HiltonCatalog;
            stop: () => HiltonCatalog;
        };
    };
    const property = '__personalAssistantHiltonCatalogV1';
    if (operation && (typeof operation !== 'object' || !['run', 'stop'].includes(operation.action) || !/^[a-f0-9]{32}$/.test(operation.key)))
        return empty('site-changed', 'operation-contract');
    const descriptor = Object.getOwnPropertyDescriptor(scope, property), current = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
    if (operation && current) {
        if (current.key !== operation.key || current.href !== location.href || typeof current.read !== 'function' || typeof current.stop !== 'function')
            return empty('site-changed', 'state-contract');
        return operation.action === 'stop' ? current.stop() : current.read();
    }
    if (operation?.action === 'stop')
        return empty('site-changed', 'state-contract');
    const execute = async (controller = new AbortController()): Promise<HiltonCatalog> => {
        const href = location.href, env = own(globalThis, '__ENV');
        if (!env)
            return empty('pending');
        const endpoint = (v: unknown) => {
            try {
                return typeof v === 'string' && v.length <= 512 && new URL(v, location.origin).href === 'https://www.hilton.com/graphql/customer';
            }
            catch {
                return false;
            }
        };
        if (own(env, 'APP_NAME') !== 'dx_shop_search_app' || !endpoint(own(env, 'BROWSER_DX_GQL_URI')) || !endpoint(own(env, 'DX_GRAPHQL_CLIENT_URI')))
            return empty('site-changed', 'environment-contract');
        const version = own(env, 'APP_VER') ?? 'dx_shop_search_app:0.0.1';
        if (typeof version !== 'string' || version.length > 128)
            return empty('site-changed', 'environment-contract');
        const clean = (s: unknown, n: number): s is string => typeof s === 'string' && s.length > 0 && s.length <= n && !/[\x00-\x1f\x7f]/.test(s);
        const metadata = () => {
            const cookies = document.cookie;
            if (cookies.length > 65536)
                throw Error();
            const found = cookies.split(';').map(p => p.trim()).filter(p => p.startsWith('webGuestMetadata='));
            if (found.length !== 1)
                return null;
            if (found[0]!.length > 8192)
                throw Error();
            const m = JSON.parse(decodeURIComponent(found[0]!.slice('webGuestMetadata='.length)));
            return m?.webGuestTokenType === 'user' && m.userRealm !== 'corp' && (/^[1-9]\d{0,31}$/.test(String(m.guestId))) ? String(m.guestId) + '|' + String(m.userRealm) : null;
        };
        let before: string | null;
        try {
            before = metadata();
        }
        catch {
            return empty('site-changed', 'identity-invalid');
        }
        if (!before)
            return empty('signed-out', 'identity-missing');
        const timer = setTimeout(() => controller.abort(), 15000);
        const onHide = () => controller.abort();
        addEventListener('pagehide', onHide, { once: true });
        try {
            const url = new URL('https://www.hilton.com/graphql/customer');
            const operationName = 'geocode_hotelSummaryOptions';
            for (const [k, v] of Object.entries({ appName: 'dx_shop_search_app', appVersion: version, operationName, originalOpName: operationName, bl: 'en' }))
                url.searchParams.set(k, v);
            progress = 'fetch-sent';
            const response = await fetch(url.href, { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Accept': 'application/json; charset=utf-8', 'dx-platform': 'web' }, body: JSON.stringify({ query: "query geocode_hotelSummaryOptions($address: String, $distanceUnit: HotelDistanceUnit, $language: String!, $location: GeocodeCoordinateInput, $placeId: String, $queryLimit: Int!, $sessionToken: String) {\n  geocode(\n    language: $language\n    address: $address\n    location: $location\n    placeId: $placeId\n    sessionToken: $sessionToken\n  ) {\n    match {\n      id\n      address {\n        city\n        country\n        state\n        postalCode\n      }\n      name\n      type\n      geometry {\n        location {\n          latitude\n          longitude\n        }\n        bounds {\n          northeast {\n            latitude\n            longitude\n          }\n          southwest {\n            latitude\n            longitude\n          }\n        }\n      }\n    }\n    hotelSummaryOptions(distanceUnit: $distanceUnit, sortBy: distance) {\n      bounds {\n        northeast {\n          latitude\n          longitude\n        }\n        southwest {\n          latitude\n          longitude\n        }\n      }\n      amenities {\n        id\n        name\n        hint\n      }\n      amenityCategories {\n        name\n        id\n        amenityIds\n      }\n      brands {\n        code\n        name\n      }\n      hotels(first: $queryLimit) {\n        _id: ctyhocn\n        amenityIds\n        brandCode\n        ctyhocn\n        distance\n        distanceFmt\n        facilityOverview {\n          allowAdultsOnly\n          homeUrlTemplate\n        }\n        name\n        display {\n          open\n          openDate\n          preOpenMsg\n          resEnabled\n          resEnabledDate\n          seasonallyClosed\n          seasonalReopenDate\n          treatments\n        }\n        contactInfo {\n          phoneNumber\n        }\n        address {\n          addressLine1\n          city\n          country\n          state\n        }\n        localization {\n          coordinate {\n            latitude\n            longitude\n          }\n        }\n        images {\n          master(ratios: [threeByTwo]) {\n            altText\n            ratios {\n              size\n              url\n            }\n          }\n        }\n        tripAdvisorLocationSummary {\n          numReviews\n          ratingFmt(decimal: 1)\n          ratingImageUrl\n        }\n        leadRate {\n          hhonors {\n            lead {\n              dailyRmPointsRate\n              dailyRmPointsRateNumFmt: dailyRmPointsRateFmt(hint: number)\n              ratePlan {\n                ratePlanName @toTitleCase\n                ratePlanDesc\n              }\n            }\n            max {\n              rateAmount\n              rateAmountFmt\n              dailyRmPointsRate\n              dailyRmPointsRateRoundFmt: dailyRmPointsRateFmt(hint: round)\n              dailyRmPointsRateNumFmt: dailyRmPointsRateFmt(hint: number)\n              ratePlan {\n                ratePlanCode\n              }\n            }\n            min {\n              rateAmount(decimal: 1)\n              rateAmountFmt\n              dailyRmPointsRate\n              dailyRmPointsRateRoundFmt: dailyRmPointsRateFmt(hint: round)\n              dailyRmPointsRateNumFmt: dailyRmPointsRateFmt(hint: number)\n              ratePlan {\n                ratePlanCode\n              }\n            }\n          }\n        }\n      }\n    }\n    ctyhocnList: hotelSummaryOptions(distanceUnit: $distanceUnit, sortBy: distance) {\n      hotelList: hotels(first: 150) {\n        ctyhocn\n      }\n    }\n  }\n  geocodeEn: geocode(\n    language: \"en\"\n    location: $location\n    address: $address\n    placeId: $placeId\n    sessionToken: $sessionToken\n  ) {\n    match {\n      name\n    }\n  }\n}", operationName, variables: { address: destination, language: 'en', placeId: null, queryLimit: 20 } }) });
            progress = 'response-received';
            if (response.status !== 200)
                return empty(response.status === 401 ? 'signed-out' : response.status === 403 ? 'access-denied' : response.status === 429 ? 'rate-limited' : 'network-error', 'http-response');
            if (!/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '') || response.headers.get('dx-completeness') === '0' || !response.body)
                return empty('site-changed', 'response-contract');
            const reader = response.body.getReader(), chunks: Uint8Array[] = [];
            let size = 0;
            while (true) {
                const p = await reader.read();
                if (p.done)
                    break;
                size += p.value.byteLength;
                if (size > 2097152) {
                    controller.abort();
                    void reader.cancel().catch(() => { });
                    return empty('site-changed', 'response-contract');
                }
                chunks.push(p.value);
            }
            const bytes = new Uint8Array(size);
            let at = 0;
            for (const c of chunks) {
                bytes.set(c, at);
                at += c.length;
            }
            const result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
            if (location.href !== href || metadata() !== before)
                return empty('site-changed', 'continuity-changed');
            if (result.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length))
                return empty('site-changed', 'response-contract');
            const data = result.data?.geocode, match = data?.match, options = data?.hotelSummaryOptions;
            if (!match || !clean(match.name, 256) || !clean(match.type, 64) || !Array.isArray(options?.hotels) || options.hotels.length > 20)
                return empty('site-changed', 'catalog-contract');
            // Require each stated place component to appear in native place/address data.
            // Country/state abbreviations are normalized; ambiguous unmatched text is surfaced.
            const words = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/united states(?: of america)?|u\.?s\.?a\.?/g, 'us').replace(/florida/g, 'fl').replace(/california/g, 'ca').replace(/new york/g, 'ny').replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/);
            const native = words([match.name, match.address?.city, match.address?.country, match.address?.state, match.address?.postalCode].filter(v => typeof v === 'string').join(' '));
            if (words(destination).some(w => !native.includes(w)))
                return empty('destination-unverified', 'destination-mismatch', match.name);
            const brands = new Map<string, string>();
            if (Array.isArray(options.brands))
                for (const b of options.brands)
                    if (clean(b?.code, 16) && clean(b?.name, 128))
                        brands.set(b.code, b.name);
            const hotels: HiltonCatalogHotel[] = [], seen = new Set<string>();
            for (const h of options.hotels) {
                if (typeof h?.ctyhocn !== 'string' || !/^[A-Z0-9]{5,8}$/.test(h.ctyhocn) || seen.has(h.ctyhocn) || !clean(h.name, 256) || !clean(h.brandCode, 16))
                    return empty('site-changed', 'catalog-contract');
                seen.add(h.ctyhocn);
                const parts = [h.address?.addressLine1, h.address?.city, h.address?.state, h.address?.country].filter(v => clean(v, 256));
                hotels.push({ code: h.ctyhocn, name: h.name, brand: brands.get(h.brandCode) ?? h.brandCode, address: parts.join(', '), open: typeof h.display?.open === 'boolean' ? h.display.open : null, reservationEnabled: typeof h.display?.resEnabled === 'boolean' ? h.display.resEnabled : null });
            }
            return { status: 'ok', resolvedDestination: match.name, hotels, bounded: true };
        }
        catch {
            return empty('network-error', 'request-failed');
        }
        finally {
            clearTimeout(timer);
            removeEventListener('pagehide', onHide);
            controller.abort();
        }
    };
    if (!operation)
        return execute();
    const controller = new AbortController();
    let done = false, result = empty('pending');
    let state: {
        key: string;
        href: string;
        read: () => HiltonCatalog;
        stop: () => HiltonCatalog;
    };
    const remove = () => {
        const value = Object.getOwnPropertyDescriptor(scope, property);
        if (value && Object.hasOwn(value, 'value') && value.value === state)
            delete scope.__personalAssistantHiltonCatalogV1;
    };
    state = { key: operation.key, href: location.href,
        read: () => {
            const value = !done && result.status === 'pending' && progress ? { ...result, progress } : result;
            if (done && value.status === 'pending')
                remove();
            return value;
        },
        stop: () => { controller.abort(); remove(); return !done && result.status === 'pending' && progress ? { ...result, progress } : result; },
    };
    try {
        Object.defineProperty(scope, property, { value: state, configurable: true });
    }
    catch {
        return empty('site-changed', 'state-contract');
    }
    void execute(controller).then(value => { result = value; done = true; }, () => { result = empty('network-error', 'request-failed'); done = true; });
    return state.read();
}
/** Fixed read-only native Hilton requests. Serialized alone into the pinned MAIN world. */
export async function hiltonNativePrices(input: HiltonNativePriceInput): Promise<HiltonNativePriceResult> {
    let phase: HiltonNativePricePhase = 'validation', requestCount = 0, cacheOrigin: HiltonNativePriceResult['cacheOrigin'] = null;
    let quotes: HiltonNativePriceQuote[] = [];
    const coverage: HiltonNativePriceResult['coverage'] = [];
    const reasons: HiltonNativePriceReason[] = ['response-metadata', 'malformed-json', 'malformed-envelope', 'graphql-errors', 'property-echo'];
    const finish = (status: HiltonNativePriceStatus, reason?: HiltonNativePriceReason): HiltonNativePriceResult => {
        const result: HiltonNativePriceResult = { status, phase, requestCount, cacheOrigin, quotes, coverage, ...reason ? { reason } : {} };
        if (JSON.stringify(result).length > 65536) {
            result.status = 'oversized';
            delete result.reason;
            result.quotes = [];
            result.coverage = coverage.map(({ strategy, status }) => ({ strategy, status: status === 'quoted' ? 'unverified' : status }));
        }
        return result;
    };
    const fail = (status: HiltonNativePriceStatus, reason?: HiltonNativePriceReason): never => { throw { nativePriceFailure: status, ...reason ? { nativePriceReason: reason } : {} }; };
    const obj = (v: unknown): Record<string, any> | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : null;
    const own = (o: unknown, k: string): unknown => {
        if (!obj(o))
            return undefined;
        const d = Object.getOwnPropertyDescriptor(o, k);
        return d && Object.hasOwn(d, 'value') ? d.value : undefined;
    };
    const exact = (o: Record<string, any>, required: string[], optional: string[] = []) => required.every(k => Object.hasOwn(o, k)) && Object.keys(o).every(k => required.includes(k) || optional.includes(k));
    const int = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
    const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
    const code = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(v) && !/[0-9]{8,}/.test(v);
    const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
    if (!obj(input) || !exact(input, ['ctyhocn', 'checkIn', 'checkOut', 'occupancy', 'currency', 'payments'], ['timeoutMs']) || typeof input.ctyhocn !== 'string' || !/^[A-Z0-9]{5,12}$/.test(input.ctyhocn) || !date(input.checkIn) || !date(input.checkOut) || input.checkOut <= input.checkIn || !Array.isArray(input.occupancy) || input.occupancy.length !== 1 || !input.occupancy.every(r => obj(r) && exact(r, ['adults', 'childAges']) && int(r.adults, 1, 3) && Array.isArray(r.childAges) && r.childAges.length === 0 && r.childAges.every(a => int(a, 0, 17))) || typeof input.currency !== 'string' || !/^[A-Z]{3}$/.test(input.currency) || !Array.isArray(input.payments) || input.payments.length < 1 || input.payments.length > 3 || new Set(input.payments).size !== input.payments.length || !input.payments.every(p => ['cash', 'points', 'cash_points'].includes(p)) || Object.hasOwn(input, 'timeoutMs') && !int(input.timeoutMs, 1, 240000))
        return finish('invalid-input');
    // Copy caller data once; subsequent requests cannot observe mutation of the input.
    input = JSON.parse(JSON.stringify(input)) as HiltonNativePriceInput;
    const requested: HiltonNativePriceStrategy[] = [...input.payments.includes('cash') ? ['cash-refundable', 'cash-nonrefundable'] as const : [], ...input.payments.includes('points') ? ['points'] as const : [], ...input.payments.includes('cash_points') ? ['cash_points'] as const : []];
    for (const strategy of requested)
        coverage.push({ strategy, status: 'unverified' });
    if (input.occupancy.some(r => r.childAges.length > 0)) {
        phase = 'completed';
        coverage.forEach(c => c.status = 'unsupported');
        return finish('unsupported');
    }
    let exponent: number;
    try {
        exponent = new Intl.NumberFormat('en', { style: 'currency', currency: input.currency }).resolvedOptions().maximumFractionDigits!;
        if (!int(exponent, 0, 4))
            throw Error();
    }
    catch {
        return finish('invalid-input');
    }
    const deadline = Date.now() + (input.timeoutMs ?? 120000), initialDocument = document, initialHref = location.href;
    let guestId: string | number = '', realm: unknown, cacheId = '';
    const publicText = (v: unknown, max = 512): string | null => {
        if (typeof v !== 'string')
            return null;
        const s = v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        if (!s || s.length > max || /[\u0000-\u001f\u007f]/.test(s) || /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/.test(s) || /\b\d{8,}\b/.test(s) || String(guestId).length >= 4 && s.includes(String(guestId)))
            return null;
        return s;
    };
    const visibleRefusal = (): HiltonNativePriceStatus | null => {
        for (const e of document.querySelectorAll('h1,h2,[role="alert"]')) {
            if (!e.getClientRects().length || getComputedStyle(e).visibility === 'hidden')
                continue;
            const s = (e.textContent ?? '').trim();
            if (/^(Access Denied|Forbidden)$/i.test(s))
                return 'access-denied';
            if (/^(Too Many Requests|Rate Limit Exceeded)$/i.test(s))
                return 'rate-limited';
            if (/^(Verify you are human|Verify your identity|Security verification)$/i.test(s))
                return 'challenge';
        }
        return null;
    };
    const metadata = (): {
        id: string | number;
        realm: unknown;
    } | null => {
        try {
            const raw = document.cookie;
            if (typeof raw !== 'string' || raw.length > 65536)
                return null;
            const parts = raw.split(';').filter(p => p.slice(0, p.indexOf('=')).trim() === 'webGuestMetadata');
            if (parts.length !== 1)
                return null;
            const encoded = parts[0]!.slice(parts[0]!.indexOf('=') + 1).trim();
            if (encoded.length > 8192)
                return null;
            const m = obj(JSON.parse(decodeURIComponent(encoded)));
            if (!m || m.webGuestTokenType !== 'user' || m.userRealm === 'corp' || !(typeof m.guestId === 'string' && /^[1-9]\d{0,31}$/.test(m.guestId) || int(m.guestId, 1)))
                return null;
            return { id: m.guestId, realm: m.userRealm };
        }
        catch {
            return null;
        }
    };
    const continuity = () => {
        const refusal = visibleRefusal();
        if (refusal)
            fail(refusal);
        if (document !== initialDocument || location.href !== initialHref || location.origin !== 'https://www.hilton.com' || location.pathname !== '/en/book/reservation/rooms/')
            fail('site-changed');
        const m = metadata();
        if (!m || String(m.id) !== String(guestId) || m.realm !== realm)
            fail('account-changed');
    };
    // Literal selection subsets of the public dx-res-ui documents. All declared
    // native variables and their native argument sites are retained. No payment,
    // client-account, authentication, token, or personal response fields are read.
    const shopQuery = `query hotel_shopAvailOptions_shopPropAvail($arrivalDate: String!, $ctyhocn: String!, $departureDate: String!, $language: String!, $guestLocationCountry: String, $numAdults: Int!, $numChildren: Int!, $numRooms: Int!, $displayCurrency: String, $guestId: BigInt, $specialRates: ShopSpecialRateInput, $rateCategoryTokens: [String], $selectedRoomRateCodes: [ShopRoomRateCodeInput!], $ratePlanCodes: [String], $pnd: String, $offerId: BigInt, $cacheId: String!, $knownGuest: Boolean, $modifyingReservation: Boolean, $currentlySelectedRoomTypeCode: String, $currentlySelectedRatePlanCode: String, $childAges: [Int], $adjoiningRoomStay: Boolean, $programAccountId: BigInt, $roomTypeSortInput: [ShopRoomTypeSortInput!], $includeCUCEligibility: Boolean, $bookedFor: ShopBookedFor) {
 hotel(ctyhocn: $ctyhocn, language: $language) {
  ctyhocn
  shopAvailOptions(input: {offerId: $offerId, pnd: $pnd}) { maxNumChildren }
  shopAvail(cacheId: $cacheId, input: {bookedFor: $bookedFor, guestLocationCountry: $guestLocationCountry, arrivalDate: $arrivalDate, departureDate: $departureDate, displayCurrency: $displayCurrency, numAdults: $numAdults, numChildren: $numChildren, numRooms: $numRooms, guestId: $guestId, specialRates: $specialRates, rateCategoryTokens: $rateCategoryTokens, selectedRoomRateCodes: $selectedRoomRateCodes, ratePlanCodes: $ratePlanCodes, knownGuest: $knownGuest, modifyingReservation: $modifyingReservation, childAges: $childAges, adjoiningRoomStay: $adjoiningRoomStay, programAccountId: $programAccountId, includeCUCEligibility: $includeCUCEligibility, includeGuests: true}) {
   currentlySelectedRoom: roomTypes(filter: {roomTypeCode: $currentlySelectedRoomTypeCode}) { roomTypeCode roomRates(filter: {ratePlanCode: $currentlySelectedRatePlanCode}) { ratePlanCode } }
   statusCode currencyCode
   roomTypes(sort: $roomTypeSortInput) { roomTypeCode roomTypeName roomOccupancy quickBookRate { ratePlanCode roomTypeCode ratePlan { confidentialRates specialRateType } } redemptionRoomRates(first: 1) { sufficientPoints pamEligibleRoomRate { roomTypeCode ratePlan { ratePlanCode rateCategoryToken redemptionType } } } }
  }
 }
}`;
    const roomQuery = `query hotel_shopAvailOptions_shopPropAvail($arrivalDate: String!, $ctyhocn: String!, $departureDate: String!, $language: String!, $guestLocationCountry: String, $numAdults: Int!, $numChildren: Int!, $numRooms: Int!, $displayCurrency: String, $guestId: BigInt, $specialRates: ShopSpecialRateInput, $rateCategoryTokens: [String], $selectedRoomRateCodes: [ShopRoomRateCodeInput!], $ratePlanCodes: [String], $pnd: String, $offerId: BigInt, $cacheId: String!, $knownGuest: Boolean, $selectedRoomTypeCode: String, $childAges: [Int], $adjoiningRoomStay: Boolean, $modifyingReservation: Boolean, $programAccountId: BigInt, $ratePlanDescEnhance: Boolean, $includeCUCEligibility: Boolean, $bookedFor: ShopBookedFor) {
 hotel(ctyhocn: $ctyhocn, language: $language) {
  ctyhocn shopAvailOptions(input: {offerId: $offerId, pnd: $pnd}) { maxNumChildren }
  shopAvail(cacheId: $cacheId, input: {bookedFor: $bookedFor, guestLocationCountry: $guestLocationCountry, arrivalDate: $arrivalDate, departureDate: $departureDate, displayCurrency: $displayCurrency, numAdults: $numAdults, numChildren: $numChildren, numRooms: $numRooms, guestId: $guestId, specialRates: $specialRates, rateCategoryTokens: $rateCategoryTokens, selectedRoomRateCodes: $selectedRoomRateCodes, ratePlanCodes: $ratePlanCodes, knownGuest: $knownGuest, childAges: $childAges, adjoiningRoomStay: $adjoiningRoomStay, modifyingReservation: $modifyingReservation, programAccountId: $programAccountId, ratePlanDescEnhance: $ratePlanDescEnhance, includeCUCEligibility: $includeCUCEligibility}) {
   statusCode currencyCode
   roomTypes(filter: {roomTypeCode: $selectedRoomTypeCode}) {
    roomTypeCode roomTypeName roomOccupancy
    roomOnlyRates { roomTypeCode ratePlanCode rateAmount guarantee { guarPolicyCode cxlPolicyCode depositRequired nonRefundable isAfterCxlDeadline } ratePlan { attributes confidentialRates ratePlanName ratePlanDesc ratePlanCode hhonorsMembershipRequired advancePurchase serviceChargesAndTaxesIncluded specialRateType } hhonorsDiscountRate { ratePlanCode roomTypeCode rateAmount guarantee { guarPolicyCode cxlPolicyCode } ratePlan { attributes confidentialRates ratePlanName ratePlanDesc ratePlanCode advancePurchase serviceChargesAndTaxesIncluded specialRateType } } serviceChargeDesc: serviceChargeDetails }
    redemptionRoomRates(first: 1) { cashRatePlan sufficientPoints pamEligibleRoomRate { ratePlan { ratePlanCode rateCategoryToken } roomTypeCode } roomTypeCode ratePlan { ratePlanDesc ratePlanName redemptionType } ratePlanCode totalCostPoints guarantee { depositRequired nonRefundable isAfterCxlDeadline } }
   }
  }
 }
}`;
    const paymentQuery = `query hotel_shopAvailOptions_shopPaymentOptions_shopPropAvail($arrivalDate: String!, $ctyhocn: String!, $departureDate: String!, $language: String!, $selectedRoomRateCodes: [ShopRoomRateCodeInput!]!, $guestId: BigInt, $specialRates: ShopSpecialRateInput, $rateCategoryTokens: [String], $ratePlanCodes: [String], $cacheId: String!, $numAdults: Int!, $numRooms: Int!, $offerId: BigInt, $programAccountId: BigInt, $isAddOnsQtySelectorEnabled: Boolean!, $displayInCurrencyCode: String, $bookedFor: ShopBookedFor) {
 hotel(ctyhocn: $ctyhocn, language: $language) {
  ctyhocn
  shopAvail(cacheId: $cacheId, input: {bookedFor: $bookedFor, arrivalDate: $arrivalDate, departureDate: $departureDate, numAdults: $numAdults, specialRates: $specialRates, guestId: $guestId, programAccountId: $programAccountId}) { statusCode }
  shopAvailOptions(input: {offerId: $offerId}) { maxNumChildren }
  shopPaymentOptions(input: {arrivalDate: $arrivalDate, departureDate: $departureDate, guestId: $guestId, selectedRoomRateCodes: $selectedRoomRateCodes, specialRates: $specialRates, rateCategoryTokens: $rateCategoryTokens, ratePlanCodes: $ratePlanCodes, numRooms: $numRooms, programAccountId: $programAccountId}, cacheId: $cacheId) {
   disclaimer { diamond48 hgfCharge hhonorsPointsAndMoney hhonorsPointsAndMoneyDeduction vatCharge }
   bookGuarantee { depositRequired nonRefundable cxlPolicyDesc cxlPolicyCode guarPolicyCode guarPolicyDesc isAfterCxlDeadline taxDisclaimers { title text } }
   totals {
    addOns { itemizedAddOns @include(if: $isAddOnsQtySelectorEnabled) { label } }
    currencyCode totalAddOnsAmount
    totalAmountAfterTax: guestTotalCostAfterTax
    totalAmountAfterTaxInDisplayCurrencyFmt: guestTotalCostAfterTaxFmt(currencyCode: $displayInCurrencyCode)
    totalAmountAfterTaxInMinorUnits: guestTotalCostAfterTax(strategy: minor)
    totalAmountBeforeTax totalCostPoints totalServiceCharges totalTaxes
    dailyTotals { totals { roomRate { ratePlanCode roomTypeCode serviceChargeDesc } } }
    roomRates {
     cashRatePlan ratePlanCode roomTypeCode amountBeforeTax totalCostPoints totalServiceCharges serviceChargeFeeType
     guarantee { guarPolicyCode cxlPolicyCode guarPolicyDesc cxlPolicyDesc }
     originalRoomTypeName
     pamEligibleRoomRate { cashRatePlan pamIncrements { amountBeforeTax totalCostPoints } ratePlan { ratePlanDesc ratePlanName redemptionType } ratePlanCode }
     roomType { roomOccupancy roomTypeCode roomTypeName }
     ratePlan { confidentialRates rateCategoryToken ratePlanCode ratePlanDesc ratePlanName serviceChargePeriods { charges { description amount } } specialRateType redemptionType serviceChargesAndTaxesIncluded }
    }
    taxPeriods { taxes { description } }
   }
   statusCode
  }
 }
}`;
    try {
        phase = 'configuration';
        const refusal = visibleRefusal();
        if (refusal)
            fail(refusal);
        if (location.origin !== 'https://www.hilton.com' || location.pathname !== '/en/book/reservation/rooms/')
            fail('site-changed');
        const env = own(globalThis, '__ENV'), endpoint = own(env, 'DX_GRAPHQL_CLIENT_URI'), version = own(env, 'APP_VER');
        if (typeof endpoint !== 'string' || endpoint.length > 512)
            fail('config-unsupported');
        let uri: URL;
        try {
            uri = new URL(endpoint as string, location.origin);
        }
        catch {
            fail('config-unsupported');
        }
        if (uri!.href !== 'https://www.hilton.com/graphql/customer')
            fail('config-unsupported');
        const appVersion = version === undefined ? 'dx-res-ui:0.0.1' : version;
        if (typeof appVersion !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:+-]{0,95}$/.test(appVersion))
            fail('config-unsupported');
        phase = 'session';
        const start = metadata();
        if (!start)
            fail('session-required');
        guestId = start!.id;
        realm = start!.realm;
        try {
            const stored = sessionStorage.getItem('ohwCacheId');
            if (stored === null) {
                cacheId = crypto.randomUUID();
                cacheOrigin = 'ephemeral';
            }
            else if (/^[A-Za-z0-9-]{1,128}$/.test(stored)) {
                cacheId = stored;
                cacheOrigin = 'existing';
            }
            else
                fail('site-changed');
        }
        catch {
            fail('site-changed');
        }
        const request = async (query: string, originalOpName: string, variables: Record<string, unknown>): Promise<Record<string, any>> => {
            continuity();
            if (requestCount >= 60 || Date.now() >= deadline)
                fail('timeout');
            const operationName = originalOpName === 'getShopPaymentOptions' ? 'hotel_shopAvailOptions_shopPaymentOptions_shopPropAvail' : 'hotel_shopAvailOptions_shopPropAvail';
            const url = 'https://www.hilton.com/graphql/customer?' + new URLSearchParams({ appName: 'dx-res-ui', appVersion: appVersion as string, operationName, originalOpName, bl: 'en', ctyhocn: input.ctyhocn });
            const controller = new AbortController(), timer = setTimeout(() => controller.abort(), Math.min(15000, Math.max(1, deadline - Date.now())));
            try {
                requestCount++;
                const response = await fetch(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Accept': 'application/json; charset=utf-8', 'dx-platform': 'web' }, body: JSON.stringify({ query, operationName, variables }) });
                continuity();
                if (response.status === 401)
                    fail('session-required');
                if (response.status === 403)
                    fail('access-denied');
                if (response.status === 429)
                    fail('rate-limited');
                if (response.status !== 200)
                    fail('network-error');
                if (response.redirected || !/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '') || response.headers.get('dx-completeness') === '0' || !response.body)
                    fail('query-unverified', 'response-metadata');
                const reader = response.body!.getReader(), chunks: Uint8Array[] = [];
                let length = 0;
                while (true) {
                    const part = await reader.read();
                    if (part.done)
                        break;
                    length += part.value.byteLength;
                    if (length > 2097152) {
                        controller.abort();
                        void reader.cancel().catch(() => { });
                        fail('oversized');
                    }
                    chunks.push(part.value);
                }
                continuity();
                if (controller.signal.aborted || Date.now() >= deadline)
                    fail('timeout');
                const bytes = new Uint8Array(length);
                let offset = 0;
                for (const chunk of chunks) {
                    bytes.set(chunk, offset);
                    offset += chunk.byteLength;
                }
                let payload: Record<string, any> | null;
                try {
                    payload = obj(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
                }
                catch {
                    fail('query-unverified', 'malformed-json');
                }
                if (!payload!)
                    fail('query-unverified', 'malformed-envelope');
                if (Object.hasOwn(payload!, 'errors')) {
                    if (!Array.isArray(payload!.errors))
                        fail('query-unverified', 'malformed-envelope');
                    // Only these existing HTTP-equivalent extension codes establish a denial.
                    // Unknown provider codes and messages never leave the page.
                    for (const error of payload!.errors) {
                        const code = obj(obj(error)?.extensions)?.code;
                        if (code === 401 || code === '401')
                            fail('session-required');
                        if (code === 403 || code === '403')
                            fail('access-denied');
                        if (code === 429 || code === '429')
                            fail('rate-limited');
                    }
                    if (payload!.errors.length)
                        fail('query-unverified', 'graphql-errors');
                }
                const hotel = obj(obj(payload!.data)?.hotel);
                if (!hotel || hotel.ctyhocn !== input.ctyhocn)
                    fail('query-unverified', 'property-echo');
                return hotel!;
            }
            catch (error) {
                continuity();
                if (obj(error)?.nativePriceFailure)
                    throw error;
                return fail(controller.signal.aborted ? 'timeout' : 'network-error');
            }
            finally {
                clearTimeout(timer);
                controller.abort();
            }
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
            allocation: 'points-and-money' | 'cash';
            retailCodes: string[];
            retailOverflow: boolean;
        };
        const tuple = (r: Selection, payment: boolean) => ({ numAdults: r.adults, numChildren: r.childAges.length, ratePlanCode: r.ratePlanCode, roomTypeCode: r.roomTypeCode, adjoiningRoom: false, addOns: null, ...payment ? { pamIncrementIndex: r.pamIncrementIndex, childAges: null } : {} });
        const variables = (room: number, selected: Selection[], award: boolean) => ({ arrivalDate: input.checkIn, departureDate: input.checkOut, ctyhocn: input.ctyhocn, language: 'en', numAdults: input.occupancy[room]!.adults, numChildren: 0, numRooms: input.occupancy.length, displayCurrency: input.currency, guestId, specialRates: specialRates(award), cacheId, knownGuest: true, modifyingReservation: false, childAges: null, adjoiningRoomStay: false, ...input.occupancy.length > 1 ? { selectedRoomRateCodes: selected.map(r => tuple(r, false)) } : {} });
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
        const payment = async (selected: Selection[], award: boolean) => request(paymentQuery, 'getShopPaymentOptions', { arrivalDate: input.checkIn, departureDate: input.checkOut, ctyhocn: input.ctyhocn, language: 'en', guestId, specialRates: specialRates(award), cacheId, selectedRoomRateCodes: selected.map(r => tuple(r, true)), numAdults: selected[0]!.adults, numRooms: input.occupancy.length, isAddOnsQtySelectorEnabled: false, displayInCurrencyCode: input.currency });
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
        const selectionEvidence = (selected: Selection[], rows: unknown[], failingIndex: number): HiltonNativeValidationEvidence | undefined => {
            const safe = (v: unknown): string | null => code(v) ? v : null;
            const kind = (v: unknown): 'missing' | 'null' | 'empty' | 'string' | 'other' => v === undefined ? 'missing' : v === null ? 'null' : v === '' ? 'empty' : typeof v === 'string' ? 'string' : 'other';
            return selected.length >= 1 && selected.length <= 9 && rows.length === selected.length ? { kind: 'room-selection', failingIndex,
                selected: selected.map(r => ({ roomTypeCode: safe(r.roomTypeCode), ratePlanCode: safe(r.ratePlanCode) })),
                returned: rows.map(v => { const r = obj(v), counterpart = obj(r?.pamEligibleRoomRate); return { roomTypeCode: safe(r?.roomTypeCode), ratePlanCode: safe(r?.ratePlanCode), nestedRoomTypeCode: safe(obj(r?.roomType)?.roomTypeCode), nestedRatePlanCode: safe(obj(r?.ratePlan)?.ratePlanCode), nativeLinkage: { currentRedemptionKind: kind(obj(r?.ratePlan)?.redemptionType), counterpartPresent: !!counterpart, counterpartRatePlanCode: safe(counterpart?.ratePlanCode), counterpartRedemptionKind: kind(obj(counterpart?.ratePlan)?.redemptionType) } }; }),
            } : undefined;
        };
        const normalize = (hotel: Record<string, any>, selected: Selection[], strategy: HiltonNativePriceStrategy): HiltonNativePriceQuote | null => {
            const reject = (reason: HiltonNativeValidationReason, evidence?: HiltonNativeValidationEvidence) => rejectStrategy(strategy, reason, evidence);
            const options = obj(hotel.shopPaymentOptions), totals = obj(options?.totals), rows = totals?.roomRates;
            if (!options || !totals || !Array.isArray(rows))
                return reject('totals-shape');
            if (rows.length !== selected.length)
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
            const used = new Set<number>(), matched: Record<string, any>[] = [];
            for (const s of selected) {
                const index = rows.findIndex((v: unknown, i: number) => !used.has(i) && obj(v)?.roomTypeCode === s.roomTypeCode && obj(v)?.ratePlanCode === s.ratePlanCode);
                if (index < 0)
                    return reject('room-selection', selectionEvidence(selected, rows, matched.length));
                used.add(index);
                const r = obj(rows[index])!;
                if (obj(r.roomType)?.roomTypeCode !== s.roomTypeCode || obj(r.ratePlan)?.ratePlanCode !== s.ratePlanCode)
                    return reject('room-metadata');
                if (!int(obj(r.roomType)?.roomOccupancy, s.adults))
                    return reject('occupancy');
                if (r.ratePlan.confidentialRates !== false && !(strategy === 'points' && totals.totalAmountAfterTaxInMinorUnits === 0 && totals.totalAmountAfterTax === 0))
                    return reject('confidential-cash');
                if (strategy.startsWith('cash-') && !retail(r))
                    return reject('retail-rate');
                matched.push(r);
            }
            const ref = refundable(options.bookGuarantee), cash = strategy.startsWith('cash-');
            if (!cash) {
                const duplicate = ambiguous(selected);
                if (duplicate >= 0)
                    return reject('room-selection', selectionEvidence(selected, rows, duplicate));
            }
            if (cash && totals.totalCostPoints !== 0)
                return reject('payment-amounts');
            if (cash && ref !== (strategy === 'cash-refundable')) {
                const tri = (v: unknown): boolean | null => typeof v === 'boolean' ? v : null;
                return reject('cancellation', selected.length >= 1 && selected.length <= 9 ? { kind: 'cancellation', desiredRefundable: strategy === 'cash-refundable', aggregateRefundable: ref, selectedRefundable: selected.map(r => r.candidateRefundable), nonRefundable: tri(obj(options.bookGuarantee)?.nonRefundable), isAfterCxlDeadline: tri(obj(options.bookGuarantee)?.isAfterCxlDeadline) } : undefined);
            }
            if (strategy === 'points' && totals.totalCostPoints <= 0)
                return reject('payment-amounts');
            if (strategy === 'cash_points' && (totals.totalCostPoints <= 0 || totals.totalAmountAfterTaxInMinorUnits <= 0))
                return reject('payment-amounts');
            if (!cash) {
                let points = 0;
                for (let i = 0; i < matched.length; i++) {
                    const r = matched[i]!, s = selected[i]!;
                    if (strategy === 'cash_points' && s.allocation === 'cash') {
                        if (!cashLeg(r))
                            return reject('payment-amounts');
                    }
                    else if (!s.redemptionType || publicText(r.ratePlan.redemptionType, 96) !== s.redemptionType || !int(r.totalCostPoints, 1) || s.expectedPoints !== null && r.totalCostPoints !== s.expectedPoints)
                        return reject('points-total');
                    points += r.totalCostPoints;
                    if (!int(points))
                        return reject('points-total');
                }
                if (points !== totals.totalCostPoints)
                    return reject('points-total');
                if (strategy === 'cash_points' && !selected.some(s => s.allocation === 'points-and-money'))
                    return reject('payment-amounts');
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
            for (const r of matched) {
                if (!addText(r.guarantee?.cxlPolicyDesc) || !addText(r.guarantee?.guarPolicyDesc))
                    return reject('policy-text');
                if (!Array.isArray(r.ratePlan.serviceChargePeriods)) {
                    continue;
                }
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
            }
            // The observed fee-period fields lack frequency/effective dates. Preserve
            // their amounts without inferring stay scope or completeness from a sum.
            const charges = num(totals.totalServiceCharges) ? totals.totalServiceCharges : null, taxes = num(totals.totalTaxes) ? totals.totalTaxes : null;
            const fees = 'unverified' as const; // Native fee-period frequency is not selected; never infer its scope.
            // Only an explicit true on every selected rate plan proves service charges are
            // inside the quoted amount. False/absent/mixed proves neither inclusion nor
            // exclusion (the flag describes the rate), and amount arithmetic proves neither.
            const serviceChargesIncluded = matched.length > 0 && matched.every(r => r.ratePlan.serviceChargesAndTaxesIncluded === true);
            const rooms: HiltonNativePriceQuote['rooms'] = [];
            for (let i = 0; i < selected.length; i++) {
                const s = selected[i]!, r = matched[i]!, roomTypeName = publicText(r.roomType.roomTypeName, 180), ratePlanName = publicText(r.ratePlan.ratePlanName, 180);
                if (!roomTypeName || !ratePlanName)
                    return reject('room-name');
                rooms.push({ roomTypeCode: s.roomTypeCode, ratePlanCode: s.ratePlanCode, roomTypeName, ratePlanName, adults: s.adults, childAges: [...s.childAges] });
            }
            return { payment: cash ? 'cash' : strategy === 'points' ? 'points' : 'cash_points', strategy, ctyhocn: input.ctyhocn, checkIn: input.checkIn, checkOut: input.checkOut, occupancy: input.occupancy.map(r => ({ adults: r.adults, childAges: [...r.childAges] })), scope: 'all_rooms_stay', rooms, cash: { currency: input.currency, totalMinor: totals.totalAmountAfterTaxInMinorUnits, totalMajor: totals.totalAmountAfterTaxInMinorUnits / 10 ** exponent, currencyExponent: exponent, taxes, serviceCharges: charges, mandatoryFees: fees, serviceChargeDetails: details, ...serviceChargesIncluded ? { serviceChargesIncluded: 'included' as const } : {} }, points: totals.totalCostPoints, cancellation: { refundable: ref, descriptions }, ...strategy === 'cash_points' ? { mixed: { mechanism: 'hilton-points-and-money' as const, splitCoverage: 'one-of-multiple' as const, roomAllocations: selected.map(s => s.allocation) } } : {} };
        };
        // Native payment modules6253/61612 orient the current redemption row and its
        // linked cash counterpart. Increment arrays always belong to the nested row.
        const ambiguous = (selected: Selection[], fullPoints = false) => selected.findIndex((s, i) => selected.slice(0, i).some(p => p.roomTypeCode === s.roomTypeCode && p.ratePlanCode === s.ratePlanCode && (p.adults !== s.adults || JSON.stringify(p.childAges) !== JSON.stringify(s.childAges) || fullPoints && p.awardPoints !== s.awardPoints || p.redemptionType !== s.redemptionType || p.expectedPoints !== s.expectedPoints || p.allocation !== s.allocation)));
        const prepare = (hotel: Record<string, any>, selected: Selection[], strategy: 'points' | 'cash_points'): Selection[] | null => {
            const rejected = (reason: HiltonNativeValidationReason, evidence?: HiltonNativeValidationEvidence): null => {
                // A failed original award keeps its first rejection and bounded evidence.
                if (!coverage.find(c => c.strategy === strategy)?.validationReason)
                    rejectStrategy(strategy, reason, evidence);
                return null;
            };
            const options = obj(hotel.shopPaymentOptions), totals = obj(options?.totals), rows = totals?.roomRates;
            if (!options || !totals || !Array.isArray(rows))
                return rejected('totals-shape');
            if (rows.length !== selected.length)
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
            type Match = {
                selected: Selection;
                row: Record<string, any>;
                counterpart: Record<string, any> | null;
                pam: Record<string, any> | null;
            };
            const matched: Match[] = [];
            if (strategy === 'cash_points') {
                if (selected.some(s => s.retailOverflow))
                    return rejected('room-selection');
                for (const value of rows) {
                    const r = obj(value);
                    if (!r || !code(r.roomTypeCode) || !code(r.ratePlanCode) || obj(r.roomType)?.roomTypeCode !== r.roomTypeCode || obj(r.ratePlan)?.ratePlanCode !== r.ratePlanCode)
                        return rejected('room-metadata');
                }
                const signature = (s: Selection) => JSON.stringify(s);
                const groups = new Map<string, {
                    selections: Selection[];
                    rows: Match[];
                }>();
                for (const s of selected) {
                    const key = signature(s), group = groups.get(key);
                    if (group)
                        group.selections.push(s);
                    else
                        groups.set(key, { selections: [s], rows: [] });
                }
                // Evaluate every possible original selection before assigning any row.
                // Different complete selections are intentionally not globally disambiguated.
                for (let index = 0; index < rows.length; index++) {
                    const r = obj(rows[index])!, plan = obj(r.ratePlan)!, counterpart = obj(r.pamEligibleRoomRate);
                    // Metadata for every row was verified before candidate disambiguation.
                    const candidates: Match[] = [];
                    for (const s of selected) {
                        if (r.roomTypeCode !== s.roomTypeCode || !int(obj(r.roomType)?.roomOccupancy, s.adults))
                            continue;
                        const linked = r.ratePlanCode === s.ratePlanCode || noRedemption(plan.redemptionType) && counterpart?.ratePlanCode === s.ratePlanCode;
                        if (linked) {
                            const isPAM = !noRedemption(plan.redemptionType), pam = isPAM ? r : counterpart, cash = isPAM ? counterpart : r;
                            if (!s.redemptionType || !pam || !code(pam.ratePlanCode) || pam.ratePlanCode !== s.ratePlanCode || publicText(obj(pam.ratePlan)?.redemptionType, 96) !== s.redemptionType || cash && (!code(cash.ratePlanCode) || cash.ratePlanCode === pam.ratePlanCode))
                                continue;
                            candidates.push({ selected: s, row: r, counterpart, pam });
                        }
                        else if (s.retailCodes.includes(r.ratePlanCode) && cashLeg(r)) {
                            // Native module71905 retains a non-PAM room's own cash code without an
                            // increment index, backed by this original room query's provenance.
                            candidates.push({ selected: s, row: r, counterpart, pam: null });
                        }
                    }
                    const keys = new Set(candidates.map(c => signature(c.selected)));
                    if (keys.size !== 1)
                        return rejected('room-selection', selectionEvidence(selected, rows, index));
                    groups.get(keys.values().next().value!)!.rows.push(candidates[0]!);
                }
                for (const group of groups.values())
                    if (group.rows.length !== group.selections.length)
                        return rejected('room-selection', selectionEvidence(selected, rows, 0));
                // Pair only within interchangeable groups, preserving requested room order.
                for (const s of selected) {
                    const match = groups.get(signature(s))!.rows.shift()!;
                    matched.push({ ...match, selected: s });
                }
            }
            else {
                const used = new Set<number>();
                for (const s of selected) {
                    const index = rows.findIndex((v: unknown, i: number) => { const r = obj(v); return !used.has(i) && r?.roomTypeCode === s.roomTypeCode && (r?.ratePlanCode === s.ratePlanCode || !obj(r?.ratePlan)?.redemptionType && obj(r?.pamEligibleRoomRate)?.ratePlanCode === s.ratePlanCode); });
                    if (index < 0)
                        return rejected('room-selection', selectionEvidence(selected, rows, matched.length));
                    used.add(index);
                    const r = obj(rows[index])!, plan = obj(r.ratePlan), counterpart = obj(r.pamEligibleRoomRate);
                    if (!code(r.roomTypeCode) || !code(r.ratePlanCode) || obj(r.roomType)?.roomTypeCode !== r.roomTypeCode || plan?.ratePlanCode !== r.ratePlanCode)
                        return rejected('room-metadata');
                    if (!int(obj(r.roomType)?.roomOccupancy, s.adults))
                        return rejected('occupancy');
                    const isPAM = !!plan.redemptionType, pam = isPAM ? r : counterpart, cash = isPAM ? counterpart : r;
                    if (!s.redemptionType || !pam || !code(pam.ratePlanCode) || pam.ratePlanCode !== s.ratePlanCode || publicText(obj(pam.ratePlan)?.redemptionType, 96) !== s.redemptionType || cash && (!code(cash.ratePlanCode) || cash.ratePlanCode === pam.ratePlanCode) || !isPAM && !noRedemption(plan.redemptionType))
                        return rejected('room-selection', selectionEvidence(selected, rows, matched.length));
                    matched.push({ selected: s, row: r, counterpart, pam });
                }
            }
            const duplicate = ambiguous(selected, strategy === 'points');
            if (duplicate >= 0)
                return rejected('room-selection', selectionEvidence(selected, rows, duplicate));
            let points = 0;
            for (const { row } of matched) {
                if (!int(row.totalCostPoints))
                    return rejected('points-total');
                points += row.totalCostPoints;
                if (!int(points))
                    return rejected('points-total');
            }
            if (points !== totals.totalCostPoints)
                return rejected('points-total');
            const prepared: Selection[] = [];
            for (const { selected: s, row, counterpart, pam } of matched) {
                if (!pam) {
                    prepared.push({ ...s, ratePlanCode: row.ratePlanCode, pamIncrementIndex: null, expectedPoints: 0, redemptionType: null, allocation: 'cash' });
                    continue;
                }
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
                const index = increments.findIndex((p: Record<string, any>) => strategy === 'points' ? p.amountBeforeTax === 0 && p.totalCostPoints > 0 && p.totalCostPoints === maximum && p.totalCostPoints === s.awardPoints : p.amountBeforeTax > 0 && p.totalCostPoints > 0);
                if (index < 0)
                    return rejected('payment-amounts');
                prepared.push({ ...s, ratePlanCode: pam.ratePlanCode, pamIncrementIndex: index, expectedPoints: increments[index].totalCostPoints });
            }
            if (strategy === 'cash_points' && !prepared.some(s => s.allocation === 'points-and-money'))
                return rejected('payment-amounts');
            const duplicatePrepared = ambiguous(prepared);
            if (duplicatePrepared >= 0)
                return rejected('room-selection', selectionEvidence(selected, rows, duplicatePrepared));
            return prepared;
        };
        const optionalPayment = async (selected: Selection[], strategy: 'points' | 'cash_points'): Promise<Record<string, any> | null> => {
            phase = strategy === 'points' ? 'payment-totals' : 'mixed-totals';
            try {
                return await payment(selected, true);
            }
            catch (error) {
                const failure = obj(error), reason = failure?.nativePriceReason;
                if (failure?.nativePriceFailure !== 'query-unverified' || !reasons.includes(reason) || quotes.length === 0)
                    throw error;
                continuity();
                clear(strategy);
                coverage.find(c => c.strategy === strategy)!.reason = reason;
                return null; // Caller must stop every later strategy and property.
            }
        };
        // One-room searches may try up to this many distinct occupancy-fit room types,
        // in native response order, when an earlier type has no candidate for the
        // strategy. Multi-room searches keep the first fit type for each room.
        const roomTypeAttempts = 3;
        // One-room cash strategies keep their availability and room-rate responses so a
        // later candidate is chosen without re-reading them. `tried` holds room/rate
        // keys whose final payment guarantee already rejected an unknown candidate.
        type Memo = {
            shop?: Record<string, any>;
            rates: Map<string, Record<string, any>>;
            tried: Set<string>;
        };
        const candidateKey = (roomTypeCode: string, ratePlanCode: string) => JSON.stringify([roomTypeCode, ratePlanCode]);
        const maxCashPaymentAttempts = 3;
        // `exhausted` means every fit room type in the native response was examined.
        const run = async (strategy: HiltonNativePriceStrategy, memo?: Memo): Promise<{
            selected: Selection[];
            hotel: Record<string, any>;
        } | {
            exhausted: boolean;
        }> => {
            const award = strategy === 'points', selected: Selection[] = [];
            for (let room = 0; room < input.occupancy.length; room++) {
                const base = variables(room, selected, award);
                let availability = memo?.shop;
                if (!availability) {
                    phase = 'shop-availability';
                    availability = await request(shopQuery, 'getShopAvail', { ...base, currentlySelectedRoomTypeCode: null, currentlySelectedRatePlanCode: null, roomTypeSortInput: [] });
                    if (memo)
                        memo.shop = availability;
                }
                const available = obj(availability.shopAvail);
                if (!available || available.currencyCode !== input.currency || !Array.isArray(available!.roomTypes))
                    fail('query-unverified');
                if (available!.roomTypes.length === 0)
                    return { exhausted: true };
                const fit: Record<string, any>[] = [];
                for (const v of available!.roomTypes) {
                    const r = obj(v);
                    if (r && code(r.roomTypeCode) && publicText(r.roomTypeName, 180) && int(r.roomOccupancy, input.occupancy[room]!.adults) && !fit.some(f => f.roomTypeCode === r.roomTypeCode))
                        fit.push(r);
                }
                if (!fit.length)
                    return { exhausted: true };
                const attempts = input.occupancy.length === 1 ? Math.min(roomTypeAttempts, fit.length) : 1;
                let chosen: Record<string, any> | undefined, rate: Record<string, any> | undefined, r: Record<string, any> | undefined;
                for (let attempt = 0; attempt < attempts && !rate; attempt++) {
                    chosen = fit[attempt]!;
                    let hotel = memo?.rates.get(chosen.roomTypeCode);
                    if (!hotel) {
                        phase = 'room-rates';
                        hotel = await request(roomQuery, 'getRoomRates', { ...base, selectedRoomTypeCode: chosen.roomTypeCode, ratePlanDescEnhance: true });
                        memo?.rates.set(chosen.roomTypeCode, hotel);
                    }
                    const avail = obj(hotel.shopAvail);
                    if (!avail || avail.currencyCode !== input.currency || !Array.isArray(avail!.roomTypes) || avail!.roomTypes.length !== 1 || obj(avail!.roomTypes[0])?.roomTypeCode !== chosen.roomTypeCode)
                        fail('query-unverified');
                    r = obj(avail!.roomTypes[0])!;
                    const rates = award ? r.redemptionRoomRates : r.roomOnlyRates;
                    if (!Array.isArray(rates))
                        fail('query-unverified');
                    let candidates: Record<string, any>[] = [];
                    for (const value of rates) {
                        const rate = obj(value);
                        if (!rate)
                            continue;
                        if (award) {
                            if (int(rate.totalCostPoints, 1))
                                candidates.push(rate);
                        }
                        else {
                            if (retail(rate))
                                candidates.push(rate);
                            const child = obj(rate.hhonorsDiscountRate);
                            if (child && retail(child))
                                candidates.push(child);
                        }
                    }
                    candidates = candidates.filter(rate => code(rate.ratePlanCode) && rate.roomTypeCode === chosen!.roomTypeCode && publicText(rate.ratePlan?.ratePlanName, 180) && !memo?.tried.has(candidateKey(chosen!.roomTypeCode, rate.ratePlanCode)));
                    if (!award) {
                        const desired = strategy === 'cash-refundable';
                        candidates = candidates.filter(rate => refundable(rate.guarantee) === desired || refundable(rate.guarantee) === null).sort((a, b) => Number(refundable(a.guarantee) === null) - Number(refundable(b.guarantee) === null) || (num(a.rateAmount) && num(b.rateAmount) ? a.rateAmount - b.rateAmount : 0));
                    }
                    rate = candidates[0];
                }
                if (!rate)
                    return { exhausted: attempts === fit.length };
                selected.push({ roomTypeCode: chosen!.roomTypeCode, ratePlanCode: rate.ratePlanCode, roomTypeName: chosen!.roomTypeName, ratePlanName: rate.ratePlan.ratePlanName, adults: input.occupancy[room]!.adults, childAges: [], pamIncrementIndex: null, candidateRefundable: refundable(rate.guarantee), awardPoints: award && int(rate.totalCostPoints, 1) ? rate.totalCostPoints : null, redemptionType: award ? publicText(rate.ratePlan?.redemptionType, 96) : null, expectedPoints: null, allocation: award ? 'points-and-money' : 'cash', ...award ? retailProvenance(r!, chosen!.roomTypeCode) : { retailCodes: [], retailOverflow: false } });
            }
            phase = 'payment-totals';
            return { selected, hotel: await payment(selected, award) };
        };
        for (const strategy of ['cash-refundable', 'cash-nonrefundable', 'points'] as const) {
            if (strategy === 'points' ? !input.payments.some(p => p === 'points' || p === 'cash_points') : !input.payments.includes('cash'))
                continue;
            const memo: Memo | undefined = strategy !== 'points' && input.occupancy.length === 1 ? { rates: new Map(), tried: new Set() } : undefined;
            const c = coverage.find(c => c.strategy === strategy);
            let completed = await run(strategy, memo);
            // Unexamined fit room types leave the strategy unverified, never unavailable.
            if (!('selected' in completed)) {
                if (completed.exhausted) {
                    if (c)
                        c.status = 'unavailable';
                    if (strategy === 'points') {
                        const mixed = coverage.find(c => c.strategy === 'cash_points');
                        if (mixed)
                            mixed.status = 'unavailable';
                    }
                }
                continue;
            }
            let quote = normalize(completed.hotel, completed.selected, strategy);
            // A one-room cash candidate of unknown refundability that its final payment
            // guarantee contradicts is replaced by the next distinct candidate. Known
            // candidates, other rejections and hard failures never retry; a quote still
            // needs the final guarantee to prove the requested refundability.
            for (let payments = 1; memo && !quote && payments < maxCashPaymentAttempts && c?.validationReason === 'cancellation' && completed.selected[0]!.candidateRefundable === null; payments++) {
                memo.tried.add(candidateKey(completed.selected[0]!.roomTypeCode, completed.selected[0]!.ratePlanCode));
                const next = await run(strategy, memo);
                if (!('selected' in next))
                    break;
                completed = next;
                quote = normalize(completed.hotel, completed.selected, strategy);
            }
            if (quote && c) {
                clear(strategy);
                quotes.push(quote);
                c.status = 'quoted';
            }
            if (strategy !== 'points')
                continue;
            if (!quote && input.payments.includes('points')) {
                const corrected = prepare(completed.hotel, completed.selected, 'points');
                if (corrected) {
                    const hotel = await optionalPayment(corrected, 'points');
                    if (!hotel)
                        break;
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
                const mixed = prepare(completed.hotel, completed.selected, 'cash_points');
                if (!mixed)
                    continue;
                const hotel = await optionalPayment(mixed, 'cash_points');
                if (!hotel)
                    break;
                clear('cash_points');
                const q = normalize(hotel, mixed, 'cash_points');
                if (q) {
                    quotes.push(q);
                    coverage.find(c => c.strategy === 'cash_points')!.status = 'quoted';
                }
            }
        }
        continuity();
        phase = 'completed';
        return finish(quotes.length === 0 ? (coverage.every(c => c.status === 'unavailable') ? 'unavailable' : 'partial') : coverage.every(c => c.status === 'quoted') && !input.payments.includes('cash_points') ? 'complete' : 'partial');
    }
    catch (error) {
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
        const reason = obj(error)?.nativePriceReason;
        return finish(safeStatus, safeStatus === 'query-unverified' && reasons.includes(reason) ? reason : undefined);
    }
}
