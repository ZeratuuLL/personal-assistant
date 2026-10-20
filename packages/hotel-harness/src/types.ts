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
    distanceKm?: number;
    rating?: number;
    offers: HotelOffer[];
    paymentCoverage: PaymentCoverage;
    /** Canonical capture instant for this hotel's offers. May be absent only when
     * the hotel carries no verified offers. */
    roomsCapturedAt?: string;
    roomsError?: string;
    roomsCoverage?: string;
    roomLink?: string;
}
/** Session context, not a provider member: the profile's Chrome session was proved
 * signed in before and after retrieval (the two proofs may describe different members). */
export interface HotelAccountProvenance {
    method: 'same-source-session-proof';
    source: 'marriott';
    profile: string;
    transport: {
        source: 'hilton';
        profile: string;
    };
    provedBefore: string;
    provedAfter: string;
}
export interface HotelPriceEvidence {
    query: HotelQuery;
    /** User-supplied selection and budget inputs retained as independent scan facts. */
    criteria: SearchCriteria;
    resolvedDestination?: string;
    capturedAt: string;
    hotels: HotelOption[];
    notes: ProviderNote[];
    cached: boolean;
    scan: ScanCoverage;
    paymentCoverage: PaymentCoverage;
}
export type AccountProvenance = HotelAccountProvenance | {
    /** A fresh in-operation session proof, a session proved before retrieval whose final proof
     * found it signed out (IHG partial), or a historical capture of this profile (Hilton cache)
     * that is not session evidence. */
    method: 'in-operation-session-proof' | 'session-proof-before-loss' | 'profile-historical-capture';
    source: 'ihg' | 'hilton';
    profile: string;
    capturedAt: string;
};
export interface HotelResult extends HotelPriceEvidence {
    version: 9;
    accountContext: 'session-verified';
    accountProvenance: AccountProvenance;
}
export interface ProviderNote { code:string; detail:string }
export type Occupancy = {
    adults: number;
    childAges: number[];
}[];
export type PaymentKind = 'cash' | 'points' | 'cash_points';
export type OfferEligibility = 'eligible' | 'over-budget' | 'under-budget' | 'budget-unverified';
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
/** Hilton (Hotels 1.0 all-rates listing): the rate plan's type and whether its amount is a
 * payment-verified total (`verified`) or the room list's amount as listed (`as-listed`). */
export interface HiltonRateEvidence {
    kind:'hilton-rate';
    totals:'verified'|'as-listed';
    rateType:'retail'|'member'|'special'|'package';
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
    // Marriott room-rate list only: the displayed "Total Per Room" for one room, under the
    // provider's own "Taxes and all fees included" line and audience label as displayed.
    providerEvidence?: {
        kind:'room-rate-total';
        totalLabel: 'Total Per Room';
        feeStatement: 'Taxes and all fees included';
        audienceLabel: 'Member Rate' | 'Non-Member Rate';
    } | {
    // Marriott live room cards (2026-10-19): one rate's displayed "Total Per Room" (`rate`), or the
    // collapsed card's own from-price stay total (`from-price`, no audience). Taxes are included only
    // when the page's "Show with taxes and fees" control was proven checked; the card's own fee label
    // (e.g. "Includes 30 USD Destination Fee") is kept as displayed.
        kind:'room-card-total';
        quote: 'rate' | 'from-price';
        totalLabel: 'Total Per Room';
        taxes: 'shown-with-taxes-and-fees' | 'taxes-unverified';
        feeLabel: string | null;
        // The rate's audience label as displayed (its rate type: "Member Rate", "Non-Member Rate",
        // "Package Rate", …); null for a from-price. Every rate a card lists is an offer (2026-10-20).
        audienceLabel: string | null;
        // The rate's own description as displayed, and what its title or description states it
        // includes (e.g. breakfast, parking), when stated.
        rateDescription?: string | null;
        inclusions?: string[];
    } | {
    // Marriott room-rate list in the site's points mode only: the displayed points for the
    // stay of one room ("Points / Stay"), as one reward room; no cash part is known.
    // `roomMatch` says whether that room is the cash room offers' room or another one.
        kind:'reward-room-points';
        unitLabel: 'Points / Stay';
        audienceLabel: 'Member Rate';
        roomMatch: 'cash-room' | 'other-room';
    } | {
    // Marriott live room cards after the room page's own "Use Points/Awards" switch: one rate's
    // displayed stay points under its displayed label (e.g. "Points / Stay"); no cash part is known.
        kind:'reward-card-points';
        totalLabel: string;
        roomMatch: 'cash-room' | 'other-room';
        rateDescription?: string | null;
        inclusions?: string[];
    };
    // Hilton only (Hotels 1.0 all-rates listing).
    rateEvidence?: HiltonRateEvidence;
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
}
export type ScanCoverage = import('../../browser-extension/src/hotel/distance-scan.js').DistanceScanFacts;
