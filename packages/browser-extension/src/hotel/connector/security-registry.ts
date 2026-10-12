/** Connector-owned authority for Hotels 1.0. No imports from provider execution.
 * Changing a parser/selector within these classes is CLI-only. Expanding any
 * class, private pair, projection, endpoint or SDK recipe requires a release.
 */
import * as s from './schema.js';
import {exclusions, origins, type AuthorityClass, type EndpointClass, type IdentityPath, type PrivatePair, type Projection, type Provider} from './policy-schema.js';
import {readDocuments, readDocumentPolicies, type GraphOperation} from './graphql-registry.js';
import {parseReadDocument} from './graphql-policy.js';
export const registryVersion = 1 as const;
export const fixedExtensionPages = ['staging', 'consent', 'sign-in', 'update'] as const;
const date = s.schema<string>(v => s.text(10, 10, /^\d{4}-\d\d-\d\d$/).check(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v);
// Hilton native pricing grammar (8bbfc63); other providers keep their own codes.
const hiltonCode = s.text(12, 5, /^[A-Z0-9][A-Z0-9-]{3,10}[A-Z0-9]$/);
const publicString = s.publicText(256);
const nullableString = s.optional(s.nullable(publicString));
export const routeClasses = {
    'hilton.home': {provider: 'hilton', path: '^/en/hilton-honors/guest/my-account/$', query: []},
    'hilton.login': {provider: 'hilton', path: '^/en/hilton-honors/login/$', query: []},
    'hilton.search': {provider: 'hilton', path: '^/en/search/$', query: ['query']},
    'hilton.rooms': {provider: 'hilton', path: '^/en/book/reservation/rooms/$', query: ['ctyhocn', 'arrivalDate', 'departureDate', 'room1NumAdults', 'displayCurrency']},
    'ihg.public-root': {provider: 'ihg', path: '^/$', query: []},
    'ihg.home': {provider: 'ihg', path: '^/hotels/us/en/reservation$', query: []},
    'ihg.search': {provider: 'ihg', path: '^/hotels/us/en/find-hotels/hotel-search$', query: ['qDest', 'qCiD', 'qCoD', 'qCiMy', 'qCoMy', 'qAdlt', 'qRms', 'qChld', 'qRtP']},
    'ihg.rooms': {provider: 'ihg', path: '^/hotels/us/en/find-hotels/select-roomrate$', query: ['qDest', 'qCiD', 'qCoD', 'qCiMy', 'qCoMy', 'qAdlt', 'qRms', 'qChld', 'qRtP', 'qAAR', 'qSlH']},
    'marriott.home': {provider: 'marriott', path: '^/(?:default\\.mi|[a-z]{2}[-_][a-z]{2}/default\\.mi)?$', query: []},
    'marriott.login': {provider: 'marriott', path: '^/sign-in\\.mi$', query: []},
    'marriott.search': {provider: 'marriott', path: '^/search/findHotels\\.mi$', query: ['destinationAddress.destination', 'fromDate', 'fromDateDefaultFormat', 't-start', 'toDate', 'toDateDefaultFormat', 'fromToDate_submit', 't-end', 'fromToDate', 'flexibleDateSearch', 'lengthOfStay', 'roomCount', 'numAdultsPerRoom', 'childrenCount', 'useRewardsPoints', 'recordsPerPage', 'searchType', 'isSearch', 'isInternalSearch', 'isRateCalendar', 'isTransient', 'sortOrder', 'page', 'destinationAddress.latitude', 'destinationAddress.longitude', 'destinationAddress.city', 'destinationAddress.stateProvince', 'destinationAddress.country', 'destinationAddress.postalCode']},
    'marriott.availability-calendar': {provider: 'marriott', path: '^/search/availabilityCalendar\\.mi$', query: ['propertyCode', 'fromDate', 'fromDateDefaultFormat', 't-start', 'toDate', 'toDateDefaultFormat', 'fromToDate_submit', 't-end', 'fromToDate', 'flexibleDateSearch', 'lengthOfStay', 'roomCount', 'numAdultsPerRoom', 'childrenCount', 'useRewardsPoints', 'isSearch', 'isInternalSearch', 'isRateCalendar', 'isTransient', 'clusterCode', 'corporateCode', 'groupCode']},
    'marriott.rooms': {provider: 'marriott', path: '^/reservation/rateListMenu\\.mi$', query: ['propertyCode', 'fromDate', 'toDate', 'roomCount', 'numAdultsPerRoom', 'childrenCount', 'useRewardsPoints', 'points']},
} as const;
export type RouteClass = keyof typeof routeClasses;
export function routeAllowed(route: RouteClass, href: string): boolean {
    try { const rule = routeClasses[route], u = new URL(href); return href.length <= 8192 && u.origin === origins[rule.provider] && !u.username && !u.password && !href.includes('#') && new RegExp(rule.path).test(u.pathname) && [...u.searchParams].every(([k, v]) => (rule.query as readonly string[]).includes(k) && u.searchParams.getAll(k).length === 1 && s.publicText(512).check(v)); } catch { return false; }
}
const authority = (provider: Provider, routes: string[], predicates: string[], reads: AuthorityClass['reads'], actions: AuthorityClass['actions'] = [], attributes: string[] = []): AuthorityClass => ({provider, routes, predicates: ['top-frame', 'owned-current-document', 'visible-connected', ...predicates], exclusions, reads, actions, attributes, reacquisition: 'never'});
export const authorities = {
    // Account pages expose only registered value-free probe facts; not generic text.
    'ihg.sign-in-entry': authority('ihg', ['ihg.home'], ['visible-native-header', 'hooked-signin-anchor', 'exact-signin-or-account-home-fallback', 'outside-form', 'self-target'], ['node'], ['click']),
    'marriott.destination': {...authority('marriott', ['marriott.home', 'marriott.search'], ['public-hotel-search-region', 'unique-labelled-destination-textbox', 'safe-associated-form', 'no-sensitive-sibling-control'], ['node', 'attributes'], ['fill'], ['role', 'readonly', 'aria-expanded']), reacquisition: 'marriott-destination-before-first-write-once', fill: 'native-setter-input-focus-once'} as AuthorityClass,
    'marriott.suggestions': authority('marriott', ['marriott.home', 'marriott.search'], ['public-hotel-search-region', 'listbox-associated-with-destination', 'public-place-option', 'no-history-option'], ['text', 'node'], ['click']),
    'marriott.find-hotels': authority('marriott', ['marriott.home', 'marriott.search'], ['public-hotel-search-region', 'unique-find-hotels-button', 'validated-search-only-controls', 'same-origin-search-target'], ['node'], ['click']),
    'marriott.rate-link': authority('marriott', ['marriott.search'], ['bounded-public-property-rate-pair', 'guarded-property-and-nightly-rate'], ['text', 'node']),
    'marriott.catalog': authority('marriott', ['marriott.search'], ['public-hotel-results-region', 'property-card-or-results-summary', 'correlated-public-query'], ['text', 'attributes', 'node'], ['scroll'], ['href', 'aria-label', 'role', 'data-testid', 'data-marsha']),
    'marriott.pagination': authority('marriott', ['marriott.search'], ['public-hotel-results-region', 'unique-native-pagination', 'active-page-matches', 'unique-next-page-control'], ['text', 'node', 'attributes'], ['click', 'scroll'], ['aria-disabled', 'aria-label']),
    'marriott.query-echo': authority('marriott', ['marriott.search', 'marriott.rooms'], ['public-hotel-search-region', 'registered-echo-control', 'untouched-in-document', 'safe-associated-form'], ['echo', 'node']),
    'marriott.room-rates': {...authority('marriott', ['marriott.rooms'], ['public-room-rates-region', 'unique-matching-hotel-heading', 'correlated-public-query', 'bounded-room-card'], ['text', 'node', 'attributes'], [], ['aria-expanded', 'data-testid']), reacquisition: 'marriott-named-room-read-only'} as AuthorityClass,
    'marriott.rate-expand': authority('marriott', ['marriott.rooms'], ['public-room-rates-region', 'bounded-room-card', 'unique-rate-button', 'expands-rates-only', 'no-booking-target'], ['text', 'node'], ['click'], ['data-testid']),
    'marriott.taxes': authority('marriott', ['marriott.rooms'], ['public-room-rates-region', 'unique-show-taxes-checkbox', 'exact-show-with-taxes-and-fees-label'], ['node', 'attributes'], ['click'], ['checked']),
    'marriott.edit-search': authority('marriott', ['marriott.rooms'], ['public-hotel-search-region', 'unique-header-edit-button', 'outside-room-cards'], ['node'], ['click']),
    'marriott.points-toggle': authority('marriott', ['marriott.rooms'], ['public-hotel-search-region', 'unique-useRewardsPoints-checkbox', 'correlated-public-query', 'outside-room-cards'], ['node', 'attributes'], ['click'], ['checked']),
    'marriott.update-search': authority('marriott', ['marriott.rooms'], ['public-hotel-search-region', 'unique-update-search-or-update-button', 'type-button', 'bounded-common-ancestor-of-points-and-guests', 'outside-room-cards', 'no-booking-target'], ['node'], ['click']),
} as const satisfies Record<string, AuthorityClass>;
export type AuthorityId = keyof typeof authorities;
export const echoControls = {
    'marriott.destination': {provider: 'marriott', authority: 'marriott.query-echo', routes: ['marriott.search'], identity: ['legacy-destination', 'current-destination'], maxLength: 160, read: 'native-input-value'},
    'marriott.dates': {provider: 'marriott', authority: 'marriott.query-echo', routes: ['marriott.search', 'marriott.rooms'], identity: ['input-text-Dates-readonly-textbox-name-or-label', 'check-in-and-out-buttons', 'CHECK-IN-CHECK-OUT-display-date-buttons', 'stay-dates-button'], maxLength: 160, read: 'native-value-or-public-label'},
    'marriott.guests': {provider: 'marriott', authority: 'marriott.query-echo', routes: ['marriott.search', 'marriott.rooms'], identity: ['input-text-Rooms & Guests-readonly-textbox-name-or-label', 'rooms_and_guests_section', 'room-guest-header'], maxLength: 160, read: 'native-value-or-public-label'},
} as const;
// Echo reads are allowed even when the connector did not write the control.
// A write invalidates independent echo authority for that exact document/control.
export const identityPaths = {
    'hilton.member-sdk': {id: 'hilton.member-sdk', source: 'hilton.session', paths: ['guest.hhonors.hhonorsNumber'], validation: 'decimal-member-4-32', normalization: 'decimal-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
    'hilton.member-native': {id: 'hilton.member-native', source: 'hilton.guest', paths: ['data.guest.hhonors.hhonorsNumber'], validation: 'decimal-member-4-32', normalization: 'decimal-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
    'hilton.guest': {id: 'hilton.guest', source: 'hilton.guest', paths: ['data.guest.guestId', '$before.webGuestMetadata.guestId', '$after.webGuestMetadata.guestId'], validation: 'positive-guest-id', normalization: 'decimal-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
    'hilton.metadata': {id: 'hilton.metadata', source: 'hilton.catalog|hilton.availability|hilton.rooms|hilton.payment', paths: ['$before.webGuestMetadata.guestId', '$after.webGuestMetadata.guestId'], validation: 'positive-guest-id', normalization: 'decimal-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
    'ihg.uid': {id: 'ihg.uid', source: 'ihg.account', paths: ['UID'], validation: 'uid-1-256', normalization: 'exact-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
    'marriott.consumer': {id: 'marriott.consumer', source: 'marriott.session', paths: ['data.consumerID', 'cacheData.data.consumerID'], validation: 'consumer-id-1-64', normalization: 'exact-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
} as const satisfies Record<string, IdentityPath>;
export const factValues = ['absent', 'null', 'empty', 'string', 'number', 'boolean', 'object', 'array', 'other', 'true', 'false', 'equal', 'different', 'unchanged', 'changed', 'pending', 'complete', 'interactive', 'loading', 'sign-in', 'fallback', 'sign-out', 'none', 'conflict', 'password', 'challenge', 'denied', 'success', 'authenticated', 'remembered', 'unauthenticated', 'zero', 'unauthorized', 'unregistered', 'request-observed', 'accepted', 'credential-rejected', 'no-request-observed', 'akamai-replay', 'rhf-invalid', 'rhf-reset', 'submit-no-request', 'response-unfinished', 'combined', 'identifier-only', 'password-only', 'ambiguous', 'enabled', 'disabled', 'auth', 'guests', 'search', 'unsupported', 'callable', 'data', 'accessor', 'native-promise', 'fulfilled', 'rejected', 'receiver-before', 'method-before', 'call-before', 'descriptor-before', 'await', 'receiver-after', 'method-after', 'call-after', 'descriptor-after', 'valid', 'invalid', 'over-limit', 'error', 'user', 'app', 'tempLogin', 'continue', 'next', 'multiple', 'existing', 'ephemeral', 'callback-timeout', 'one', 'many', 'untrusted', 'notice', 'forms-none', 'forms-many', 'username-count', 'password-count', 'submit-count', 'detached', 'field-disabled', 'submit-disabled', 'action-foreign', 'target-foreign', 'read-failed', 'ready', 'rate-limited'] as const;
export const marriottLoginShapeFields=['reason','forms','username-text','username-email','username-other','passwords','submits','sign-in-submits','username-disabled','password-disabled','submit-disabled','action-same-origin','target-own'] as const;
export const probeFacts = ['document.ready', 'document.same', 'page.refusal', 'page.challenge', 'page.password-visible', 'login.shape', 'login.submit', 'login.settled', 'app-shell.present', 'reference-page.present', 'native-config.kind', 'marriott.destination-hint', 'marriott.rate-hint', 'navigation.response-status', 'marriott.results-state', 'ihg.header', ...marriottLoginShapeFields.map(field=>`marriott.login-shape.${field}` as const)] as const;
export const sdkOperations = {
    'hilton.session': {provider: 'hilton', recipe: 'authClient.getIsLoggedIn + own-native-guestInfoPromise + getIsLoggedIn', timeoutMs: 4500, maxTimeoutMs: 10000, identities: ['hilton.member-sdk'], facts: ['sdk.receiver-before-kind', 'sdk.method-before-kind', 'sdk.method-after-kind', 'sdk.promise-before-descriptor', 'sdk.promise-after-descriptor', 'sdk.promise-before-kind', 'sdk.promise-after-kind', 'sdk.await', 'sdk.error-phase', 'sdk.member-nullish', 'page.refusal', 'reference-page.present', 'login-title.present', 'app-shell.present', 'sdk.present', 'sdk.callable', 'sdk.login-before', 'sdk.login-after', 'sdk.receiver-same', 'sdk.method-same', 'sdk.promise-own-data', 'sdk.promise-native', 'sdk.promise-same', 'document.same', 'page.password-visible', 'page.signin-visible'], publicPaths: [], continuity: 'one-invocation-before-after'},
    'hilton.native-metadata': {provider: 'hilton', recipe: 'fixed metadata envelope and negative-form observation; no request or identity export', timeoutMs: 2500, maxTimeoutMs: 5000, identities: [], facts: ['reference-page.present', 'page.refusal', 'page.challenge', 'metadata.envelope', 'metadata.token-kind', 'metadata.corporate', 'metadata.guest-valid', 'metadata.authentication-present', 'metadata.wso2-present', 'metadata.negative-form', 'document.same'], publicPaths: [], continuity: 'one-invocation-before-after'},
    'hilton.configuration': {provider: 'hilton', recipe: 'own-data __ENV; never invoke getters', timeoutMs: 2500, maxTimeoutMs: 5000, identities: [], facts: ['native-config.kind', 'config.present', 'config.own-data', 'config.profile-auth', 'config.profile-guests', 'config.profile-search', 'config.profile-catalog', 'config.profile-pricing'], publicPaths: ['APP_NAME', 'APP_VER'], continuity: 'one-invocation-before-after'},
    'ihg.account': {provider: 'ihg', recipe: 'gigya.accounts.getAccountInfo once; fixed callback only', timeoutMs: 11500, maxTimeoutMs: 15000, identities: ['ihg.uid'], facts: ['sdk.receiver-before-kind', 'sdk.method-before-kind', 'sdk.error-phase', 'sdk.callback', 'document.ready', 'sdk.present', 'sdk.callable', 'sdk.error-code', 'sdk.registered', 'sdk.receiver-same', 'sdk.method-same', 'header.before', 'header.after', 'page.password-before', 'page.password-after', 'page.refusal', 'page.challenge', 'document.same'], publicPaths: [], continuity: 'one-invocation-before-after'},
    'ihg.configuration': {provider: 'ihg', recipe: 'own-data IHG_Page.Data and APIGEE globals; lexical presence only', timeoutMs: 2500, maxTimeoutMs: 5000, identities: [], facts: ['config.present', 'config.own-data', 'config.endpoint-valid', 'config.key-present', 'config.lexical-only', 'config.readiness'], publicPaths: ['IHG_Page.Data.brand', 'IHG_Page.Data.language', 'IHG_Page.Data.country', 'IHG_Page.Data.locale'], continuity: 'one-invocation-before-after'},
} as const;
export type SdkOperation = keyof typeof sdkOperations;
const emptyProjection: Projection = {publicPaths: [], privatePaths: [], maxEntries: 0, maxTextLength: 8192};
const projection = (publicPaths: string[], privatePaths: string[] = []): Projection => ({publicPaths, privatePaths, maxEntries: 24000, maxTextLength: 8192});
/** GraphQL arrays are represented by numeric path components on the wire. */
const graphArrays = new Set(['brands', 'hotels', 'roomTypes', 'roomRates', 'redemptionRoomRates', 'roomOnlyRates', 'itemizedAddOns', 'taxDisclaimers', 'dailyTotals', 'serviceChargePeriods', 'charges', 'taxPeriods', 'taxes', 'pamIncrements', 'hotelInfo']);
const graphProjection = (id: GraphOperation): Projection => {
    if (id === 'hilton.guest') return {...emptyProjection, privatePaths: ['data.guest.guestId', 'data.guest.hhonors.hhonorsNumber']};
    const paths = readDocumentPolicies(id).flatMap(document => parseReadDocument(document)!.fields).filter(f => f.leaf).map(f => 'data.' + f.path.split('.').map(p => graphArrays.has(p) ? p + '.*' : p).join('.'));
    return projection(paths.filter(p => !p.endsWith('.rateCategoryToken')), paths.filter(p => p.endsWith('.rateCategoryToken')));
};
const hiltonShopInput = s.object({
    arrivalDate: date, departureDate: date, ctyhocn: hiltonCode, language: s.literal('en'), numAdults: s.optional(s.integer(1, 3)), numChildren: s.optional(s.literal(0)), numRooms: s.optional(s.literal(1)),
    displayCurrency: s.optional(s.text(3, 3, /^[A-Z]{3}$/)), displayInCurrencyCode: s.optional(s.text(3, 3, /^[A-Z]{3}$/)), guestLocationCountry: nullableString,
    selectedRoomRateCodes: s.optional(s.array(s.object({roomTypeCode: publicString, ratePlanCode: publicString, numAdults: s.integer(1, 3), numChildren: s.literal(0), adjoiningRoom: s.literal(false), addOns: s.literal(null), pamIncrementIndex: s.optional(s.nullable(s.integer(0, 99))), childAges: s.optional(s.literal(null))}), 40)),
    selectedRoomTypeCode: nullableString, currentlySelectedRoomTypeCode: nullableString, currentlySelectedRatePlanCode: nullableString,
    ratePlanCodes: s.optional(s.nullable(s.array(publicString, 40))), knownGuest: s.optional(s.boolean), modifyingReservation: s.optional(s.literal(false)),
    childAges: s.optional(s.literal(null)), adjoiningRoomStay: s.optional(s.boolean), programAccountId: s.optional(s.literal(null)),
    offerId: s.optional(s.literal(null)), pnd: s.optional(s.literal(null)), bookedFor: nullableString,
    specialRates: s.optional(s.object({hhonors: s.boolean})),
    roomTypeSortInput: s.optional(s.array(s.literal(null), 0)), includeCUCEligibility: s.optional(s.boolean), ratePlanDescEnhance: s.optional(s.boolean), isAddOnsQtySelectorEnabled: s.optional(s.boolean),
});
const endpoint = (provider: Provider, origin: string, path: string, method: 'GET' | 'POST', credentials: EndpointClass['credentials'], input: s.Schema<unknown>, output: Projection): EndpointClass => ({provider, bodyStatus: provider === 'ihg' ? '2xx' : '200', pageOrigin: origins[provider], origin, path, method, mode: 'fetch', credentials, redirect: 'error', cache: 'no-store', defaultBodyBytes: 2 * 1024 * 1024, maxBodyBytes: 2 * 1024 * 1024, timeoutMs: 20000, maxTimeoutMs: 30000, queryKeys: [], fixedQuery: {}, headers: {'accept': 'application/json', 'content-type': 'application/json'}, input, projection: output, identities: [], facts: ['http.status', 'response.json', 'document.same']});
const hiltonGraph = (id: GraphOperation, input: s.Schema<unknown>): EndpointClass => ({...endpoint('hilton', origins.hilton, '/graphql/customer', 'POST', 'same-origin', input, graphProjection(id)), graph: id, identities: ['hilton.metadata'], timeoutMs: 15000, fixedQuery: {operationName: parseReadDocument(readDocuments[id])!.operation}, queryKeys: ['appName', 'appVersion', 'operationName', 'originalOpName', 'bl', 'ctyhocn'], headers: {'accept': 'application/json; charset=utf-8', 'content-type': 'application/json; charset=utf-8', 'dx-platform': 'web'}, facts: ['http.status', 'response.json', 'response.complete', 'graphql.errors', 'graphql.errors-shape', 'graphql.error-status', 'graphql.denial', 'document.same', 'metadata.before-after-equal', 'metadata.user-token', 'metadata.non-corporate', ...(['hilton.availability','hilton.rooms','hilton.payment'].includes(id)?['cache.origin']:[])]});
const ihgOrigin = 'https://apis.ihg.com';
const offer = 'hotels.*.rateDetails.offers.*', total = offer + '.totalRate', use = offer + '.productUses.*', reward = offer + '.rewardNights';
const prefix = (root: string, leaves: string[]) => leaves.map(p => root + '.' + p);
const offerPaths = [
    'startDate', 'endDate', 'hotels.*.hotelMnemonic', 'hotels.*.propertyCurrency',
    ...prefix('hotels.*.productDefinitions.*', ['inventoryTypeCode', 'inventoryTypeName', 'description', 'isAvailable', 'isDisplayable', 'productCode']),
    ...prefix('hotels.*.ratePlanDefinitions.*', ['code', 'isRewardNight', 'areAmountsConfidential', 'name', 'providerDescription', 'additionalDescriptions.longRateName', 'isPackage', 'isLoyaltyIdRequired']),
    ...prefix('hotels.*.rateDetails.feeTaxDefinitions.*', ['id', 'name', 'formattedDescription', 'chargeFrequency', 'chargeUnit', 'computationType', 'currency', 'isPaidAtHotel', 'otaCodeType', 'parentTaxIds.*', 'values.*.value']),
    ...prefix(offer, ['ratePlanCode', 'availableStatus', 'policies.isRefundable', 'policies.cancellationNoShow.description', 'policies.cancellationNoShow.deadline.dateTime']),
    ...prefix(use, ['isMainProduct', 'quantity', 'inventoryTypeCode', 'period.start', 'period.end', 'guestCounts.*.count', 'guestCounts.*.guestType', 'rates.pricingFrequency', 'rates.pricingMethod']),
    ...prefix(total, ['amountAfterTax', 'average.baseAmount', 'average.amountAfterTax', 'average.basePlusExcludedFeesAmount', 'feeTaxSubTotals.*.otaCodeType', 'feeTaxSubTotals.*.isIncludedInRate', 'feeTaxSubTotals.*.amount', 'feeTaxSubTotals.*.feeTaxGroups.*.amount', 'feeTaxSubTotals.*.feeTaxGroups.*.feeTaxDefIds.*']),
    ...prefix(reward + '.pointsOnly', ['totalPoints', 'averageDailyPoints', 'daily.*.stayDate', 'daily.*.points']),
    reward + '.pointsCash.nonRefundable', ...prefix(reward + '.pointsCash.options.*', ['depositId', 'consent', 'totalCash', 'averageDailyCash', 'totalPointsPurchased', 'totalPointsRedeemed', 'currency', 'totalPoints', 'averageDailyPoints', 'daily.*.stayDate', 'daily.*.points']),
];
export const endpoints = {
    'hilton.guest': {...hiltonGraph('hilton.guest', s.object({language: s.literal('en')})), identities: ['hilton.member-native', 'hilton.guest'], contentLength: 'streamed-only', defaultBodyBytes: 262144, maxBodyBytes: 262144, facts: ['http.status', 'response.json', 'response.complete', 'graphql.errors', 'graphql.errors-shape', 'graphql.error-status', 'graphql.denial', 'document.same', 'metadata.before-after-equal', 'guest.request-response-equal', 'metadata.user-token', 'metadata.non-corporate']},
    'hilton.catalog': hiltonGraph('hilton.catalog', s.object({address: s.publicText(75, 1), language: s.literal('en'), placeId: s.literal(null), queryLimit: s.integer(1, 150)})),
    'hilton.availability': hiltonGraph('hilton.availability', hiltonShopInput),
    'hilton.rooms': hiltonGraph('hilton.rooms', hiltonShopInput),
    'hilton.payment': hiltonGraph('hilton.payment', hiltonShopInput),
    'hilton.login-observer': {...endpoint('hilton', origins.hilton, '^/en/auth2/api/guest/login/[^/]+/$', 'POST', 'same-origin', s.object({}), emptyProjection), mode: 'observe', maxBodyBytes: 65536, defaultBodyBytes: 65536, timeoutMs: 15000, facts: ['http.status', 'login.observation', 'login.request-count', 'login.form-reset', 'login.form-invalid', 'login.akamai-replay']},
    'ihg.destinations': {responseMime: 'json-or-absent', ...endpoint('ihg', ihgOrigin, '/locations/v1/destinations', 'GET', 'omit', s.object({destination: s.publicText(160, 1), chainCode: s.publicText(32, 1), 'ihg-language': s.optional(s.publicText(32, 1))}), projection(['*.clarifiedLocation', '*.latitude', '*.longitude'], ['*.searchContext'])), facts: ['http.status','response.json','document.same','document.root-same'], queryKeys: ['destination', 'chainCode', 'ihg-language'], maxBodyBytes: 131072, defaultBodyBytes: 131072},
    'ihg.redirect': {responseMime: 'json-or-absent', ...endpoint('ihg', ihgOrigin, '/channels/direct/redirect/v1/getRedirect', 'GET', 'omit', s.object({path: s.literal('hotelsearchresults'), destination: s.publicText(160, 1), localeCode: s.publicText(16, 1), regionCode: s.publicText(16, 1), brandCode: s.publicText(32, 1), checkInDate: s.text(2, 1, /^(?:[1-9]|[12][0-9]|3[01])$/), checkInMonthYear: s.text(6, 6, /^\d{6}$/), checkOutDate: s.text(2, 1, /^(?:[1-9]|[12][0-9]|3[01])$/), checkOutMonthYear: s.text(6, 6, /^\d{6}$/), numberOfAdults: s.enumeration(['1','2','3']), numberOfChildren: s.literal('0'), numberOfRooms: s.literal('1'), rateCode: s.literal('6CBARC'), qRtP: s.literal('6CBARC'), corporateNumber: s.literal(''), _pmid: s.literal(''), radius: s.publicText(32, 1), brands: s.publicText(256), sortOrder: s.enumeration(['','BRAND'])}), projection(['redirectURL'])), facts: ['http.status','response.json','document.same','document.root-same'], queryKeys: ['path', 'destination', 'localeCode', 'regionCode', 'brandCode', 'checkInDate', 'checkInMonthYear', 'checkOutDate', 'checkOutMonthYear', 'numberOfAdults', 'numberOfChildren', 'numberOfRooms', 'rateCode', 'qRtP', 'corporateNumber', '_pmid', 'radius', 'brands', 'sortOrder'], fixedQuery: {path: 'hotelsearchresults', numberOfChildren: '0', numberOfRooms: '1', rateCode: '6CBARC', qRtP: '6CBARC', corporateNumber: '', _pmid: ''}, maxBodyBytes: 131072, defaultBodyBytes: 131072},
    'ihg.catalog': {responseMime: 'json-or-absent', ...endpoint('ihg', ihgOrigin, '/graphql/v1/hotels', 'POST', 'include', s.object({detailsInput: s.object({rebrandStartDate: date, geoLocation: s.optional(s.object({lat: s.number, lon: s.number, radius: s.number})), fallbackSearch: s.optional(s.object({minHotels: s.literal(120), maxRadius: s.number, incrementRadiusBy: s.number})), geoLocationDistance: s.object({distanceType: s.literal('STRAIGHT_LINE'), distanceUnit: s.literal('MI')}), size: s.integer(1, 120), sortBy: s.literal('DISTANCE')})}), graphProjection('ihg.catalog')), graph: 'ihg.catalog', facts: ['http.status', 'response.json', 'graphql.errors', 'graphql.errors-shape', 'graphql.error-status', 'graphql.denial', 'document.same']},
    'ihg.offers': {responseMime: 'json-or-absent', ...endpoint('ihg', ihgOrigin, '/availability/v3/hotels/offers', 'POST', 'include', s.object({products: s.array(s.object({productCode: s.literal('SR'), guestCounts: s.array(s.union(s.object({otaCode: s.literal('AQC10'), count: s.integer(1, 3)}), s.object({otaCode: s.literal('AQC8'), count: s.literal(0)})), 2, 2), startDate: date, endDate: date, quantity: s.literal(1)}), 1, 1), startDate: date, endDate: date, hotelMnemonics: s.array(s.text(5, 5, /^[A-Z0-9]{5}$/), 1, 1), rates: s.object({ratePlanCodes: s.array(s.object({internal: s.literal('IVANI')}), 1, 1)}), options: s.object({disabilityMode: s.literal('ACCESSIBLE_AND_NON_ACCESSIBLE'), returnAdditionalRatePlanDescriptions: s.literal(true), includePackageDetails: s.literal(true), includeTaxDetails: s.literal(true)})}), projection(offerPaths)), maxBodyBytes: 4 * 1024 * 1024, queryKeys: ['fieldset'], fixedQuery: {fieldset: 'rateDetails,rateDetails.policies,rateDetails.bonusRates,rateDetails.upsells,alternatePayments'}},
    'marriott.session': {...endpoint('marriott', origins.marriott, '/mi/phoenix-gateway/session', 'GET', 'include', s.object({}), {...emptyProjection, privatePaths: ['data.consumerID', 'cacheData.data.consumerID']}), identities: ['marriott.consumer'], maxBodyBytes: 65536, defaultBodyBytes: 65536, facts: ['http.status', 'response.json', 'document.same', 'session.authenticated', 'session.data-mem-state', 'session.cache-mem-state', 'session.consumer-paths-equal', 'session.data-consumer-class', 'session.cache-consumer-class', 'session.data-mem-state-exact', 'session.cache-mem-state-exact']},
    'marriott.identity': {...endpoint('marriott', origins.marriott, '/mi/phoenix-account-auth/v2/userDetails', 'GET', 'include', s.object({}), emptyProjection), maxBodyBytes: 65536, defaultBodyBytes: 65536, facts: ['http.status', 'response.json', 'document.same', 'identity.status']},
} as const satisfies Record<string, EndpointClass>;
export type EndpointId = keyof typeof endpoints;
// de7e97e catalog snapshot; ihg-public-contract-page.test.ts:169–177. The same
// already-authorized own-data source/sinks continue once, without new lifetime.
export const configurationContinuations = {
    'ihg.destinations-catalog': {source:'ihg.destinations',sink:'ihg.catalog',maxBytes:4096,uses:1,
        sources:['APIGEE_ENDPOINT','APIGEE_APIKEY_VALUE','IHG_Page.Data.brand','IHG_Page.Data.language','IHG_Page.Data.country','IHG_Page.Data.locale'],
        sinks:['headers.x-ihg-api-key','validate-only-locale-brand-request-metadata'],continuity:'same-operation-epoch-tab-chrome-document-source-capture'},
} as const;
// 27d525f search-page:421–428,565,597; native-prices:36–56,125.
// One selection per existing pricing flow; no caller reset/read/reuse selector.
export const hiltonPricingCache = {sources:['sessionStorage.ohwCacheId','ephemeral-random-uuid'],
    sinks:['hilton.availability','hilton.rooms','hilton.payment'], path:'variables.cacheId',
    maxBytes:128, maxDispatches:60, maxLifetimeMs:240000,
    scope:['ctyhocn','arrivalDate','departureDate','displayCurrency','displayInCurrencyCode'],
    continuity:'same-operation-epoch-tab-chrome-document-initial-href-property-stay-currency'} as const;
const pair = (provider: Provider, kind: PrivatePair['source']['kind'], id: string, paths: string[], maxBytes: number, endpoint: string, sinks: string[], required = true): PrivatePair => ({provider, source: {kind, id, paths, maxBytes}, sink: {endpoint, paths: sinks}, required, continuity: kind === 'captured-result' ? 'same-operation-document-capture' : 'same-document-before-after', fallback: 'none'});
export const privatePairs: Readonly<Record<string, PrivatePair>> = {
    'hilton.catalog.metadata': pair('hilton', 'cookie', 'webGuestMetadata', ['guestId', 'webGuestTokenType', 'userRealm'], 8192, 'hilton.catalog', ['observation.metadata-facts']),
    'hilton.guest-id': pair('hilton', 'cookie', 'webGuestMetadata', ['guestId'], 8192, 'hilton.guest', ['variables.guestId']),
    ...Object.fromEntries(['availability', 'rooms', 'payment'].flatMap(name => [
        [`hilton.${name}.guest-id`, pair('hilton', 'cookie', 'webGuestMetadata', ['guestId'], 8192, `hilton.${name}`, ['variables.guestId'])],
        [`hilton.${name}.cache`, {...pair('hilton', 'session-storage', 'ohwCacheId', ['$value'], 128, `hilton.${name}`, ['variables.cacheId']), fallback: 'ephemeral-random-uuid'}],
        [`hilton.${name}.rate-category`, pair('hilton', 'captured-result', 'hilton.availability|hilton.rooms|hilton.payment', ['data.hotel.shopAvail.roomTypes.*.redemptionRoomRates.*.pamEligibleRoomRate.ratePlan.rateCategoryToken', 'data.hotel.shopPaymentOptions.totals.roomRates.*.ratePlan.rateCategoryToken'], 16384, `hilton.${name}`, ['variables.rateCategoryTokens'], false)],
    ])),
    ...Object.fromEntries(['guest', 'catalog', 'availability', 'rooms', 'payment'].map(name => [`hilton.${name}.config`, pair('hilton', 'own-data', '__ENV', ['APP_NAME', 'APP_VER', 'DX_GRAPHQL_CLIENT_URI', 'BROWSER_DX_GQL_URI', 'DX_AUTH_APP_ID_OHW', 'DX_AUTH_API_CUSTOMER_APP_ID'], 4096, `hilton.${name}`, ['validated-request-metadata'])])),
    ...Object.fromEntries(['destinations', 'redirect', 'catalog', 'offers'].map(name => [`ihg.${name}.config`, pair('ihg', 'own-data', 'APIGEE/IHG_Page', ['APIGEE_ENDPOINT', 'APIGEE_APIKEY_VALUE', 'IHG_Page.Data.brand', 'IHG_Page.Data.language', 'IHG_Page.Data.country', 'IHG_Page.Data.locale'], 4096, `ihg.${name}`, ['headers.x-ihg-api-key', 'validate-only-locale-brand-request-metadata'])])),
    'ihg.search-context': pair('ihg', 'captured-result', 'ihg.destinations', ['*.searchContext'], 16384, 'ihg.catalog', ['variables.detailsInput.destinationsSearchContext'], false),
};
export const credentialRecipes = {
    hilton: {id: 'hilton.combined', routes: ['hilton.login'], sequence: ['inspect-combined-form', 'fill-both-native-setter-input-change', 'one-validated-main-world-submit', 'observe-fixed-login'], alternatives: [], expiry: 'absolute-before-every-write-and-click', enableWaitMs: 0},
    ihg: {id: 'ihg.native-or-gigya', routes: ['ihg.home'], sequence: ['inspect-gigya-form-or-no-visible-form', 'native-form-fill-and-click-or-fixed-gigya-login-once'], alternatives: ['gigya.accounts.login'], expiry: 'absolute-before-every-write-and-click', enableWaitMs: 0},
    marriott: {id: 'marriott.sign-in', routes: ['marriott.login'], sequence: ['inspect-same-form', 'fill-native-setter-input', 'wait-same-button-enabled', 'one-click'], alternatives: [], expiry: 'absolute-before-every-write-and-click', enableWaitMs: 1500},
} as const;
export const fidelityLimits = {hiltonPriceRequestsPerProperty: 60, hiltonCatalogRows: 150, ihgCatalogRows: 120, ihgOfferHotelsPerRequest: 1, marriottDestinationReacquisitionsBeforeWrite: 1, humanWaitMs: 900000} as const;

/** Explicit structured attribute projection; the raw JSON attribute is never
 * exportable. Key-set/shape facts let the CLI retain its strict data contract. */
export const structuredAttributes = {
    'marriott.property': {authority: 'marriott.catalog', attribute: 'data-property', maxBytes: 8192,
        sources: ['property-card', 'unique-details-container.standard-within-property-card'],
        exactKeys: ['lat', 'long', 'brand', 'marshacode', 'hwsInLanguageMissing', 'currency', 'price', 'hotelName', 'propMarkerLabel', 'propMarkerBedLabel'],
        projection: projection(['lat', 'long', 'brand', 'marshacode', 'hotelName']),
        facts: ['property.exact-keys', 'property.marsha-equal']},
} as const;
export const registeredFactIds = [...new Set<string>([...probeFacts, ...Object.values(sdkOperations).flatMap(v => [...v.facts]), ...Object.values(endpoints).flatMap(v => [...v.facts]), ...Object.values(structuredAttributes).flatMap(v => [...v.facts])])];

/** Built-in predicate semantics for N3. These are connector-owned definitions,
 * not caller-supplied predicates. Selector hints may further restrict a class.
 * All associated labels/forms and ancestors count toward the traversal budget.
 */
export const positiveContextPredicates: Readonly<Record<string, string>> = {
    'top-frame': 'Frame zero only; window equals top; frame origin equals the registered provider origin.',
    'owned-current-document': 'Resolve operation-owned tab and exact document handles in the current epoch; href/route still agrees.',
    'visible-connected': 'Original node is connected, has layout rects and no hidden, inert, aria-hidden, display:none or visibility:hidden ancestor.',
    'visible-native-header': 'Visible header or role=banner ancestor, outside sensitive forms.',
    'hooked-signin-anchor': 'Native A element with login-signin class.',
    'exact-signin-or-account-home-fallback': 'Name is Sign In or Sign In / Join for Free; alternatively aria-label Account Home with exactly that rendered sign-in wording.',
    'outside-form': 'No form ancestor or form attribute.',
    'self-target': 'No target or target=_self; same provider origin, never javascript/data URL.',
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
export const mandatoryExclusionDefinitions: Readonly<Record<typeof exclusions[number], string>> = {
    'sensitive-control': 'Password/email/tel/textarea, sensitive names and autocomplete (username, password, OTP, payment/card, person/address); native query echo recipes are the only input-value exports.',
    'credential-form': 'Sensitive controls in actual associated forms (including form= outside ancestry) or referenced labels; never export credential values or actuate credential submission through public classes.',
    'account-profile': 'Private account/profile/member identity content or mutation controls. Fixed value-free account probes and the specifically registered public sign-in entry are separate authority.',
    'payment-booking': 'Payment/booking/guest-information/confirmation/receipt/checkout controls or private regions. Public cash/points rates, cancellation and tax labels alone are not private payment data.',
    'saved-history': 'Recent searches, browsing history, saved destinations/properties and account-personalized content.',
    'script-style-template': 'Script/style/template/noscript/iframe/SVG islands, hidden JSON, inline handlers, source markup and arbitrary attributes; only structuredAttributes projections are permitted.',
    'hidden-inert': 'Hidden/inert/aria-hidden descendants and ancestors, computed display/visibility, including hidden text reached by textContent or labels.',
    'foreign-frame': 'Any non-top or unregistered-origin context, including iframe and cross-origin labels/links.',
    'private-descendant': 'Recurse only through individually authorized descendants; reject a requested aggregate containing private content, never concatenate raw ancestor textContent.',
    'unbounded-ancestor': 'Over 64 ancestor levels, traversal/export budget exhaustion or unclassifiable context; report incomplete rather than assuming public.',
    'private-text': 'Reject secret-like token/credential/bearer/JWT/email/account-identifier text; account sources and paths are never public, even if text appears innocuous.',
};

export const readReacquisition = {
    'marriott-named-room-read-only': {authority: 'marriott.room-rates', maxAncestorLevels: 16, maxWaitMs: 8000, pollMs: 250,
        conditions: ['unique-non-null-room-heading-captured-before-action', 'same-exact-document', 'same-hotel-stay-and-guest-guards', 'no-other-captured-room-name', 'at-most-one-room-button-in-card', 'at-least-original-number-of-outside-room-buttons', 'fresh-public-context-and-required-tax-or-points-state'],
        purpose: 'read-only', returnsNewNodeHandle: true, repeatsClick: false, finalDeadlineReadMayReacquire: false},
} as const;

export const hiltonOriginalOperationNames = {'hilton.availability': 'getShopAvail', 'hilton.rooms': 'getRoomRates', 'hilton.payment': 'getShopPaymentOptions'} as const;
export const publicRootSources = ['ihg.configuration', 'ihg.destinations', 'ihg.redirect'] as const;

/** Only these browser-private request metadata bindings can supplement the
 * schema-validated public inputs. No caller headers/cookies/referrer/URLs. */
export const requestMetadata = {
    hilton: {config: '__ENV', endpointMustEqual: 'https://www.hilton.com/graphql/customer', appNames: ['dx_auth2_app', 'dx_guests_app', 'dx_shop_search_app', 'dx-res-ui'], appVersionMaxLength: 128, appVersionFallbacks: {catalog: 'dx_shop_search_app:0.0.1', pricing: 'dx-res-ui:0.0.1'}, queryKeys: ['appName', 'appVersion', 'operationName', 'originalOpName', 'bl', 'ctyhocn'], locale: 'en'},
    ihg: {config: 'APIGEE/IHG_Page', endpointMustEqual: 'https://apis.ihg.com/', apiKeyHeader: 'x-ihg-api-key', apiKeyMaxLength: 512, languageHeader: 'ihg-language', catalogLanguage: 'language-country-uppercase', offersLanguage: 'locale-unless-us/en', redirectCredentials: 'omit', destinationCredentials: 'omit'},
    marriott: {headers: {'accept':'application/json','content-type':'application/json'}, credentials: 'include'},
} as const;
export const schedulingDefaults = {ordinaryListenerSlots: 8, credentialLanes: 1, activeSiteSequences: 1, admission: 'fifo-per-site', exclusiveAuth: 'wait-for-all-same-site-leases', minimumReadIntervalMs: 250, throttleCooldownMs: 30000, maxThrottleCooldownMs: 120000, preemption: false} as const;

/** Additional public-value guards; source/path approval alone never approves an
 * arbitrary returned URL. N3 also applies the mandatory private-text exclusion. */
// Hilton search-page at 27d525f: code():260 and publicText():280–286,
// consumed at 580,665,674–712,756–777,856–909. These are response exclusions
// on exact existing pricing paths, not a generic numeric-text prohibition.
const hiltonPricingTextPaths:Readonly<Record<string,readonly string[]>>={
    'hilton.availability':['data.hotel.shopAvail.roomTypes.*.roomTypeName'],
    'hilton.rooms':prefix('data.hotel.shopAvail.roomTypes.*',[
        'roomOnlyRates.*.ratePlan.ratePlanName','roomOnlyRates.*.hhonorsDiscountRate.ratePlan.ratePlanName',
        'redemptionRoomRates.*.ratePlan.ratePlanName','redemptionRoomRates.*.ratePlan.redemptionType',
    ]),
    'hilton.payment':[
        ...prefix('data.hotel.shopPaymentOptions.bookGuarantee',['cxlPolicyDesc','guarPolicyDesc']),
        ...prefix('data.hotel.shopPaymentOptions.totals.roomRates.*',[
            'guarantee.cxlPolicyDesc','guarantee.guarPolicyDesc','roomType.roomTypeName','ratePlan.ratePlanName',
            'ratePlan.redemptionType','pamEligibleRoomRate.ratePlan.redemptionType','ratePlan.serviceChargePeriods.*.charges.*.description',
        ]),
    ],
};
export function publicValueAllowed(source: string, path: readonly (string | number)[], value: unknown): boolean {
    // Native pricing fixtures include malformed flags/currency strings. Their
    // structural kinds remain evidence; their arbitrary strings are not public
    // values. Null retains the provider's explicit unknown state.
    if (['hilton.availability', 'hilton.rooms', 'hilton.payment'].includes(source)) {
        const field = path[path.length - 1];
        if(field==='ratePlanCode'||field==='roomTypeCode')return value===null||typeof value==='string'&&/^[A-Za-z0-9_-]{1,32}$/.test(value)&&!/[0-9]{8,}/.test(value);
        if(hiltonPricingTextPaths[source]?.includes(path.map(v=>typeof v==='number'?'*':v).join('.')))return value===null||typeof value==='string'&&!/\b[0-9]{8,}\b/.test(value);
        if (field === 'nonRefundable' || field === 'isAfterCxlDeadline' || field === 'confidentialRates') return value === null || typeof value === 'boolean';
        if (field === 'currencyCode') return value === null || typeof value === 'string' && /^[A-Z]{3}$/.test(value);
    }
    if (source === 'ihg.redirect' && path.join('.') === 'redirectURL') return typeof value === 'string' && routeAllowed('ihg.search', value);
    if (source === 'marriott.catalog' && path.join('.') === 'href') return typeof value === 'string' && routeAllowed('marriott.availability-calendar', value);
    if (source === 'marriott.catalog' && path.join('.') === 'data-marsha' || source === 'marriott.property' && path.join('.') === 'marshacode') return typeof value === 'string' && /^[A-Z0-9]{3,10}$/.test(value);
    if (source === 'hilton.configuration' && path.join('.') === 'APP_NAME') return typeof value === 'string' && (requestMetadata.hilton.appNames as readonly string[]).includes(value);
    return true;
}
/** These source predicates are evaluated on the one private captured response,
 * before projection. The CLI may request fewer paths, never waive a predicate. */
export const projectionPredicates = {
    'ihg.offers': [{paths: ['hotels.*.rateDetails.offers.*.totalRate'], require: ['offer-AVAILABLE', 'rate-plan-resolved-by-code', 'rate-plan-isRewardNight-not-true', 'rate-plan-areAmountsConfidential-not-true', 'offer-rewardNights-absent']}],
    'marriott.property': [{paths: ['lat', 'long', 'brand', 'marshacode', 'hotelName'], require: ['registered-property-card-positive-context', 'exact-registered-key-set', 'marsha-attribute-agrees']}],
} as const;
