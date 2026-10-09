import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyIhgPriceResult,fallbackIhgPriceRewards,ihgOffersPagePhases,ihgPricePhases,ihgPriceCashLimit,ihgPriceResponseLimit,ihgPriceRewardLimit,ihgPriceVersion,ihgPriceResultMatchesRequest,validIhgPriceRequest,validIhgPriceRewards,validIhgPricedHotel,type IhgPriceRequest,type IhgPriceResult,type IhgRewardSummary} from '../src/hotel/providers/ihg/protocol.js';

const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const request:IhgPriceRequest={source:'ihg',profile:'synthetic',action:'search-prices-v1',expected,query:{destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2,currency:'USD',payments:['cash','points']},scanLimit:1,name:null,brand:'Holiday Inn'};
const absent:IhgRewardSummary={status:'absent',rewardPlans:'none',rewardOffers:'none',correlated:'none',pointsOnly:'none',pointsCash:'none',options:'none',reasons:[],mixedDropped:false};
const hotel={rewards:{summary:absent,offers:[],fees:[]},code:'TEST1',name:'Holiday Inn Synthetic',address:'1 Test Street',brand:'Holiday Inn',availability:'OPEN',distanceKm:1.2,rating:4.5,roomLink:'https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=TEST1',quotes:[{roomCode:'KING',roomName:'1 King Standard',description:'Room only',rateCode:'FLEX',rateName:'Best Flexible',refundable:true,memberRate:true,cancellation:'Cancel before arrival.',cancellationDeadline:'2099-11-22T18:00:00',averageNightlyBase:100,averageNightlyWithFees:110,averageNightlyWithTaxes:120,stayTotalWithTaxes:360,charges:[{name:'Destination fee',kind:'FEE' as const,stayAmount:30,includedInBase:false,rules:[{name:'Destination fee',description:'USD 10 per night',frequency:'PER_NIGHT',unit:'PER_ROOM',computation:'FLAT',values:['10'],currency:'USD' as const,paidAtHotel:true}]}]}]};
const native:IhgPriceResult={kind:'hotel-ihg-prices-v1',status:'partial',phase:'completed',proof:expected,query:request.query,observedAt:Date.now(),resolvedDestination:'Synthetic City, Test Region',hotels:[hotel],candidateHotels:2,scannedHotels:1,scanLimit:1,paymentCoverage:{cash:{status:'available',detail:null},points:{status:'unverified',detail:'IHG Reward Night data was not captured (absent).'},cash_points:{status:'not-requested',detail:null}},accountStage:null,rewardSummary:absent};
assert.equal(ihgPriceResultMatchesRequest(native,request),true);

test('IHG price results allowlist each separated offers projection phase and reject unknown ones',()=>{
 const gates=['currency-absent','currency-unsupported',...['products','rate-plans','offers'].flatMap(list=>['absent','type','limit'].map(kind=>list+'-'+kind))].map(gate=>'offers-projection-'+gate);
 for(const phase of ihgOffersPagePhases)assert.ok((ihgPricePhases as readonly string[]).includes(phase),phase);
 for(const phase of gates){
  assert.ok((ihgOffersPagePhases as readonly string[]).includes(phase),phase);
  for(const status of ['site-changed','query-unverified'] as const)assert.equal(ihgPriceResultMatchesRequest(emptyIhgPriceResult(request,status,phase as any),request),true,phase+status);
 }
 for(const phase of ['offers-projection-products','offers-projection-currency','offers-projection-offers-missing','offers-projection-',"offers-projection-USD",'api_key=PRIVATE'])assert.equal(ihgPriceResultMatchesRequest(emptyIhgPriceResult(request,'site-changed',phase as any),request),false,phase);
});

test('closed IHG request and normalized result accept any closed payment subset, scan one, exact proofs and bounded fields',()=>{
 assert.equal(validIhgPriceRequest(request),true);
 for(const payments of [['cash'],['points'],['cash_points'],['points','cash_points'],['cash','points','cash_points']])assert.equal(validIhgPriceRequest({...request,query:{...request.query,payments}}),true,payments.join());
 for(const bad of [{...request,scanLimit:2},{...request,extra:true},{...request,query:{...request.query,payments:[]}},{...request,query:{...request.query,payments:['points','points']}},{...request,query:{...request.query,payments:['miles']}},{...request,query:{...request.query,adults:5}},{...request,query:{...request.query,currency:'EUR'}}])assert.equal(validIhgPriceRequest(bad),false,JSON.stringify(bad));
 const result=structuredClone(native);assert.equal(result.status,'partial');assert.equal(result.phase,'completed');assert.equal(result.hotels.length,1);assert.equal(result.paymentCoverage.cash.status,'available');assert.equal(result.paymentCoverage.points.status,'unverified');assert.match(result.paymentCoverage.points.detail??'',/not captured \(absent\)/);assert.deepEqual(result.rewardSummary,absent);assert.equal(ihgPriceResultMatchesRequest(result,request),true);
 for(const mutate of [(v:any)=>v.hotels[0].quotes[0].stayTotalWithTaxes=361,(v:any)=>v.hotels[0].quotes[0].charges[0].secret='PRIVATE',(v:any)=>v.hotels[0].roomLink='https://other.example/',(v:any)=>v.paymentCoverage.points.status='available',(v:any)=>v.proof.identityDigest='c'.repeat(64),(v:any)=>v.scanLimit=2]){const copy=structuredClone(result);mutate(copy);assert.equal(ihgPriceResultMatchesRequest(copy,request),false);}
});

