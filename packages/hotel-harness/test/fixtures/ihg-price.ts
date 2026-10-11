import fs from 'node:fs';
import type { HotelQuery } from '../../src/types.js';
import type { IhgPriceResult,IhgRewardSummary } from '../../../browser-extension/src/hotel/providers/ihg/protocol.js';
// Actual reward fields captured from the native one-room/two-adult response on
// 2026-09-14. The surrounding room/cash fixture is synthetic regression data.
// No account identity, consent action or booking request is part of this fixture.
const observed=JSON.parse(fs.readFileSync(new URL('./ihg-points-cash-reward.json',import.meta.url),'utf8'));
export const ihgQuery:HotelQuery={source:'ihg',profile:'synthetic',destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points','cash_points']};
export function ihgPriceFixture():IhgPriceResult {
 const summary:IhgRewardSummary={status:'captured',rewardPlans:'1-9',rewardOffers:'1-9',correlated:'1-9',pointsOnly:'1-9',pointsCash:'1-9',options:'1-9',reasons:[],mixedDropped:false};
 return {kind:'hotel-ihg-prices-v1',status:'partial',phase:'completed',proof:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:{destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',adults:2,currency:'USD',payments:['cash','points','cash_points']},observedAt:Date.parse('2026-09-14T00:04:47Z'),resolvedDestination:'Miami',maxDistanceKm:48.28032,scanCoverage:{catalog:{hotels:1,matching:1,withinDistance:1,distanceUnknown:0,extent:'requested-radius',stopReason:'completed'},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed'},maxDistanceKm:48.28032},
  hotels:[{code:'TEST1',name:'Synthetic IHG hotel',brand:'Holiday Inn',address:'Miami',availability:'OPEN',distanceKm:null,rating:null,roomLink:'https://www.ihg.com/observed-room',
   quotes:[{roomCode:'KING',roomName:'1 King Standard',description:'',rateCode:'FLEX',rateName:'Best Flexible',averageNightlyBase:100,averageNightlyWithFees:100,averageNightlyWithTaxes:120,stayTotalWithTaxes:240,refundable:true,memberRate:false,cancellation:null,cancellationDeadline:null,charges:[{name:'Taxes',kind:'TAX',stayAmount:40,includedInBase:false,rules:[]}]}],
   rewards:{summary,fees:[{name:'Resort facilities fee',description:'Reward applicability has not been verified',values:['25'],currency:'USD',frequency:'PER_NIGHT',unit:null,computation:null,paidAtHotel:null}],offers:[{roomCode:'KING',roomName:'1 King Standard',description:'',rateCode:'IVANI',rateName:'REWARD NIGHTS',refundable:observed.isRefundable,cancellation:observed.cancellation.description,cancellationDeadline:observed.cancellation.deadline?.dateTime??null,pointsOnly:structuredClone(observed.rewardNights.pointsOnly),pointsCash:{...structuredClone(observed.rewardNights.pointsCash),invalid:false}}]}}],paymentCoverage:{cash:{status:'available',detail:null},points:{status:'unverified',detail:null},cash_points:{status:'unverified',detail:null}},accountStage:null};
}
