import type {HotelSource} from './sources.js';

export interface FeeInformation {
  name: string; description?: string; frequency?: string; unit?: string;
  computation?: string; values: string[]; currency?: string; paidAtHotel?: boolean;
}
export interface Charge {
  name: string; kind: 'FEE'|'TAX'; stayAmount?: number;
  includedInBase?: boolean; includedInStayTotal: boolean | 'unverified'; rules: FeeInformation[];
}
export type QuoteInclusion = 'included' | 'excluded' | 'unverified';
export interface CashQuote {
  currency: string; taxesIncluded: QuoteInclusion; feesIncluded: QuoteInclusion;
  feeInformation: FeeInformation[];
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
export interface RoomOption {
  code: string; name: string; description: string; currency: string;
  cashRefundable?: CashQuote; cashNonRefundable?: CashQuote; points?: PointsQuote; coverage?: string;
}

export interface HotelQuery {
  source: HotelSource; profile: string; destination: string; checkIn: string; checkOut: string; adults: number;
}
export interface HotelOption {
  code: string; name: string; address: string; brand: string; currency: string; availability: string;
  baseAmount?: number; amountAfterTax?: number; distanceKm?: number; rating?: number;
  priceBasis: 'unverified'; rooms?: RoomOption[]; roomsCapturedAt?: string; roomsCached?: boolean; roomsError?: string; roomsCoverage?: string; roomLink?: string; pointsChecked?:boolean; pointsError?:string;
}
export interface HotelResult {
  version: 4; query: HotelQuery; resolvedDestination?: string; capturedAt: string; hotels: HotelOption[];
  coverage: string; cached: boolean;
}
export type SessionState = 'authenticated' | 'signed-out' | 'unknown';
export interface RoomResult {rooms: RoomOption[]; pointsChecked: boolean; pointsError?: string; coverage?: string}
