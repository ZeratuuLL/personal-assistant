import type { Charge,FeeInformation,QuoteInclusion } from '../../types.js';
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
