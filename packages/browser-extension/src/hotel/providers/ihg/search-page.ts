import { validIhgPriceQuery, type IhgPriceQuery, ihgPriceResponseLimit, ihgRewardsRequested, validIhgPricedHotel, validIhgRewardSummary, type IhgPriceRequest, type IhgPricedHotel, type IhgRewardSummary } from './protocol.js';
export interface IhgPropertyProjection {
    code: string;
    name: string;
    address: string;
    brand: string;
    availability: string;
    distanceKm: null;
    rating: null;
    roomLink: string;
}
export type IhgPropertyPageStatus = 'ready' | 'unavailable' | 'site-changed' | 'query-unverified';
export const ihgPropertyPageReasons = ['ready', 'input-contract', 'input-document', 'input-query', 'dom-limit', 'anchor-limit', 'card-limit', 'property-conflict', 'document-changed', 'exception', 'no-correlated-anchor', 'no-projectable-property', 'filter-miss'] as const;
export type IhgPropertyPageReason = typeof ihgPropertyPageReasons[number];
export interface IhgPropertyPageResult {
    status: IhgPropertyPageStatus;
    reason: IhgPropertyPageReason;
    candidateCount: number;
    property: IhgPropertyProjection | null;
}
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const safe = (value: unknown, max: number, empty = false): value is string => typeof value === 'string' && (empty || value.length > 0) && value.length <= max && value.replace(/\s+/g, ' ').trim() === value && !/[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:api[_-]?key|token|secret|authorization|password|credential|username)\s*[:=]/i.test(value);
export function validIhgPropertyPageResult(value: unknown, query: IhgPriceQuery, resolvedDestination: string, name: string | null, brand: string | null): value is IhgPropertyPageResult {
    if (!validIhgPriceQuery(query) || !safe(resolvedDestination, 160) || (name !== null && !safe(name, 128)) || (brand !== null && !safe(brand, 128)) || !object(value) || Object.keys(value).sort().join(',') !== 'candidateCount,property,reason,status' || !['ready', 'unavailable', 'site-changed', 'query-unverified'].includes(String(value.status)) || !ihgPropertyPageReasons.includes(value.reason as IhgPropertyPageReason) || !Number.isSafeInteger(value.candidateCount) || Number(value.candidateCount) < 0 || Number(value.candidateCount) > 512)
        return false;
    if (value.status !== 'ready')
        return value.property === null;
    if (value.reason !== 'ready')
        return false;
    const property = value.property;
    if (!object(property) || Object.keys(property).sort().join(',') !== 'address,availability,brand,code,distanceKm,name,rating,roomLink' || typeof property.code !== 'string' || !/^[A-Z0-9]{5}$/.test(property.code) || !safe(property.name, 256) || !safe(property.address, 1024, true) || !safe(property.brand, 128, true) || !safe(property.availability, 80, true) || property.distanceKm !== null || property.rating !== null || typeof property.roomLink !== 'string' || property.roomLink.length > 4096)
        return false;
    const display = property.name.toLowerCase().startsWith(property.brand.toLowerCase()) ? property.name : `${property.brand} ${property.name}`;
    if (name !== null && !display.toLowerCase().includes(name.toLowerCase()) || brand !== null && !property.brand.toLowerCase().includes(brand.toLowerCase()))
        return false;
    try {
        return propertyUrlMatches(new URL(property.roomLink), property.code, query, resolvedDestination);
    }
    catch {
        return false;
    }
}
function propertyUrlMatches(url: URL, code: string, query: IhgPriceQuery, destination: string): boolean {
    const month = (date: string) => String(Number(date.slice(5, 7)) - 1).padStart(2, '0') + date.slice(0, 4);
    const one = (key: string, value: string) => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value;
    const day = (key: string, date: string) => { const values = url.searchParams.getAll(key); return values.length === 1 && /^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!) && Number(values[0]) === Number(date.slice(8)); };
    const rate = (one('qRtP', '6CBARC') ? 1 : 0) + (one('qAAR', '6CBARC') ? 1 : 0) === 1;
    return url.origin === 'https://www.ihg.com' && !url.username && !url.password && !url.hash && url.pathname === '/hotels/us/en/find-hotels/select-roomrate' && url.search.length <= 4096 && one('qSlH', code) && one('qDest', destination) && day('qCiD', query.checkIn) && day('qCoD', query.checkOut) && one('qCiMy', month(query.checkIn)) && one('qCoMy', month(query.checkOut)) && one('qAdlt', String(query.adults)) && one('qRms', '1') && one('qChld', '0') && rate;
}
// Serialized alone into ISOLATED. It reads a finite anchor/card surface and
// never activates, focuses, navigates, fetches, or returns unrelated page text.
export function ihgPropertyPage(pinnedHref: string, query: IhgPriceQuery, resolvedDestination: string, name: string | null, brand: string | null): IhgPropertyPageResult {
    type Projection = IhgPropertyProjection;
    type Result = IhgPropertyPageResult;
    const fail = (status: IhgPropertyPageStatus, reason: IhgPropertyPageReason, count = 0): Result => ({ status, reason, candidateCount: count, property: null });
    const privateText = /[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization|password|passcode|credential|username)\s*[:=]|account|profile|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|member|loyalty|reservation|confirmation|payment|receipt|recent|history|saved/i;
    const clean = (value: unknown, max: number, empty = false): string | null => {
        if (typeof value !== 'string')
            return null;
        const text = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
        return (empty || text.length > 0) && text.length <= max && !privateText.test(text) ? text : null;
    };
    const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
    const validQuery = () => query && typeof query === 'object' && !Array.isArray(query) && Object.keys(query).sort().join(',') === 'adults,checkIn,checkOut,currency,destination,payments' && clean(query.destination, 160) !== null && date(query.checkIn) && date(query.checkOut) && query.checkOut > query.checkIn && Number.isInteger(query.adults) && query.adults >= 1 && query.adults <= 4 && query.currency === 'USD' && Array.isArray(query.payments) && query.payments.length >= 1 && query.payments.length <= 3 && query.payments.every(payment => payment === 'cash' || payment === 'points' || payment === 'cash_points') && new Set(query.payments).size === query.payments.length && clean(resolvedDestination, 160) !== null && (name === null || clean(name, 128) !== null) && (brand === null || clean(brand, 128) !== null);
    const month = (value: string) => String(Number(value.slice(5, 7)) - 1).padStart(2, '0') + value.slice(0, 4);
    const matches = (url: URL, code: string, path: string) => { const one = (key: string, value: string) => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value; const day = (key: string, value: string) => { const values = url.searchParams.getAll(key); return values.length === 1 && /^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!) && Number(values[0]) === Number(value.slice(8)); }; const rate = path.endsWith('hotel-search') ? one('qRtP', '6CBARC') : (one('qRtP', '6CBARC') ? 1 : 0) + (one('qAAR', '6CBARC') ? 1 : 0) === 1; return url.origin === 'https://www.ihg.com' && !url.username && !url.password && !url.hash && url.pathname === path && url.search.length <= 4096 && one('qDest', resolvedDestination) && day('qCiD', query.checkIn) && day('qCoD', query.checkOut) && one('qCiMy', month(query.checkIn)) && one('qCoMy', month(query.checkOut)) && one('qAdlt', String(query.adults)) && one('qRms', '1') && one('qChld', '0') && rate && (path.endsWith('hotel-search') || one('qSlH', code)); };
    try {
        if (!validQuery())
            return fail('site-changed', 'input-contract');
        if (location.href !== pinnedHref || location.origin !== 'https://www.ihg.com')
            return fail('site-changed', 'input-document');
        const root = document.documentElement;
        if (!root)
            return fail('site-changed', 'input-document');
        let current: URL;
        try {
            current = new URL(pinnedHref);
        }
        catch {
            return fail('site-changed', 'input-document');
        }
        if (!matches(current, '', '/hotels/us/en/find-hotels/hotel-search'))
            return fail('query-unverified', 'input-query');
        const pending: Node[] = [root], seen = new Set<Node>(), anchors: HTMLAnchorElement[] = [];
        let steps = 0;
        while (pending.length) {
            const node = pending.pop()!;
            if (++steps > 24000 || seen.has(node))
                return fail('site-changed', 'dom-limit');
            seen.add(node);
            if (node.nodeType === 1) {
                const element = node as Element;
                if (element instanceof HTMLAnchorElement && element.hasAttribute('href'))
                    anchors.push(element);
                if (['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'TEXTAREA', 'FORM', 'NAV', 'FOOTER'].includes(element.tagName))
                    continue;
            }
            let child = node.lastChild;
            while (child) {
                if (pending.length > 24000)
                    return fail('site-changed', 'dom-limit');
                pending.push(child);
                child = child.previousSibling;
            }
        }
        if (anchors.length > 512)
            return fail('site-changed', 'anchor-limit');
        const properties = new Map<string, Projection>();
        let correlated = 0, cardLimited = false;
        for (const anchor of anchors) {
            let url: URL;
            try {
                url = new URL(anchor.href);
            }
            catch {
                continue;
            }
            const code = url.searchParams.get('qSlH');
            if (!code || !/^[A-Z0-9]{5}$/.test(code) || !matches(url, code, '/hotels/us/en/find-hotels/select-roomrate'))
                continue;
            correlated++;
            let card: Element = anchor;
            for (let depth = 0; depth < 6 && card.parentElement && !['BODY', 'HTML'].includes(card.parentElement.tagName); depth++) {
                card = card.parentElement;
                if (card.matches('article,li,[data-hotel-card],[class*="hotel-card" i],[class*="property-card" i]'))
                    break;
            }
            const nodes: Element[] = [];
            const work: Node[] = [card];
            let cardSteps = 0;
            while (work.length) {
                const node = work.pop()!;
                if (++cardSteps > 512) {
                    nodes.length = 0;
                    cardLimited = true;
                    break;
                }
                if (node.nodeType === 1) {
                    const element = node as Element;
                    if (['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'INPUT', 'SELECT', 'TEXTAREA', 'FORM'].includes(element.tagName))
                        continue;
                    nodes.push(element);
                }
                let child = node.lastChild;
                while (child) {
                    work.push(child);
                    child = child.previousSibling;
                }
            }
            if (!nodes.length)
                continue;
            const attr = (name: string, max: number) => clean(anchor.getAttribute(name), max);
            let name = attr('data-hotel-name', 256);
            let address = attr('data-hotel-address', 1024) ?? '';
            let brand = attr('data-hotel-brand', 128) ?? '';
            for (const element of nodes) {
                if (name === null && (element.matches('h1,h2,h3,h4,[itemprop="name"],[data-hotel-name],[class*="hotel-name" i],[class*="property-name" i]')))
                    name = clean(element.textContent, 256);
                if (!address && (element.matches('address,[itemprop="address"],[itemprop="streetAddress"],[data-hotel-address],[class*="hotel-address" i],[class*="property-address" i]')))
                    address = clean(element.textContent, 1024, true) ?? '';
                if (!brand && (element.matches('[data-hotel-brand],[class*="hotel-brand" i],[class*="property-brand" i]')))
                    brand = clean(element.textContent, 128, true) ?? '';
            }
            if (name === null) {
                const label = clean(anchor.getAttribute('aria-label') ?? anchor.textContent, 256);
                if (label && !/^(?:select|view|book|rooms?|rates?)(?:\s|$)/i.test(label))
                    name = label;
            }
            if (name === null)
                continue;
            const closed = new URL('https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate');
            for (const key of ['qDest', 'qCiD', 'qCoD', 'qCiMy', 'qCoMy', 'qAdlt', 'qRms', 'qChld'] as const)
                closed.searchParams.set(key, url.searchParams.get(key)!);
            const rateKey = url.searchParams.has('qRtP') ? 'qRtP' : 'qAAR';
            closed.searchParams.set(rateKey, '6CBARC');
            closed.searchParams.set('qSlH', code);
            const projection: Projection = { code, name, address, brand, availability: 'AVAILABLE', distanceKm: null, rating: null, roomLink: closed.href };
            const prior = properties.get(code);
            if (prior && JSON.stringify(prior) !== JSON.stringify(projection))
                return fail('site-changed', 'property-conflict');
            properties.set(code, projection);
        }
        if (location.href !== pinnedHref || document.documentElement !== root)
            return fail('site-changed', 'document-changed');
        const values = [...properties.values()];
        if (!values.length)
            return fail(cardLimited ? 'site-changed' : 'unavailable', cardLimited ? 'card-limit' : correlated ? 'no-projectable-property' : 'no-correlated-anchor', 0);
        const selected = values.find(property => { const display = property.name.toLowerCase().startsWith(property.brand.toLowerCase()) ? property.name : `${property.brand} ${property.name}`; return (name === null || display.toLowerCase().includes(name.toLowerCase())) && (brand === null || property.brand.toLowerCase().includes(brand.toLowerCase())); });
        if (!selected)
            return fail('unavailable', 'filter-miss', values.length);
        return { status: 'ready', reason: 'ready', candidateCount: values.length, property: selected };
    }
    catch {
        return fail('site-changed', 'exception');
    }
}
export type IhgCatalogPageStatus = 'ready' | 'destination-ambiguous' | 'unavailable' | 'access-denied' | 'rate-limited' | 'network-error' | 'site-changed' | 'query-unverified';
// Fixed catalog phases. The `catalog-` phases name the destination lookup this
// helper repeats on the results document, distinct from the route helper's phases.
// v18: `catalog-config-*` name the bounded configuration wait's terminal state;
// `catalog-input-config` stays valid for older results.
export const ihgCatalogPagePhases = ['catalog-input-query', 'catalog-input-document', 'catalog-input-config',
    'catalog-config-timeout-absent', 'catalog-config-timeout-page', 'catalog-config-timeout-endpoint', 'catalog-config-timeout-key', 'catalog-config-lexical', 'catalog-config-invalid-page', 'catalog-config-invalid-endpoint', 'catalog-config-invalid-key', 'catalog-config-threw', 'catalog-config-accessor', 'catalog-config-document',
    'catalog-destination-request', 'catalog-destination-response-document', 'catalog-destination-response-4xx', 'catalog-destination-response-5xx', 'catalog-destination-response-status', 'catalog-destination-response-body', 'catalog-destination-shape', 'catalog-destination-match',
    'destination-proof', 'results-config', 'results-request', 'results-response-document', 'results-response-href', 'results-response-4xx', 'results-response-5xx', 'results-response-status', 'results-response-body', 'results-shape', 'property-projection'] as const;
export type IhgCatalogPagePhase = typeof ihgCatalogPagePhases[number];
export interface IhgCatalogPageResult {
    status: IhgCatalogPageStatus;
    phase: IhgCatalogPagePhase;
    resolvedDestination: string | null;
    resultsHref: string | null;
    candidateCount: number;
    property: IhgPropertyProjection | null;
}
// The flow's fixed bound for the configuration wait; the helper accepts 0..this.
export const ihgCatalogConfigWaitMs = 10000;
// Possible script-scope (let/const) page globals, which are not window properties.
// Only their `typeof` is ever read, as a diagnostic; their values are never used.
declare const APIGEE_ENDPOINT: unknown, APIGEE_APIKEY_VALUE: unknown;
export function validIhgCatalogPageResult(value: unknown, query: IhgPriceQuery, resolvedDestination: string, name: string | null, brand: string | null): value is IhgCatalogPageResult {
    if (!validIhgPriceQuery(query) || !safe(resolvedDestination, 160) || (name !== null && !safe(name, 128)) || (brand !== null && !safe(brand, 128)) || !object(value) || Object.keys(value).sort().join(',') !== 'candidateCount,phase,property,resolvedDestination,resultsHref,status' || !['ready', 'destination-ambiguous', 'unavailable', 'access-denied', 'rate-limited', 'network-error', 'site-changed', 'query-unverified'].includes(String(value.status)) || !ihgCatalogPagePhases.includes(value.phase as IhgCatalogPagePhase) || !Number.isSafeInteger(value.candidateCount) || Number(value.candidateCount) < 0 || Number(value.candidateCount) > 120)
        return false;
    if (value.status !== 'ready')
        return value.resolvedDestination === null && value.resultsHref === null && value.candidateCount === 0 && value.property === null;
    if (value.resolvedDestination !== resolvedDestination || typeof value.resultsHref !== 'string' || value.resultsHref.length > 4096 || !validIhgPropertyPageResult({ status: 'ready', reason: 'ready', candidateCount: value.candidateCount, property: value.property }, query, resolvedDestination, name, brand))
        return false;
    const property = value.property as unknown as IhgPropertyProjection;
    try {
        const results = new URL(value.resultsHref), room = new URL(property.roomLink);
        return results.origin === 'https://www.ihg.com' && results.pathname === '/hotels/us/en/find-hotels/hotel-search' && results.searchParams.get('qDest') === value.resolvedDestination && room.searchParams.get('qSlH') === property.code;
    }
    catch {
        return false;
    }
}
// Serialized alone into MAIN. It consumes the public page key and destination
// search context inside this invocation. Browser-managed IHG cookies may be
// included only on the same-site catalog request; credentials, raw provider
// bodies, request headers and the key never cross the script boundary.
// Before any request it waits, at most `configWaitMs` (0..10000, by elapsed time)
// polling every 250 ms, for a complete public page configuration in the same
// document at a correlated href, and then uses one snapshot for every request.
// Missing values (absent, undefined, null, blank) may wait; malformed values, own
// accessors (never invoked) and throwing reads fail at once. Values never leave.
export async function ihgCatalogPage(pinnedHref: string, query: IhgPriceQuery, resolvedDestination: string, name: string | null, brandFilter: string | null, configWaitMs: number): Promise<IhgCatalogPageResult> {
    type Result = IhgCatalogPageResult;
    type Projection = IhgPropertyProjection;
    let progress: IhgCatalogPagePhase = 'catalog-input-query';
    const fail = (status: IhgCatalogPageStatus): Result => ({ status, phase: progress, resolvedDestination: null, resultsHref: null, candidateCount: 0, property: null });
    const privateText = /[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i;
    const clean = (value: unknown, max: number, empty = false): string | null => {
        if (typeof value !== 'string')
            return null;
        const text = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
        return (empty || text.length > 0) && text.length <= max && !privateText.test(text) ? text : null;
    };
    const data = (owner: unknown, key: string): unknown => {
        if (!owner || typeof owner !== 'object' && typeof owner !== 'function')
            return undefined;
        const descriptor = Object.getOwnPropertyDescriptor(owner, key);
        return descriptor && 'value' in descriptor ? descriptor.value : undefined;
    };
    const list = (value: unknown, max: number): unknown[] | null => Array.isArray(value) && value.length <= max ? value : null;
    const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
    const validQuery = () => query && typeof query === 'object' && !Array.isArray(query) && Object.keys(query).sort().join(',') === 'adults,checkIn,checkOut,currency,destination,payments' && clean(query.destination, 160) !== null && clean(resolvedDestination, 160) !== null && date(query.checkIn) && date(query.checkOut) && query.checkOut > query.checkIn && Number.isInteger(query.adults) && query.adults >= 1 && query.adults <= 4 && query.currency === 'USD' && Array.isArray(query.payments) && query.payments.length >= 1 && query.payments.length <= 3 && query.payments.every(payment => payment === 'cash' || payment === 'points' || payment === 'cash_points') && new Set(query.payments).size === query.payments.length && (name === null || clean(name, 128) !== null) && (brandFilter === null || clean(brandFilter, 128) !== null);
    // The configuration snapshot, assigned once inside the guarded body.
    let endpoint: unknown, key: unknown, pageBrand: unknown, language: unknown, country: unknown, locale: unknown;
    type Slot = {
        kind: 'absent';
    } | {
        kind: 'accessor';
    } | {
        kind: 'value';
        value: unknown;
    };
    type ConfigRead = {
        state: 'ready';
        endpoint: string;
        key: string;
        brand: string;
        language: string;
        country: string;
        locale: string;
    } | {
        state: 'missing';
        seen: boolean;
        page: boolean;
        endpoint: Slot['kind'] | null;
        key: Slot['kind'] | null;
    } | {
        state: 'failed';
        phase: IhgCatalogPagePhase;
    };
    const slot = (owner: object, property: string): Slot => { const descriptor = Object.getOwnPropertyDescriptor(owner, property); return !descriptor ? { kind: 'absent' } : 'value' in descriptor ? { kind: 'value', value: descriptor.value } : { kind: 'accessor' }; };
    const blank = (value: unknown) => value === undefined || value === null || typeof value === 'string' && value.trim() === '';
    const valueOf = (entry: Slot) => entry.kind === 'value' ? entry.value : undefined;
    // One synchronous read. Never invokes an accessor; a throwing descriptor or trap is `threw`.
    const readConfig = (): ConfigRead => {
        try {
            const pageSlot = slot(globalThis, 'IHG_Page'), endpointSlot = slot(globalThis, 'APIGEE_ENDPOINT'), keySlot = slot(globalThis, 'APIGEE_APIKEY_VALUE');
            if (pageSlot.kind === 'accessor' || endpointSlot.kind === 'accessor' || keySlot.kind === 'accessor')
                return { state: 'failed', phase: 'catalog-config-accessor' };
            const pageValue = valueOf(pageSlot), endpointValue = valueOf(endpointSlot), keyValue = valueOf(keySlot), fields: Record<string, string> = {};
            let pageMissing = false;
            if (blank(pageValue))
                pageMissing = true;
            else if (typeof pageValue !== 'object' && typeof pageValue !== 'function')
                return { state: 'failed', phase: 'catalog-config-invalid-page' };
            else {
                const dataSlot = slot(pageValue as object, 'Data');
                if (dataSlot.kind === 'accessor')
                    return { state: 'failed', phase: 'catalog-config-accessor' };
                const dataValue = valueOf(dataSlot);
                if (blank(dataValue))
                    pageMissing = true;
                else if (typeof dataValue !== 'object' && typeof dataValue !== 'function')
                    return { state: 'failed', phase: 'catalog-config-invalid-page' };
                else
                    for (const [field, max] of [['brand', 32], ['language', 16], ['country', 16], ['locale', 32]] as const) {
                        const fieldSlot = slot(dataValue as object, field);
                        if (fieldSlot.kind === 'accessor')
                            return { state: 'failed', phase: 'catalog-config-accessor' };
                        const fieldValue = valueOf(fieldSlot);
                        if (blank(fieldValue)) {
                            pageMissing = true;
                            continue;
                        }
                        const text = clean(fieldValue, max);
                        if (text === null)
                            return { state: 'failed', phase: 'catalog-config-invalid-page' };
                        fields[field] = text;
                    }
            }
            const endpointMissing = blank(endpointValue), keyMissing = blank(keyValue);
            if (!endpointMissing && endpointValue !== 'https://apis.ihg.com/')
                return { state: 'failed', phase: 'catalog-config-invalid-endpoint' };
            if (!keyMissing && (typeof keyValue !== 'string' || keyValue.length < 8 || keyValue.length > 512))
                return { state: 'failed', phase: 'catalog-config-invalid-key' };
            if (!pageMissing && !endpointMissing && !keyMissing)
                return { state: 'ready', endpoint: endpointValue as string, key: keyValue as string, brand: fields.brand!, language: fields.language!, country: fields.country!, locale: fields.locale! };
            return { state: 'missing', seen: !blank(pageValue) || !endpointMissing || !keyMissing, page: pageMissing, endpoint: endpointMissing ? endpointSlot.kind : null, key: keyMissing ? keySlot.kind : null };
        }
        catch {
            return { state: 'failed', phase: 'catalog-config-threw' };
        }
    };
    // Diagnostic only: whether a script-scope binding of that name exists. Reads the
    // type, never the value; a binding still in its temporal dead zone counts.
    const lexical = (which: 'endpoint' | 'key') => {
        try {
            return which === 'endpoint' ? typeof APIGEE_ENDPOINT !== 'undefined' : typeof APIGEE_APIKEY_VALUE !== 'undefined';
        }
        catch {
            return true;
        }
    };
    const timeoutPhase = (missing: Extract<ConfigRead, {
        state: 'missing';
    }>, seen: boolean): IhgCatalogPagePhase => {
        const bound = (missing.endpoint === 'absent' && lexical('endpoint')) || (missing.key === 'absent' && lexical('key'));
        if (!seen)
            return bound ? 'catalog-config-lexical' : 'catalog-config-timeout-absent';
        if (missing.page)
            return 'catalog-config-timeout-page';
        if (missing.endpoint)
            return missing.endpoint === 'absent' && lexical('endpoint') ? 'catalog-config-lexical' : 'catalog-config-timeout-endpoint';
        return missing.key === 'absent' && lexical('key') ? 'catalog-config-lexical' : 'catalog-config-timeout-key';
    };
    const fixedUrl = (path: string) => {
        if (endpoint !== 'https://apis.ihg.com/' || typeof key !== 'string' || key.length < 8 || key.length > 512)
            return null;
        const url = new URL(path, endpoint);
        return url.origin === 'https://apis.ihg.com' && url.pathname === path && url.search === '' ? url : null;
    };
    const read = async (response: Response, max: number): Promise<unknown> => {
        const declared = response.headers.get('content-length');
        if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > max))
            throw Error('closed');
        const body = await response.text();
        if (body.length > max)
            throw Error('closed');
        return JSON.parse(body);
    };
    const status = (code: number): IhgCatalogPageStatus => code === 403 ? 'access-denied' : code === 429 ? 'rate-limited' : 'site-changed';
    const month = (value: string) => String(Number(value.slice(5, 7)) - 1).padStart(2, '0') + value.slice(0, 4);
    const correlated = (url: URL, path: string, destination: string, code: string | null) => { const one = (key: string, value: string) => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value; const day = (key: string, value: string) => { const values = url.searchParams.getAll(key); return values.length === 1 && /^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!) && Number(values[0]) === Number(value.slice(8)); }; return url.origin === 'https://www.ihg.com' && !url.username && !url.password && !url.hash && url.pathname === path && url.search.length <= 4096 && one('qDest', destination) && day('qCiD', query.checkIn) && day('qCoD', query.checkOut) && one('qCiMy', month(query.checkIn)) && one('qCoMy', month(query.checkOut)) && one('qAdlt', String(query.adults)) && one('qRms', '1') && one('qChld', '0') && one('qRtP', '6CBARC') && (code === null || one('qSlH', code)); };
    const closedUrl = (path: string, destination: string, code: string | null) => {
        const url = new URL(path, 'https://www.ihg.com');
        for (const [k, v] of Object.entries({ qDest: destination, qCiD: String(Number(query.checkIn.slice(8))), qCoD: String(Number(query.checkOut.slice(8))), qCiMy: month(query.checkIn), qCoMy: month(query.checkOut), qAdlt: String(query.adults), qRms: '1', qChld: '0', qRtP: '6CBARC' }))
            url.searchParams.set(k, v);
        if (code)
            url.searchParams.set('qSlH', code);
        return correlated(url, path, destination, code) ? url : null;
    };
    const capturedDocument = document;
    const continuity = (): 'ready' | 'document' | 'href' => {
        if (document !== capturedDocument || location.origin !== 'https://www.ihg.com')
            return 'document';
        if (location.href === pinnedHref)
            return 'ready';
        try {
            return correlated(new URL(location.href), '/hotels/us/en/find-hotels/hotel-search', resolvedDestination, null) ? 'ready' : 'href';
        }
        catch {
            return 'href';
        }
    };
    try {
        if (!validQuery() || !Number.isInteger(configWaitMs) || configWaitMs < 0 || configWaitMs > 10000)
            return fail('site-changed');
        progress = 'catalog-input-document';
        if (continuity() !== 'ready')
            return fail('site-changed');
        progress = 'catalog-input-config';
        // Bounded readiness wait: no request until one complete, valid snapshot.
        const configEnd = Date.now() + configWaitMs;
        let config = readConfig(), seen = config.state === 'missing' && config.seen;
        while (config.state === 'missing') {
            if (Date.now() >= configEnd) {
                progress = timeoutPhase(config, seen);
                return fail('site-changed');
            }
            await new Promise<void>(resolve => setTimeout(resolve, Math.max(1, Math.min(250, configEnd - Date.now()))));
            if (continuity() !== 'ready') {
                progress = 'catalog-config-document';
                return fail('site-changed');
            }
            config = readConfig();
            if (config.state === 'missing' && config.seen)
                seen = true;
        }
        if (config.state === 'failed') {
            progress = config.phase;
            return fail('site-changed');
        }
        endpoint = config.endpoint;
        key = config.key;
        pageBrand = config.brand;
        language = config.language;
        country = config.country;
        locale = config.locale;
        const pageBrandText = clean(pageBrand, 32), languageText = clean(language, 16), countryText = clean(country, 16), localeText = clean(locale, 32);
        if (pageBrandText === null || languageText === null || countryText === null || localeText === null)
            return fail('site-changed');
        const destinationUrl = fixedUrl('/locations/v1/destinations');
        if (!destinationUrl)
            return fail('site-changed');
        destinationUrl.searchParams.set('ihg-language', localeText);
        destinationUrl.searchParams.set('destination', query.destination);
        destinationUrl.searchParams.set('chainCode', pageBrandText);
        const headers: Record<string, string> = { 'x-ihg-api-key': key as string, 'content-type': 'application/json; charset=UTF-8', 'ihg-language': `${languageText}-${countryText.toUpperCase()}` };
        progress = 'catalog-destination-request';
        let response: Response;
        try {
            response = await fetch(destinationUrl.href, { method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', headers });
        }
        catch {
            return fail('network-error');
        }
        progress = 'catalog-destination-response-document';
        if (continuity() !== 'ready')
            return fail('site-changed');
        if (!response.ok) {
            progress = response.status >= 400 && response.status < 500 ? 'catalog-destination-response-4xx' : response.status >= 500 && response.status < 600 ? 'catalog-destination-response-5xx' : 'catalog-destination-response-status';
            return fail(status(response.status));
        }
        progress = 'catalog-destination-response-body';
        let raw: unknown;
        try {
            raw = await read(response, 131072);
        }
        catch {
            return fail('site-changed');
        }
        // Statuses are unchanged: a non-list (shape) or an empty or non-unique match is
        // destination-ambiguous; an unclean label is site-changed.
        progress = 'catalog-destination-shape';
        const destinations = list(raw, 50);
        if (!destinations)
            return fail('destination-ambiguous');
        if (destinations.length < 1) {
            progress = 'catalog-destination-match';
            return fail('destination-ambiguous');
        }
        const candidates: {
            row: unknown;
            label: string;
        }[] = [];
        for (const row of destinations) {
            const label = clean(data(row, 'clarifiedLocation'), 160);
            if (label === null)
                return fail('site-changed');
            candidates.push({ row, label });
        }
        progress = 'catalog-destination-match';
        const normalized = resolvedDestination.toLowerCase(), matches = candidates.filter(item => item.label.toLowerCase() === normalized);
        if (matches.length !== 1 || new Set(candidates.map(item => item.label)).size !== candidates.length)
            return fail('destination-ambiguous');
        const selected = matches[0]!, resolved = selected.label, searchContext = data(selected.row, 'searchContext');
        progress = 'destination-proof';
        let closedContext: unknown = null, geoLocation: {
            lat: number;
            lon: number;
            radius: number;
        } | null = null;
        if (searchContext === undefined) {
            const lat = data(selected.row, 'latitude'), lon = data(selected.row, 'longitude'), rawRadius = data(data(selected.row, 'searchRadius'), 'distance'), radius = rawRadius === undefined ? 30 : rawRadius;
            if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90 || typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180 || typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0 || radius > 1000)
                return fail('site-changed');
            geoLocation = { lat, lon, radius };
        }
        else {
            if (!searchContext || typeof searchContext !== 'object' || Array.isArray(searchContext))
                return fail('site-changed');
            let contextText: string;
            try {
                contextText = JSON.stringify(searchContext);
            }
            catch {
                return fail('site-changed');
            }
            if (contextText.length < 2 || contextText.length > 16384 || privateText.test(contextText))
                return fail('site-changed');
            try {
                closedContext = JSON.parse(contextText);
            }
            catch {
                return fail('site-changed');
            }
            if (!closedContext || typeof closedContext !== 'object' || Array.isArray(closedContext))
                return fail('site-changed');
        }
        progress = 'results-config';
        const graphql = fixedUrl('/graphql/v1/hotels');
        if (!graphql)
            return fail('site-changed');
        const operation = 'GetHotelDetails', graphqlQuery = 'query GetHotelDetails($detailsInput: HotelArgs) { getHotels(input: $detailsInput) { hotelInfo { hotelCode address { street1 street2 street3 city zip state { code name } country { name code } } distanceFrom { kilometers miles } brandInfo { SPBrandName brandCode brandName chainCode futureBrandInfo { rebrandingDate hotelName chainCode brandName brandCode } spTransitionalBrandIdentifier } profile { name hotelStatus preSellDate } } } }';
        const variables = { detailsInput: { rebrandStartDate: query.checkIn, ...(closedContext === null ? { geoLocation } : { destinationsSearchContext: closedContext }), geoLocationDistance: { distanceType: 'STRAIGHT_LINE', distanceUnit: 'MI' }, size: 120, fallbackSearch: { minHotels: 1, maxRadius: 100, incrementRadiusBy: 70 }, sortBy: 'DISTANCE' } };
        progress = 'results-request';
        try {
            response = await fetch(graphql.href, { method: 'POST', credentials: 'include', redirect: 'error', cache: 'no-store', headers, body: JSON.stringify({ operationName: operation, query: graphqlQuery, variables }) });
        }
        catch {
            return fail('network-error');
        }
        progress = 'results-response-document';
        let responseContinuity = continuity();
        if (responseContinuity !== 'ready') {
            if (responseContinuity === 'href')
                progress = 'results-response-href';
            return fail('site-changed');
        }
        if (!response.ok) {
            progress = response.status >= 400 && response.status < 500 ? 'results-response-4xx' : response.status >= 500 && response.status < 600 ? 'results-response-5xx' : 'results-response-status';
            return fail(status(response.status));
        }
        progress = 'results-response-body';
        try {
            raw = await read(response, 1048576);
        }
        catch {
            return fail('site-changed');
        }
        progress = 'results-shape';
        const envelope = data(raw, 'data'), getHotels = data(envelope, 'getHotels'), hotelInfo = list(data(getHotels, 'hotelInfo'), 120);
        if (!hotelInfo)
            return fail('site-changed');
        progress = 'property-projection';
        const properties: Projection[] = [];
        const codes = new Set<string>();
        for (const hotel of hotelInfo) {
            const code = data(hotel, 'hotelCode');
            if (typeof code !== 'string' || !/^[A-Z0-9]{5}$/.test(code) || codes.has(code))
                return fail('site-changed');
            codes.add(code);
            const profile = data(hotel, 'profile'), brandInfo = data(hotel, 'brandInfo'), addressBlock = data(hotel, 'address');
            const hotelName = clean(data(profile, 'name'), 256), brandName = clean(data(brandInfo, 'SPBrandName') ?? data(brandInfo, 'brandName') ?? '', 128, true);
            if (hotelName === null || brandName === null)
                return fail('site-changed');
            const parts = [data(addressBlock, 'street1'), data(addressBlock, 'street2'), data(addressBlock, 'street3'), data(addressBlock, 'city'), data(data(addressBlock, 'state'), 'code'), data(addressBlock, 'zip'), data(data(addressBlock, 'country'), 'name')].filter(value => typeof value === 'string' && value.trim()).map(value => clean(value, 160));
            if (parts.some(value => value === null))
                return fail('site-changed');
            const address = parts.join(', ');
            if (clean(address, 1024, true) === null)
                return fail('site-changed');
            const results = closedUrl('/hotels/us/en/find-hotels/hotel-search', resolved, null), room = closedUrl('/hotels/us/en/find-hotels/select-roomrate', resolved, code);
            if (!results || !room)
                return fail('query-unverified');
            properties.push({ code, name: hotelName, address, brand: brandName, availability: 'AVAILABLE', distanceKm: null, rating: null, roomLink: room.href });
        }
        if (!properties.length)
            return fail('unavailable');
        const property = properties.find(item => { const display = item.name.toLowerCase().startsWith(item.brand.toLowerCase()) ? item.name : `${item.brand} ${item.name}`; return (name === null || display.toLowerCase().includes(name.toLowerCase())) && (brandFilter === null || item.brand.toLowerCase().includes(brandFilter.toLowerCase())); });
        if (!property)
            return fail('unavailable');
        const results = closedUrl('/hotels/us/en/find-hotels/hotel-search', resolved, null);
        if (!results)
            return fail('site-changed');
        responseContinuity = continuity();
        if (responseContinuity !== 'ready') {
            progress = responseContinuity === 'href' ? 'results-response-href' : 'results-response-document';
            return fail('site-changed');
        }
        return { status: 'ready', phase: progress, resolvedDestination: resolved, resultsHref: results.href, candidateCount: properties.length, property };
    }
    catch {
        return fail('site-changed');
    }
}
export const ihgPublicRouteStatuses = ['ready', 'destination-ambiguous', 'access-denied', 'rate-limited', 'network-error', 'site-changed', 'query-unverified'] as const;
export type IhgPublicRouteStatus = typeof ihgPublicRouteStatuses[number];
export const ihgPublicRoutePhases = ['input-query', 'input-document', 'input-config', 'destination-request', 'destination-response-document', 'destination-response-4xx', 'destination-response-5xx', 'destination-response-status', 'destination-response-length', 'destination-response-body', 'destination-response-json', 'destination-shape', 'destination-selection', 'redirect-config', 'redirect-request', 'redirect-response-document', 'redirect-response-4xx', 'redirect-response-5xx', 'redirect-response-status', 'redirect-response-length', 'redirect-response-body', 'redirect-response-json', 'redirect-shape', 'redirect-proof', 'ready'] as const;
export type IhgPublicRoutePhase = typeof ihgPublicRoutePhases[number];
export interface IhgPublicRouteResult {
    status: IhgPublicRouteStatus;
    phase: IhgPublicRoutePhase;
    resolvedDestination: string | null;
    redirectUrl: string | null;
}
// Kept as a compact, auditable closed table because the same literal must live
// inside the function serialized into Chrome's MAIN world. The contract test
// verifies that the two copies stay byte-for-byte identical.
export const ihgUsStateAliasSpec = 'AL:Alabama,AK:Alaska,AZ:Arizona,AR:Arkansas,CA:California,CO:Colorado,CT:Connecticut,DE:Delaware,FL:Florida,GA:Georgia,HI:Hawaii,ID:Idaho,IL:Illinois,IN:Indiana,IA:Iowa,KS:Kansas,KY:Kentucky,LA:Louisiana,ME:Maine,MD:Maryland,MA:Massachusetts,MI:Michigan,MN:Minnesota,MS:Mississippi,MO:Missouri,MT:Montana,NE:Nebraska,NV:Nevada,NH:New Hampshire,NJ:New Jersey,NM:New Mexico,NY:New York,NC:North Carolina,ND:North Dakota,OH:Ohio,OK:Oklahoma,OR:Oregon,PA:Pennsylvania,RI:Rhode Island,SC:South Carolina,SD:South Dakota,TN:Tennessee,TX:Texas,UT:Utah,VT:Vermont,VA:Virginia,WA:Washington,WV:West Virginia,WI:Wisconsin,WY:Wyoming,DC:District of Columbia';
export function validIhgPublicRouteResult(value: unknown, query: IhgPriceQuery): value is IhgPublicRouteResult {
    if (!validIhgPriceQuery(query) || !object(value) || Object.keys(value).sort().join(',') !== 'phase,redirectUrl,resolvedDestination,status' || !ihgPublicRouteStatuses.includes(value.status as IhgPublicRouteStatus) || !ihgPublicRoutePhases.includes(value.phase as IhgPublicRoutePhase))
        return false;
    const destination = value.resolvedDestination, url = value.redirectUrl;
    if (value.status !== 'ready')
        return value.phase !== 'ready' && destination === null && url === null;
    if (value.phase !== 'ready')
        return false;
    if (typeof destination !== 'string' || destination.length < 1 || destination.length > 160 || destination.replace(/\s+/g, ' ').trim() !== destination || typeof url !== 'string' || url.length > 4096)
        return false;
    try {
        return searchMatches(new URL(url), destination, query);
    }
    catch {
        return false;
    }
}
function searchMatches(url: URL, destination: string, query: IhgPriceQuery): boolean {
    const month = (date: string) => String(Number(date.slice(5, 7)) - 1).padStart(2, '0') + date.slice(0, 4);
    const one = (key: string, value: string) => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value;
    const day = (key: string, date: string) => { const values = url.searchParams.getAll(key); return values.length === 1 && /^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!) && Number(values[0]) === Number(date.slice(8)); };
    return url.origin === 'https://www.ihg.com' && !url.username && !url.password && !url.hash && url.pathname === '/hotels/us/en/find-hotels/hotel-search' && url.search.length <= 4096 &&
        one('qDest', destination) && day('qCiD', query.checkIn) && day('qCoD', query.checkOut) && one('qCiMy', month(query.checkIn)) && one('qCoMy', month(query.checkOut)) && one('qAdlt', String(query.adults)) && one('qRms', '1') && one('qChld', '0') && one('qRtP', '6CBARC');
}
// Serialized alone into MAIN. It reads the public client constant and consumes it
// inside this invocation; neither the key, raw bodies nor exception text crosses
// the script boundary. Both provider requests have a budget of exactly one.
export async function ihgDestinationRedirectPage(pinnedHref: string, query: IhgPriceQuery): Promise<IhgPublicRouteResult> {
    type Result = IhgPublicRouteResult;
    let progress: IhgPublicRoutePhase = 'input-query';
    const fail = (status: IhgPublicRouteStatus): Result => ({ status, phase: progress, resolvedDestination: null, redirectUrl: null });
    const safe = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && value.replace(/\s+/g, ' ').trim() === value && !/[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:api[_-]?key|token|secret|authorization|password|credential|username)\s*[:=]/i.test(value);
    const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
    const validQuery = () => query && typeof query === 'object' && !Array.isArray(query) && Object.keys(query).sort().join(',') === 'adults,checkIn,checkOut,currency,destination,payments' && safe(query.destination, 160) && date(query.checkIn) && date(query.checkOut) && query.checkOut > query.checkIn && Number.isInteger(query.adults) && query.adults >= 1 && query.adults <= 4 && query.currency === 'USD' && Array.isArray(query.payments) && query.payments.length >= 1 && query.payments.length <= 3 && query.payments.every(payment => payment === 'cash' || payment === 'points' || payment === 'cash_points') && new Set(query.payments).size === query.payments.length;
    const data = (owner: unknown, key: string): unknown => {
        if (!owner || typeof owner !== 'object' && typeof owner !== 'function')
            return undefined;
        const descriptor = Object.getOwnPropertyDescriptor(owner, key);
        return descriptor && 'value' in descriptor ? descriptor.value : undefined;
    };
    const stateSpec = 'AL:Alabama,AK:Alaska,AZ:Arizona,AR:Arkansas,CA:California,CO:Colorado,CT:Connecticut,DE:Delaware,FL:Florida,GA:Georgia,HI:Hawaii,ID:Idaho,IL:Illinois,IN:Indiana,IA:Iowa,KS:Kansas,KY:Kentucky,LA:Louisiana,ME:Maine,MD:Maryland,MA:Massachusetts,MI:Michigan,MN:Minnesota,MS:Mississippi,MO:Missouri,MT:Montana,NE:Nebraska,NV:Nevada,NH:New Hampshire,NJ:New Jersey,NM:New Mexico,NY:New York,NC:North Carolina,ND:North Dakota,OH:Ohio,OK:Oklahoma,OR:Oregon,PA:Pennsylvania,RI:Rhode Island,SC:South Carolina,SD:South Dakota,TN:Tennessee,TX:Texas,UT:Utah,VT:Vermont,VA:Virginia,WA:Washington,WV:West Virginia,WI:Wisconsin,WY:Wyoming,DC:District of Columbia';
    const stateNames = new Map(stateSpec.split(',').map(entry => { const separator = entry.indexOf(':'); return [entry.slice(0, separator).toLowerCase(), entry.slice(separator + 1).toLowerCase()]; }));
    const normalizedDestination = (value: string): string | null => {
        const parts = value.split(',').map(part => part.replace(/\s+/g, ' ').trim().toLowerCase());
        if (parts.some(part => !part))
            return null;
        const countryKey = parts.at(-1)!.replace(/[.\s]/g, ''), usCountry = ['us', 'usa', 'unitedstates', 'unitedstatesofamerica'].includes(countryKey);
        if (usCountry) {
            parts[parts.length - 1] = 'united states';
            if (parts.length >= 2) {
                const state = stateNames.get(parts[parts.length - 2]!);
                if (state)
                    parts[parts.length - 2] = state;
            }
        }
        else if (parts.length === 2) {
            const state = stateNames.get(parts[1]!);
            if (state)
                parts[1] = state;
        }
        return parts.join(', ');
    };
    // Page configuration is read inside the guarded body (as `input-config`), so a
    // throwing getter or proxy is a finite site-changed result, never a rejection.
    let endpoint: unknown, key: unknown, brand: unknown, language: unknown, country: unknown, locale: unknown;
    const root = document.documentElement;
    const intact = () => location.href === pinnedHref && location.origin === 'https://www.ihg.com' && document.documentElement === root;
    const fixedUrl = (path: string) => {
        if (endpoint !== 'https://apis.ihg.com/' || typeof key !== 'string' || key.length < 8 || key.length > 512)
            return null;
        const url = new URL(path, endpoint);
        return url.origin === 'https://apis.ihg.com' && url.pathname === path && url.search === '' ? url : null;
    };
    const read = async (response: Response, prefix: 'destination' | 'redirect'): Promise<unknown> => {
        progress = `${prefix}-response-length` as IhgPublicRoutePhase;
        const declared = response.headers.get('content-length');
        if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 131072))
            throw Error('closed');
        progress = `${prefix}-response-body` as IhgPublicRoutePhase;
        let body: string;
        try {
            body = await response.text();
        }
        catch {
            throw Error('network');
        }
        if (body.length > 131072)
            throw Error('closed');
        progress = `${prefix}-response-json` as IhgPublicRoutePhase;
        return JSON.parse(body);
    };
    const refused = (code: number, prefix: 'destination' | 'redirect'): IhgPublicRouteStatus => { progress = `${prefix}-response-${code >= 400 && code < 500 ? '4xx' : code >= 500 && code < 600 ? '5xx' : 'status'}` as IhgPublicRoutePhase; return code === 403 ? 'access-denied' : code === 429 ? 'rate-limited' : 'site-changed'; };
    try {
        if (!validQuery())
            return fail('site-changed');
        progress = 'input-document';
        if (!intact())
            return fail('site-changed');
        progress = 'input-config';
        const page = data(globalThis, 'IHG_Page'), pageData = data(page, 'Data');
        endpoint = data(globalThis, 'APIGEE_ENDPOINT');
        key = data(globalThis, 'APIGEE_APIKEY_VALUE');
        brand = data(pageData, 'brand');
        language = data(pageData, 'language');
        country = data(pageData, 'country');
        locale = data(pageData, 'locale');
        if (!safe(brand, 32) || !safe(language, 16) || !safe(country, 16) || !safe(locale, 32))
            return fail('site-changed');
        const destinationUrl = fixedUrl('/locations/v1/destinations');
        if (!destinationUrl)
            return fail('site-changed');
        destinationUrl.searchParams.set('destination', query.destination);
        destinationUrl.searchParams.set('chainCode', brand);
        progress = 'destination-request';
        let response: Response;
        try {
            response = await fetch(destinationUrl.href, { method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', headers: { 'x-ihg-api-key': key as string } });
        }
        catch {
            return fail('network-error');
        }
        progress = 'destination-response-document';
        if (!intact())
            return fail('site-changed');
        if (!response.ok)
            return fail(refused(response.status, 'destination'));
        let raw: unknown;
        try {
            raw = await read(response, 'destination');
        }
        catch (error) {
            return fail(error instanceof Error && error.message === 'network' ? 'network-error' : 'site-changed');
        }
        progress = 'destination-shape';
        if (!Array.isArray(raw) || raw.length < 1 || raw.length > 50)
            return fail('destination-ambiguous');
        const labels: string[] = [];
        for (const row of raw) {
            if (!row || typeof row !== 'object' || Array.isArray(row))
                return fail('site-changed');
            const label = data(row, 'clarifiedLocation');
            if (!safe(label, 160))
                return fail('site-changed');
            labels.push(label);
        }
        progress = 'destination-selection';
        const normalized = normalizedDestination(query.destination), normalizedLabels = labels.map(label => normalizedDestination(label));
        if (normalized === null || normalizedLabels.some(label => label === null) || new Set(normalizedLabels).size !== normalizedLabels.length)
            return fail('destination-ambiguous');
        const exact = labels.filter((_, index) => normalizedLabels[index] === normalized), cities = labels.filter((label, index) => normalizedLabels[index]!.startsWith(normalized + ',') && !/airport/i.test(label));
        const matches = exact.length === 1 ? exact : cities;
        if (matches.length !== 1)
            return fail('destination-ambiguous');
        const resolved = matches[0]!;
        progress = 'redirect-config';
        const redirectEndpoint = fixedUrl('/channels/direct/redirect/v1/getRedirect');
        if (!redirectEndpoint)
            return fail('site-changed');
        const month = (value: string) => String(Number(value.slice(5, 7)) - 1).padStart(2, '0') + value.slice(0, 4);
        const payload: Record<string, string> = { path: 'hotelsearchresults', destination: resolved, localeCode: language, regionCode: country, brandCode: brand, checkInDate: String(Number(query.checkIn.slice(8))), checkInMonthYear: month(query.checkIn), checkOutDate: String(Number(query.checkOut.slice(8))), checkOutMonthYear: month(query.checkOut), numberOfAdults: String(query.adults), numberOfChildren: '0', numberOfRooms: '1', rateCode: '6CBARC', qRtP: '6CBARC', corporateNumber: '', _pmid: '', radius: '30', brands: brand.toLowerCase() === '6c' ? 'ic.ki.vn.in.cp.hi.ex.rs.cv.sb.cw.ul.6c.rc.tc.ma.va.vx.re.sp.ct.nd.ii' : '', sortOrder: brand.toLowerCase() === '6c' ? '' : 'BRAND' };
        for (const [name, value] of Object.entries(payload))
            redirectEndpoint.searchParams.set(name, value);
        progress = 'redirect-request';
        try {
            response = await fetch(redirectEndpoint.href, { method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', headers: { 'x-ihg-api-key': key as string } });
        }
        catch {
            return fail('network-error');
        }
        progress = 'redirect-response-document';
        if (!intact())
            return fail('site-changed');
        if (!response.ok)
            return fail(refused(response.status, 'redirect'));
        try {
            raw = await read(response, 'redirect');
        }
        catch (error) {
            return fail(error instanceof Error && error.message === 'network' ? 'network-error' : 'site-changed');
        }
        progress = 'redirect-shape';
        const redirect = raw && typeof raw === 'object' && !Array.isArray(raw) ? data(raw, 'redirectURL') : undefined;
        if (typeof redirect !== 'string' || redirect.length > 4096)
            return fail('site-changed');
        let url: URL;
        try {
            url = new URL(redirect);
        }
        catch {
            return fail('site-changed');
        }
        const one = (name: string, value: string) => url.searchParams.getAll(name).length === 1 && url.searchParams.get(name) === value;
        const day = (name: string, value: string) => { const values = url.searchParams.getAll(name); return values.length === 1 && /^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!) && Number(values[0]) === Number(value.slice(8)); };
        progress = 'redirect-proof';
        if (url.origin !== 'https://www.ihg.com' || url.username || url.password || url.hash || url.pathname !== '/hotels/us/en/find-hotels/hotel-search' || url.search.length > 4096 || !one('qDest', resolved) || !day('qCiD', query.checkIn) || !day('qCoD', query.checkOut) || !one('qCiMy', month(query.checkIn)) || !one('qCoMy', month(query.checkOut)) || !one('qAdlt', String(query.adults)) || !one('qRms', '1') || !one('qChld', '0') || !one('qRtP', '6CBARC'))
            return fail('query-unverified');
        return { status: 'ready', phase: 'ready', resolvedDestination: resolved, redirectUrl: url.href };
    }
    catch {
        return fail('site-changed');
    }
}
export type IhgOffersPageStatus = 'ready' | 'unavailable' | 'access-denied' | 'rate-limited' | 'network-error' | 'site-changed' | 'query-unverified';
export type IhgOffersPagePhase = 'offers-input-query' | 'offers-input-document' | 'offers-input-property' | 'offers-correlation' | 'offers-config' | 'offers-fetch' | 'offers-response-document' | 'offers-response-href' | 'offers-response-4xx' | 'offers-response-5xx' | 'offers-response-status' | 'offers-response-length' | 'offers-response-body' | 'offers-response-size-lt4m' | 'offers-response-size-ge4m' | 'offers-response-html' | 'offers-response-json' | 'offers-shape' | 'offers-projection' | 'offers-definitions' | 'offers-room' | 'offers-occupancy' | 'offers-policy' | 'offers-money' | 'offers-charges';
// v19 `rewardSummary` repeats the hotel's reward summary when ready, and may
// explain an `unavailable` reward request; otherwise it is null.
export interface IhgOffersPageResult {
    status: IhgOffersPageStatus;
    phase: IhgOffersPagePhase;
    hotel: IhgPricedHotel | null;
    rewardSummary: IhgRewardSummary | null;
}
export function validIhgOffersPageResult(value: unknown, query: IhgPriceQuery, resolvedDestination: string, property: IhgPropertyProjection): value is IhgOffersPageResult {
    if (!validIhgPriceQuery(query) || !object(property) || typeof property.code !== 'string' || !/^[A-Z0-9]{5}$/.test(property.code) || typeof property.roomLink !== 'string' || property.roomLink.length > 4096 || !object(value) || Object.keys(value).sort().join(',') !== 'hotel,phase,rewardSummary,status' || !['ready', 'unavailable', 'access-denied', 'rate-limited', 'network-error', 'site-changed', 'query-unverified'].includes(String(value.status)) || !['offers-input-query', 'offers-input-document', 'offers-input-property', 'offers-correlation', 'offers-config', 'offers-fetch', 'offers-response-document', 'offers-response-href', 'offers-response-4xx', 'offers-response-5xx', 'offers-response-status', 'offers-response-length', 'offers-response-body', 'offers-response-size-lt4m', 'offers-response-size-ge4m', 'offers-response-html', 'offers-response-json', 'offers-shape', 'offers-projection', 'offers-definitions', 'offers-room', 'offers-occupancy', 'offers-policy', 'offers-money', 'offers-charges'].includes(String(value.phase)))
        return false;
    if (value.status !== 'ready')
        return value.hotel === null && (value.rewardSummary === null || value.status === 'unavailable' && ihgRewardsRequested(query) && validIhgRewardSummary(value.rewardSummary) && ['absent', 'uncorrelated', 'budget', 'error'].includes(value.rewardSummary.status));
    const hotel = value.hotel, proof = { salt: '0'.repeat(64), identityDigest: '0'.repeat(64) }, request: IhgPriceRequest = { source: 'ihg', profile: 'validation', action: 'search-prices-v1', expected: proof, query, scanLimit: 1, name: null, brand: null };
    if (!validIhgPricedHotel(hotel, request) || hotel.code !== property.code || hotel.name !== property.name || hotel.address !== property.address || hotel.brand !== property.brand || hotel.availability !== property.availability || hotel.distanceKm !== null || hotel.rating !== null || hotel.roomLink !== property.roomLink || JSON.stringify(value.rewardSummary) !== JSON.stringify(hotel.rewards.summary))
        return false;
    return new TextEncoder().encode(JSON.stringify(value)).byteLength <= ihgPriceResponseLimit;
}
// Serialized alone into MAIN. The public key is read and consumed in this same
// invocation, browser-managed IHG session state stays in the browser, and only
// one fixed endpoint and response fieldset are requested.
// Raw response data and exception text never cross the script boundary.
export async function ihgOffersPage(pinnedHref: string, resultsHref: string, query: IhgPriceQuery, resolvedDestination: string, property: IhgPropertyProjection): Promise<IhgOffersPageResult> {
    type Result = IhgOffersPageResult;
    type Quote = IhgPricedHotel['quotes'][number];
    type Charge = Quote['charges'][number];
    type Rewards = IhgPricedHotel['rewards'];
    type Summary = Rewards['summary'];
    type RewardOffer = Rewards['offers'][number];
    type RewardPoints = NonNullable<RewardOffer['pointsOnly']>;
    type Mixed = NonNullable<RewardOffer['pointsCash']>;
    let progress: IhgOffersPagePhase = 'offers-input-query';
    const fail = (status: IhgOffersPageStatus): Result => ({ status, phase: progress, hotel: null, rewardSummary: null });
    const privateText = /[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i;
    const clean = (value: unknown, max: number, empty = false): string | null => {
        if (typeof value !== 'string')
            return null;
        const text = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
        return (empty || text.length > 0) && text.length <= max && !privateText.test(text) ? text : null;
    };
    const data = (owner: unknown, key: string): unknown => {
        if (!owner || typeof owner !== 'object' && typeof owner !== 'function')
            return undefined;
        const descriptor = Object.getOwnPropertyDescriptor(owner, key);
        return descriptor && 'value' in descriptor ? descriptor.value : undefined;
    };
    const list = (value: unknown, max: number): unknown[] | null => Array.isArray(value) && value.length <= max ? value : null;
    const numeric = (value: unknown): number | null => {
        if (typeof value !== 'string' && typeof value !== 'number' || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(value)))
            return null;
        const number = Number(value);
        return Number.isFinite(number) && number >= 0 && number <= 1e9 ? number : null;
    };
    const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
    const validQuery = () => query && typeof query === 'object' && !Array.isArray(query) && Object.keys(query).sort().join(',') === 'adults,checkIn,checkOut,currency,destination,payments' && clean(query.destination, 160) !== null && date(query.checkIn) && date(query.checkOut) && query.checkOut > query.checkIn && Number.isInteger(query.adults) && query.adults >= 1 && query.adults <= 4 && query.currency === 'USD' && Array.isArray(query.payments) && query.payments.length >= 1 && query.payments.length <= 3 && query.payments.every(payment => payment === 'cash' || payment === 'points' || payment === 'cash_points') && new Set(query.payments).size === query.payments.length && clean(resolvedDestination, 160) !== null;
    const month = (value: string) => String(Number(value.slice(5, 7)) - 1).padStart(2, '0') + value.slice(0, 4);
    const correlated = (url: URL, path: string, code: string | null) => { const one = (name: string, value: string) => url.searchParams.getAll(name).length === 1 && url.searchParams.get(name) === value; const day = (name: string, value: string) => { const values = url.searchParams.getAll(name); return values.length === 1 && /^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!) && Number(values[0]) === Number(value.slice(8)); }; const rate = path.endsWith('hotel-search') ? one('qRtP', '6CBARC') : (one('qRtP', '6CBARC') ? 1 : 0) + (one('qAAR', '6CBARC') ? 1 : 0) === 1; return url.origin === 'https://www.ihg.com' && !url.username && !url.password && !url.hash && url.pathname === path && url.search.length <= 4096 && one('qDest', resolvedDestination) && day('qCiD', query.checkIn) && day('qCoD', query.checkOut) && one('qCiMy', month(query.checkIn)) && one('qCoMy', month(query.checkOut)) && one('qAdlt', String(query.adults)) && one('qRms', '1') && one('qChld', '0') && rate && (code === null || one('qSlH', code)); };
    const capturedDocument = document;
    const continuity = (): 'ready' | 'document' | 'href' => {
        if (document !== capturedDocument || location.origin !== 'https://www.ihg.com')
            return 'document';
        if (location.href === pinnedHref)
            return 'ready';
        try {
            return correlated(new URL(location.href), '/hotels/us/en/find-hotels/hotel-search', null) ? 'ready' : 'href';
        }
        catch {
            return 'href';
        }
    };
    try {
        if (!validQuery())
            return fail('site-changed');
        progress = 'offers-input-document';
        if (continuity() !== 'ready')
            return fail('site-changed');
        progress = 'offers-input-property';
        if (!property || typeof property !== 'object' || Array.isArray(property) || typeof property.code !== 'string' || !/^[A-Z0-9]{5}$/.test(property.code) || typeof property.roomLink !== 'string' || property.roomLink.length > 4096)
            return fail('site-changed');
        progress = 'offers-correlation';
        let resultsUrl: URL, roomUrl: URL;
        try {
            resultsUrl = new URL(resultsHref);
            roomUrl = new URL(property.roomLink);
        }
        catch {
            return fail('query-unverified');
        }
        if (!correlated(resultsUrl, '/hotels/us/en/find-hotels/hotel-search', null) || !correlated(roomUrl, '/hotels/us/en/find-hotels/select-roomrate', property.code))
            return fail('query-unverified');
        progress = 'offers-config';
        const endpoint = data(globalThis, 'APIGEE_ENDPOINT'), key = data(globalThis, 'APIGEE_APIKEY_VALUE'), page = data(globalThis, 'IHG_Page'), pageData = data(page, 'Data'), locale = data(pageData, 'locale');
        if (endpoint !== 'https://apis.ihg.com/' || typeof key !== 'string' || key.length < 8 || key.length > 512 || clean(locale, 32) === null)
            return fail('site-changed');
        const url = new URL('/availability/v3/hotels/offers', endpoint), fieldset = 'rateDetails,rateDetails.policies,rateDetails.bonusRates,rateDetails.upsells,alternatePayments';
        url.searchParams.set('fieldset', fieldset);
        if (url.origin !== 'https://apis.ihg.com' || url.pathname !== '/availability/v3/hotels/offers' || url.searchParams.get('fieldset') !== fieldset || [...url.searchParams].length !== 1)
            return fail('site-changed');
        const body = { products: [{ productCode: 'SR', guestCounts: [{ otaCode: 'AQC10', count: query.adults }, { otaCode: 'AQC8', count: 0 }], startDate: query.checkIn, endDate: query.checkOut, quantity: 1 }], startDate: query.checkIn, endDate: query.checkOut, hotelMnemonics: [property.code], rates: { ratePlanCodes: [{ internal: 'IVANI' }] }, options: { disabilityMode: 'ACCESSIBLE_AND_NON_ACCESSIBLE', returnAdditionalRatePlanDescriptions: true, includePackageDetails: true, includeTaxDetails: true } };
        const headers: Record<string, string> = { 'content-type': 'application/json', 'x-ihg-api-key': key };
        if (locale !== 'us/en')
            headers['ihg-language'] = locale as string;
        progress = 'offers-fetch';
        let response: Response;
        try {
            response = await fetch(url.href, { method: 'POST', credentials: 'include', redirect: 'error', cache: 'no-store', headers, body: JSON.stringify(body) });
        }
        catch {
            return fail('network-error');
        }
        progress = 'offers-response-document';
        const responseContinuity = continuity();
        if (responseContinuity !== 'ready') {
            if (responseContinuity === 'href')
                progress = 'offers-response-href';
            return fail('site-changed');
        }
        if (response.status === 403)
            return fail('access-denied');
        if (response.status === 429)
            return fail('rate-limited');
        if (!response.ok) {
            progress = response.status >= 400 && response.status < 500 ? 'offers-response-4xx' : response.status >= 500 && response.status < 600 ? 'offers-response-5xx' : 'offers-response-status';
            return fail('site-changed');
        }
        progress = 'offers-response-length';
        const length = response.headers.get('content-length');
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > 2097152))
            return fail('site-changed');
        progress = 'offers-response-body';
        let rawText: string;
        try {
            rawText = await response.text();
        }
        catch {
            return fail('network-error');
        }
        if (rawText.length > 2097152) {
            progress = rawText.length < 4194304 ? 'offers-response-size-lt4m' : 'offers-response-size-ge4m';
            return fail('site-changed');
        }
        progress = 'offers-response-html';
        if (/^\s*text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? ''))
            return fail('site-changed');
        progress = 'offers-response-json';
        let payload: unknown;
        try {
            payload = JSON.parse(rawText);
        }
        catch {
            return fail('site-changed');
        }
        progress = 'offers-shape';
        if (!payload || typeof payload !== 'object' || Array.isArray(payload) || data(payload, 'startDate') !== query.checkIn || data(payload, 'endDate') !== query.checkOut)
            return fail('query-unverified');
        const hotels = list(data(payload, 'hotels'), 20);
        if (!hotels)
            return fail('site-changed');
        const matches = hotels.filter(hotel => data(hotel, 'hotelMnemonic') === property.code);
        if (matches.length !== 1)
            return fail('query-unverified');
        const hotel = matches[0]!;
        progress = 'offers-projection';
        if (data(hotel, 'propertyCurrency') !== 'USD')
            return fail('query-unverified');
        const products = list(data(hotel, 'productDefinitions'), 100), plans = list(data(hotel, 'ratePlanDefinitions'), 100), rateDetails = data(hotel, 'rateDetails'), offers = list(data(rateDetails, 'offers'), 200), definitions = list(data(rateDetails, 'feeTaxDefinitions'), 200) ?? [];
        if (!products || !plans || !offers)
            return fail('site-changed');
        progress = 'offers-definitions';
        const productMap = new Map<string, unknown>(), planMap = new Map<string, unknown>();
        for (const item of products) {
            const code = data(item, 'inventoryTypeCode');
            if (typeof code !== 'string' || code.length < 1 || code.length > 32)
                continue;
            if (!productMap.has(code))
                productMap.set(code, item);
        }
        for (const item of plans) {
            const code = data(item, 'code');
            if (typeof code !== 'string' || code.length < 1 || code.length > 64)
                continue;
            if (!planMap.has(code))
                planMap.set(code, item);
        }
        const definitionMap = new Map<unknown, unknown>();
        for (const item of definitions) {
            const id = data(item, 'id');
            if (id !== undefined && !definitionMap.has(id))
                definitionMap.set(id, item);
        }
        const projected: Quote[] = [];
        const nights = (Date.parse(query.checkOut) - Date.parse(query.checkIn)) / 86400000;
        // v19: cash quotes are projected only when cash was requested; the loop body is unchanged.
        for (const offer of query.payments.includes('cash') ? offers : []) {
            progress = 'offers-definitions';
            if (projected.length >= 20)
                break;
            const rateCode = data(offer, 'ratePlanCode');
            if (typeof rateCode !== 'string' || rateCode.length < 1 || rateCode.length > 64)
                continue;
            const plan = planMap.get(rateCode);
            if (!plan || data(offer, 'availableStatus') !== 'AVAILABLE' || data(plan, 'isRewardNight') === true || data(offer, 'rewardNights') !== undefined || data(plan, 'areAmountsConfidential') === true)
                continue;
            const planName = [data(plan, 'name'), data(plan, 'providerDescription'), data(data(plan, 'additionalDescriptions'), 'longRateName')].filter(value => typeof value === 'string').join(' ').replace(/no breakfast|without breakfast|breakfast not included/gi, '');
            if (data(plan, 'isPackage') === true || /breakfast|dinner|meal|parking package|bonus points/i.test(planName))
                continue;
            const uses = list(data(offer, 'productUses'), 40);
            if (!uses)
                continue;
            const extras = uses.some(use => data(use, 'isMainProduct') !== true && Number(data(use, 'quantity')) > 0);
            const main = uses.filter(use => data(use, 'isMainProduct') === true);
            if (extras || main.length !== 1)
                continue;
            const use = main[0]!, roomCode = data(use, 'inventoryTypeCode');
            if (typeof roomCode !== 'string' || roomCode.length < 1 || roomCode.length > 32)
                continue;
            const definition = productMap.get(roomCode);
            if (!definition || data(definition, 'isAvailable') !== true || data(definition, 'isDisplayable') !== true || data(definition, 'productCode') !== 'SR')
                continue;
            progress = 'offers-room';
            const period = data(use, 'period'), guestCounts = list(data(use, 'guestCounts'), 20), rates = data(use, 'rates');
            if (data(period, 'start') !== query.checkIn || data(period, 'end') !== query.checkOut || data(use, 'quantity') !== 1 || !guestCounts || data(rates, 'pricingFrequency') !== 'PER_NIGHT' || data(rates, 'pricingMethod') !== 'PER_PRODUCT')
                return fail('site-changed');
            let adults = 0;
            for (const guest of guestCounts) {
                const count = data(guest, 'count'), type = data(guest, 'guestType');
                if (!Number.isSafeInteger(count) || Number(count) < 0)
                    return fail('site-changed');
                if (type === 'ADULT')
                    adults += Number(count);
                else if (Number(count) > 0)
                    return fail('query-unverified');
            }
            if (adults !== query.adults)
                return fail('query-unverified');
            progress = 'offers-occupancy';
            const roomName = clean(data(definition, 'inventoryTypeName'), 256), description = clean(data(definition, 'description') ?? '', 4096, true);
            const longName = data(data(plan, 'additionalDescriptions'), 'longRateName'), rateName = clean(typeof longName === 'string' ? longName : data(plan, 'name') ?? rateCode, 256);
            const policies = data(offer, 'policies'), refundable = data(policies, 'isRefundable');
            if (roomName === null || description === null || rateName === null)
                return fail('site-changed');
            if (typeof refundable !== 'boolean')
                continue;
            const cancelBlock = data(policies, 'cancellationNoShow'), cancellationRaw = data(cancelBlock, 'description'), deadlineRaw = data(data(cancelBlock, 'deadline'), 'dateTime'), cancellation = cancellationRaw === undefined ? null : clean(cancellationRaw, 4096, true), cancellationDeadline = deadlineRaw === undefined ? null : clean(deadlineRaw, 64, true);
            if (cancellationRaw !== undefined && cancellation === null || deadlineRaw !== undefined && cancellationDeadline === null)
                return fail('site-changed');
            progress = 'offers-policy';
            const total = data(offer, 'totalRate'), average = data(total, 'average'), base = numeric(data(average, 'baseAmount')), afterTax = numeric(data(average, 'amountAfterTax')), stay = numeric(data(total, 'amountAfterTax'));
            if (base === null || afterTax === null || stay === null)
                return fail('site-changed');
            const subtotals = list(data(total, 'feeTaxSubTotals'), 80);
            let withFees = numeric(data(average, 'basePlusExcludedFeesAmount'));
            if (withFees === null) {
                if (!subtotals)
                    return fail('site-changed');
                let excluded = 0;
                for (const subtotal of subtotals)
                    if (data(subtotal, 'otaCodeType') === 'FEE' && data(subtotal, 'isIncludedInRate') === false) {
                        const amount = numeric(data(subtotal, 'amount'));
                        if (amount === null)
                            return fail('site-changed');
                        excluded += amount;
                    }
                withFees = Math.round((base + excluded / nights) * 100) / 100;
            }
            if (withFees < base || afterTax + 0.02 < withFees || Math.abs(stay - afterTax * nights) > 0.02 * nights)
                return fail('site-changed');
            progress = 'offers-money';
            const charges: Charge[] = [];
            if (subtotals)
                for (const subtotal of subtotals) {
                    const kind = data(subtotal, 'otaCodeType');
                    if (!['FEE', 'TAX'].includes(String(kind)))
                        continue;
                    const included = data(subtotal, 'isIncludedInRate'), subtotalAmount = numeric(data(subtotal, 'amount'));
                    if (typeof included !== 'boolean' || subtotalAmount === null)
                        return fail('site-changed');
                    const rawGroups = data(subtotal, 'feeTaxGroups'), groups = rawGroups === undefined || Array.isArray(rawGroups) && rawGroups.length === 0 ? [{ amount: subtotalAmount, feeTaxDefIds: [] }] : list(rawGroups, 40);
                    if (!groups)
                        return fail('site-changed');
                    let sum = 0;
                    for (const group of groups) {
                        const amount = numeric(data(group, 'amount')), ids = list(data(group, 'feeTaxDefIds'), 40) ?? [];
                        if (amount === null)
                            return fail('site-changed');
                        sum += amount;
                        const rules: Charge['rules'] = [];
                        for (const id of ids) {
                            const definition = definitionMap.get(id);
                            if (!definition)
                                continue;
                            const name = clean(data(definition, 'name') ?? 'Hotel charge', 160), ruleDescription = data(definition, 'formattedDescription'), frequency = data(definition, 'chargeFrequency'), unit = data(definition, 'chargeUnit'), computation = data(definition, 'computationType'), currency = data(definition, 'currency'), paid = data(definition, 'isPaidAtHotel'), rawValues = data(definition, 'values'), values = rawValues === undefined ? [] : list(rawValues, 20);
                            if (name === null || ruleDescription !== undefined && clean(ruleDescription, 2048, true) === null || frequency !== undefined && clean(frequency, 80, true) === null || unit !== undefined && clean(unit, 80, true) === null || computation !== undefined && clean(computation, 80, true) === null || currency !== undefined && currency !== 'USD' || paid !== undefined && typeof paid !== 'boolean' || !values)
                                return fail('site-changed');
                            const projectedValues: string[] = [];
                            for (const row of values) {
                                const value = clean(String(data(row, 'value') ?? ''), 80, true);
                                if (value === null)
                                    return fail('site-changed');
                                projectedValues.push(value);
                            }
                            rules.push({ name, description: ruleDescription === undefined ? null : clean(ruleDescription, 2048, true), frequency: frequency === undefined ? null : clean(frequency, 80, true), unit: unit === undefined ? null : clean(unit, 80, true), computation: computation === undefined ? null : clean(computation, 80, true), values: projectedValues, currency: currency === undefined ? null : 'USD', paidAtHotel: paid === undefined ? null : paid as boolean });
                        }
                        const chargeName = clean(rules.map(rule => rule.name).join(' + ') || (kind === 'FEE' ? 'Hotel fees' : 'Taxes'), 160);
                        if (chargeName === null)
                            return fail('site-changed');
                        charges.push({ name: chargeName, kind: kind as 'FEE' | 'TAX', stayAmount: amount, includedInBase: included, rules });
                        if (charges.length > 40)
                            return fail('site-changed');
                    }
                    if (Math.abs(sum - subtotalAmount) > 0.02)
                        return fail('site-changed');
                }
            progress = 'offers-charges';
            projected.push({ roomCode, roomName, description, rateCode, rateName, refundable, memberRate: data(plan, 'isLoyaltyIdRequired') === true, cancellation, cancellationDeadline, averageNightlyBase: base, averageNightlyWithFees: withFees, averageNightlyWithTaxes: afterTax, stayTotalWithTaxes: stay, charges });
        }
        // v19 Reward Night pass over the same response, only when points or Points &
        // Cash was requested. It applies the cash path's correlation checks, never
        // reads the confidential reward `totalRate`, never calls `fail()` and never
        // changes cash: any problem marks only the reward part. Arithmetic is left to
        // the harness. The reward part has its own 96 KiB budget: drop Points & Cash
        // options first, then every reward offer (summary only).
        const wantsMixed = query.payments.includes('cash_points'), wantsRewards = wantsMixed || query.payments.includes('points');
        const encoder = new TextEncoder(), size = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
        const bucket = (count: number): Summary['rewardPlans'] => count === 0 ? 'none' : count < 10 ? '1-9' : count < 100 ? '10-99' : '100+';
        const tally = { plans: 0, offers: 0, correlated: 0, pointsOnly: 0, pointsCash: 0, options: 0 }, reasons = new Set<string>();
        const summary = (status: Summary['status'], mixedDropped = false): Summary => ({ status, rewardPlans: bucket(tally.plans), rewardOffers: bucket(tally.offers), correlated: bucket(tally.correlated), pointsOnly: bucket(tally.pointsOnly), pointsCash: bucket(tally.pointsCash), options: bucket(tally.options),
            reasons: (['availability', 'package', 'room', 'period', 'occupancy', 'shape', 'text', 'limit'] as Summary['reasons']).filter(reason => reasons.has(reason)), mixedDropped });
        const rewardPart = (): Rewards => {
            if (!wantsRewards)
                return { summary: summary('not-requested'), offers: [], fees: [] };
            const integer = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
            const amount = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9 ? value : null;
            const stayDate = (index: number) => new Date(Date.parse(query.checkIn + 'T00:00:00Z') + index * 86400000).toISOString().slice(0, 10);
            // Throws the closed reason `shape` or `period`.
            const points = (owner: unknown): RewardPoints => {
                const total = integer(data(owner, 'totalPoints')), average = amount(data(owner, 'averageDailyPoints')), rows = list(data(owner, 'daily'), 366);
                if (total === null || average === null || !rows)
                    throw 'shape';
                if (rows.length !== nights)
                    throw 'period';
                const daily = rows.map((row, index) => {
                    const day = data(row, 'stayDate'), count = integer(data(row, 'points'));
                    if (count === null)
                        throw 'shape';
                    if (day !== stayDate(index))
                        throw 'period';
                    return { stayDate: day as string, points: count };
                });
                return { totalPoints: total, averageDailyPoints: average, daily };
            };
            const mixed = (block: unknown): Mixed | null => {
                if (block === undefined || block === null)
                    return null;
                const invalid = (reason: string): Mixed => { reasons.add(reason); return { nonRefundable: null, options: [], invalid: true }; };
                if (typeof block !== 'object' || Array.isArray(block))
                    return invalid('shape');
                const refundRaw = data(block, 'nonRefundable'), nonRefundable = refundRaw === undefined ? null : clean(refundRaw, 8192);
                if (refundRaw !== undefined && nonRefundable === null)
                    return invalid('text');
                const raw = data(block, 'options');
                if (raw === undefined)
                    return { nonRefundable, options: [], invalid: false };
                if (!Array.isArray(raw))
                    return invalid('shape');
                if (raw.length > 20)
                    return invalid('limit');
                const options: Mixed['options'] = [];
                for (const option of raw) {
                    const depositId = data(option, 'depositId'), consent = clean(data(option, 'consent'), 8192), totalCash = amount(data(option, 'totalCash')), averageDailyCash = amount(data(option, 'averageDailyCash')), purchased = integer(data(option, 'totalPointsPurchased')), redeemed = integer(data(option, 'totalPointsRedeemed'));
                    if (typeof depositId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(depositId) || data(option, 'currency') !== 'USD' || totalCash === null || averageDailyCash === null || purchased === null || redeemed === null)
                        return invalid('shape');
                    if (consent === null)
                        return invalid('text');
                    let split: RewardPoints;
                    try {
                        split = points(option);
                    }
                    catch (reason) {
                        return invalid(reason === 'period' ? 'period' : 'shape');
                    }
                    options.push({ depositId, currency: 'USD', ...split, totalCash, averageDailyCash, totalPointsPurchased: purchased, totalPointsRedeemed: redeemed, consent });
                }
                return { nonRefundable, options, invalid: false };
            };
            for (const plan of plans)
                if (data(plan, 'isRewardNight') === true)
                    tally.plans++;
            const captured: RewardOffer[] = [];
            for (const offer of offers) {
                const rateCode = data(offer, 'ratePlanCode'), plan = typeof rateCode === 'string' ? planMap.get(rateCode) : undefined, block = data(offer, 'rewardNights');
                if (data(plan, 'isRewardNight') !== true && block === undefined)
                    continue;
                tally.offers++;
                if (captured.length >= 20) {
                    reasons.add('limit');
                    continue;
                }
                if (typeof rateCode !== 'string' || rateCode.length < 1 || rateCode.length > 64 || !plan) {
                    reasons.add('shape');
                    continue;
                }
                if (data(offer, 'availableStatus') !== 'AVAILABLE') {
                    reasons.add('availability');
                    continue;
                }
                const planName = [data(plan, 'name'), data(plan, 'providerDescription'), data(data(plan, 'additionalDescriptions'), 'longRateName')].filter(value => typeof value === 'string').join(' ').replace(/no breakfast|without breakfast|breakfast not included/gi, '');
                const uses = list(data(offer, 'productUses'), 40);
                if (!uses) {
                    reasons.add('shape');
                    continue;
                }
                if (data(plan, 'isPackage') === true || /breakfast|dinner|meal|parking package|bonus points/i.test(planName) || uses.some(use => data(use, 'isMainProduct') !== true && Number(data(use, 'quantity')) > 0)) {
                    reasons.add('package');
                    continue;
                }
                const main = uses.filter(use => data(use, 'isMainProduct') === true), use = main[0], roomCode = data(use, 'inventoryTypeCode'), definition = typeof roomCode === 'string' ? productMap.get(roomCode) : undefined;
                if (main.length !== 1 || typeof roomCode !== 'string' || roomCode.length < 1 || roomCode.length > 32 || !definition || data(definition, 'isAvailable') !== true || data(definition, 'isDisplayable') !== true || data(definition, 'productCode') !== 'SR') {
                    reasons.add('room');
                    continue;
                }
                const period = data(use, 'period');
                if (data(period, 'start') !== query.checkIn || data(period, 'end') !== query.checkOut || data(use, 'quantity') !== 1) {
                    reasons.add('period');
                    continue;
                }
                const guests = list(data(use, 'guestCounts'), 20);
                let adults = 0, mismatch = !guests;
                for (const guest of guests ?? []) {
                    const count = data(guest, 'count');
                    if (!Number.isSafeInteger(count) || Number(count) < 0) {
                        mismatch = true;
                        break;
                    }
                    if (data(guest, 'guestType') === 'ADULT')
                        adults += Number(count);
                    else if (Number(count) > 0)
                        mismatch = true;
                }
                if (mismatch || adults !== query.adults) {
                    reasons.add('occupancy');
                    continue;
                }
                tally.correlated++;
                const roomName = clean(data(definition, 'inventoryTypeName'), 256), description = clean(data(definition, 'description') ?? '', 4096, true), longName = data(data(plan, 'additionalDescriptions'), 'longRateName'), rateName = clean(typeof longName === 'string' ? longName : data(plan, 'name') ?? rateCode, 256);
                const policies = data(offer, 'policies'), refundable = data(policies, 'isRefundable'), cancelBlock = data(policies, 'cancellationNoShow'), cancellationRaw = data(cancelBlock, 'description'), deadlineRaw = data(data(cancelBlock, 'deadline'), 'dateTime');
                // Reward cancellation text is the Points & Cash points-refund term: up to 8192
                // characters, never truncated (a longer or unsafe term marks the offer `text`).
                const cancellation = cancellationRaw === undefined ? null : clean(cancellationRaw, 8192, true), cancellationDeadline = deadlineRaw === undefined ? null : clean(deadlineRaw, 64, true);
                if (roomName === null || description === null || rateName === null || cancellationRaw !== undefined && cancellation === null || deadlineRaw !== undefined && cancellationDeadline === null) {
                    reasons.add('text');
                    continue;
                }
                let pointsOnly: RewardPoints | null = null;
                const pure = data(block, 'pointsOnly');
                if (pure !== undefined && pure !== null) {
                    try {
                        pointsOnly = points(pure);
                    }
                    catch (reason) {
                        reasons.add(reason === 'period' ? 'period' : 'shape');
                        continue;
                    }
                }
                const pointsCash = wantsMixed ? mixed(data(block, 'pointsCash')) : null;
                if (!pointsOnly && (!pointsCash || !pointsCash.invalid && pointsCash.options.length === 0)) {
                    reasons.add('shape');
                    continue;
                }
                if (pointsOnly)
                    tally.pointsOnly++;
                if (pointsCash && !pointsCash.invalid && pointsCash.options.length) {
                    tally.pointsCash++;
                    tally.options += pointsCash.options.length;
                }
                captured.push({ roomCode, roomName, description, rateCode, rateName, refundable: typeof refundable === 'boolean' ? refundable : null, cancellation, cancellationDeadline, pointsOnly, pointsCash });
            }
            // Hotel fee rules shown with reward quotes (their reward applicability stays unverified).
            const fees: Rewards['fees'] = [];
            let feesValid = true;
            const describe = (value: unknown, max: number) => value === undefined ? null : clean(value, max, true);
            rules: for (const definition of definitions) {
                const parents = list(data(definition, 'parentTaxIds'), 40);
                if (data(definition, 'otaCodeType') !== 'FEE' && !(parents && parents.length))
                    continue;
                if (fees.length >= 20) {
                    reasons.add('limit');
                    feesValid = false;
                    break;
                }
                const name = clean(data(definition, 'name') ?? 'Hotel charge', 160), ruleDescription = data(definition, 'formattedDescription'), frequency = data(definition, 'chargeFrequency'), unit = data(definition, 'chargeUnit'), computation = data(definition, 'computationType'), currency = data(definition, 'currency'), paid = data(definition, 'isPaidAtHotel'), rawValues = data(definition, 'values'), values = rawValues === undefined ? [] : list(rawValues, 20);
                if (name === null || ruleDescription !== undefined && describe(ruleDescription, 2048) === null || frequency !== undefined && describe(frequency, 80) === null || unit !== undefined && describe(unit, 80) === null || computation !== undefined && describe(computation, 80) === null) {
                    reasons.add('text');
                    feesValid = false;
                    break;
                }
                if (currency !== undefined && currency !== 'USD' || paid !== undefined && typeof paid !== 'boolean' || !values) {
                    reasons.add('shape');
                    feesValid = false;
                    break;
                }
                const projectedValues: string[] = [];
                for (const row of values) {
                    const value = clean(String(data(row, 'value') ?? ''), 80, true);
                    if (value === null) {
                        reasons.add('text');
                        feesValid = false;
                        break rules;
                    }
                    projectedValues.push(value);
                }
                fees.push({ name, description: describe(ruleDescription, 2048), frequency: describe(frequency, 80), unit: describe(unit, 80), computation: describe(computation, 80), values: projectedValues, currency: currency === undefined ? null : 'USD', paidAtHotel: paid === undefined ? null : paid as boolean });
            }
            const status: Summary['status'] = captured.length ? 'captured' : tally.offers ? 'uncorrelated' : 'absent', limit = 96 * 1024;
            const full: Rewards = { summary: summary(status), offers: captured, fees: status === 'captured' && feesValid ? fees : [] };
            if (size(full) <= limit)
                return full;
            const pure: Rewards = { summary: summary(status, true), offers: captured.map(offer => ({ ...offer, pointsCash: null })), fees: full.fees };
            if (wantsMixed && size(pure) <= limit)
                return pure;
            return { summary: summary('budget', wantsMixed), offers: [], fees: [] };
        };
        let rewards: Rewards;
        try {
            rewards = rewardPart();
        }
        catch {
            rewards = { summary: summary(wantsRewards ? 'error' : 'not-requested'), offers: [], fees: [] };
        }
        const finalContinuity = continuity();
        if (finalContinuity !== 'ready') {
            progress = finalContinuity === 'href' ? 'offers-response-href' : 'offers-response-document';
            return fail('site-changed');
        }
        const unique = new Map<string, Quote>();
        for (const quote of projected) {
            const identity = JSON.stringify([quote.roomCode, quote.rateCode, quote.refundable]), prior = unique.get(identity);
            if (!prior || quote.stayTotalWithTaxes < prior.stayTotalWithTaxes)
                unique.set(identity, quote);
        }
        const quotes = [...unique.values()];
        quotes.sort((a, b) => a.stayTotalWithTaxes - b.stayTotalWithTaxes || a.roomName.localeCompare(b.roomName));
        const unavailable = (reward: Summary): Result => ({ status: 'unavailable', phase: progress, hotel: null, rewardSummary: wantsRewards ? reward : null });
        if (!quotes.length && rewards.summary.status !== 'captured')
            return unavailable(rewards.summary);
        const priced: IhgPricedHotel = { code: property.code, name: property.name, address: property.address, brand: property.brand, availability: property.availability, distanceKm: null, rating: null, roomLink: property.roomLink, quotes, rewards };
        // The 320 KiB total never reduces cash: an oversized result drops reward offers.
        if (size({ status: 'ready', phase: progress, hotel: priced, rewardSummary: rewards.summary }) > 320 * 1024 && rewards.offers.length) {
            const dropped: Rewards = { summary: summary('budget', wantsMixed), offers: [], fees: [] };
            if (!quotes.length)
                return unavailable(dropped.summary);
            priced.rewards = dropped;
        }
        return { status: 'ready', phase: progress, hotel: priced, rewardSummary: priced.rewards.summary };
    }
    catch {
        return fail('site-changed');
    }
}
