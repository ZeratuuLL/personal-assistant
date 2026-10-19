/** IHG provider registrations: routes, the sign-in entry authority, identity,
 * SDK recipes, GraphQL/REST endpoints, configuration continuation, private pairs,
 * projection predicates and URL recipes. Every entry stays subordinate to the
 * shared mandatory exclusions in registry/shared.ts.
 */
import * as s from '../schema.js';
import {origins, type EndpointClass, type PrivatePair} from '../policy-schema.js';
import {authority, date, endpoint as sharedEndpoint, graphProjection as sharedGraphProjection, pair, prefix, projection, type ObservedUrlOf, type ProjectionHelpers, type ProviderModule} from './shared.js';

const provider = 'ihg' as const;
const routes = {
    'ihg.public-root': {provider: 'ihg', path: '^/$', query: []},
    'ihg.home': {provider: 'ihg', path: '^/hotels/us/en/reservation$', query: []},
    'ihg.search': {provider: 'ihg', path: '^/hotels/us/en/find-hotels/hotel-search$', query: ['qDest', 'qCiD', 'qCoD', 'qCiMy', 'qCoMy', 'qAdlt', 'qRms', 'qChld', 'qRtP']},
    'ihg.rooms': {provider: 'ihg', path: '^/hotels/us/en/find-hotels/select-roomrate$', query: ['qDest', 'qCiD', 'qCoD', 'qCiMy', 'qCoMy', 'qAdlt', 'qRms', 'qChld', 'qRtP', 'qAAR', 'qSlH']},
} as const;
const authorities = {
    // Account pages expose only registered value-free probe facts; not generic text.
    'ihg.sign-in-entry': authority('ihg', ['ihg.home'], ['visible-native-header', 'hooked-signin-anchor', 'exact-signin-or-account-home-fallback', 'outside-form', 'self-target'], ['node'], ['click']),
} as const satisfies Record<string, ReturnType<typeof authority>>;
const predicates: Readonly<Record<string, string>> = {
    'visible-native-header': 'Visible header or role=banner ancestor, outside sensitive forms.',
    'hooked-signin-anchor': 'Native A element with login-signin class.',
    'exact-signin-or-account-home-fallback': 'Name is Sign In or Sign In / Join for Free; alternatively aria-label Account Home with exactly that rendered sign-in wording.',
    'outside-form': 'No form ancestor or form attribute.',
    'self-target': 'No target or target=_self; same provider origin, never javascript/data URL.',
};
const identityPaths = {
    'ihg.uid': {id: 'ihg.uid', source: 'ihg.account', paths: ['UID'], validation: 'uid-1-256', normalization: 'exact-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
} as const;
const probeFacts = ['ihg.header'] as const;
const sdkOperations = {
    'ihg.account': {provider: 'ihg', recipe: 'gigya.accounts.getAccountInfo once; fixed callback only', timeoutMs: 11500, maxTimeoutMs: 15000, identities: ['ihg.uid'], facts: ['sdk.receiver-before-kind', 'sdk.method-before-kind', 'sdk.error-phase', 'sdk.callback', 'document.ready', 'sdk.present', 'sdk.callable', 'sdk.error-code', 'sdk.registered', 'sdk.receiver-same', 'sdk.method-same', 'header.before', 'header.after', 'page.password-before', 'page.password-after', 'page.refusal', 'page.challenge', 'document.same'], publicPaths: [], continuity: 'one-invocation-before-after'},
    'ihg.configuration': {provider: 'ihg', recipe: 'own-data IHG_Page.Data and APIGEE globals; lexical presence only', timeoutMs: 2500, maxTimeoutMs: 5000, identities: [], facts: ['config.present', 'config.own-data', 'config.endpoint-valid', 'config.key-present', 'config.lexical-only', 'config.readiness'], publicPaths: ['IHG_Page.Data.brand', 'IHG_Page.Data.language', 'IHG_Page.Data.country', 'IHG_Page.Data.locale'], continuity: 'one-invocation-before-after'},
} as const;
/** Registered read documents: underlying paths and argument signatures form authority.
 * CLI may use a selection subset or aliases/fragments, but cannot add field authority. */
const readDocuments = {
  "ihg.catalog": "query GetHotelDetails($detailsInput: HotelArgs) { getHotels(input: $detailsInput) { hotelInfo { hotelCode address { street1 street2 street3 city zip state { code name } country { name code } } distanceFrom { kilometers miles } brandInfo { SPBrandName brandCode brandName chainCode futureBrandInfo { rebrandingDate hotelName chainCode brandName brandCode } spTransitionalBrandIdentifier } profile { name hotelStatus preSellDate } } } }"
} as const;
/** GraphQL arrays are represented by numeric path components on the wire. */
const graphArrays = new Set(['hotelInfo']);
const graphProjection = (id: keyof typeof readDocuments) => sharedGraphProjection([readDocuments[id]], graphArrays, []);
const endpoint = (origin: string, path: string, method: 'GET' | 'POST', credentials: EndpointClass['credentials'], input: s.Schema<unknown>, output: EndpointClass['projection']): EndpointClass => sharedEndpoint(provider, '2xx', origin, path, method, credentials, input, output);
const ihgOrigin = 'https://apis.ihg.com';
const offer = 'hotels.*.rateDetails.offers.*', total = offer + '.totalRate', use = offer + '.productUses.*', reward = offer + '.rewardNights';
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
// redirectURL is a private capture read only through url.observe (C0b F6);
// it was never emitted as a public cell.
const endpoints = {
    'ihg.destinations': {responseMime: 'json-or-absent', ...endpoint(ihgOrigin, '/locations/v1/destinations', 'GET', 'omit', s.object({destination: s.publicText(160, 1), chainCode: s.publicText(32, 1), 'ihg-language': s.optional(s.publicText(32, 1))}), projection(['*.clarifiedLocation', '*.latitude', '*.longitude'], ['*.searchContext'])), facts: ['http.status','response.json','document.same','document.root-same'], queryKeys: ['destination', 'chainCode', 'ihg-language'], maxBodyBytes: 131072, defaultBodyBytes: 131072},
    'ihg.redirect': {responseMime: 'json-or-absent', ...endpoint(ihgOrigin, '/channels/direct/redirect/v1/getRedirect', 'GET', 'omit', s.object({path: s.literal('hotelsearchresults'), destination: s.publicText(160, 1), localeCode: s.publicText(16, 1), regionCode: s.publicText(16, 1), brandCode: s.publicText(32, 1), checkInDate: s.text(2, 1, /^(?:[1-9]|[12][0-9]|3[01])$/), checkInMonthYear: s.text(6, 6, /^\d{6}$/), checkOutDate: s.text(2, 1, /^(?:[1-9]|[12][0-9]|3[01])$/), checkOutMonthYear: s.text(6, 6, /^\d{6}$/), numberOfAdults: s.enumeration(['1','2','3']), numberOfChildren: s.literal('0'), numberOfRooms: s.literal('1'), rateCode: s.literal('6CBARC'), qRtP: s.literal('6CBARC'), corporateNumber: s.literal(''), _pmid: s.literal(''), radius: s.publicText(32, 1), brands: s.publicText(256), sortOrder: s.enumeration(['','BRAND'])}), projection([], ['redirectURL'])), facts: ['http.status','response.json','document.same','document.root-same'], queryKeys: ['path', 'destination', 'localeCode', 'regionCode', 'brandCode', 'checkInDate', 'checkInMonthYear', 'checkOutDate', 'checkOutMonthYear', 'numberOfAdults', 'numberOfChildren', 'numberOfRooms', 'rateCode', 'qRtP', 'corporateNumber', '_pmid', 'radius', 'brands', 'sortOrder'], fixedQuery: {path: 'hotelsearchresults', numberOfChildren: '0', numberOfRooms: '1', rateCode: '6CBARC', qRtP: '6CBARC', corporateNumber: '', _pmid: ''}, maxBodyBytes: 131072, defaultBodyBytes: 131072},
    'ihg.catalog': {responseMime: 'json-or-absent', ...endpoint(ihgOrigin, '/graphql/v1/hotels', 'POST', 'include', s.object({detailsInput: s.object({rebrandStartDate: date, geoLocation: s.optional(s.object({lat: s.number, lon: s.number, radius: s.number})), fallbackSearch: s.optional(s.object({minHotels: s.literal(120), maxRadius: s.number, incrementRadiusBy: s.number})), geoLocationDistance: s.object({distanceType: s.literal('STRAIGHT_LINE'), distanceUnit: s.literal('MI')}), size: s.integer(1, 120), sortBy: s.literal('DISTANCE')})}), graphProjection('ihg.catalog')), graph: 'ihg.catalog', facts: ['http.status', 'response.json', 'graphql.errors', 'graphql.errors-shape', 'graphql.error-status', 'graphql.denial', 'document.same']},
    'ihg.offers': {responseMime: 'json-or-absent', ...endpoint(ihgOrigin, '/availability/v3/hotels/offers', 'POST', 'include', s.object({products: s.array(s.object({productCode: s.literal('SR'), guestCounts: s.array(s.union(s.object({otaCode: s.literal('AQC10'), count: s.integer(1, 3)}), s.object({otaCode: s.literal('AQC8'), count: s.literal(0)})), 2, 2), startDate: date, endDate: date, quantity: s.literal(1)}), 1, 1), startDate: date, endDate: date, hotelMnemonics: s.array(s.text(5, 5, /^[A-Z0-9]{5}$/), 1, 1), rates: s.object({ratePlanCodes: s.array(s.object({internal: s.literal('IVANI')}), 1, 1)}), options: s.object({disabilityMode: s.literal('ACCESSIBLE_AND_NON_ACCESSIBLE'), returnAdditionalRatePlanDescriptions: s.literal(true), includePackageDetails: s.literal(true), includeTaxDetails: s.literal(true)})}), projection(offerPaths)), maxBodyBytes: 4 * 1024 * 1024, maxTimeoutMs: 70000, queryKeys: ['fieldset'], fixedQuery: {fieldset: 'rateDetails,rateDetails.policies,rateDetails.bonusRates,rateDetails.upsells,alternatePayments'}},
} as const satisfies Record<string, EndpointClass>;
// de7e97e catalog snapshot; ihg-public-contract-page.test.ts:169–177. The same
// already-authorized own-data source/sinks continue once, without new lifetime.
const configurationContinuations = {
    'ihg.destinations-catalog': {source:'ihg.destinations',sink:'ihg.catalog',maxBytes:4096,uses:1,
        sources:['APIGEE_ENDPOINT','APIGEE_APIKEY_VALUE','IHG_Page.Data.brand','IHG_Page.Data.language','IHG_Page.Data.country','IHG_Page.Data.locale'],
        sinks:['headers.x-ihg-api-key','validate-only-locale-brand-request-metadata'],continuity:'same-operation-epoch-tab-chrome-document-source-capture'},
} as const;
const privatePairs: Readonly<Record<string, PrivatePair>> = {
    ...Object.fromEntries(['destinations', 'redirect', 'catalog', 'offers'].map(name => [`ihg.${name}.config`, pair('ihg', 'own-data', 'APIGEE/IHG_Page', ['APIGEE_ENDPOINT', 'APIGEE_APIKEY_VALUE', 'IHG_Page.Data.brand', 'IHG_Page.Data.language', 'IHG_Page.Data.country', 'IHG_Page.Data.locale'], 4096, `ihg.${name}`, ['headers.x-ihg-api-key', 'validate-only-locale-brand-request-metadata'])])),
    'ihg.search-context': pair('ihg', 'captured-result', 'ihg.destinations', ['*.searchContext'], 16384, 'ihg.catalog', ['variables.detailsInput.destinationsSearchContext'], false),
};
const credentialRecipe = {id: 'ihg.native-or-gigya', routes: ['ihg.home'], sequence: ['inspect-gigya-form-or-no-visible-form', 'native-form-fill-and-click-or-fixed-gigya-login-once'], alternatives: ['gigya.accounts.login'], expiry: 'absolute-before-every-write-and-click', enableWaitMs: 0} as const;
const fidelityLimits = {ihgCatalogRows: 120, ihgOfferHotelsPerRequest: 1} as const;
const publicRootSources = ['ihg.configuration', 'ihg.destinations', 'ihg.redirect'] as const;
/** Only these browser-private request metadata bindings can supplement the
 * schema-validated public inputs. No caller headers/cookies/referrer/URLs. */
const requestMetadata = {config: 'APIGEE/IHG_Page', endpointMustEqual: 'https://apis.ihg.com/', apiKeyHeader: 'x-ihg-api-key', apiKeyMaxLength: 512, languageHeader: 'ihg-language', catalogLanguage: 'language-country-uppercase', offersLanguage: 'locale-unless-us/en', redirectCredentials: 'omit', destinationCredentials: 'omit'} as const;
/** These source predicates are evaluated on the one private captured response,
 * before projection. The CLI may request fewer paths, never waive a predicate. */
const projectionPredicates = {
    'ihg.offers': [{paths: ['hotels.*.rateDetails.offers.*.totalRate'], require: ['offer-AVAILABLE', 'rate-plan-resolved-by-code', 'rate-plan-isRewardNight-not-true', 'rate-plan-areAmountsConfidential-not-true', 'offer-rewardNights-absent']}],
} as const;

/** Reviewed IHG search-page redirect proof: preserve the request's destination,
 * stay and occupancy before allowing this one registered result to navigate.
 * Reading a malformed redirect as evidence does not grant navigation authority. */
export function redirectMatches(url: ObservedUrlOf, input: Record<string, unknown>): boolean {
    if (url.route !== 'ihg.search' || url.href.length > 4096 || url.fragment || url.pathname !== '/hotels/us/en/find-hotels/hotel-search') return false;
    const get = (key: string) => url.public.find(v => v.key === key)?.value;
    const equal: Record<string, string> = {qDest:'destination',qCiMy:'checkInMonthYear',qCoMy:'checkOutMonthYear',qAdlt:'numberOfAdults',qRms:'numberOfRooms',qChld:'numberOfChildren',qRtP:'qRtP'};
    if (Object.entries(equal).some(([key, source]) => get(key) !== input[source])) return false;
    return [['qCiD','checkInDate'],['qCoD','checkOutDate']].every(([key, source]) => /^(?:0?[1-9]|[12]\d|3[01])$/.test(get(key!) ?? '') && Number(get(key!)) === Number(input[source!]));
}

/** Worker guard for the ihg.search-context private pair. Reviewed search-page.ts:379–402
 * (de7e97e): it accepts a bounded JSON object, never an arbitrary scalar or
 * credential-bearing context; no contents cross the wire. */
function searchContext(value: unknown): boolean {
    const text = JSON.stringify(value);
    return !(!value || typeof value !== 'object' || Array.isArray(value) || text.length > 16384 || /[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i.test(text));
}
/** The ihg.offers totalRate guard (projection predicate above), evaluated on the
 * one private captured response before a totalRate leaf is projected. */
function amountsPublic(value: unknown, path: readonly (string | number)[], {own, atPath, maxNodes, incomplete}: ProjectionHelpers): boolean {
    if (path[0] !== 'hotels' || path[2] !== 'rateDetails' || path[3] !== 'offers' || path[5] !== 'totalRate') return true;
    const hotel = atPath(value, path.slice(0, 2)), offer = atPath(value, path.slice(0, 5));
    const plans = own(hotel, 'ratePlanDefinitions');
    if (!Array.isArray(plans) || plans.length > maxNodes) return false;
    const code = own(offer, 'ratePlanCode'), matches = plans.filter(p => own(p, 'code') === code);
    // ihg-public-contract-page:371 (8ba609c): repeated whole-identical JSON
    // definitions are legitimate. Never choose the first conflicting definition.
    let comparisons = 0;
    const equalJson = (a: unknown, b: unknown, depth = 0): boolean => {
        if (++comparisons > maxNodes || depth > 32) incomplete();
        if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
        if (Array.isArray(a) !== Array.isArray(b)) return false;
        const ak = Object.keys(a), bk = Object.keys(b);
        if (ak.length > maxNodes || bk.length > maxNodes) incomplete();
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
const canonicalTextPaths: Readonly<Record<string, readonly string[]>> = {
    'ihg.catalog': ['profile.name','brandInfo.SPBrandName','brandInfo.brandName','address.street1','address.street2','address.street3','address.city','address.state.code','address.zip','address.country.name'].map(p=>'data.getHotels.hotelInfo.*.'+p),
    'ihg.offers': [
        'productDefinitions.*.inventoryTypeName','productDefinitions.*.description',
        'rateDetails.offers.*.policies.cancellationNoShow.description','rateDetails.offers.*.policies.cancellationNoShow.deadline.dateTime',
        'rateDetails.offers.*.rewardNights.pointsCash.nonRefundable','rateDetails.offers.*.rewardNights.pointsCash.options.*.consent',
        ...['name','formattedDescription','chargeFrequency','chargeUnit','computationType','values.*.value'].map(p=>'rateDetails.feeTaxDefinitions.*.'+p),
    ].map(p=>'hotels.*.'+p),
};

export const ihg = {
    provider, fetchOrigins: [origins.ihg, ihgOrigin], routes, authorities, predicates, echoControls: {}, identityPaths, probeFacts, sdkOperations,
    readDocuments, readDocumentAlternates: {}, endpoints, configurationContinuations, privatePairs, credentialRecipe, fidelityLimits,
    structuredAttributes: {}, readReacquisition: {}, publicRootSources, requestMetadata, publicValueRules: {}, projectionPredicates,
    wire: {publicContext: false, destinationObserve: false, contextProbeFacts: [], retainedPurposes: ['ihg-anchor']},
    url: {
        observedRoutes: ['ihg.search', 'ihg.rooms'], observationPaths: {}, fragments: {},
        presentation: {'ihg.search': {setPMCookies: 'true'}, 'ihg.rooms': {setPMCookies: 'true'}},
        comparisonRecipes: {'ihg.search-presentation': {provider: 'ihg', routes: ['ihg.search', 'ihg.rooms']}},
        // A presentation key the site adds after navigation is not a difference.
        comparisonRules: {'ihg.search-presentation': {ignore: [], addedAfter: {setPMCookies: 'true'}, addedUnregistered: true}},
        transformRecipes: {},
        navigationRecipes: {'ihg.redirect-results': {provider: 'ihg', source: 'ihg.redirect', route: 'ihg.search', guard: 'redirect-input'}},
        // The redirect URL is a private capture path, read only here (C0b F6).
        observeSources: {'ihg.redirect': {provider: 'ihg', route: 'ihg.search', kind: 'captured-result', endpoint: 'ihg.redirect', path: ['redirectURL'], retainInputOn2xx: true}},
        transforms: {}, retainedInputGuards: {'ihg.redirect': redirectMatches},
        // 2.7.1: the results-read refusal diagnostic (class and pair facts) covers search results only.
        refusalFactRoutes: ['ihg.search'],
    },
    worker: {
        // The public root admits only its registered sources and the redirect navigation.
        publicRoot: {route: 'ihg.public-root', navigationRecipes: ['ihg.redirect-results']},
        privatePairValues: {'ihg.search-context': {guard: searchContext}}, originalOperationNames: {}, pricingCaches: {},
        canonicalTextPaths, projectionGuards: {'ihg.offers': amountsPublic}, projectionFacts: {},
        // B3-U (A2): read continuity on the results document; ihg.account stays exact.
        readContinuitySources: {
            'ihg.configuration': {method: 'sdk.read', route: 'ihg.search'}, 'ihg.destinations': {method: 'fetch.read', route: 'ihg.search'},
            'ihg.catalog': {method: 'fetch.read', route: 'ihg.search'}, 'ihg.offers': {method: 'fetch.read', route: 'ihg.search'},
        },
    },
} as const satisfies ProviderModule;