test('malformed wire results cannot publish price data',()=>{
 for(const mutate of [(value:any)=>value.secret='PRIVATE',(value:any)=>value.candidateHotels=0,(value:any)=>value.hotels[0].quotes[0].averageNightlyWithTaxes=Infinity]){const copy=structuredClone(native);mutate(copy);assert.equal(ihgPriceResultMatchesRequest(copy,request),false);}
 const largerCatalog={...native,candidateHotels:3};assert.equal(largerCatalog.scannedHotels,1);assert.equal(ihgPriceResultMatchesRequest(largerCatalog,request),true);
 const pending=emptyIhgPriceResult(request);assert.equal(pending.status,'migration-pending');assert.equal(ihgPriceResultMatchesRequest(pending,request),true);
});

// v19 reward part, payment-only coverage and the 192 + 96 = 288 KiB (320 KiB total) budget.
const nights=(points:number)=>['2099-11-23','2099-11-24','2099-11-25'].map(stayDate=>({stayDate,points}));
const captured:IhgRewardSummary={...absent,status:'captured',rewardPlans:'1-9',rewardOffers:'1-9',correlated:'1-9',pointsOnly:'1-9',pointsCash:'1-9',options:'1-9'};
const option={depositId:'PCVR02',currency:'USD' as const,totalPoints:54000,averageDailyPoints:18000,daily:nights(18000),totalCash:57,averageDailyCash:19,totalPointsPurchased:6000,totalPointsRedeemed:60000,consent:'Purchase points toward this Reward Night.'};
const offer={roomCode:'KING',roomName:'1 King Standard',description:'Room only',rateCode:'IVANI',rateName:'Reward Night',refundable:true,cancellation:'Cancel before arrival.',cancellationDeadline:null,pointsOnly:{totalPoints:60000,averageDailyPoints:20000,daily:nights(20000)},pointsCash:{nonRefundable:'This point purchase fee is non-refundable.',options:[option],invalid:false}};
const mixedRequest:IhgPriceRequest={...request,query:{...request.query,payments:['points','cash_points']}};

test('v19 constants keep the cash budget and add a separate reward budget under the 320 KiB total',()=>{
 assert.equal(ihgPriceVersion,25);assert.equal(ihgPriceCashLimit,192*1024);assert.equal(ihgPriceRewardLimit,96*1024);assert.equal(ihgPriceResponseLimit,320*1024);
 assert.ok(ihgPriceCashLimit+ihgPriceRewardLimit+32*1024===ihgPriceResponseLimit,'32 KiB remain for the envelope and the summary copy');
});

