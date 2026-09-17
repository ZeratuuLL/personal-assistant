import type {HotelSource} from './sources.js';

export interface FeeInformation {
  name: string; description?: string; frequency?: string; unit?: string;
  computation?: string; values: string[]; currency?: string; paidAtHotel?: boolean;
}
export interface Charge {
  name: string; kind: 'FEE'|'TAX'; stayAmount?: number;
  id?: string; amountScope?: 'all_rooms_stay';
  includedInBase?: boolean; includedInStayTotal: boolean | 'unverified'; rules: FeeInformation[];
}
export type QuoteInclusion = 'included' | 'excluded' | 'unverified';
export interface CashQuote {
  currency: string; taxesIncluded: QuoteInclusion; feesIncluded: QuoteInclusion;
  feeInformation: FeeInformation[]; excludedChargeCoverage?: 'complete';
  // Generic displayed amounts use the explicit inclusion fields above. Named
  // *WithTaxes/*WithFees fields retain their original verified IHG semantics.
  averageNightly?: number; stayTotal?: number;
  rateCode: string; rateName: string; averageNightlyBase?: number; averageNightlyWithFees?: number;
  averageNightlyWithTaxes?: number; stayTotalWithTaxes?: number; refundable: boolean;
  memberRate?: boolean; charges: Charge[]; cancellation?: string; cancellationDeadline?: string;
}
export interface PointsQuote {
  rateCode: string; rateName: string; totalPoints: number; averageNightlyPoints: number;
  refundable?: boolean; cancellation?: string; cancellationDeadline?: string;
  additionalCashCharges: 'unverified'; feeInformation: FeeInformation[];
}
// Native points totals retained as evidence for mixed splits and cache validation.
export interface RewardPointsAmount {totalPoints:number;averageDailyPoints:number;daily:{stayDate:string;points:number}[]}
export interface CashPointsQuote extends RewardPointsAmount {
 rateCode:string;rateName:string;depositId:string;productLabel:'Points + Cash';currency:string;rewardOfferIndex:number;
 totalCash:number;averageDailyCash:number;totalPointsPurchased:number;totalPointsRedeemed:number;
 redemption:RewardPointsAmount;consent:string;cashRefundRules:string;pointsRefundRules:string;
 reservationRefundable?:boolean;cancellationDeadline?:string;
 additionalCashCharges:'unverified';feeInformation:FeeInformation[];
}
export interface RoomOption {
  code: string; name: string; description: string; currency: string;
  cashRefundable?: CashQuote; cashNonRefundable?: CashQuote; points?: PointsQuote; coverage?: string;
  cashPoints?:CashPointsQuote[];cashPointsCoverage?:{status:'available'|'unverified'|'error';detail?:string};
}

export interface HotelQuery {
  source: HotelSource; profile: string; destination: string; checkIn: string; checkOut: string;
  occupancy: Occupancy; currency: string; payments: PaymentKind[];
}
export interface HotelOption {
  code: string; name: string; address: string; brand: string; currency: string; availability: string;
  baseAmount?: number; amountAfterTax?: number; distanceKm?: number; rating?: number;
  offers?: HotelOffer[]; paymentCoverage?: PaymentCoverage; scanned?: boolean;
  priceBasis: 'unverified'; rooms?: RoomOption[]; roomsCapturedAt?: string; roomsCached?: boolean; roomsError?: string; roomsCoverage?: string; roomLink?: string; pointsChecked?:boolean; pointsError?:string;
}
export interface HotelResult {
  version: 5|6; accountContext?:'identity-unverified'; rateAudience?:'unverified'; query: HotelQuery; resolvedDestination?: string; capturedAt: string; hotels: HotelOption[];
  coverage: string; cached: boolean; scan?: ScanCoverage; paymentCoverage?: PaymentCoverage;
}
export type SessionState = 'authenticated' | 'signed-out' | 'unknown';
export interface RoomResult {rooms: RoomOption[]; pointsChecked: boolean; pointsError?: string; coverage?: string}

export type Occupancy = {adults:number;childAges:number[]}[];
export type PaymentKind = 'cash'|'points'|'cash_points';
export type PaymentStatus = 'available'|'checked-unavailable'|'unsupported'|'unverified'|'error'|'not-requested';
export type PaymentCoverage = Record<PaymentKind,{status:PaymentStatus;detail?:string;failureCount?:number}>;
export interface StaySelection {checkIn?:string;checkOut?:string;arrivalFrom?:string;arrivalThrough?:string;nights?:number;weekdaysOnly?:boolean}
export interface SearchCriteria {
 name?:string;brand?:string;scanLimit?:number;limit?:number;roomLimit?:number;
 budgets?:{cash?:{min?:number;max?:number};points?:{program:string;min?:number;max?:number}};
}
export interface OfferScope {unit:'all_rooms_stay'|'per_room_night'|'unverified';occupancy:Occupancy;checkIn:string;checkOut:string}
export interface HotelOffer {
 id:string;payment:PaymentKind;rateCode:string;rateName:string;productLabel:string;
 rooms:{code:string;name:string;quantity:number}[];scope:OfferScope;
 cancellation:{refundable?:boolean;description?:string;deadline?:string};
 sourceLink?:string;capturedAt:string;
 cash?:{currency:string;amount?:number;total?:number;taxesIncluded:QuoteInclusion;feesIncluded:QuoteInclusion;mandatoryCharges:'verified'|'unverified';charges:Charge[];feeInformation:FeeInformation[]};
 points?:{program:string;amount:number};
 mixed?:{mechanism:string;cashRefundRules:string;pointsRefundRules:string;splitCoverage:'one-of-multiple'|'complete';depositId?:string;purchaseConsent?:string;pointsPurchased?:number;pointsRedeemed?:number;reservationRefundable?:boolean;cashPurchaseRefundable?:false};
 eligibility:'eligible'|'over-budget'|'under-budget'|'budget-unverified';
}
export interface ScanCoverage {
 candidateHotels:number;scannedHotels:number;pricedHotels:number;eligibleHotels:number;scanLimit:number;truncated:boolean;
 ranking:'cash total within priced set'|'points within one loyalty program'|'native payment alternatives; no price ranking';budgetUnverifiedOffers:number;
}
