// C1b-2 differential: the worker-side provider branches that executor.ts and
// projection.ts carried at the fb95220/8fb008a baseline, copied verbatim below as
// legacy functions, against the registry lookups that replace them. Every
// decision is compared over all registry IDs, all providers and seeded inputs;
// any difference fails. Behaviour through the real executor is covered by the
// trace differential (hotel-injection-trace.mjs compare).
import test from 'node:test';
import assert from 'node:assert/strict';
import {bounds, validateCommand, connectorCapabilities, methods, type CapturedObservationPolicy, type Handle, type Method} from '../src/hotel/connector/contract.js';
import {publicPathAllowed, structuralPathAllowed, providers, origins, type DataPath, type Projection} from '../src/hotel/connector/policy-schema.js';
import {authorities, configurationContinuations, endpoints, hiltonOriginalOperationNames, hiltonPricingCache, identityPaths, privatePairs, publicRootSources, publicValueAllowed, routeClasses, sdkOperations, type EndpointId, type RouteClass, type SdkOperation} from '../src/hotel/connector/security-registry.js';
import {ihgRedirectMatches, parseObservedUrl, transformMarriottStay, transformObservedUrl, urlComparisonRecipes, urlNavigationRecipes, urlObserveSources, urlTransformRecipes, type ObservedUrl, type UrlStay} from '../src/hotel/connector/url-policy.js';
import {readDocuments, readDocumentPolicies, type GraphOperation} from '../src/hotel/connector/graphql-registry.js';
import {validateReadDocument, type ReadDocument} from '../src/hotel/connector/graphql-policy.js';
import {atPath, own, publicValue, PrimitiveError} from '../src/hotel/connector/primitives/common.js';
import {jsonBytes} from '../src/hotel/connector/schema.js';
import {capturedIdentityProof} from '../src/hotel/proof.js';
import {workerLookups} from '../src/hotel/connector/primitives/executor.js';
import {projectCapture, type CapturedRead, type Observation, type ProjectionPolicy} from '../src/hotel/connector/primitives/projection.js';
import {owner, id, handle, salt} from './fixtures/hotel-connector-wire.js';
import {retainedInputMatches} from '../src/hotel/connector/url-policy.js';
import {spawnSync} from 'node:child_process';
import path from 'node:path';