test('reward part validates shape, request consistency and its own budget; arithmetic is left to the harness',()=>{
 const good={summary:captured,offers:[offer],fees:[]};assert.equal(validIhgPriceRewards(good,mixedRequest),true);
 // Unrequested rewards are always not-requested; requested rewards never are.
 assert.equal(validIhgPriceRewards(fallbackIhgPriceRewards({...request,query:{...request.query,payments:['cash']}}),{...request,query:{...request.query,payments:['cash']}}),true);
 assert.equal(validIhgPriceRewards(good,{...request,query:{...request.query,payments:['cash']}}),false);
 assert.equal(validIhgPriceRewards({...good,summary:{...captured,status:'not-requested'}},mixedRequest),false);
 // Points & Cash data only when requested and not budget-dropped.
 assert.equal(validIhgPriceRewards(good,request),false);assert.equal(validIhgPriceRewards({...good,offers:[{...offer,pointsCash:null}]},request),true);
 assert.equal(validIhgPriceRewards({...good,summary:{...captured,mixedDropped:true}},mixedRequest),false);
 for(const bad of [
  {...good,summary:{...captured,status:'absent'}},{...good,offers:[]},{...good,offers:[{...offer,secret:'PRIVATE'}]},{...good,offers:[{...offer,pointsOnly:{...offer.pointsOnly,daily:nights(1).slice(1)}}]},
  {...good,offers:[{...offer,pointsOnly:{...offer.pointsOnly,daily:[{stayDate:'2099-11-24',points:1},...nights(1).slice(1)]}}]},{...good,offers:[{...offer,pointsCash:{...offer.pointsCash,options:[{...option,currency:'EUR'}]}}]},
  {...good,offers:[{...offer,pointsCash:{...offer.pointsCash,options:[{...option,depositId:'bad id'}]}}]},{...good,offers:[{...offer,pointsCash:{nonRefundable:null,options:[option],invalid:true}}]},
  {...good,offers:Array.from({length:21},()=>offer)},{...good,summary:{...captured,reasons:['text','room']}},{...good,offers:[{...offer,pointsCash:{...offer.pointsCash,options:[{...option,consent:'x'.repeat(8193)}]}}]},
 ])assert.equal(validIhgPriceRewards(bad,mixedRequest),false,JSON.stringify(bad).slice(0,160));
 // Arithmetic is not checked here: an inconsistent total still passes to the harness.
 assert.equal(validIhgPriceRewards({...good,offers:[{...offer,pointsOnly:{...offer.pointsOnly,totalPoints:1}}]},mixedRequest),true);
 // Over 96 KiB of reward data is refused as a whole.
 const big={...good,offers:Array.from({length:20},(_,index)=>({...offer,rateCode:'R'+index,pointsCash:{...offer.pointsCash,options:Array.from({length:20},(__,item)=>({...option,depositId:'D'+item,consent:'x'.repeat(400)}))}}))};
 assert.ok(new TextEncoder().encode(JSON.stringify(big)).byteLength>ihgPriceRewardLimit);assert.equal(validIhgPriceRewards(big,mixedRequest),false);
});

test('payment-only results: reward-only hotels are partial, cash is not-requested, rewards are never available',()=>{
 const rewardHotel={...hotel,quotes:[],rewards:{summary:captured,offers:[offer],fees:[]}};
 const result:IhgPriceResult={...native,query:mixedRequest.query,hotels:[rewardHotel],rewardSummary:captured,paymentCoverage:{cash:{status:'not-requested',detail:null},points:{status:'unverified',detail:'IHG Reward Night data was captured; points are shown only after validation.'},cash_points:{status:'unverified',detail:'IHG Reward Night data was captured; points are shown only after validation.'}}};
 assert.equal(result.status,'partial');assert.equal(result.paymentCoverage.cash.status,'not-requested');assert.equal(result.paymentCoverage.points.status,'unverified');assert.equal(ihgPriceResultMatchesRequest(result,mixedRequest),true);
 for(const mutate of [(v:any)=>v.paymentCoverage.points.status='available',(v:any)=>v.paymentCoverage.cash_points.status='available',(v:any)=>v.status='complete',(v:any)=>v.rewardSummary=absent,(v:any)=>v.hotels[0].quotes=hotel.quotes]){const copy=structuredClone(result);mutate(copy);assert.equal(ihgPriceResultMatchesRequest(copy,mixedRequest),false);}
 // A hotel with neither cash quotes nor captured rewards is not a priced hotel.
 assert.equal(validIhgPricedHotel({...rewardHotel,rewards:{summary:absent,offers:[],fees:[]}},mixedRequest),false);
 // Cash requested but absent beside captured rewards: cash is unverified, never available.
 const both:IhgPriceRequest={...request,query:{...request.query,payments:['cash','points']}};
 const noCash:IhgPriceResult={...result,query:both.query,hotels:[{...rewardHotel,rewards:{summary:captured,offers:[{...offer,pointsCash:null}],fees:[]}}],paymentCoverage:{cash:{status:'unverified',detail:'IHG returned no verified room-only cash quote for this property.'},points:result.paymentCoverage.points,cash_points:{status:'not-requested',detail:null}}};
 assert.equal(noCash.status,'partial');assert.equal(noCash.paymentCoverage.cash.status,'unverified');assert.equal(ihgPriceResultMatchesRequest(noCash,both),true);
});

test('a failure carries a reward summary only for an unavailable reward request',()=>{
 const unavailable={...emptyIhgPriceResult(mixedRequest,'pricing-unavailable','offers-definitions'),rewardSummary:{...absent,status:'uncorrelated' as const,reasons:['occupancy' as const]}};
 assert.equal(ihgPriceResultMatchesRequest(unavailable,mixedRequest),true);
 assert.equal(ihgPriceResultMatchesRequest({...unavailable,status:'site-changed'},mixedRequest),false);
 assert.equal(ihgPriceResultMatchesRequest({...unavailable,rewardSummary:captured},mixedRequest),false);
 const cashOnly={...request,query:{...request.query,payments:['cash' as const]}};assert.equal(ihgPriceResultMatchesRequest({...emptyIhgPriceResult(cashOnly,'pricing-unavailable','offers-definitions'),rewardSummary:absent},cashOnly),false);
});

