import type {HyattRoomQuotesRequest,HyattRoomQuotesResult,HyattRoomQuoteSummary} from '../../../browser-extension/src/hotel/hyatt-room-quotes-protocol.js';
import type {HyattRoomSeedPlan} from '../../../browser-extension/src/hotel/hyatt-room-seed-protocol.js';

export function readyHyattRoomQuotes(request:HyattRoomQuotesRequest):HyattRoomQuotesResult {
 const q=request.query,nights=(Date.parse(q.checkOut)-Date.parse(q.checkIn))/86400000;
 assert.equal(q.payments.length,1,'Synthetic room lists require a single-payment request');
 const filter=new URL(hyattRoomQuotesUrl(q)).searchParams.get('rateFilter'),isCash=filter==='standard',roomCode=isCash?'KING':'TWIN';
 assert.equal(q.payments[0],isCash?'cash':'points');
 const cash=(id:string,rate:number,policy:string):HyattRoomSeedPlan=>({id,name:id==='FLEX'?'Standard Flexible':'Advance Purchase',ratePlanCategory:'CASH',rateFlags:[],rate,points:null,rateAfterTax:null,paymentDescription:'Pay at hotel',penaltyDescription:policy,ratePlanDescription:'Public room rate',guaranteeType:null,ratePlanType:null,mealPlan:'ROOM_ONLY',rateFee:null});
 // Provider standard and woh responses are separate categories; room products
 // deliberately differ so combined orchestration cannot assume equivalence.
 const plans:HyattRoomSeedPlan[]=isCash?[cash('FLEX',100,'Cancel by 11:59 PM hotel time two days before arrival.'),cash('PREPAY',90,'NO REFUND')]:[{...cash('AWARD',0,'Cancel by 11:59 PM hotel time two days before arrival.'),name:'Standard Room Free Night',ratePlanCategory:'POINTS',rate:null,points:21000,mealPlan:null}];
 const summary=(plan:HyattRoomSeedPlan):HyattRoomQuoteSummary=>{
  const isCash=plan.ratePlanCategory==='CASH',rate=plan.rate!;
  return {currencyCode:isCash?'USD':null,hotelCurrencyCode:isCash?'USD':null,ratePlanCategory:isCash?'CASH':'POINTS',rateChanged:null,flagsScreened:true,
   nightly:Array.from({length:nights},(_,i)=>({date:new Date(Date.parse(q.checkIn)+i*86400000).toISOString().slice(0,10),rate:isCash?rate:null,points:isCash?null:21000})),
   totalBeforeTax:isCash?rate*nights:null,totalTax:isCash?rate*nights/10:null,totalAfterTax:isCash?rate*nights*1.1:null,totalPoints:isCash?null:21000*nights,
   taxes:isCash?[{label:'State and local taxes / fees',amount:rate*nights/10}]:[],mandatoryChargeCompleteness:'unknown',responseIdentity:'unverified',responseQueryEcho:'unverified'};
 };
 return {kind:'hyatt-room-quotes-v1',source:'hyatt',profile:request.profile,query:structuredClone(q),status:'ready',cleanupComplete:true,page:{state:'ready',
  list:{state:'ready',contextStatus:'matched',shape:'flattened-map',context:{spiritCode:q.spiritCode,name:'Example Hyatt South Beach',isFuelProperty:false,rootIsFuelProperty:false,checkinDate:q.checkIn,checkoutDate:q.checkOut,numRooms:q.rooms??1,numAdults:q.adults,numChildren:0,rateFilter:q.payments.includes('points')?'woh':'standard',currencyCode:'USD',hotelCurrencyCode:'USD',allInPricing:null,includeAllTaxesAndFees:null},
   rooms:[{code:roomCode,currencyCode:'USD',title:isCash?'1 King Bed':'2 Twin Beds',plansShape:'array',plans}],counts:{roomKeys:1,plansSeen:plans.length,rejectedPlans:0,truncatedRooms:0,truncatedPlans:0},truncated:false,
   native:{attempted:true,outcome:'observed',httpStatus:200,contentType:'json',receivedBytes:4096,requestCorrelation:'matched',responseQueryEcho:'unverified'},
   interpretation:{units:'unverified',taxesFees:'unverified',cancellation:'unverified',mealInclusion:'unverified',account:'unverified'}},selectedRoom:roomCode,
  quotes:plans.map(plan=>({roomCode,planId:plan.id!,payment:plan.ratePlanCategory==='CASH'?'cash':'points',summaryStatus:'observed',summary:summary(plan)})),
  coverage:{summariesSelected:plans.length,summariesAttempted:plans.length,summariesSucceeded:plans.length,summariesFailed:0,truncated:false},unsupported:{multiroom:'identical-rooms-only',mixed:'untested'},eligibility:'unverified'}};
}

export function emptyHyattRoomSelection(request:HyattRoomQuotesRequest):HyattRoomQuotesResult {
 const response=readyHyattRoomQuotes(request),page=response.page!,list=page.list!;
 page.selectedRoom=null;page.quotes=[];page.coverage={summariesSelected:0,summariesAttempted:0,summariesSucceeded:0,summariesFailed:0,truncated:false};
 list.rooms=[];list.shape='empty';list.counts={roomKeys:0,plansSeen:0,rejectedPlans:0,truncatedRooms:0,truncatedPlans:0};list.native!.outcome='observed-empty';
 return response;
}

// Adversarial woh result: only native mixed award plans are present. The current
// pure-points stage cannot select them and must not claim the hotel is sold out.
export function mixedOnlyHyattRoomSelection(request:HyattRoomQuotesRequest):HyattRoomQuotesResult {
 assert.deepEqual(request.query.payments,['points']);const response=readyHyattRoomQuotes(request),page=response.page!;
 page.list!.rooms[0]!.plans[0]!.ratePlanCategory='POINTS_CASH';page.list!.rooms[0]!.plans[0]!.rate=50;
 page.selectedRoom=null;page.quotes=[];page.coverage={summariesSelected:0,summariesAttempted:0,summariesSucceeded:0,summariesFailed:0,truncated:false};return response;
}
import assert from 'node:assert/strict';
import {hyattRoomQuotesUrl} from '../../../browser-extension/src/hotel/hyatt-room-quotes-protocol.js';
