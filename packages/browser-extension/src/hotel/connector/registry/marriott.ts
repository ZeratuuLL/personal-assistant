/** Marriott provider registrations: routes, document authorities and their
 * predicates, query echoes, identity, endpoints, structured attributes, read
 * reacquisition and URL recipes. Every entry stays subordinate to the shared
 * mandatory exclusions in registry/shared.ts.
 */
import * as s from '../schema.js';
import {origins, type AuthorityClass, type EndpointClass} from '../policy-schema.js';
import {authority, emptyProjection, endpoint as sharedEndpoint, normalizeUrlPlace, projection, urlStay, type ObservedUrlOf, type ProviderModule, type UrlStay} from './shared.js';

const provider = 'marriott' as const;
const routes = {
    'marriott.home': {provider: 'marriott', path: '^/(?:default\\.mi|[a-z]{2}[-_][a-z]{2}/default\\.mi)?$', query: []},
    'marriott.login': {provider: 'marriott', path: '^/sign-in\\.mi$', query: []},
    'marriott.search': {provider: 'marriott', path: '^/search/findHotels\\.mi$', query: ['destinationAddress.destination', 'fromDate', 'fromDateDefaultFormat', 't-start', 'toDate', 'toDateDefaultFormat', 'fromToDate_submit', 't-end', 'fromToDate', 'flexibleDateSearch', 'lengthOfStay', 'roomCount', 'numAdultsPerRoom', 'childrenCount', 'useRewardsPoints', 'recordsPerPage', 'searchType', 'isSearch', 'isInternalSearch', 'isRateCalendar', 'isTransient', 'sortOrder', 'page', 'destinationAddress.latitude', 'destinationAddress.longitude', 'destinationAddress.city', 'destinationAddress.stateProvince', 'destinationAddress.country', 'destinationAddress.postalCode']},
    'marriott.availability-calendar': {provider: 'marriott', path: '^/search/availabilityCalendar\\.mi$', query: ['propertyCode', 'fromDate', 'fromDateDefaultFormat', 't-start', 'toDate', 'toDateDefaultFormat', 'fromToDate_submit', 't-end', 'fromToDate', 'flexibleDateSearch', 'lengthOfStay', 'roomCount', 'numAdultsPerRoom', 'childrenCount', 'useRewardsPoints', 'isSearch', 'isInternalSearch', 'isRateCalendar', 'isTransient', 'clusterCode', 'corporateCode', 'groupCode']},
    'marriott.rooms': {provider: 'marriott', path: '^/reservation/rateListMenu\\.mi$', query: ['propertyCode', 'fromDate', 'toDate', 'roomCount', 'numAdultsPerRoom', 'childrenCount', 'useRewardsPoints', 'points']},
} as const;
/** Pages a completed (or already signed-in) sign-in settles on: the account landing. They only end
 * a human sign-in wait; they are not routes, so they grant no navigation, pin or document authority,
 * and the CLI still proves the account afresh. Path patterns, no query or fragment. */