test('a cash-heavy result valid under v18 192 KiB stays valid beside the full reward budget',()=>{
 const quote=hotel.quotes[0];assert.ok(quote,'synthetic cash quote');
 const heavy=Array.from({length:20},(_,index)=>({...quote,rateCode:'R'+index,cancellation:'c'.repeat(4000),description:'d'.repeat(4000)}));
 const cashHotel={...hotel,quotes:heavy,rewards:{summary:absent,offers:[],fees:[]}};const {rewards:_,...cashPart}=cashHotel;
 const cashBytes=new TextEncoder().encode(JSON.stringify(cashPart)).byteLength;assert.ok(cashBytes>150*1024&&cashBytes<=ihgPriceCashLimit,String(cashBytes));
 assert.equal(validIhgPricedHotel(cashHotel,request),true);
 const options=Array.from({length:20},(_,item)=>({...option,depositId:'D'+item,consent:'x'.repeat(200)}));
 const rewards={summary:captured,offers:Array.from({length:8},(_,index)=>({...offer,rateCode:'R'+index,pointsCash:{...offer.pointsCash,options}})),fees:[]};
 assert.ok(new TextEncoder().encode(JSON.stringify(rewards)).byteLength<=ihgPriceRewardLimit);
 const all:IhgPriceRequest={...request,query:{...request.query,payments:['cash','points','cash_points']}};
 const result:IhgPriceResult={...native,query:all.query,hotels:[{...cashHotel,rewards}],rewardSummary:captured,paymentCoverage:{cash:native.paymentCoverage.cash,points:{status:'unverified',detail:null},cash_points:{status:'unverified',detail:null}}};assert.equal(result.status,'partial');assert.deepEqual(result.hotels[0]?.quotes,heavy);assert.equal(ihgPriceResultMatchesRequest(result,all),true);
 // Under v18 the whole 250+ KiB result would have exceeded the old 192 KiB cap.
 assert.ok(new TextEncoder().encode(JSON.stringify(result)).byteLength>192*1024);
 // A cash part over 192 KiB is still refused exactly as in v18, whatever the rewards.
 const rule={name:'Destination fee',description:'r'.repeat(1000),frequency:null,unit:null,computation:null,values:[],currency:null,paidAtHotel:null};
 const over=heavy.map(item=>({...item,charges:[{name:'Destination fee',kind:'FEE' as const,stayAmount:0,includedInBase:true,rules:Array.from({length:2},()=>rule)}]}));
 const overPart={...cashPart,quotes:over};assert.ok(new TextEncoder().encode(JSON.stringify(overPart)).byteLength>ihgPriceCashLimit);
 assert.equal(validIhgPricedHotel({...overPart,rewards:cashHotel.rewards},request),false);
});

test('name correlation matches the normalized brand plus property name',()=>{
 const brandedRequest={...request,name:'Holiday Inn',brand:null};
 const result:IhgPriceResult={...native,hotels:[{...hotel,name:'Synthetic'}]};
 assert.equal(result.status,'partial');assert.equal(result.hotels[0]?.name,'Synthetic');assert.equal(ihgPriceResultMatchesRequest(result,brandedRequest),true);
});

test('v23 account stages are accepted only for account-check failures in the two account phases',()=>{
 const stamp=(status:Parameters<typeof emptyIhgPriceResult>[1],phase:Parameters<typeof emptyIhgPriceResult>[2],accountStage:unknown)=>({...emptyIhgPriceResult(request,status,phase),accountStage});
 const accountStatuses=['signed-out','identity-mismatch','timeout','access-denied','challenge','network-error','site-changed'] as const;
 for(const status of accountStatuses)for(const phase of ['initial-account','final-account'] as const){
  assert.equal(ihgPriceResultMatchesRequest(stamp(status,phase,'ihg-controls-unavailable'),request),true,status+' '+phase);
  assert.equal(ihgPriceResultMatchesRequest(stamp(status,phase,null),request),true,status+' '+phase+' null');
  for(const bad of ['PRIVATE','ihg-unknown-stage','',1])assert.equal(ihgPriceResultMatchesRequest(stamp(status,phase,bad),request),false,status+' '+phase+' '+String(bad));
 }
 // Other phases never carry a stage, even for the same statuses.
 for(const status of accountStatuses)for(const phase of ['initialization','redirect','offers','cleanup'] as const)
  assert.equal(ihgPriceResultMatchesRequest(stamp(status,phase,'ihg-controls-unavailable'),request),false,status+' '+phase);
 // Other statuses never carry a stage, even in an account phase.
 for(const status of ['cancelled','cleanup-failed','permission-required','browser-required','rate-limited','query-unverified','pricing-unavailable','migration-pending'] as const)for(const phase of ['initial-account','final-account'] as const)
  assert.equal(ihgPriceResultMatchesRequest(stamp(status,phase,'ihg-controls-unavailable'),request),false,status+' '+phase);
});
