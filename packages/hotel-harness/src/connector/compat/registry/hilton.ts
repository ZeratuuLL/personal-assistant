/** Hilton provider registrations: routes, identities, SDK recipes, GraphQL
 * read documents, endpoints, private pairs and public-value guards. Every entry
 * stays subordinate to the shared mandatory exclusions in registry/shared.ts.
 */
import * as s from '../../../../../browser-extension/src/hotel/connector/schema.js';
import {origins, type EndpointClass, type PrivatePair} from '../policy-schema.js';
import {parseReadDocument} from '../graphql-policy.js';
import {date, emptyProjection, endpoint as sharedEndpoint, graphProjection as sharedGraphProjection, pair, prefix, type ProjectionFactHook, type ProviderModule} from './shared.js';

const provider = 'hilton' as const;
// Hilton native pricing grammar (8bbfc63); other providers keep their own codes.
const hiltonCode = s.text(12, 5, /^[A-Z0-9][A-Z0-9-]{3,10}[A-Z0-9]$/);
const publicString = s.publicText(256);
const nullableString = s.optional(s.nullable(publicString));
const routes = {
    'hilton.home': {provider: 'hilton', path: '^/en/hilton-honors/guest/my-account/$', query: []},
    'hilton.login': {provider: 'hilton', path: '^/en/hilton-honors/login/$', query: []},
    'hilton.search': {provider: 'hilton', path: '^/en/search/$', query: ['query', 'arrivalDate', 'departureDate', 'flexibleDates', 'numRooms', 'numAdults', 'numChildren', 'placeId', 'room1ChildAges', 'room1AdultAges', 'specialRateTokens', 'sortBy']},
    'hilton.rooms': {provider: 'hilton', path: '^/en/book/reservation/rooms/$', query: ['ctyhocn', 'arrivalDate', 'departureDate', 'room1NumAdults', 'displayCurrency']},
} as const;
const identityPaths = {
    'hilton.member-sdk': {id: 'hilton.member-sdk', source: 'hilton.session', paths: ['guest.hhonors.hhonorsNumber'], validation: 'decimal-member-4-32', normalization: 'decimal-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
    'hilton.member-native': {id: 'hilton.member-native', source: 'hilton.guest', paths: ['data.guest.hhonors.hhonorsNumber'], validation: 'decimal-member-4-32', normalization: 'decimal-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
    'hilton.guest': {id: 'hilton.guest', source: 'hilton.guest', paths: ['data.guest.guestId', '$before.webGuestMetadata.guestId', '$after.webGuestMetadata.guestId'], validation: 'positive-guest-id', normalization: 'decimal-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
    'hilton.metadata': {id: 'hilton.metadata', source: 'hilton.catalog|hilton.availability|hilton.rooms|hilton.payment', paths: ['$before.webGuestMetadata.guestId', '$after.webGuestMetadata.guestId'], validation: 'positive-guest-id', normalization: 'decimal-string', digest: 'sha256-salt-nul-value', consistency: 'all-present-paths-valid-and-equal'},
} as const;
const sdkOperations = {
    'hilton.session': {provider: 'hilton', recipe: 'authClient.getIsLoggedIn + own-native-guestInfoPromise + getIsLoggedIn', timeoutMs: 4500, maxTimeoutMs: 10000, identities: ['hilton.member-sdk'], facts: ['sdk.receiver-before-kind', 'sdk.method-before-kind', 'sdk.method-after-kind', 'sdk.promise-before-descriptor', 'sdk.promise-after-descriptor', 'sdk.promise-before-kind', 'sdk.promise-after-kind', 'sdk.await', 'sdk.error-phase', 'sdk.member-nullish', 'page.refusal', 'reference-page.present', 'login-title.present', 'app-shell.present', 'sdk.present', 'sdk.callable', 'sdk.login-before', 'sdk.login-after', 'sdk.receiver-same', 'sdk.method-same', 'sdk.promise-own-data', 'sdk.promise-native', 'sdk.promise-same', 'document.same', 'page.password-visible', 'page.signin-visible'], publicPaths: [], continuity: 'one-invocation-before-after'},
    'hilton.native-metadata': {provider: 'hilton', recipe: 'fixed metadata envelope and negative-form observation; no request or identity export', timeoutMs: 2500, maxTimeoutMs: 5000, identities: [], facts: ['reference-page.present', 'page.refusal', 'page.challenge', 'metadata.envelope', 'metadata.token-kind', 'metadata.corporate', 'metadata.guest-valid', 'metadata.authentication-present', 'metadata.wso2-present', 'metadata.negative-form', 'document.same'], publicPaths: [], continuity: 'one-invocation-before-after'},
    'hilton.configuration': {provider: 'hilton', recipe: 'own-data __ENV; never invoke getters', timeoutMs: 2500, maxTimeoutMs: 5000, identities: [], facts: ['native-config.kind', 'config.present', 'config.own-data', 'config.profile-auth', 'config.profile-guests', 'config.profile-search', 'config.profile-catalog', 'config.profile-pricing', 'config.endpoint-type', 'config.endpoint', 'config.endpoint-origin', 'config.endpoint-userinfo', 'config.endpoint-query', 'config.endpoint-fragment', 'config.endpoint-path', 'config.version-type', 'config.version'], publicPaths: ['APP_NAME', 'APP_VER', 'endpointPath'], continuity: 'one-invocation-before-after'},
} as const;
/** Registered read documents: underlying paths and argument signatures form authority.
 * Curated from the provider page readers; guest intentionally selects identity only.
 * CLI may use a selection subset or aliases/fragments, but cannot add field authority. */
const readDocuments = {
  "hilton.guest": "query guest($guestId: BigInt!, $language: String!) { guest(guestId: $guestId, language: $language) { guestId hhonors { hhonorsNumber } } }",
  "hilton.catalog": "query geocode_hotelSummaryOptions($address: String, $language: String!, $location: GeocodeCoordinateInput, $placeId: String, $queryLimit: Int!, $sessionToken: String) {\n  geocode(language: $language, address: $address, location: $location, placeId: $placeId, sessionToken: $sessionToken) {\n    match { address { city country state postalCode } name type }\n    hotelSummaryOptions(distanceUnit: mi, sortBy: distance) {\n      brands { code name }\n      hotels(first: $queryLimit) { brandCode ctyhocn distance name display { open resEnabled } address { addressLine1 city country state } }\n    }\n    kmList: hotelSummaryOptions(distanceUnit: km, sortBy: distance) { hotelList: hotels(first: 150) { ctyhocn distance } }\n  }\n}",
  "hilton.availability": "query hotel_shopAvailOptions_shopPropAvail($arrivalDate: String!, $ctyhocn: String!, $departureDate: String!, $language: String!, $guestLocationCountry: String, $numAdults: Int!, $numChildren: Int!, $numRooms: Int!, $displayCurrency: String, $guestId: BigInt, $specialRates: ShopSpecialRateInput, $rateCategoryTokens: [String], $selectedRoomRateCodes: [ShopRoomRateCodeInput!], $ratePlanCodes: [String], $pnd: String, $offerId: BigInt, $cacheId: String!, $knownGuest: Boolean, $modifyingReservation: Boolean, $currentlySelectedRoomTypeCode: String, $currentlySelectedRatePlanCode: String, $childAges: [Int], $adjoiningRoomStay: Boolean, $programAccountId: BigInt, $roomTypeSortInput: [ShopRoomTypeSortInput!], $includeCUCEligibility: Boolean, $bookedFor: ShopBookedFor) {\n hotel(ctyhocn: $ctyhocn, language: $language) {\n  ctyhocn\n  shopAvailOptions(input: {offerId: $offerId, pnd: $pnd}) { maxNumChildren }\n  shopAvail(cacheId: $cacheId, input: {bookedFor: $bookedFor, guestLocationCountry: $guestLocationCountry, arrivalDate: $arrivalDate, departureDate: $departureDate, displayCurrency: $displayCurrency, numAdults: $numAdults, numChildren: $numChildren, numRooms: $numRooms, guestId: $guestId, specialRates: $specialRates, rateCategoryTokens: $rateCategoryTokens, selectedRoomRateCodes: $selectedRoomRateCodes, ratePlanCodes: $ratePlanCodes, knownGuest: $knownGuest, modifyingReservation: $modifyingReservation, childAges: $childAges, adjoiningRoomStay: $adjoiningRoomStay, programAccountId: $programAccountId, includeCUCEligibility: $includeCUCEligibility, includeGuests: true}) {\n   currentlySelectedRoom: roomTypes(filter: {roomTypeCode: $currentlySelectedRoomTypeCode}) { roomTypeCode roomRates(filter: {ratePlanCode: $currentlySelectedRatePlanCode}) { ratePlanCode } }\n   statusCode currencyCode\n   roomTypes(sort: $roomTypeSortInput) { roomTypeCode roomTypeName roomOccupancy quickBookRate { ratePlanCode roomTypeCode ratePlan { confidentialRates specialRateType } } redemptionRoomRates(first: 1) { sufficientPoints pamEligibleRoomRate { roomTypeCode ratePlan { ratePlanCode rateCategoryToken redemptionType } } } }\n  }\n }\n}",
  "hilton.rooms": "query hotel_shopAvailOptions_shopPropAvail($arrivalDate: String!, $ctyhocn: String!, $departureDate: String!, $language: String!, $guestLocationCountry: String, $numAdults: Int!, $numChildren: Int!, $numRooms: Int!, $displayCurrency: String, $guestId: BigInt, $specialRates: ShopSpecialRateInput, $rateCategoryTokens: [String], $selectedRoomRateCodes: [ShopRoomRateCodeInput!], $ratePlanCodes: [String], $pnd: String, $offerId: BigInt, $cacheId: String!, $knownGuest: Boolean, $selectedRoomTypeCode: String, $childAges: [Int], $adjoiningRoomStay: Boolean, $modifyingReservation: Boolean, $programAccountId: BigInt, $ratePlanDescEnhance: Boolean, $includeCUCEligibility: Boolean, $bookedFor: ShopBookedFor) {\n hotel(ctyhocn: $ctyhocn, language: $language) {\n  ctyhocn shopAvailOptions(input: {offerId: $offerId, pnd: $pnd}) { maxNumChildren }\n  shopAvail(cacheId: $cacheId, input: {bookedFor: $bookedFor, guestLocationCountry: $guestLocationCountry, arrivalDate: $arrivalDate, departureDate: $departureDate, displayCurrency: $displayCurrency, numAdults: $numAdults, numChildren: $numChildren, numRooms: $numRooms, guestId: $guestId, specialRates: $specialRates, rateCategoryTokens: $rateCategoryTokens, selectedRoomRateCodes: $selectedRoomRateCodes, ratePlanCodes: $ratePlanCodes, knownGuest: $knownGuest, childAges: $childAges, adjoiningRoomStay: $adjoiningRoomStay, modifyingReservation: $modifyingReservation, programAccountId: $programAccountId, ratePlanDescEnhance: $ratePlanDescEnhance, includeCUCEligibility: $includeCUCEligibility}) {\n   statusCode currencyCode\n   roomTypes(filter: {roomTypeCode: $selectedRoomTypeCode}) {\n    roomTypeCode roomTypeName roomOccupancy\n    roomOnlyRates { roomTypeCode ratePlanCode rateAmount guarantee { guarPolicyCode cxlPolicyCode depositRequired nonRefundable isAfterCxlDeadline } ratePlan { attributes confidentialRates ratePlanName ratePlanDesc ratePlanCode hhonorsMembershipRequired advancePurchase serviceChargesAndTaxesIncluded specialRateType } hhonorsDiscountRate { ratePlanCode roomTypeCode rateAmount guarantee { guarPolicyCode cxlPolicyCode nonRefundable isAfterCxlDeadline } ratePlan { attributes confidentialRates ratePlanName ratePlanDesc ratePlanCode advancePurchase serviceChargesAndTaxesIncluded specialRateType } } serviceChargeDesc: serviceChargeDetails }\n    redemptionRoomRates(first: 1) { cashRatePlan sufficientPoints pamEligibleRoomRate { ratePlan { ratePlanCode rateCategoryToken } roomTypeCode } roomTypeCode ratePlan { ratePlanDesc ratePlanName redemptionType } ratePlanCode totalCostPoints guarantee { depositRequired nonRefundable isAfterCxlDeadline } }\n   }\n  }\n }\n}",
  "hilton.payment": "query hotel_shopAvailOptions_shopPaymentOptions_shopPropAvail($arrivalDate: String!, $ctyhocn: String!, $departureDate: String!, $language: String!, $selectedRoomRateCodes: [ShopRoomRateCodeInput!]!, $guestId: BigInt, $specialRates: ShopSpecialRateInput, $rateCategoryTokens: [String], $ratePlanCodes: [String], $cacheId: String!, $numAdults: Int!, $numRooms: Int!, $offerId: BigInt, $programAccountId: BigInt, $isAddOnsQtySelectorEnabled: Boolean!, $displayInCurrencyCode: String, $bookedFor: ShopBookedFor) {\n hotel(ctyhocn: $ctyhocn, language: $language) {\n  ctyhocn\n  shopAvail(cacheId: $cacheId, input: {bookedFor: $bookedFor, arrivalDate: $arrivalDate, departureDate: $departureDate, numAdults: $numAdults, specialRates: $specialRates, guestId: $guestId, programAccountId: $programAccountId}) { statusCode }\n  shopAvailOptions(input: {offerId: $offerId}) { maxNumChildren }\n  shopPaymentOptions(input: {arrivalDate: $arrivalDate, departureDate: $departureDate, guestId: $guestId, selectedRoomRateCodes: $selectedRoomRateCodes, specialRates: $specialRates, rateCategoryTokens: $rateCategoryTokens, ratePlanCodes: $ratePlanCodes, numRooms: $numRooms, programAccountId: $programAccountId}, cacheId: $cacheId) {\n   disclaimer { diamond48 hgfCharge hhonorsPointsAndMoney hhonorsPointsAndMoneyDeduction vatCharge }\n   bookGuarantee { depositRequired nonRefundable cxlPolicyDesc cxlPolicyCode guarPolicyCode guarPolicyDesc isAfterCxlDeadline taxDisclaimers { title text } }\n   totals {\n    addOns { itemizedAddOns @include(if: $isAddOnsQtySelectorEnabled) { label } }\n    currencyCode totalAddOnsAmount\n    totalAmountAfterTax: guestTotalCostAfterTax\n    totalAmountAfterTaxInDisplayCurrencyFmt: guestTotalCostAfterTaxFmt(currencyCode: $displayInCurrencyCode)\n    totalAmountAfterTaxInMinorUnits: guestTotalCostAfterTax(strategy: minor)\n    totalAmountBeforeTax totalCostPoints totalServiceCharges totalTaxes\n    dailyTotals { totals { roomRate { ratePlanCode roomTypeCode serviceChargeDesc } } }\n    roomRates {\n     cashRatePlan ratePlanCode roomTypeCode amountBeforeTax totalCostPoints totalServiceCharges serviceChargeFeeType\n     guarantee { guarPolicyCode cxlPolicyCode guarPolicyDesc cxlPolicyDesc }\n     originalRoomTypeName\n     pamEligibleRoomRate { cashRatePlan pamIncrements { amountBeforeTax totalCostPoints } ratePlan { ratePlanDesc ratePlanName redemptionType } ratePlanCode }\n     roomType { roomOccupancy roomTypeCode roomTypeName }\n     ratePlan { confidentialRates rateCategoryToken ratePlanCode ratePlanDesc ratePlanName serviceChargePeriods { charges { description amount } } specialRateType redemptionType serviceChargesAndTaxesIncluded }\n    }\n    taxPeriods { taxes { description } }\n   }\n   statusCode\n  }\n }\n}",
} as const;
type GraphOperation = keyof typeof readDocuments;
/** The pre-dual-unit catalog remains expressible by older CLI logic. Each
 * complete registered document is validated separately; signatures are not mixed. */
const readDocumentAlternates: Readonly<Partial<Record<GraphOperation, readonly string[]>>> = {'hilton.catalog': ["query geocode_hotelSummaryOptions($address: String, $distanceUnit: HotelDistanceUnit, $language: String!, $location: GeocodeCoordinateInput, $placeId: String, $queryLimit: Int!, $sessionToken: String) {\n  geocode(language: $language, address: $address, location: $location, placeId: $placeId, sessionToken: $sessionToken) {\n    match { address { city country state postalCode } name type }\n    hotelSummaryOptions(distanceUnit: $distanceUnit, sortBy: distance) {\n      brands { code name }\n      hotels(first: $queryLimit) { brandCode ctyhocn distance distanceFmt name display { open resEnabled } address { addressLine1 city country state } }\n    }\n    ctyhocnList: hotelSummaryOptions(distanceUnit: $distanceUnit, sortBy: distance) { hotelList: hotels(first: 150) { ctyhocn } }\n  }\n}"]};
/** GraphQL arrays are represented by numeric path components on the wire. */
const graphArrays = new Set(['brands', 'hotels', 'roomTypes', 'roomRates', 'redemptionRoomRates', 'roomOnlyRates', 'itemizedAddOns', 'taxDisclaimers', 'dailyTotals', 'serviceChargePeriods', 'charges', 'taxPeriods', 'taxes', 'pamIncrements']);
const graphProjection = (id: GraphOperation) => {
    if (id === 'hilton.guest') return {...emptyProjection, privatePaths: ['data.guest.guestId', 'data.guest.hhonors.hhonorsNumber']};
    return sharedGraphProjection([readDocuments[id], ...(readDocumentAlternates[id] ?? [])], graphArrays, ['rateCategoryToken']);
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
const endpoint = (origin: string, path: string, method: 'GET' | 'POST', credentials: EndpointClass['credentials'], input: s.Schema<unknown>, output: EndpointClass['projection']): EndpointClass => sharedEndpoint(provider, '200', origin, path, method, credentials, input, output);
const hiltonGraph = (id: GraphOperation, input: s.Schema<unknown>): EndpointClass => ({...endpoint(origins.hilton, '/graphql/customer', 'POST', 'same-origin', input, graphProjection(id)), graph: id, identities: ['hilton.metadata'], timeoutMs: 15000, fixedQuery: {operationName: parseReadDocument(readDocuments[id])!.operation}, queryKeys: ['appName', 'appVersion', 'operationName', 'originalOpName', 'bl', 'ctyhocn'], headers: {'accept': 'application/json; charset=utf-8', 'content-type': 'application/json; charset=utf-8', 'dx-platform': 'web'}, facts: ['http.status', 'response.json', 'response.complete', 'graphql.errors', 'graphql.errors-shape', 'graphql.error-status', 'graphql.denial', 'document.same', 'metadata.before-after-equal', 'metadata.user-token', 'metadata.non-corporate', ...(['hilton.availability','hilton.rooms','hilton.payment'].includes(id)?['cache.origin']:[])]});
const endpoints = {
    'hilton.guest': {...hiltonGraph('hilton.guest', s.object({language: s.literal('en')})), identities: ['hilton.member-native', 'hilton.guest'], contentLength: 'streamed-only', defaultBodyBytes: 262144, maxBodyBytes: 262144, facts: ['http.status', 'response.json', 'response.complete', 'graphql.errors', 'graphql.errors-shape', 'graphql.error-status', 'graphql.denial', 'document.same', 'metadata.before-after-equal', 'guest.request-response-equal', 'metadata.user-token', 'metadata.non-corporate']},
    'hilton.catalog': hiltonGraph('hilton.catalog', s.object({address: s.publicText(75, 1), language: s.literal('en'), placeId: s.literal(null), queryLimit: s.integer(1, 150)})),
    'hilton.availability': hiltonGraph('hilton.availability', hiltonShopInput),
    'hilton.rooms': hiltonGraph('hilton.rooms', hiltonShopInput),
    'hilton.payment': hiltonGraph('hilton.payment', hiltonShopInput),
    'hilton.login-observer': {...endpoint(origins.hilton, '^/en/auth2/api/guest/login/[^/]+/$', 'POST', 'same-origin', s.object({}), emptyProjection), mode: 'observe', maxBodyBytes: 65536, defaultBodyBytes: 65536, timeoutMs: 15000, facts: ['http.status', 'login.observation', 'login.request-count', 'login.form-reset', 'login.form-invalid', 'login.akamai-replay']},
} as const satisfies Record<string, EndpointClass>;
// 27d525f search-page:421–428,565,597; native-prices:36–56,125.
// One selection per existing pricing flow; no caller reset/read/reuse selector.
export const pricingCache = {sources:['sessionStorage.ohwCacheId','ephemeral-random-uuid'],
    sinks:['hilton.availability','hilton.rooms','hilton.payment'], path:'variables.cacheId',
    maxBytes:128, maxDispatches:60, maxLifetimeMs:240000,
    scope:['ctyhocn','arrivalDate','departureDate','displayCurrency','displayInCurrencyCode'],
    // The two currency spellings are one scope slot and must agree when both are present.
    alternates:[['displayCurrency','displayInCurrencyCode']],
    continuity:'same-operation-epoch-tab-chrome-document-initial-href-property-stay-currency'} as const;
const privatePairs: Readonly<Record<string, PrivatePair>> = {
    'hilton.catalog.metadata': pair('hilton', 'cookie', 'webGuestMetadata', ['guestId', 'webGuestTokenType', 'userRealm'], 8192, 'hilton.catalog', ['observation.metadata-facts']),
    'hilton.guest-id': pair('hilton', 'cookie', 'webGuestMetadata', ['guestId'], 8192, 'hilton.guest', ['variables.guestId']),
    ...Object.fromEntries(['availability', 'rooms', 'payment'].flatMap(name => [
        [`hilton.${name}.guest-id`, pair('hilton', 'cookie', 'webGuestMetadata', ['guestId'], 8192, `hilton.${name}`, ['variables.guestId'])],
        [`hilton.${name}.cache`, {...pair('hilton', 'session-storage', 'ohwCacheId', ['$value'], 128, `hilton.${name}`, ['variables.cacheId']), fallback: 'ephemeral-random-uuid'}],
        [`hilton.${name}.rate-category`, pair('hilton', 'captured-result', 'hilton.availability|hilton.rooms|hilton.payment', ['data.hotel.shopAvail.roomTypes.*.redemptionRoomRates.*.pamEligibleRoomRate.ratePlan.rateCategoryToken', 'data.hotel.shopPaymentOptions.totals.roomRates.*.ratePlan.rateCategoryToken'], 16384, `hilton.${name}`, ['variables.rateCategoryTokens'], false)],
    ])),
    ...Object.fromEntries(['guest', 'catalog', 'availability', 'rooms', 'payment'].map(name => [`hilton.${name}.config`, pair('hilton', 'own-data', '__ENV', ['APP_NAME', 'APP_VER', 'DX_GRAPHQL_CLIENT_URI', 'BROWSER_DX_GQL_URI', 'DX_AUTH_APP_ID_OHW', 'DX_AUTH_API_CUSTOMER_APP_ID'], 4096, `hilton.${name}`, ['validated-request-metadata'])])),
};
const credentialRecipe = {id: 'hilton.combined', routes: ['hilton.login'], sequence: ['inspect-combined-form', 'fill-both-native-setter-input-change', 'one-validated-main-world-submit', 'observe-fixed-login'], alternatives: [], expiry: 'absolute-before-every-write-and-click', enableWaitMs: 0} as const;
const fidelityLimits = {hiltonPriceRequestsPerProperty: 60, hiltonCatalogRows: 150} as const;
export const originalOperationNames = {'hilton.availability': 'getShopAvail', 'hilton.rooms': 'getRoomRates', 'hilton.payment': 'getShopPaymentOptions'} as const;
/** Only these browser-private request metadata bindings can supplement the
 * schema-validated public inputs. No caller headers/cookies/referrer/URLs. */
const requestMetadata = {config: '__ENV', endpointMustEqual: 'https://www.hilton.com/graphql/customer', appNames: ['dx_auth2_app', 'dx_guests_app', 'dx_shop_search_app', 'dx-res-ui'], appVersionMaxLength: 128, appVersionFallbacks: {catalog: 'dx_shop_search_app:0.0.1', pricing: 'dx-res-ui:0.0.1'}, queryKeys: ['appName', 'appVersion', 'operationName', 'originalOpName', 'bl', 'ctyhocn'], locale: 'en'} as const;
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
// Native pricing fixtures include malformed flags/currency strings. Their
// structural kinds remain evidence; their arbitrary strings are not public
// values. Null retains the provider's explicit unknown state.
const pricingValue = (source: string) => (path: readonly (string | number)[], value: unknown): boolean => {
    const field = path[path.length - 1];
    if(field==='ratePlanCode'||field==='roomTypeCode')return value===null||typeof value==='string'&&/^[A-Za-z0-9_-]{1,32}$/.test(value)&&!/[0-9]{8,}/.test(value);
    if(hiltonPricingTextPaths[source]?.includes(path.map(v=>typeof v==='number'?'*':v).join('.')))return value===null||typeof value==='string'&&!/\b[0-9]{8,}\b/.test(value);
    if (field === 'nonRefundable' || field === 'isAfterCxlDeadline' || field === 'confidentialRates') return value === null || typeof value === 'boolean';
    if (field === 'currencyCode') return value === null || typeof value === 'string' && /^[A-Z]{3}$/.test(value);
    return true;
};
/** The one configuration string the compatibility observation may retain: a
 * same-origin GraphQL path (the capture already refused origin, credentials,
 * query and fragment), bounded ASCII, no long opaque run or secret word. */
export const hiltonEndpointPath = (value: unknown): value is string => typeof value === 'string' && /^\/[a-z0-9_/-]{1,64}$/.test(value) && !/[a-z0-9_-]{40,}/i.test(value) && !/token|secret|password|passcode|credential/i.test(value);
const publicValueRules = {
    'hilton.availability': pricingValue('hilton.availability'), 'hilton.rooms': pricingValue('hilton.rooms'), 'hilton.payment': pricingValue('hilton.payment'),
    'hilton.configuration': (path: readonly (string | number)[], value: unknown): boolean => path.join('.') === 'APP_NAME' ? typeof value === 'string' && (requestMetadata.appNames as readonly string[]).includes(value)
        : path.join('.') === 'endpointPath' ? hiltonEndpointPath(value) : true,
};
/** guest.request-response-equal: the response guest IDs (every hilton.guest identity
 * value except the two metadata reads) against the guest ID read before the request. */
const guestRequestResponse: ProjectionFactHook = ({identities, before}, {atPath}) => {
    const values = identities.get('hilton.guest') ?? [];
    const response = values.slice(0, Math.max(0, values.length - 2)), guestId = atPath(before, ['webGuestMetadata', 'guestId']);
    return [{id: 'guest.request-response-equal', value: guestId === undefined || !response.length ? 'absent' : response.every(value => String(value) === String(guestId)) ? 'equal' : 'different'}];
};

export const hilton = {
    provider, fetchOrigins: [origins.hilton], routes, authorities: {}, predicates: {}, echoControls: {}, identityPaths, probeFacts: [] as const, sdkOperations,
    readDocuments, readDocumentAlternates, endpoints, configurationContinuations: {}, privatePairs, credentialRecipe, fidelityLimits,
    structuredAttributes: {}, readReacquisition: {}, publicRootSources: [] as const, requestMetadata, publicValueRules, projectionPredicates: {},
    wire: {publicContext: false, destinationObserve: false, contextProbeFacts: [], retainedPurposes: []},
    url: {
        // hotel-page.test.ts:165 uses the exact Hilton login path with a private opaque
        // query. It adds no projection, equivalence recipe or navigation authority.
        observedRoutes: ['hilton.login'],
        // hotel-native-account.test.ts:269 (27d525f) exercises the existing
        // search-app guest read at this exact site-originated location page.
        // It is observation-only: routeAllowed and navigation stay unchanged.
        observationPaths: {'hilton.search': ['/en/locations/usa/florida/miami/']},
        // B4 (url-transformations.md): a same-document rooms URL may change only in key
        // order and in the encoding of equal decoded values (Ruling 1 Q1). Observed reads and
        // rebase only; routeAllowed, navigation and fetch stay strict. No added key is evidenced.
        fragments: {}, presentation: {},
        comparisonRecipes: {'hilton.rooms-continuity': {provider: 'hilton', routes: ['hilton.rooms']}},
        comparisonRules: {'hilton.rooms-continuity': {ignore: [], addedAfter: {}}},
        transformRecipes: {}, navigationRecipes: {}, observeSources: {},
        transforms: {}, retainedInputGuards: {},
    },
    worker: {
        publicRoot: null,
        // Rate-category pairs bind every matched token as one list.
        privatePairValues: Object.fromEntries(['availability', 'rooms', 'payment'].map(name => [`hilton.${name}.rate-category`, {allValues: true}])),
        originalOperationNames, pricingCaches: Object.fromEntries(pricingCache.sinks.map(sink => [sink, pricingCache])),
        canonicalTextPaths: {}, projectionGuards: {}, projectionFacts: {'hilton.guest': guestRequestResponse},
        // B3-U (A2): read continuity on the rooms document; hilton.session/guest/catalog stay exact.
        readContinuitySources: {
            'hilton.configuration': {method: 'sdk.read', route: 'hilton.rooms'}, 'hilton.native-metadata': {method: 'sdk.read', route: 'hilton.rooms'},
            'hilton.availability': {method: 'fetch.read', route: 'hilton.rooms'}, 'hilton.rooms': {method: 'fetch.read', route: 'hilton.rooms'}, 'hilton.payment': {method: 'fetch.read', route: 'hilton.rooms'},
        },
    },
} as const satisfies ProviderModule;