/** Deterministic seeded generator (mulberry32). */
const random = (seed: number) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = <T>(next: () => number, list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
/** Outcome of one decision: its value, or the thrown primitive code / error name. */
const outcome = (run: () => unknown): unknown => { try { return {value: run()}; } catch (error) { return {error: error instanceof PrimitiveError ? error.code : String((error as Error)?.name)}; } };
const asyncOutcome = async (run: () => Promise<unknown>): Promise<unknown> => { try { return {value: await run()}; } catch (error) { return {error: error instanceof PrimitiveError ? error.code : String((error as Error)?.name)}; } };
let cases = 0;
const same = (label: string, legacy: unknown, current: unknown) => { cases++; assert.deepEqual(current, legacy, label); };

const endpointIds = Object.keys(endpoints), sdkIds = Object.keys(sdkOperations), routeIds = Object.keys(routeClasses) as RouteClass[];
const registryIds = [...new Set([...endpointIds, ...sdkIds, ...Object.keys(urlObserveSources), ...Object.keys(urlNavigationRecipes), ...Object.keys(urlTransformRecipes), ...Object.keys(urlComparisonRecipes), ...Object.keys(privatePairs), ...Object.keys(authorities), ...Object.keys(configurationContinuations), ...routeIds])];
/** Registry IDs plus non-IDs: absent, current-document, unknown and Object.prototype names. */
const ids = [...registryIds, undefined, 'current-document', 'unregistered', 'constructor', '__proto__', 'toString', 'hasOwnProperty'];
const marriottStay = {destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2};
const marriottSearch = 'https://www.marriott.com/search/findHotels.mi?destinationAddress.destination=Miami&fromDate=11%2F23%2F2026&fromDateDefaultFormat=11%2F23%2F2026&t-start=11%2F23%2F2026&toDate=11%2F25%2F2026&toDateDefaultFormat=11%2F25%2F2026&fromToDate_submit=11%2F25%2F2026&t-end=11%2F25%2F2026&lengthOfStay=2&roomCount=1&numAdultsPerRoom=2&childrenCount=0&useRewardsPoints=false';
const redirectInput = {path:'hotelsearchresults',destination:'Miami',localeCode:'en',regionCode:'us',brandCode:'6c',checkInDate:'3',checkInMonthYear:'102026',checkOutDate:'5',checkOutMonthYear:'102026',numberOfAdults:'2',numberOfChildren:'0',numberOfRooms:'1',rateCode:'6CBARC',qRtP:'6CBARC',corporateNumber:'',_pmid:'',radius:'30',brands:'',sortOrder:''};
const redirectHref = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&qCiD=03&qCoD=5&qCiMy=102026&qCoMy=102026&qAdlt=2&qChld=0&qRms=1&qRtP=6CBARC&opaque=a';
/** Hrefs on every provider origin and route, plus near misses. */
const hrefs = [
    ...providers.flatMap(p => [origins[p] + '/', origins[p] + '/?x=1', origins[p] + '/#a', origins[p] + '//', origins[p]]),
    'https://www.ihg.com/hotels/us/en/reservation', redirectHref, redirectHref.replace('qCiD=03', 'qCiD=04'), marriottSearch, marriottSearch + '&opaque=b', marriottSearch.replace('roomCount=1', 'roomCount=2'),
    'https://www.marriott.com/search/availabilityCalendar.mi?propertyCode=MIAAA', 'https://www.hilton.com/en/search/?query=Miami', 'https://evil.example/', 'not a url', '',
];

// ---- Legacy executor decisions, verbatim from 8fb008a executor.ts ----
const legacy = {
    publicRootRefused: (href: string, method: string, p: Record<string, any>) => !!(parseObservedUrl('ihg.public-root', href) && !(publicRootSources as readonly string[]).includes(p.endpoint ?? p.operation ?? p.source) && !(method === 'url.navigate' && p.recipe === 'ihg.redirect-results')),
    privatePairBindings(pair: string, values: unknown[]) {
        const rule = privatePairs[pair]!;
        if (pair === 'ihg.search-context') {
            const value = values[0], text = JSON.stringify(value);
            if (!value || typeof value !== 'object' || Array.isArray(value) || text.length > 16384 || /[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i.test(text)) throw new PrimitiveError('unauthorized-endpoint');
        }
        return rule.sink.paths.map(sink => ({sink, value: sink.endsWith('rateCategoryTokens') ? values : values[0]}));
    },
    /** The url.observe branch a non-current-document source takes. */
    observeBranch: (source: unknown) => source === 'ihg.redirect' ? 'captured-result' : source === 'marriott.rate-link' ? 'node-link' : 'unauthorized-action',
    observedFromCapture(capture: any, document: string) {
        if (!capture || capture.document !== document || capture.source !== 'ihg.redirect') throw new PrimitiveError('ownership-mismatch');
        const href = atPath(capture.raw.value, ['redirectURL']);
        const value = typeof href === 'string' ? parseObservedUrl('ihg.search', href) : null;
        if (capture.observation.complete && capture.observation.facts.some((f: any) => f.id === 'http.status' && typeof f.value === 'number' && f.value >= 200 && f.value < 300)) return {value, redirectInput: capture.redirectInput};
        return {value};
    },
    /** The node-link url.link request and its result route. */
    nodeLink: {authority: 'marriott.rate-link', rule: authorities['marriott.rate-link'], route: 'marriott.availability-calendar'},
    navigationGuard(recipe: string, entry: any) {
        if (recipe === 'marriott.requested-results') {
            const original = parseObservedUrl('marriott.search',entry.sourceHref);
            if (!original || !entry.stay || transformMarriottStay(original,entry.stay)?.href !== entry.value.href) throw new PrimitiveError('guard-failed');
        } else if (recipe === 'ihg.redirect-results') {
            if (!entry.redirectInput || !ihgRedirectMatches(entry.value,entry.redirectInput)) throw new PrimitiveError('guard-failed');
        } else if (!entry.node) throw new PrimitiveError('guard-failed');
        return entry.node ? {authority: 'marriott.rate-link'} : {};
    },
    transform: (_recipe: string, value: ObservedUrl, input: UrlStay) => transformMarriottStay(value, input),
    originalOperationName: (endpoint: string) => hiltonOriginalOperationNames[endpoint as keyof typeof hiltonOriginalOperationNames],
    pricing(endpoint: string, input: Record<string, any>) {
        if (!(hiltonPricingCache.sinks as readonly string[]).includes(endpoint)) return null;
        if(input.displayCurrency!==undefined&&input.displayInCurrencyCode!==undefined&&input.displayCurrency!==input.displayInCurrencyCode)throw new PrimitiveError('unauthorized-endpoint');
        const scope=JSON.stringify([input.ctyhocn,input.arrivalDate,input.departureDate,input.displayCurrency??input.displayInCurrencyCode??null]);
        return {scope, maxDispatches: hiltonPricingCache.maxDispatches, maxLifetimeMs: hiltonPricingCache.maxLifetimeMs};
    },
    continuationSource: (source: string) => source === 'ihg.destinations',
    retainsInput: (source: string) => source === 'ihg.redirect',
};

// ---- Legacy projection, verbatim from 8fb008a projection.ts ----
interface Leaf {path: DataPath; responsePath: DataPath; value: unknown}

/** Visits only registered paths, never arbitrary keys from account objects. Arrays
 * are bounded even when an empty/invalid element produces no public cell. */
function registeredLeaves(value: unknown, paths: readonly string[], graph: ReadDocument | undefined) {
    const leaves: Leaf[] = [], structure: Observation['structure'] = [], seen = new Set<string>();
    let visits = 0, exhausted = false, structureBytes = 0;
    const shape = (v: unknown): Observation['structure'][number]['kind'] => v === undefined ? 'absent' : v === null ? 'null' : Array.isArray(v) ? 'array' : ['string', 'number', 'boolean', 'object'].includes(typeof v) ? typeof v as 'string' | 'number' | 'boolean' | 'object' : 'other';
    const put = (v: unknown, path: DataPath, responsePath: DataPath) => {
        const key = JSON.stringify(responsePath);
        if (seen.has(key)) return true;
        if (++visits > bounds.domMaxNodes) { exhausted = true; return false; }
        seen.add(key);
        const kind = shape(v), length = Array.isArray(v) ? Math.min(v.length, bounds.domMaxNodes) : undefined;
        if (Array.isArray(v) && v.length > bounds.domMaxNodes) exhausted = true;
        const entry = {path, ...(graph && path.length ? {responsePath} : {}), kind, ...(length === undefined ? {} : {length})};
        structureBytes += jsonBytes(entry) + 1;
        if (structureBytes > bounds.outboundBytes - 1024) throw new PrimitiveError('oversized');
        structure.push(entry);
        return true;
    };
    put(value, [], []);
    for (const registered of paths) {
        const parts = registered.split('.');
        // Several registered aliases can address one canonical path. Preserve each
        // response coordinate, rather than silently overwriting conflicting reads.
        const canonical = parts.filter(p => p !== '*').slice(1).join('.');
        const aliases = graph ? graph.fields.filter(f => f.path === canonical).map(f => ['data', ...f.responsePath.split('.')]) : [parts.filter(p => p !== '*')];
        for (const alias of aliases) {
            const visit = (v: unknown, index: number, path: DataPath, responsePath: DataPath, fieldIndex: number): void => {
                if (exhausted || !put(v, path, responsePath)) return;
                if (index === parts.length) { leaves.push({path, responsePath, value: v}); return; }
                // de7e97e, ihg-public-contract-page list-cap fixtures: an empty
                // offer is one observed object, not dozens of invented absent
                // descendants. Its first missing ancestor proves that branch's
                // absence; retain it without spending the frozen node budget on
                // unreachable paths. Null/malformed ancestors retain their kind.
                if (v === undefined || v === null || typeof v !== 'object') return;
                const part = parts[index]!;
                if (part === '*') {
                    if (!Array.isArray(v)) return;
                    for (let i = 0; i < Math.min(v.length, bounds.domMaxNodes) && !exhausted; i++) visit(own(v, i), index + 1, [...path, i], [...responsePath, i], fieldIndex);
                } else visit(own(v, alias[fieldIndex]!), index + 1, [...path, part], [...responsePath, alias[fieldIndex]!], fieldIndex + 1);
            };
            visit(value, 0, [], [], 0);
        }
    }
    return {leaves, structure, exhausted};
}
function amountsPublic(value: unknown, path: DataPath): boolean {
    if (path[0] !== 'hotels' || path[2] !== 'rateDetails' || path[3] !== 'offers' || path[5] !== 'totalRate') return true;
    const hotel = atPath(value, path.slice(0, 2)), offer = atPath(value, path.slice(0, 5));
    const plans = own(hotel, 'ratePlanDefinitions');
    if (!Array.isArray(plans) || plans.length > bounds.domMaxNodes) return false;
    const code = own(offer, 'ratePlanCode'), matches = plans.filter(p => own(p, 'code') === code);
    // ihg-public-contract-page:371 (8ba609c): repeated whole-identical JSON
    // definitions are legitimate. Never choose the first conflicting definition.
    let comparisons = 0;
    const equalJson = (a: unknown, b: unknown, depth = 0): boolean => {
        if (++comparisons > bounds.domMaxNodes || depth > 32) throw new PrimitiveError('incomplete');
        if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
        if (Array.isArray(a) !== Array.isArray(b)) return false;
        const ak = Object.keys(a), bk = Object.keys(b);
        if (ak.length > bounds.domMaxNodes || bk.length > bounds.domMaxNodes) throw new PrimitiveError('incomplete');
        return ak.length === bk.length && ak.every(k => {
            const x = Object.getOwnPropertyDescriptor(a,k), y = Object.getOwnPropertyDescriptor(b,k);
            return !!x && !!y && Object.hasOwn(x,'value') && Object.hasOwn(y,'value') && equalJson(x.value,y.value,depth+1);
        });
    };
    return typeof code === 'string' && matches.length > 0 && matches.slice(1).every(plan => equalJson(matches[0],plan)) && own(offer, 'availableStatus') === 'AVAILABLE' &&
        own(matches[0], 'isRewardNight') !== true && own(matches[0], 'areAmountsConfidential') !== true && own(offer, 'rewardNights') === undefined;
}

// Exact clean() call sites in IHG search-page.ts at de7e97e: catalog 462–486;
// offers 1033–1040,1088–1098,1154–1166,1241–1245,1287–1308. Correlation
// codes/dates/currency and plan name/longRateName/providerDescription retain
// their representation: source line 1004 consumes all three raw before clean().
const ihgCleanPaths: Readonly<Record<string, readonly string[]>> = {
    'ihg.catalog': ['profile.name','brandInfo.SPBrandName','brandInfo.brandName','address.street1','address.street2','address.street3','address.city','address.state.code','address.zip','address.country.name'].map(p=>'data.getHotels.hotelInfo.*.'+p),
    'ihg.offers': [
        'productDefinitions.*.inventoryTypeName','productDefinitions.*.description',
        'rateDetails.offers.*.policies.cancellationNoShow.description','rateDetails.offers.*.policies.cancellationNoShow.deadline.dateTime',
        'rateDetails.offers.*.rewardNights.pointsCash.nonRefundable','rateDetails.offers.*.rewardNights.pointsCash.options.*.consent',
        ...['name','formattedDescription','chargeFrequency','chargeUnit','computationType','values.*.value'].map(p=>'rateDetails.feeTaxDefinitions.*.'+p),
    ].map(p=>'hotels.*.'+p),
};

async function legacyProjectCapture(capture: CapturedRead, policy: ProjectionPolicy, salt: string, result: Handle & {kind: 'private-result'}): Promise<{observation: Observation; policy: CapturedObservationPolicy}> {
    // Capture functions produce a detached, bounded own-data snapshot before this
    // async function is entered. No getter, re-fetch or SDK call is available here.
    const observed = registeredLeaves(capture.value, [...policy.projection.publicPaths, ...policy.projection.privatePaths], policy.graph);
    const identityValues = new Map<string, unknown[]>();
    for (const id of policy.identities) {
        const definition = identityPaths[id as keyof typeof identityPaths];
        if (!definition || !definition.source.split('|').includes(policy.source)) throw new PrimitiveError('unauthorized-projection');
        const values = definition.paths.flatMap(path => {
            const parts = path.split('.');
            if (parts[0] === '$before' || parts[0] === '$after') return [atPath(parts[0] === '$before' ? capture.before : capture.after, parts.slice(1))];
            if (!policy.graph) return [atPath(capture.value, parts)];
            const aliases = policy.graph.fields.filter(field => field.path === parts.slice(1).join('.'));
            return aliases.map(field => atPath(capture.value, ['data', ...field.responsePath.split('.')]));
        });
        identityValues.set(id, values);
    }
    const privateValues = [...identityValues.values()].flat().filter(v => typeof v === 'string' || typeof v === 'number').map(String);
    // Exclusion-only normalization prevents response display cleaning or HTTP
    // header trimming from laundering a private request value into public text.
    privateValues.push(...(capture.privateRequestValues??[]).flatMap(value=>[value,value.replace(/^ +| +$/g,''),value.normalize('NFKC').replace(/\s+/g,' ').trim()]).filter(Boolean));
    for (const leaf of observed.leaves) if (!publicPathAllowed(policy.projection, leaf.path) && (typeof leaf.value === 'string' || typeof leaf.value === 'number')) privateValues.push(String(leaf.value));
    const observation: {-readonly [K in keyof Observation]: Observation[K]} = {result, salt, capturedAt: capture.capturedAt, structure: observed.structure.filter(v => structuralPathAllowed(policy.projection, v.path)),
        public: [], identities: [], facts: capture.facts.filter(f => policy.facts.includes(f.id)), complete: capture.complete && !observed.exhausted, limit: observed.exhausted ? 'nodes' : capture.limit};
    if (policy.source === 'hilton.guest') {
        const values = identityValues.get('hilton.guest') ?? [];
        const response = values.slice(0, Math.max(0, values.length - 2)), before = atPath(capture.before, ['webGuestMetadata', 'guestId']);
        observation.facts.push({id: 'guest.request-response-equal', value: before === undefined || !response.length ? 'absent' : response.every(value => String(value) === String(before)) ? 'equal' : 'different'});
    }
    for (const [id, values] of identityValues) {
        const proof = await capturedIdentityProof(salt, values, identityPaths[id as keyof typeof identityPaths].validation);
        observation.identities.push({id: id as keyof typeof identityPaths, ...proof});
    }
    const exported = new Set<string>();
    let exportBytes = jsonBytes(observation);
    for (const leaf of observed.leaves) {
        if (!publicPathAllowed(policy.projection, leaf.path) || leaf.value === undefined) continue;
        if (policy.publicPaths && !policy.publicPaths.some(path => JSON.stringify(path) === JSON.stringify(leaf.path))) continue;
        if (policy.source === 'ihg.redirect' && leaf.path.join('.') === 'redirectURL') continue; // Read through url.observe only.
        if (policy.source === 'ihg.offers' && !amountsPublic(capture.value, leaf.path)) continue;
        const rawValue=leaf.value;
        if (typeof rawValue === 'string' && privateValues.some(value=>value.length>0&&rawValue.includes(value))) { observation.complete=false; observation.limit??='bytes'; continue; }
        // Ruling 1: canonicalize registered IHG public text only, before privacy
        // validation. Raw and normalized lengths are independently bounded.
        if (ihgCleanPaths[policy.source]?.includes(leaf.path.map(p=>typeof p==='number'?'*':p).join('.')) && typeof leaf.value === 'string') {
            if (leaf.value.length > policy.projection.maxTextLength) { observation.complete = false; observation.limit ??= 'bytes'; continue; }
            leaf.value = leaf.value.normalize('NFKC').replace(/\s+/g, ' ').trim();
        }
        if (!publicValue(leaf.value, privateValues) || typeof leaf.value === 'string' && leaf.value.length > policy.projection.maxTextLength || !publicValueAllowed(policy.source, leaf.path, leaf.value)) {
            observation.complete = false; observation.limit ??= 'bytes'; continue;
        }
        const key = JSON.stringify(leaf.responsePath);
        if (exported.has(key)) continue;
        if (observation.public.length >= policy.projection.maxEntries) { observation.complete = false; observation.limit = 'rows'; break; }
        exported.add(key);
        const cell = {path: leaf.path, ...(policy.graph ? {responsePath: leaf.responsePath} : {}), value: leaf.value};
        exportBytes += jsonBytes(cell) + 1;
        if (exportBytes > bounds.outboundBytes - 1024) throw new PrimitiveError('oversized');
        observation.public.push(cell);
    }
    // Leave room for the protocol envelope. Executor checks the exact final frame.
    if (jsonBytes(observation) > bounds.outboundBytes - 1024) throw new PrimitiveError('oversized');
    return {observation, policy: {projection: policy.projection, identities: policy.identities, facts: policy.facts, salt, result, observation}};
}


// ---- Comparisons ----
test('C1b-2: public-root admission is unchanged for every href, method and registered source', () => {
    const params: Record<string, unknown>[] = ids.flatMap(value => [{endpoint: value}, {operation: value}, {source: value}, {recipe: value}, {endpoint: value, recipe: 'ihg.redirect-results'}, {source: value, recipe: value}]);
    for (const href of hrefs) for (const method of Object.keys(methods)) for (const p of params) same(`${href} ${method} ${JSON.stringify(p)}`, legacy.publicRootRefused(href, method, p), workerLookups.publicRootRefused(href, method, p));
});

test('C1b-2: captured-result private pair bindings are unchanged', () => {
    const next = random(11);
    const pool: unknown[] = [null, 0, 1, '', 'x', true, [], [1], {}, {a: 1}, {searchContext: 'ok'}, {a: '<b>'}, {u: 'https://x'}, {e: 'a@b.co'}, {t: 'Bearer abc'}, {k: 'api_key=1'}, {k: 'password: x'}, {s: 'a'.repeat(16385)}, {n: {deep: [1, 'two', {three: null}]}}, {c: '\u0001'}, 'token', ['A', 'B']];
    for (const pair of Object.keys(privatePairs)) for (let i = 0; i < 400; i++) {
        const values = Array.from({length: 1 + Math.floor(next() * 3)}, () => pick(next, pool));
        same(`${pair} ${JSON.stringify(values)}`, outcome(() => legacy.privatePairBindings(pair, values)), outcome(() => workerLookups.privatePairBindings(pair, privatePairs[pair]!.sink.paths, values)));
    }
});

test('C1b-2: url.observe sources, captured-result reads and node-link requests are unchanged', () => {
    for (const source of ids) {
        const rule = workerLookups.observeSource(source);
        same(String(source), legacy.observeBranch(source), rule?.kind ?? 'unauthorized-action');
        if (rule?.kind === 'node-link') same(String(source), legacy.nodeLink, {authority: rule.authority, rule: authorities[rule.authority as keyof typeof authorities], route: rule.route});
    }
    const captured = Object.values(urlObserveSources).filter(rule => rule.kind === 'captured-result');
    const next = random(12), sources = [...endpointIds, ...sdkIds, 'unregistered'], statuses = [undefined, 199, 200, 204, 299, 300, 429, '200', null];
    const urls: unknown[] = [redirectHref, redirectHref + '#x', redirectHref.replace('www.ihg.com', 'evil.example'), marriottSearch, '', 5, null, undefined, {href: redirectHref}];
    for (const rule of captured) for (let i = 0; i < 4000; i++) {
        const status = pick(next, statuses), value = pick(next, [undefined, null, 'text', {}, {redirectURL: pick(next, urls)}, {redirectURL: pick(next, urls), other: 1}]);
        const capture = next() < 0.05 ? undefined : {document: pick(next, ['d1', 'd2']), source: next() < 0.7 ? rule.endpoint : pick(next, sources), raw: {value},
            observation: {complete: next() < 0.8, facts: [...(status === undefined ? [] : [{id: pick(next, ['http.status', 'response.json']), value: status}]), ...(next() < 0.3 ? [{id: 'http.status', value: 200}] : [])]},
            ...(next() < 0.7 ? {redirectInput: {...redirectInput, n: i}} : {})};
        same(JSON.stringify(capture), outcome(() => legacy.observedFromCapture(capture, 'd1')), outcome(() => workerLookups.observedFromCapture(rule as any, capture as any, 'd1')));
    }
});

test('C1b-2: navigation guards, node authority and the stay transform are unchanged', () => {
    const next = random(13), stays: unknown[] = [undefined, marriottStay, {...marriottStay, adults: 3}, {...marriottStay, checkIn: '2026-12-02', checkOut: '2026-12-04'}, {...marriottStay, destination: 'Boston'}, {...marriottStay, checkOut: marriottStay.checkIn}];
    const parsedSearch = [marriottSearch, marriottSearch + '&opaque=b', marriottSearch.replace('roomCount=1', 'roomCount=2'), marriottSearch + '#/2/'].map(h => parseObservedUrl('marriott.search', h)).filter(Boolean) as ObservedUrl[];
    const targets = [...parsedSearch, ...parsedSearch.flatMap(s => stays.filter(Boolean).map(q => transformMarriottStay(s, q as UrlStay)).filter(Boolean) as ObservedUrl[]), ...[redirectHref, redirectHref.replace('qAdlt=2', 'qAdlt=3'), redirectHref.replace('qCiD=03', 'qCiD=003')].map(h => parseObservedUrl('ihg.search', h)!).filter(Boolean)];
    const inputs: unknown[] = [undefined, redirectInput, {...redirectInput, numberOfAdults: '3'}, {...redirectInput, checkInDate: '4'}, {}];
    for (const [recipe, rule] of Object.entries(urlNavigationRecipes)) for (let i = 0; i < 3000; i++) {
        // url.navigate checks entry.source === recipe.source before the guard; a node
        // is retained only by the url.observe node-link source (strict schemas).
        const source = rule.source, node = workerLookups.observeSource(source)?.kind === 'node-link' && next() < 0.8 ? handle('node') : undefined;
        const sourceHref = pick(next, [...hrefs, marriottSearch, marriottSearch + '&opaque=b', marriottSearch, marriottSearch + '&opaque=b']), stay = pick(next, stays);
        // Half the entries are built to pass: the transform of the source URL, or the redirect matching its input.
        const original = parseObservedUrl('marriott.search', sourceHref), built = next() < 0.5 && original && stay ? transformMarriottStay(original, stay as UrlStay) : null;
        const value = built ?? (next() < 0.5 ? parseObservedUrl('ihg.search', redirectHref)! : pick(next, targets));
        const entry = {source, sourceHref, value, ...(node ? {node} : {}), ...(next() < 0.7 ? {stay} : {}), ...(next() < 0.7 ? {redirectInput: next() < 0.6 ? redirectInput : pick(next, inputs)} : {})};
        same(`${recipe} ${JSON.stringify(entry)}`, outcome(() => legacy.navigationGuard(recipe, entry)), outcome(() => workerLookups.navigationGuard(recipe as keyof typeof urlNavigationRecipes, entry as any)));
    }
    for (const recipe of Object.keys(urlTransformRecipes)) for (const value of [...parsedSearch, ...targets]) for (const input of stays.filter(Boolean) as UrlStay[]) same(`${recipe} ${value.href}`, outcome(() => legacy.transform(recipe, value, input)), outcome(() => transformObservedUrl(recipe, value, input)));
});

test('C1b-2: original operation names, pricing caches, continuation sources and retained inputs are unchanged', () => {
    // Legacy read the plain table, so Object.prototype names aliased inherited members;
    // the lookup reads own IDs only. Those names never reach it: the contract
    // enumerates registered endpoints.
    const prototypeNames = new Set(Object.getOwnPropertyNames(Object.prototype));
    for (const endpoint of ids.filter(v => !prototypeNames.has(v as string))) same(String(endpoint), legacy.originalOperationName(endpoint as string), workerLookups.originalOperationName(endpoint as string));
    for (const endpoint of [...prototypeNames, 'unregistered']) {
        assert.equal(workerLookups.originalOperationName(endpoint), undefined, endpoint);
        for (const provider of providers) assert.equal(validateCommand({protocol: 1, requestId: id, owner, method: 'fetch.read', deadline: 1000000, params: {document: handle('document'), endpoint, input: {}, salt}}, {capabilities: connectorCapabilities, provider, now: 10000, operationDeadline: 1000000, owner, lane: methods['fetch.read'].lane, lease: methods['fetch.read'].lease}).ok, false, endpoint);
    }
    const next = random(14), currencies = [undefined, null, 'USD', 'EUR', '', 'usd', 0];
    for (const endpoint of ids) for (let i = 0; i < 300; i++) {
        const input: Record<string, unknown> = {};
        for (const key of ['ctyhocn', 'arrivalDate', 'departureDate']) if (next() < 0.9) input[key] = pick(next, ['MIAHH', 'NYCMH', '2026-11-01', '2026-11-03', null, 7]);
        for (const key of ['displayCurrency', 'displayInCurrencyCode']) { const value = pick(next, currencies); if (value !== undefined || next() < 0.5) input[key] = value; }
        const current = outcome(() => { const rule = workerLookups.pricingCache(endpoint as string); return rule ? {scope: workerLookups.pricingScope(rule, input), maxDispatches: rule.maxDispatches, maxLifetimeMs: rule.maxLifetimeMs} : null; });
        same(`${endpoint} ${JSON.stringify(input)}`, outcome(() => legacy.pricing(endpoint as string, input)), current);
    }
    // validateCommand admits configurationSource only into a registered continuation sink.
    const sinks = new Set(Object.values(configurationContinuations).map(rule => rule.sink));
    const context = {capabilities: connectorCapabilities, provider: 'ihg' as const, now: 10000, operationDeadline: 1000000, owner, lane: methods['fetch.read'].lane, lease: methods['fetch.read'].lease};
    for (const endpoint of endpointIds.filter(e => !sinks.has(e as never))) for (const provider of providers) {
        const result = validateCommand({protocol: 1, requestId: id, owner, method: 'fetch.read', deadline: 1000000, params: {document: handle('document'), endpoint, input: {}, salt, configurationSource: handle('private-result')}}, {...context, provider});
        assert.equal(result.ok, false, endpoint);
    }
    for (const sink of sinks) for (const source of ids) same(`${source} -> ${sink}`, legacy.continuationSource(source as string), workerLookups.continuationSource(source as string, sink));
    for (const source of ids) same(String(source), legacy.retainsInput(source as string), workerLookups.retainsInput(source as string));
});

/** The projection policy executor.capture builds for a source. */
function policyFor(source: string): ProjectionPolicy {
    if (Object.hasOwn(endpoints, source)) {
        const rule = endpoints[source as EndpointId] as (typeof endpoints)[EndpointId] & {graph?: GraphOperation};
        const graph = rule.graph ? validateReadDocument(readDocuments[rule.graph], readDocumentPolicies(rule.graph))! : undefined;
        return {source: source as EndpointId, projection: rule.projection, identities: rule.identities, facts: rule.facts, graph};
    }
    const rule = sdkOperations[source as SdkOperation];
    return {source: source as SdkOperation, projection: {publicPaths: rule.publicPaths, privatePaths: [], maxEntries: 8, maxTextLength: 128}, identities: rule.identities, facts: rule.facts};
}
/** A seeded capture populating the source's registered and identity paths with seeded leaves. */
function captureFor(source: string, policy: ProjectionPolicy, next: () => number): CapturedRead {
    const leaves: unknown[] = ['  Public  Hotel Name ', 'AVAILABLE', 'USD', 'IVANI', '6CBARC', 'MIAAA', '12345678901', 'guest@example.com', 'x'.repeat(200), 'Ｍｉａｍｉ', '', 'https://www.ihg.com/x', 1, 0, -2, 125.5, 12345678, 123, true, false, null, {nested: 1}];
    const value: Record<string, unknown> = {};
    const set = (path: (string | number)[], leaf: unknown) => {
        let at: any = value;
        for (let i = 0; i < path.length - 1; i++) { const key = path[i]!; if (at[key] === null || typeof at[key] !== 'object') at[key] = typeof path[i + 1] === 'number' ? [] : {}; at = at[key]; }
        at[path[path.length - 1]!] = leaf;
    };
    const special = (key: string | number) => key === 'code' || key === 'ratePlanCode' ? pick(next, ['IVANI', '6CBARC', 'OTHER']) : key === 'availableStatus' ? pick(next, ['AVAILABLE', 'AVAILABLE', 'CLOSED']) : key === 'guestId' ? pick(next, ['123', 123, '124', 'abc', undefined]) : pick(next, leaves);
    const registered = [...policy.projection.publicPaths, ...policy.projection.privatePaths, ...policy.identities.flatMap(i => identityPaths[i as keyof typeof identityPaths].paths.filter(p => !p.startsWith('$')))];
    for (const path of registered) {
        if (next() < 0.25) continue;
        const parts = path.split('.'), canonical = parts.filter(p => p !== '*').slice(1).join('.');
        const aliases = policy.graph ? policy.graph.fields.filter(f => f.path === canonical).map(f => ['data', ...f.responsePath.split('.')]) : [parts.filter(p => p !== '*')];
        for (const alias of aliases) {
            const count = 1 + Math.floor(next() * 2);
            for (let k = 0; k < count; k++) {
                let fieldIndex = 0; const concrete: (string | number)[] = [];
                for (const part of parts) concrete.push(part === '*' ? Math.floor(next() * 2) : alias[fieldIndex++]!);
                set(concrete, special(concrete[concrete.length - 1]!));
            }
        }
    }
    const metadata = () => next() < 0.3 ? undefined : {webGuestMetadata: {guestId: pick(next, ['123', 123, '124', 'abc', undefined])}};
    return {value, before: metadata(), after: metadata(), facts: [{id: 'http.status', value: pick(next, [200, 403])}, {id: 'response.json', value: 'object'}, {id: 'document.same', value: 'true'}] as Observation['facts'],
        complete: next() < 0.8, limit: null, capturedAt: 1, bytes: 0, ...(next() < 0.3 ? {privateRequestValues: [pick(next, ['Public', 'MIAAA', ' IVANI '])]} : {})};
}

test('C1b-2: capture projection is unchanged for every registered source', async () => {
    const next = random(15), result = handle('private-result') as Handle & {kind: 'private-result'};
    for (const source of [...endpointIds, ...sdkIds]) {
        const policy = policyFor(source);
        for (let i = 0; i < 250; i++) {
            const capture = captureFor(source, policy, next);
            // Also with an observe-source path re-registered as public (as the F6 test seeds it).
            const observed = Object.values(urlObserveSources).flatMap(rule => rule.kind === 'captured-result' && rule.endpoint === source ? [rule.path.join('.')] : []);
            const choice = next() < 0.2 ? {...policy, publicPaths: [] as DataPath[]} : observed.length && next() < 0.5 ? {...policy, projection: {...policy.projection, publicPaths: [...policy.projection.publicPaths, ...observed], privatePaths: []}} : policy;
            const [before, after] = [await asyncOutcome(() => legacyProjectCapture(structuredClone(capture), choice, salt, result)), await asyncOutcome(() => projectCapture(structuredClone(capture), choice, salt, result))];
            same(`${source} #${i}`, before, after);
        }
    }
});

test('C1b-2: the registered tables reproduce the removed literals exactly', async () => {
    const registry = await import('../src/hotel/connector/security-registry.js');
    assert.deepEqual(registry.canonicalTextPaths, ihgCleanPaths);
    // Observe-source capture paths are registered private.
    for (const rule of Object.values(urlObserveSources)) if (rule.kind === 'captured-result') {
        const projection = endpoints[rule.endpoint as EndpointId].projection as Projection;
        assert.equal(publicPathAllowed(projection, [...rule.path]), false, rule.endpoint);
        assert.ok(projection.privatePaths.includes(rule.path.join('.')), rule.endpoint);
    }
    // Every decision above ran over a substantial seeded domain.
    assert.ok(cases > 40000, String(cases));
    console.log(`C1b-2 differential cases compared: ${cases}`);
});


test('C1b-2: every worker lookup refuses Object.prototype names and unregistered IDs', async () => {
    const names = [...Object.getOwnPropertyNames(Object.prototype), 'unregistered'];
    const source = parseObservedUrl('marriott.search', marriottSearch)!, redirect = parseObservedUrl('ihg.search', redirectHref)!;
    const entry = {source: 'marriott.rate-link', sourceHref: marriottSearch, value: source, node: handle('node'), stay: marriottStay, redirectInput};
    for (const name of names) {
        assert.equal(transformObservedUrl(name, source, marriottStay), null, name);
        assert.equal(retainedInputMatches(name, redirect, redirectInput), false, name);
        assert.deepEqual(outcome(() => workerLookups.navigationGuard(name as keyof typeof urlNavigationRecipes, entry as any)), {error: 'unauthorized-action'}, name);
        assert.equal(workerLookups.observeSource(name), undefined, name);
        assert.equal(workerLookups.originalOperationName(name), undefined, name);
        assert.equal(workerLookups.pricingCache(name), undefined, name);
        assert.equal(workerLookups.retainsInput(name), false, name);
        assert.equal(workerLookups.continuationSource(name, name), false, name);
        assert.deepEqual(workerLookups.privatePairBindings(name, ['variables.x'], ['a', 'b']), [{sink: 'variables.x', value: 'a'}], name);
        assert.equal(workerLookups.publicRootRefused(origins.ihg + '/', 'fetch.read', {endpoint: name}), true, name);
        // Projection hooks (canonical text, guards, facts) contribute nothing for a non-ID source.
        const capture: CapturedRead = {value: {text: '  a  b '}, before: {webGuestMetadata: {guestId: '1'}}, facts: [], complete: true, limit: null, capturedAt: 1, bytes: 0};
        const policy = (s: string): ProjectionPolicy => ({source: s as EndpointId, projection: {publicPaths: ['text'], privatePaths: [], maxEntries: 8, maxTextLength: 128}, identities: [], facts: []});
        const result = handle('private-result') as Handle & {kind: 'private-result'};
        // (Legacy projection threw on these names: ihgCleanPaths['constructor'] is a function.)
        assert.deepEqual((await projectCapture(structuredClone(capture), policy(name), salt, result)).observation, (await projectCapture(structuredClone(capture), policy('unregistered'), salt, result)).observation, name);
    }
});

/** Seeds the real provider modules in a fresh process, then loads the production assemblers. */
function loadSeeded(seed: string): string {
    const connector = path.resolve('packages/browser-extension/src/hotel/connector'), mod = (f: string) => JSON.stringify(path.join(connector, f));
    const script = `const {hilton} = await import(${mod('registry/hilton.ts')}); await import(${mod('registry/ihg.ts')}); await import(${mod('registry/marriott.ts')});
const pricing = hilton.worker.pricingCaches, rule = pricing['hilton.availability'];
const replace = change => { const next = {...rule, ...change}; for (const sink of rule.sinks) pricing[sink] = next; };
${seed}
try { await import(${mod('security-registry.ts')}); await import(${mod('url-policy.ts')}); console.log('loaded'); } catch (error) { console.log('refused:' + error.message); }`;
    const run = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {encoding: 'utf8', timeout: 60000});
    return (run.stdout.trim().split('\n').pop() ?? '') || 'stderr:' + run.stderr.slice(0, 400);
}
test('C1b-2: production assembly refuses pricing caches with unregistered or inconsistent sinks', () => {
    assert.equal(loadSeeded(''), 'loaded');
    const refused: [string, string, string][] = [
        ['an unregistered sink', "replace({sinks: [...rule.sinks, 'hilton.not-registered']});", 'hilton.not-registered'],
        ['a registered endpoint listed as sink without the rule', "replace({sinks: [...rule.sinks, 'hilton.catalog']});", 'hilton.catalog'],
        ['a sink carrying a different rule', "pricing['hilton.rooms'] = {...rule};", 'hilton.'],
        ['an alternate outside the scope', "replace({alternates: [['displayCurrency', 'notScope']]});", 'notScope'],
        ['a key in two alternate groups', "replace({alternates: [['displayCurrency', 'displayInCurrencyCode'], ['ctyhocn', 'displayCurrency']]});", 'displayCurrency'],
        ['a single-key alternate group', "replace({alternates: [['ctyhocn']]});", 'ctyhocn'],
        ['an unregistered table key', "pricing['hilton.not-registered'] = rule;", 'hilton.not-registered'],
    ];
    for (const [label, seed, id] of refused) {
        const result = loadSeeded(seed);
        assert.match(result, /^refused:worker\.pricingCaches: hilton registration /, label);
        assert.ok(result.includes(id), `${label}: ${result}`);
    }
});