export const signInLandings = ['^/loyalty/myAccount/[A-Za-z0-9_-]{1,64}\\.mi$'] as const;
const authorities = {
    'marriott.destination': {...authority('marriott', ['marriott.home', 'marriott.search'], ['public-hotel-search-region', 'unique-labelled-destination-textbox', 'safe-associated-form', 'no-sensitive-sibling-control'], ['node', 'attributes'], ['fill'], ['role', 'readonly', 'aria-expanded']), reacquisition: 'marriott-destination-before-first-write-once', fill: 'native-setter-input-focus-once'} as AuthorityClass,
    'marriott.suggestions': authority('marriott', ['marriott.home', 'marriott.search'], ['public-hotel-search-region', 'listbox-associated-with-destination', 'public-place-option', 'no-history-option'], ['text', 'node'], ['click']),
    'marriott.find-hotels': authority('marriott', ['marriott.home', 'marriott.search'], ['public-hotel-search-region', 'unique-find-hotels-button', 'validated-search-only-controls', 'same-origin-search-target'], ['node'], ['click']),
    'marriott.rate-link': authority('marriott', ['marriott.search'], ['bounded-public-property-rate-pair', 'guarded-property-and-nightly-rate'], ['text', 'node']),
    'marriott.catalog': authority('marriott', ['marriott.search'], ['public-hotel-results-region', 'property-card-or-results-summary', 'correlated-public-query'], ['text', 'attributes', 'node'], ['scroll'], ['aria-label', 'role', 'data-testid', 'data-marsha']),
    'marriott.pagination': authority('marriott', ['marriott.search'], ['public-hotel-results-region', 'unique-native-pagination', 'active-page-matches', 'unique-next-page-control'], ['text', 'node', 'attributes'], ['click', 'scroll'], ['aria-disabled', 'aria-label']),
    'marriott.query-echo': authority('marriott', ['marriott.search', 'marriott.rooms'], ['public-hotel-search-region', 'registered-echo-control', 'untouched-in-document', 'safe-associated-form'], ['echo', 'node']),
    'marriott.room-rates': {...authority('marriott', ['marriott.rooms'], ['public-room-rates-region', 'unique-matching-hotel-heading', 'correlated-public-query', 'bounded-room-card'], ['text', 'node', 'attributes'], [], ['aria-expanded', 'data-testid']), reacquisition: 'marriott-named-room-read-only'} as AuthorityClass,
    'marriott.rate-expand': authority('marriott', ['marriott.rooms'], ['public-room-rates-region', 'bounded-room-card', 'unique-rate-button', 'expands-rates-only', 'no-booking-target'], ['text', 'node'], ['click'], ['data-testid']),
    'marriott.taxes': authority('marriott', ['marriott.rooms'], ['public-room-rates-region', 'unique-show-taxes-checkbox', 'exact-show-with-taxes-and-fees-label'], ['node', 'attributes'], ['click'], ['checked']),
    'marriott.edit-search': authority('marriott', ['marriott.rooms'], ['public-hotel-search-region', 'unique-header-edit-button', 'outside-room-cards'], ['node'], ['click']),
    'marriott.points-toggle': authority('marriott', ['marriott.rooms'], ['public-hotel-search-region', 'unique-useRewardsPoints-checkbox', 'correlated-public-query', 'outside-room-cards'], ['node', 'attributes'], ['click'], ['checked']),
    'marriott.update-search': authority('marriott', ['marriott.rooms'], ['public-hotel-search-region', 'unique-update-search-or-update-button', 'type-button', 'bounded-common-ancestor-of-points-and-guests', 'outside-room-cards', 'no-booking-target'], ['node'], ['click']),
} as const satisfies Record<string, AuthorityClass>;
const predicates: Readonly<Record<string, string>> = {
    'public-hotel-search-region': 'For query echo reads on results only, unique destination plus native date and unique guest controls may form a standalone header. Otherwise unique public destination-labelled hotel search form, or exact native destination name paired with one Find Hotels button in its bounded public ancestor; room headers require independent hotel/stay/guest guards.',
    'unique-labelled-destination-textbox': 'Unique visible enabled editable native text INPUT with supported Destination label and hook/role, or exact name=input-text-Destination (including implicit text type); sensitive autocomplete/name/type metadata remains excluded.',
    'safe-associated-form': 'Actual form association and all referenced labels are public search context and contain no credential/payment controls; selector ancestry alone is insufficient.',
    'no-sensitive-sibling-control': 'No sensitive control in the bounded search-control envelope.',
    'listbox-associated-with-destination': 'Unique visible listbox connected by valid unique bounded destination input aria-controls/owns IDs or its bounded public search container.',
    'public-place-option': 'Enabled original option node in that listbox; bounded public place label agrees with the caller-added exact-label guard.',
    'no-history-option': 'No recent/saved/history ancestor, label, id, class or role metadata.',
    'unique-find-hotels-button': 'Unique visible enabled native button named exactly Find Hotels.',
    'validated-search-only-controls': 'Same search form contains the destination, public date controls and Find Hotels button; no unknown sensitive controls.',
    'same-origin-search-target': 'Form/action/formaction/targets resolve only to approved Marriott search routes; never reservation, account or booking targets.',
    'public-hotel-results-region': 'Marriott search route with a public results summary and native property-card/pagination relationship, outside private context.',
    'bounded-public-property-rate-pair': 'One exact public typeless hotel-name button paired within 12 public div/section/article/li ancestors with a calendar link; no competing property name, sensitive/history/booking context or foreign target.',
    'guarded-property-and-nightly-rate': 'Public operation guards name the hotel and observed nightly amount; prefer one exact View Rates destination, otherwise one amount-matched USD / Night link. Duplicate equal hrefs are one destination, distinct destinations deny.',
    'property-card-or-results-summary': 'Bounded .property-card or registered summary; also one public native range in span/div/p (equal nested copies count once) with the exact Sort by options: Distance dropdown button. Conflicting or independent ranges deny; never body-wide text.',
    'correlated-public-query': 'Registered independent destination/stay/guest echoes or approved query URL agree with the operation public query guards.',
    'unique-native-pagination': 'Exactly one visible .shop-pagination root.',
    'active-page-matches': 'One .shop-pagination-item.active.t-label-s belongs to the root and matches the caller guard.',
    'unique-next-page-control': 'One enabled aria-label=NextPage inside the same root, not a form submit control.',
    'registered-echo-control': 'Match one echoControls recipe, including native readonly input-text-Dates/Rooms & Guests names and separate CHECK IN/CHECK OUT display dates; pinned stay and occupancy must agree for catalog authority. Match its native type/name/role/readonly/label and public associated form; no arbitrary input values.',
    'untouched-in-document': 'The connector action ledger records no write to this control in this document. An independently rendered new document starts a new observation.',
    'public-room-rates-region': 'Exact /reservation/rateListMenu.mi route, including propertyCode-only when independent public operation guards match the hotel heading, Stay Dates and button#guests evidence; bounded public room-card envelopes.',
    'unique-matching-hotel-heading': 'One visible public H1-H6 or role=heading matches the caller hotel guard.',
    'bounded-room-card': 'Outermost allowed ancestor within 16 levels containing one rate button, no other room button, page heading or sensitive control.',
    'unique-rate-button': 'Native enabled button with data-testid=rate-button with explicit type=button named exactly View Rates; an already-open Hide Rates is read without clicking. No Select/Reserve/Book.',
    'expands-rates-only': 'Control expands the bounded room rates under matching independent hotel/stay/guest guards, with no booking/form navigation authority; aria-expanded may be absent, but when present must be false.',
    'no-booking-target': 'Reject Select/Reserve/Book/Purchase/Pay names, form submission, booking links, confirmation/payment/guest-information targets.',
    'unique-show-taxes-checkbox': 'One native checkbox id=Showwithtaxesandfees, unchecked before the click; read native checked getter only.',
    'exact-show-with-taxes-and-fees-label': 'Exact public label Show with taxes and fees.',
    'unique-header-edit-button': 'One enabled public native button named Edit in the stay/guest search header.',
    'outside-room-cards': 'Control is outside every bounded room-card envelope and cannot select a room/rate.',
    'unique-useRewardsPoints-checkbox': 'One visible enabled native checkbox name=useRewardsPoints; native checked state is false before selection.',
    'unique-update-search-or-update-button': 'Exactly one native button: data-testid=shop-FindBtn named Update Search, or no test-id and own visible text exactly Update; not both.',
    'type-button': 'Native BUTTON with explicit type=button; never submit/image or caller-chosen form submission.',
    'bounded-common-ancestor-of-points-and-guests': 'Lowest common ancestor within 16 levels contains the same points checkbox, update button and verified guests header, no room button/hotel heading/sensitive control.',
};
const echoControls = {
    'marriott.destination': {provider: 'marriott', authority: 'marriott.query-echo', routes: ['marriott.search'], identity: ['legacy-destination', 'current-destination'], maxLength: 160, read: 'native-input-value'},
    'marriott.dates': {provider: 'marriott', authority: 'marriott.query-echo', routes: ['marriott.search', 'marriott.rooms'], identity: ['input-text-Dates-readonly-textbox-name-or-label', 'check-in-and-out-buttons', 'CHECK-IN-CHECK-OUT-display-date-buttons', 'stay-dates-button'], maxLength: 160, read: 'native-value-or-public-label'},
    'marriott.guests': {provider: 'marriott', authority: 'marriott.query-echo', routes: ['marriott.search', 'marriott.rooms'], identity: ['input-text-Rooms & Guests-readonly-textbox-name-or-label', 'rooms_and_guests_section', 'room-guest-header'], maxLength: 160, read: 'native-value-or-public-label'},
} as const;
// Echo reads are allowed even when the connector did not write the control.
// A write invalidates independent echo authority for that exact document/control.
const identityPaths = {
    'marriott.consumer': {id: 'marriott.consumer', source: 'marriott.session|marriott.session-plain', paths: ['data.consumerID', 'cacheData.data.consumerID'], validation: 'consumer-id-1-64', normalization: 'exact-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
    // Observed live: userDetails carries the member number shown on the sign-in page and keeps
    // answering while the session endpoint fails (HTTP 500) for an existing browser state.
    'marriott.member': {id: 'marriott.member', source: 'marriott.identity', paths: ['memberNumber'], validation: 'consumer-id-1-64', normalization: 'exact-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
} as const;
// N1d: the N1a sign-in form keys (recovery-protocol.ts marriottLoginFormFacts) follow the
// original 13 shape fields; the recorder keys are marriottLoginEventFacts. A document.probe
// reads at most 16 facts, so callers split these across reads.
export const loginShapeFields=['reason','forms','username-text','username-email','username-other','passwords','submits','sign-in-submits','username-disabled','password-disabled','submit-disabled','action-same-origin','target-own',
    'notice-class','submit-label-source','form-method','effective-action','effective-target','username-state','username-prefill','hidden-identifier','password-role','password-fill','username-validity','password-validity','submit-enabled'] as const;
export const loginEventFields=['recorder','focus','beforeinput','input','change','blur','click','submit','invalid','submit-default','page-error','control-continuity','notice-change'] as const;
const probeFacts = ['marriott.destination-hint', 'marriott.rate-hint', 'navigation.response-status', 'marriott.results-state', ...loginShapeFields.map(field=>`marriott.login-shape.${field}` as const), ...loginEventFields.map(field=>`marriott.login-event.${field}` as const)] as const;
// N1b (capture/marriott-login.ts marriottLoginObserverFacts): D3's account-auth observer facts.
const loginClasses = ['userdetails', 'other-auth', 'unknown'] as const;
export const loginObserverFacts = ['login.path-class', ...loginClasses.flatMap(c => ['count', 'method', 'transport', 'outcome', 'http', 'mime'].map(f => `login.${c}-${f}`)),
    'login.userdetails-response-status', 'login.identifier', 'login.password', 'login.public-key', 'login.preprocessing', 'login.endpoint-known', 'login.window', 'login.pending'];
const endpoint = (origin: string, path: string, method: 'GET' | 'POST', credentials: EndpointClass['credentials'], input: s.Schema<unknown>, output: EndpointClass['projection']): EndpointClass => sharedEndpoint(provider, '200', origin, path, method, credentials, input, output);
// B3-M: the bodyless account GETs carry no connector-supplied header (0.3's plain
// `fetch(path, {credentials, redirect, cache})`); fetch's own browser headers are untouched.
const bodylessGet = {} as const;
const session: EndpointClass = {...endpoint(origins.marriott, '/mi/phoenix-gateway/session', 'GET', 'include', s.object({}), {...emptyProjection, privatePaths: ['data.consumerID', 'cacheData.data.consumerID']}), headers: bodylessGet, identities: ['marriott.consumer'], maxBodyBytes: 65536, defaultBodyBytes: 65536, facts: ['http.status', 'response.json', 'response.mime', 'document.same', 'session.authenticated', 'session.data-mem-state', 'session.cache-mem-state', 'session.consumer-paths-equal', 'session.data-consumer-class', 'session.cache-consumer-class', 'session.data-mem-state-exact', 'session.cache-mem-state-exact']};
const endpoints = {
    'marriott.session': session,
    // N1c/N1d: the registered compatibility variant (plan "GET headers"): the same session read
    // with only an Accept request header; every other request property is unchanged.
    'marriott.session-plain': {...session, headers: {'accept': 'application/json'}},
    'marriott.identity': {...endpoint(origins.marriott, '/mi/phoenix-account-auth/v2/userDetails', 'GET', 'include', s.object({}), {...emptyProjection, privatePaths: ['memberNumber']}), headers: bodylessGet, identities: ['marriott.member'], maxBodyBytes: 65536, defaultBodyBytes: 65536, facts: ['http.status', 'response.json', 'response.mime', 'document.same', 'identity.status', 'identity.member-class', 'identity.member-decimal']},
    // N1b/N1d (D3): one same-origin observer for the account-auth prefix. The path is a
    // prefix class, not a proven login endpoint; the observer classifies paths itself.
    'marriott.login-observer': {...endpoint(origins.marriott, '^/mi/phoenix-account-auth/', 'POST', 'include', s.object({}), emptyProjection), mode: 'observe', maxBodyBytes: 65536, defaultBodyBytes: 65536, timeoutMs: 15000, facts: loginObserverFacts},
} as const satisfies Record<string, EndpointClass>;
const credentialRecipe = {id: 'marriott.sign-in', routes: ['marriott.login'], sequence: ['inspect-same-form', 'fill-native-setter-input', 'wait-same-button-enabled', 'one-click'], alternatives: [], expiry: 'absolute-before-every-write-and-click', enableWaitMs: 1500} as const;
const fidelityLimits = {marriottDestinationReacquisitionsBeforeWrite: 1} as const;
/** Explicit structured attribute projection; the raw JSON attribute is never
 * exportable. Key-set/shape facts let the CLI retain its strict data contract. */
const structuredAttributes = {
    'marriott.property': {authority: 'marriott.catalog', attribute: 'data-property', maxBytes: 8192,
        sources: ['property-card', 'unique-details-container.standard-within-property-card'],
        exactKeys: ['lat', 'long', 'brand', 'marshacode', 'hwsInLanguageMissing', 'currency', 'price', 'hotelName', 'propMarkerLabel', 'propMarkerBedLabel'],
        projection: projection(['lat', 'long', 'brand', 'marshacode', 'hotelName']),
        facts: ['property.exact-keys', 'property.marsha-equal']},
} as const;
const readReacquisition = {
    'marriott-named-room-read-only': {authority: 'marriott.room-rates', maxAncestorLevels: 16, maxWaitMs: 8000, pollMs: 250,
        conditions: ['unique-non-null-room-heading-captured-before-action', 'same-exact-document', 'same-hotel-stay-and-guest-guards', 'no-other-captured-room-name', 'at-most-one-room-button-in-card', 'at-least-original-number-of-outside-room-buttons', 'fresh-public-context-and-required-tax-or-points-state'],
        purpose: 'read-only', returnsNewNodeHandle: true, repeatsClick: false, finalDeadlineReadMayReacquire: false},
} as const;
/** Only these browser-private request metadata bindings can supplement the
 * schema-validated public inputs. No caller headers/cookies/referrer/URLs. */
const requestMetadata = {headers: {'accept':'application/json','content-type':'application/json'}, credentials: 'include'} as const;
const marsha = (value: unknown): boolean => typeof value === 'string' && /^[A-Z0-9]{3,10}$/.test(value);
const publicValueRules = {
    'marriott.catalog': (path: readonly (string | number)[], value: unknown): boolean => path.join('.') === 'data-marsha' ? marsha(value) : true,
    'marriott.property': (path: readonly (string | number)[], value: unknown): boolean => path.join('.') === 'marshacode' ? marsha(value) : true,
};
/** These source predicates are evaluated on the one private captured response,
 * before projection. The CLI may request fewer paths, never waive a predicate. */
const projectionPredicates = {
    'marriott.property': [{paths: ['lat', 'long', 'brand', 'marshacode', 'hotelName'], require: ['registered-property-card-positive-context', 'exact-registered-key-set', 'marsha-attribute-agrees']}],
} as const;

const incoming = ['fromDate', 'fromDateDefaultFormat', 't-start'], outgoing = ['toDate', 'toDateDefaultFormat', 'fromToDate_submit', 't-end'];
const managed = (q: UrlStay): Record<string, string> => {
    const display = (v: string) => v.slice(5, 7) + '/' + v.slice(8, 10) + '/' + v.slice(0, 4);
    return Object.fromEntries([...incoming.map(k => [k, display(q.checkIn)]), ...outgoing.map(k => [k, display(q.checkOut)]),
        ['lengthOfStay', String((Date.parse(q.checkOut) - Date.parse(q.checkIn)) / 86400000)], ['roomCount', '1'], ['numAdultsPerRoom', String(q.adults)], ['childrenCount', '0'], ['useRewardsPoints', 'false']]);
};
/** Each untouched segment, including duplicates and its spelling, survives.
 * No URLSearchParams serialization: equivalent is not permission to rewrite. */
export function transformStay<U extends ObservedUrlOf>(source: U, q: UrlStay, parse: (route: U['route'], href: string) => U | null): U | null {
    // Ruling 2: numbered fragments are observed presentation only. A managed
    // transformation must not construct or edit one, even if the URL is valid.
    if (source.fragment || source.route !== 'marriott.search' || !urlStay.check(q) || q.checkOut <= q.checkIn) return null;
    const get = (key: string) => source.public.find(p => p.key === key)?.value;
    if (normalizeUrlPlace(get('destinationAddress.destination') ?? '') !== normalizeUrlPlace(q.destination)) return null;
    const isoDate = (v: string | undefined) => v && /^\d\d\/\d\d\/\d{4}$/.test(v) ? v.slice(6) + '-' + v.slice(0, 2) + '-' + v.slice(3, 5) : '';
    const old = {destination: q.destination, checkIn: isoDate(get('fromDate')), checkOut: isoDate(get('toDate')), adults: Number(get('numAdultsPerRoom'))};
    if (!urlStay.check(old) || old.checkOut <= old.checkIn || Object.entries(managed(old)).some(([k, v]) => get(k) !== v)) return null;
    const changes = managed(q);
    const segments = source.segments.map(s => Object.hasOwn(changes, s.key) ? s.raw.slice(0, s.raw.indexOf('=')) + '=' + encodeURIComponent(changes[s.key]!) : s.raw);
    return parse(source.route, source.origin + source.pathname + '?' + segments.join('&') + source.fragment);
}

export const marriott = {
    provider, fetchOrigins: [origins.marriott], routes, authorities, predicates, echoControls, identityPaths, probeFacts, sdkOperations: {},
    readDocuments: {}, readDocumentAlternates: {}, endpoints, configurationContinuations: {}, privatePairs: {}, credentialRecipe, fidelityLimits,
    structuredAttributes, readReacquisition, publicRootSources: [] as const, requestMetadata, publicValueRules, projectionPredicates,
    wire: {publicContext: true, destinationObserve: true, contextProbeFacts: ['navigation.response-status'], retainedPurposes: []},
    url: {
        observedRoutes: ['marriott.search', 'marriott.availability-calendar', 'marriott.rooms'], observationPaths: {},
        // Ruling 2: numbered fragments are observed presentation only.
        fragments: {'marriott.search': /^#\/[0-9]+\/$/},
        presentation: {'marriott.search': {deviceType: 'desktop-web', view: 'list'}},
        comparisonRecipes: {'marriott.results-presentation': {provider: 'marriott', routes: ['marriott.search']}},
        comparisonRules: {'marriott.results-presentation': {ignore: ['deviceType', 'view'], addedAfter: {}}},
        transformRecipes: {'marriott.requested-stay': {provider: 'marriott', source: 'current-document', route: 'marriott.search', input: urlStay}},
        navigationRecipes: {
            'marriott.requested-results': {provider: 'marriott', source: 'marriott.requested-stay', route: 'marriott.search', guard: 'stay-transform'},
            'marriott.selected-rate': {provider: 'marriott', source: 'marriott.rate-link', route: 'marriott.availability-calendar', guard: 'node'},
        },
        observeSources: {'marriott.rate-link': {provider: 'marriott', route: 'marriott.availability-calendar', kind: 'node-link', authority: 'marriott.rate-link'}},
        transforms: {'marriott.requested-stay': transformStay}, retainedInputGuards: {},
    },
    worker: {publicRoot: null, privatePairValues: {}, originalOperationNames: {}, pricingCaches: {}, canonicalTextPaths: {}, projectionGuards: {}, projectionFacts: {}},
} as const satisfies ProviderModule;
