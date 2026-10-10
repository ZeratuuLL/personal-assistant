import type { HotelSource } from './sources.js';
export interface FeeInformation {
    name: string;
    description?: string;
    frequency?: string;
    unit?: string;
    computation?: string;
    values: string[];
    currency?: string;
    paidAtHotel?: boolean;
}
export interface Charge {
    name: string;
    kind: 'FEE' | 'TAX' | 'TAXES_AND_FEES';
    stayAmount?: number;
    id?: string;
    amountScope?: 'all_rooms_stay';
    includedInBase?: boolean;
    includedInStayTotal: boolean | 'unverified';
    rules: FeeInformation[];
}
export type QuoteInclusion = 'included' | 'excluded' | 'unverified';
export interface HotelQuery {
    source: HotelSource;
    profile: string;
    destination: string;
    checkIn: string;
    checkOut: string;
    occupancy: Occupancy;
    currency: string;
    payments: PaymentKind[];
}
export interface HotelOption {
    code: string;
    name: string;
    address: string;
    brand: string;
    currency: string;
    availability: string;
    distanceKm?: number;
    rating?: number;
    offers: HotelOffer[];
    paymentCoverage: PaymentCoverage;
    scanned?: boolean;
    priceBasis: 'unverified';
    roomsCapturedAt?: string;
    roomsCached?: boolean;
    roomsError?: string;
    roomsCoverage?: string;
    roomLink?: string;
    pointsChecked?: boolean;
    pointsError?: string;
}
export interface HotelAccountProvenance {
    method: 'same-source-identity-proof';
    source: 'marriott';
    profile: string;
    transport: {
        source: 'hilton';
        profile: string;
    };
    bindingEstablishedAt: number;
    provedBefore: string;
    provedAfter: string;
}
export interface HotelPriceEvidence {
    query: HotelQuery;
    resolvedDestination?: string;
    capturedAt: string;
    hotels: HotelOption[];
    coverage: string;
    cached: boolean;
    scan: ScanCoverage;
    paymentCoverage: PaymentCoverage;
}
export type AccountProvenance = HotelAccountProvenance | {
    method: 'in-operation-identity-proof' | 'account-bound-historical-capture';
    source: 'ihg' | 'hilton';
    profile: string;
    capturedAt: string;
};
export interface HotelResult extends HotelPriceEvidence {
    version: 7;
    accountContext: 'identity-verified';
    accountProvenance: AccountProvenance;
    rateAudience: 'unverified';
}
export type Occupancy = {
    adults: number;
    childAges: number[];
}[];
export type PaymentKind = 'cash' | 'points' | 'cash_points';
export type PaymentStatus = 'available' | 'checked-unavailable' | 'unsupported' | 'unverified' | 'error' | 'not-requested';
export type PaymentCoverage = Record<PaymentKind, {
    status: PaymentStatus;
    detail?: string;
    failureCount?: number;
}>;
export interface StaySelection {
    checkIn?: string;
    checkOut?: string;
    arrivalFrom?: string;
    arrivalThrough?: string;
    nights?: number;
    weekdaysOnly?: boolean;
}
export interface SearchCriteria {
    name?: string;
    brand?: string;
    /** Normalized once at the CLI boundary and applied independently by every
     * provider, including each target in a comparison. */
    maxDistanceKm?: number;
    limit?: number;
    roomLimit?: number;
    budgets?: {
        cash?: {
            min?: number;
            max?: number;
        };
        points?: {
            program: string;
            min?: number;
            max?: number;
        };
    };
}
export interface OfferScope {
    unit: 'all_rooms_stay' | 'per_room_night' | 'unverified';
    occupancy: Occupancy;
    checkIn: string;
    checkOut: string;
}
export interface HotelOffer {
    id: string;
    payment: PaymentKind;
    rateCode: string;
    rateName: string;
    productLabel: string;
    rooms: {
        code: string;
        name: string;
        quantity: number;
    }[];
    scope: OfferScope;
    cancellation: {
        refundable?: boolean;
        description?: string;
        deadline?: string;
    };
    sourceLink?: string;
    capturedAt: string;
    // Removed provider payloads are explicitly rejected at the result boundary.
    nativePrice?: never;
    nativeTerms?: never;
    publicPrice?: never;
    // Marriott room-rate list only: the displayed "Total Per Room" for one room, under the
    // provider's own "Taxes and all fees included" line and audience label as displayed.
    marriottRoomPrice?: {
        source: 'marriott';
        surface: 'room-rate-list';
        totalLabel: 'Total Per Room';
        feeStatement: 'Taxes and all fees included';
        audienceLabel: 'Member Rate' | 'Non-Member Rate';
    };
    // Marriott room-rate list in the site's points mode only: the displayed points for the
    // stay of one room ("Points / Stay"), as one reward room; no cash part is known.
    // `roomMatch` says whether that room is the cash room offers' room or another one.
    marriottRoomPoints?: {
        source: 'marriott';
        surface: 'room-rate-list';
        unitLabel: 'Points / Stay';
        audienceLabel: 'Member Rate';
        roomMatch: 'cash-room' | 'other-room';
    };
    cash?: {
        currency: string;
        amount?: number;
        total?: number;
        taxesIncluded: QuoteInclusion;
        feesIncluded: QuoteInclusion;
        mandatoryCharges: 'verified' | 'unverified';
        charges: Charge[];
        feeInformation: FeeInformation[];
    };
    points?: {
        program: string;
        amount: number;
    };
    mixed?: {
        mechanism: string;
        cashRefundRules: string;
        pointsRefundRules: string;
        splitCoverage: 'one-of-multiple' | 'complete';
        depositId?: string;
        purchaseConsent?: string;
        pointsPurchased?: number;
        pointsRedeemed?: number;
        reservationRefundable?: boolean;
        cashPurchaseRefundable?: false;
    };
    eligibility: 'eligible' | 'over-budget' | 'under-budget' | 'budget-unverified';
}
interface BaseScanCoverage {
    candidateHotels: number | null;
    scannedHotels: number | null;
    pricedHotels: number;
    eligibleHotels: number;
    truncated: boolean;
    ranking: 'cash total within priced set' | 'points within one loyalty program' | 'native payment alternatives; no price ranking';
    budgetUnverifiedOffers: number;
}
type DistanceFields = {
    catalogHotels: number;
    matchingHotels: number;
    withinDistanceHotels: number;
    distanceUnknownHotels: number;
    selectedHotels: number;
    attemptedHotels: number;
    publicPricedHotels?: number;
    noVerifiedPriceHotels: number;
    failedHotels: number;
    unattemptedHotels: number;
    stopReason: 'completed' | 'time-budget' | 'result-budget' | 'provider-failure' | 'access-denied' | 'rate-limited' | 'network-error' | 'site-changed' | 'query-unverified' | 'cancelled';
    maxDistanceKm: number;
    distanceBasis: 'provider-straight-line-from-resolved-destination';
    distanceScope: `${string}-only`;
    distanceCatalogExtent: 'requested-radius' | 'provider-defined' | 'provider-pagination';
};
type NoDistanceFields = { [K in keyof DistanceFields]?: never };
export type ScanCoverage = BaseScanCoverage & (DistanceFields | NoDistanceFields);
