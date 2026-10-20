import { offerEvidenceHooks } from '../src/provider-definitions.js';
import {validateMarriottOffer} from '../src/providers/marriott/evidence.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import type {MarriottRoomEvidence,MarriottRoomPointsEvidence} from '../../browser-extension/src/hotel/providers/marriott/protocol.js';
import {parseMarriottRoomOffers,parseMarriottRoomPoints,marriottPoints,marriottCancellationText,marriottRoomCode,marriottUsdCents} from '../src/providers/marriott/room-offers.js';
import {validateOffer as validateCommonOffer,renderOffer,offerEligibility} from '../src/offers.js';
import {HotelError} from '../src/errors.js';
import type {HotelOffer,HotelQuery} from '../src/types.js';
import {observedRoomName,observedRoomRows,observedAloftRoomName,observedAloftRoomRows,observedAloftOmitted,observedRewardRoomName,observedRewardRoomRows} from './marriott-room-rows.fixture.js';

function validateOffer(offer:HotelOffer,query:HotelQuery):void {validateCommonOffer(offer,query);validateMarriottOffer(offer,query);}
const q:HotelQuery={source:'marriott',profile:'personal',destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
const evidence=(rows:readonly string[]=observedRoomRows,extra:Partial<MarriottRoomEvidence>={}):MarriottRoomEvidence=>({name:observedRoomName,taxes:'shown',year:'cash-search',change:'changed',rows:[...rows],omitted:0,observedAt:Date.now(),...extra});
const flexible=(title:string,audience:string,total:string,badge=false)=>[title,...(badge?['Most Popular']:[]),'Free cancellation before or on Nov 21, 2026','Taxes and all fees included',audience,String(Math.floor(Number(total.replace(/,/g,''))/3)),'USD Avg / Night',total+' Total Per Room','Select'];
const preface=[observedRoomName,'Room Details','Rates from','268','USD Avg / Night','805 Total Per Room','Taxes and all fees included','Hide Rates'];

test('the observed room card yields exactly the two displayed flexible stay totals and skips four other plans',()=>{
 const out=parseMarriottRoomOffers(evidence(),q);
 assert.deepEqual(out,{status:'parsed',room:observedRoomName,roomCode:marriottRoomCode(observedRoomName),skipped:4,rates:[
  {title:'Flexible Rate',audience:'Member Rate',total:948,cancellation:'Free cancellation before or on Nov 21, 2026',deadline:'2026-11-21'},
  {title:'Stay Longer and Save',audience:'Member Rate',total:805,cancellation:'Free cancellation before or on Nov 21, 2026',deadline:'2026-11-21'}]});
 // The headline "Rates from 268 / 805" preface is never a rate, and 805 is the displayed total, not 268 × 3.
 assert.notEqual(268*3,805);
});
test('only validated, complete, named and changed card text is read',()=>{
 for(const [room,reason] of [
  [evidence(undefined,{name:null}),'room-unnamed'],
  [evidence(undefined,{omitted:1}),'rows-incomplete'],
  [evidence(undefined,{change:'unchanged'}),'rows-incomplete'],
  [evidence(observedRoomRows.slice(0,-1)),'rows-incomplete'],
  [evidence(['Other room',...observedRoomRows.slice(1)]),'preface-mismatch'],
  [evidence(observedRoomRows.filter(row=>row!=='Hide Rates')),'preface-mismatch'],
  [evidence([...preface,'Hide Rates',...flexible('Flexible Rate','Member Rate','948')]),'preface-mismatch'],
  [evidence([...preface]),'rows-incomplete']] as const)
  assert.deepEqual(parseMarriottRoomOffers(room,q),{status:'unparsed',reason,skipped:0},JSON.stringify(room.rows.slice(0,3)));
});
test('a plan whose tail is not exactly fee statement, audience, nightly, unit, total and Select stops the parse',()=>{
 const good=flexible('Flexible Rate','Member Rate','948');
 const variants=[
  good.map(row=>row==='Taxes and all fees included'?'Taxes and fees not included':row),
  good.map(row=>row==='USD Avg / Night'?'EUR Avg / Night':row),
  good.map(row=>row==='948 Total Per Room'?'948 Total':row),
  good.map(row=>row==='948 Total Per Room'?'948.5 Total Per Room':row),
  good.map(row=>row==='948 Total Per Room'?'9,48 Total Per Room':row),
  good.map(row=>row==='948 Total Per Room'?'0 Total Per Room':row),
  good.map(row=>row==='Member Rate'?'Corporate Rate':row),
  good.map(row=>row==='316'?'250':row),
  good.slice(2)];
 for(const segment of variants)assert.deepEqual(parseMarriottRoomOffers(evidence([...preface,...segment]),q),{status:'unparsed',reason:'segment-shape',skipped:0},segment.join('|'));
 // Nightly guard tolerates the observed whole-dollar display (854 / 3 shown as 284) and never changes the total.
 const truncated=good.map(row=>row==='316'?'315':row==='948 Total Per Room'?'947.99 Total Per Room':row);
 const out=parseMarriottRoomOffers(evidence([...preface,...truncated]),q);assert.equal(out.status,'parsed');if(out.status==='parsed')assert.equal(out.rates[0]!.total,947.99);
});
test('unknown, prepay, package and late or impossible policy heads are skipped truthfully, never reinterpreted',()=>{
 const skipped=[
  ['Prepay Non Refundable','Prepay in full, non-refundable if cancelled more than 1 day after booking','Taxes and all fees included','Member Rate','284','USD Avg / Night','854 Total Per Room','Select'],
  flexible('Stay for Breakfast','Package Rate','1,307'),
  ['Flexible Rate','Free cancellation before or on Nov 24, 2026','Taxes and all fees included','Member Rate','316','USD Avg / Night','948 Total Per Room','Select'],
  ['Flexible Rate','Free cancellation before or on Nov 31, 2026','Taxes and all fees included','Member Rate','316','USD Avg / Night','948 Total Per Room','Select'],
  ['Flexible Rate','Free cancellation before or on Nov 21','Taxes and all fees included','Member Rate','316','USD Avg / Night','948 Total Per Room','Select'],
  ['Flexible Rate','Free cancellation before or on Nov 21, 2026','Includes breakfast','Taxes and all fees included','Member Rate','316','USD Avg / Night','948 Total Per Room','Select']];
 assert.deepEqual(parseMarriottRoomOffers(evidence([...preface,...skipped.flat()]),q),{status:'unparsed',reason:'no-flexible-rate',skipped:skipped.length});
 // Non-member flexible rates are rates too; each plan carries its own fee line, audience and policy.
 const out=parseMarriottRoomOffers(evidence([...preface,...flexible('Flexible Rate','Non-Member Rate','1,005',true),...skipped[0]!]),q);
 assert.deepEqual(out,{status:'parsed',room:observedRoomName,roomCode:marriottRoomCode(observedRoomName),skipped:1,rates:[{title:'Flexible Rate',audience:'Non-Member Rate',total:1005,cancellation:'Free cancellation before or on Nov 21, 2026',deadline:'2026-11-21'}]});
});
test('money and date grammar are strict',()=>{
 assert.deepEqual(['948','1,104','1104','805.50','12,345.67'].map(marriottUsdCents),[94800,110400,110400,80550,1234567]);
 for(const bad of ['0','-5','1,10','01','948.5','948.505','$948','948 ','1e3','100,001'])assert.equal(marriottUsdCents(bad),null,bad);
 assert.equal(marriottCancellationText('2026-11-21'),'Free cancellation before or on Nov 21, 2026');
 for(const bad of ['2026-11-31','2026-02-29','2026-1-21','2026-11-21T00:00:00Z'])assert.equal(marriottCancellationText(bad),null,bad);
});

const timedPolicy='Free cancellation before 05:59 PM hotel time on Sat, 21 Nov, 2026';
test('the observed Aloft rows: truncated as captured they are incomplete; their whole plans yield the two hotel-local flexible totals',()=>{
 const aloft=(rows:readonly string[],omitted:number)=>evidence(rows,{name:observedAloftRoomName,omitted});
 // As observed under the former 60-row cap: 26 rows omitted and the last plan unclosed.
 assert.deepEqual(parseMarriottRoomOffers(aloft(observedAloftRoomRows,observedAloftOmitted),q),{status:'unparsed',reason:'rows-incomplete',skipped:0});
 // Synthetic closure: the observed rows up to the last complete plan, treated as a whole card.
 const whole=observedAloftRoomRows.slice(0,observedAloftRoomRows.lastIndexOf('Select')+1);
 assert.deepEqual(parseMarriottRoomOffers(aloft(whole,0),q),{status:'parsed',room:observedAloftRoomName,roomCode:marriottRoomCode(observedAloftRoomName),skipped:4,rates:[
  {title:'Stay 3 and Save',audience:'Member Rate',total:610,cancellation:timedPolicy,deadline:'2026-11-21T17:59'},
  {title:'Flexible Rate',audience:'Member Rate',total:627,cancellation:timedPolicy,deadline:'2026-11-21T17:59'}]});
 // The two observed prepay plans carry an earlier "Free cancellation" line; their titles
 // still keep them out, as do two package-style heads with an extra inclusion line.
});
test('hotel-local cutoffs: strict 12-hour time, weekday, padding and calendar; no offset; date never after check-in',()=>{
 // Synthetic plans, varying only the policy line of the observed Aloft "Flexible Rate" shape.
 const plan=(policy:string,title='Flexible Rate')=>[title,policy,'Taxes and all fees included','Member Rate','209','USD Avg / Night','627 Total Per Room','Select'];
 const parse=(...policies:string[])=>parseMarriottRoomOffers(evidence([...preface,...policies.flatMap(p=>plan(p))]),q);
 for(const [policy,deadline] of [
  ['Free cancellation before 12:00 AM hotel time on Sun, 01 Nov, 2026','2026-11-01T00:00'],['Free cancellation before 12:30 PM hotel time on Sun, 01 Nov, 2026','2026-11-01T12:30'],
  ['Free cancellation before 11:59 PM hotel time on Mon, 23 Nov, 2026','2026-11-23T23:59'],['Free cancellation before 01:05 AM hotel time on Tue, 06 Oct, 2026','2026-10-06T01:05']] as const){
  const out=parse(policy);assert.equal(out.status,'parsed',policy);if(out.status==='parsed')assert.deepEqual(out.rates[0],{title:'Flexible Rate',audience:'Member Rate',total:627,cancellation:policy,deadline});
  assert.equal(marriottCancellationText(deadline),policy);
 }
 const bad=['Free cancellation before 05:59 PM hotel time on Sun, 21 Nov, 2026','Free cancellation before 05:59 PM hotel time on Mon, 31 Nov, 2026','Free cancellation before 05:59 PM hotel time on Sat, 21 Nov, 2026 GMT',
  'Free cancellation before 05:59 PM hotel time on Sat, 21 Nov 2026','Free cancellation before 5:59 PM hotel time on Sat, 21 Nov, 2026','Free cancellation before 13:00 PM hotel time on Sat, 21 Nov, 2026',
  'Free cancellation before 00:30 AM hotel time on Sat, 21 Nov, 2026','Free cancellation before 05:60 PM hotel time on Sat, 21 Nov, 2026','Free cancellation before 05:59 pm hotel time on Sat, 21 Nov, 2026',
  'Free cancellation before 17:59 hotel time on Sat, 21 Nov, 2026','Free cancellation before 05:59 PM on Sat, 21 Nov, 2026','Free cancellation before 05:59 PM hotel time on Sat, 1 Nov, 2026',
  'Free cancellation before 05:59 PM hotel time on Tue, 24 Nov, 2026','Free cancellation before or on Nov 21, 2026 05:59 PM'];
 for(const policy of bad)assert.deepEqual(parse(policy),{status:'unparsed',reason:'no-flexible-rate',skipped:1},policy);
 // Prepay or non-refundable titles are never flexible, in either policy form.
 const restricted=[plan(timedPolicy,'Prepay Non-Refundable Non-Changeable'),plan('Free cancellation before or on Nov 21, 2026','Member Plan Ahead - Non Refundable'),plan(timedPolicy,'Nonrefundable Saver')];
 assert.deepEqual(parseMarriottRoomOffers(evidence([...preface,...restricted.flat()]),q),{status:'unparsed',reason:'no-flexible-rate',skipped:3});
 for(const bad of ['2026-11-21T24:00','2026-11-21T17:60','2026-11-21T17:59:00','2026-11-21T17:59Z','2026-11-21T17:59-05:00','2026-11-31T17:59','2026-11-21 17:59'])assert.equal(marriottCancellationText(bad),null,bad);
});

const roomOffer=(over:Partial<HotelOffer>={},query=q):HotelOffer=>({id:'marriott-x:room:'+marriottRoomCode(observedRoomName)+':0',payment:'cash',rateCode:'marriott-room-0-flexible-rate',rateName:'Flexible Rate',productLabel:'Room rate (Member Rate)',
 rooms:[{code:marriottRoomCode(observedRoomName),name:observedRoomName,quantity:1}],scope:{unit:'all_rooms_stay',occupancy:structuredClone(query.occupancy),checkIn:query.checkIn,checkOut:query.checkOut},
 cancellation:{refundable:true,description:'Free cancellation before or on Nov 21, 2026',deadline:'2026-11-21'},capturedAt:new Date().toISOString(),
 cash:{currency:'USD',amount:948,total:948,taxesIncluded:'included',feesIncluded:'included',mandatoryCharges:'verified',charges:[],feeInformation:[]},
 providerEvidence:{kind:'room-rate-total',totalLabel:'Total Per Room',feeStatement:'Taxes and all fees included',audienceLabel:'Member Rate'},...over});
const roomEvidence=(offer:HotelOffer)=>offer.providerEvidence as Extract<NonNullable<HotelOffer['providerEvidence']>,{kind:'room-rate-total'}>;
const rejected=(offer:HotelOffer,query=q)=>assert.throws(()=>validateOffer(offer,query),e=>e instanceof HotelError&&e.code==='SITE_CHANGED');
test('Marriott room offers pass only the exact Marriott room-total contract',()=>{
 for(const adults of [1,2,3]){const query={...q,occupancy:[{adults,childAges:[]}]};validateOffer(roomOffer({},query),query);}
 const base=roomOffer(),cash=base.cash!;
 for(const bad of [
  roomOffer({scope:{...base.scope,unit:'per_room_night'}}),roomOffer({cash:{...cash,total:947}}),roomOffer({cash:{...cash,mandatoryCharges:'unverified'}}),roomOffer({cash:{...cash,feesIncluded:'unverified'}}),
  roomOffer({cash:{...cash,amount:948.001,total:948.001}}),roomOffer({cash:{...cash,charges:[{name:'Tax',kind:'TAX',includedInStayTotal:true,rules:[]}]}}),
  roomOffer({cancellation:{refundable:false,description:base.cancellation.description,deadline:'2026-11-21'}}),roomOffer({cancellation:{refundable:true,description:'Free cancellation before or on Nov 20, 2026',deadline:'2026-11-21'}}),
  roomOffer({cancellation:{refundable:true,description:'Free cancellation before or on Nov 24, 2026',deadline:'2026-11-24'}}),roomOffer({cancellation:{refundable:true,description:base.cancellation.description}}),
  roomOffer({rooms:[{code:'room-000000000000',name:observedRoomName,quantity:1}]}),roomOffer({rooms:[{...base.rooms[0]!,quantity:2}]}),roomOffer({productLabel:'Room rate (Non-Member Rate)'}),
  roomOffer({providerEvidence:{...roomEvidence(base),audienceLabel:'Package Rate' as never}}),roomOffer({providerEvidence:{...roomEvidence(base),feeStatement:'Taxes included' as never}}),
  roomOffer({points:{program:'Marriott Bonvoy',amount:1}})])rejected(bad);
 for(const query of [{...q,source:'ihg' as const},{...q,occupancy:[{adults:4,childAges:[]}]},{...q,occupancy:[{adults:2,childAges:[5]}]},{...q,occupancy:[{adults:2,childAges:[]},{adults:2,childAges:[]}]}])rejected(roomOffer({},query),query);
});
test('a hotel-local cutoff passes the closed contract only when description and deadline agree, and renders as hotel local time',()=>{
 const timed=(cancellation:HotelOffer['cancellation'],over:Partial<HotelOffer>={})=>roomOffer({rateName:'Stay 3 and Save',cancellation,...over});
 const good=timed({refundable:true,description:timedPolicy,deadline:'2026-11-21T17:59'});validateOffer(good,q);
 // A cutoff on the check-in date itself is still before check-in.
 validateOffer(timed({refundable:true,description:'Free cancellation before 11:59 PM hotel time on Mon, 23 Nov, 2026',deadline:'2026-11-23T23:59'}),q);
 for(const bad of [
  timed({refundable:true,description:timedPolicy,deadline:'2026-11-21T17:58'}),timed({refundable:true,description:timedPolicy,deadline:'2026-11-21'}),
  timed({refundable:true,description:'Free cancellation before or on Nov 21, 2026',deadline:'2026-11-21T17:59'}),timed({refundable:true,description:timedPolicy,deadline:'2026-11-21T17:59:00'}),
  timed({refundable:true,description:timedPolicy,deadline:'2026-11-21T17:59-05:00'}),
  timed({refundable:true,description:'Free cancellation before 05:59 PM hotel time on Tue, 24 Nov, 2026',deadline:'2026-11-24T17:59'}),
  timed({refundable:true,description:timedPolicy,deadline:'2026-11-21T17:59'},{rateName:'Prepay Non-Refundable Non-Changeable'})])rejected(bad);
 const text=renderOffer(good,'',true,offerEvidenceHooks.marriott.present);
 assert.match(text,/^Guest room, 2 Double \| cash \| USD 948\.00 total with taxes\/fees \| refundable \| Stay 3 and Save \| cancel before 2026-11-21 17:59 hotel time/);
 assert.match(text,/Cancellation policy: Free cancellation before 05:59 PM hotel time on Sat, 21 Nov, 2026/);
 assert.match(text,/Cancellation cutoff is in hotel local time as displayed; the UTC offset is not stated\./);assert.doesNotMatch(text,/date only|cancel by/);
});
test('room offers render their provenance and use the displayed total for budgets',()=>{
 const text=renderOffer(roomOffer(),'',true,offerEvidenceHooks.marriott.present);
 assert.match(text,/^Guest room, 2 Double \| cash \| USD 948\.00 total with taxes\/fees \| refundable \| Flexible Rate \| cancel by 2026-11-21/);
 assert.match(text,/provider states "Taxes and all fees included"\. No tax or fee breakdown was shown\./);
 assert.match(text,/time of day and time zone are not stated/);assert.match(text,/Member Rate as displayed; rate audience and eligibility unverified/);
 assert.doesNotMatch(text,/parking/i);
 const budget={budgets:{cash:{max:900}}};
 assert.equal(offerEligibility(roomOffer(),budget),'over-budget');assert.equal(offerEligibility(roomOffer({cash:{...roomOffer().cash!,amount:805,total:805}}),budget),'eligible');
});

// Reward room points: the observed points-mode card (curated fixture) and its negatives.
const pq:HotelQuery={...q,payments:['cash','points']};
const reward=(rows:readonly string[]=observedRewardRoomRows,extra:Partial<MarriottRoomPointsEvidence>={}):MarriottRoomPointsEvidence=>({name:observedRewardRoomName,match:'cash-room',mode:'points-checked',open:'expanded',change:'changed',rows:[...rows],omitted:0,observedAt:Date.now(),...extra});
const rewardPreface=observedRewardRoomRows.slice(0,6),rewardSegment=observedRewardRoomRows.slice(6,12),cashSegments=observedRewardRoomRows.slice(12);
const rewardPlan=(over:{title?:string;policy?:string|null;audience?:string;points?:string;unit?:string;extra?:string[]}={})=>[over.title??'Redemption',...(over.extra??[]),...(over.policy===null?[]:[over.policy??'Free cancellation before or on Nov 21, 2026']),over.audience??'Member Rate',over.points??'151,000',over.unit??'Points / Stay','Select'];
test('the observed reward card yields exactly 151,000 points for the stay with its own cancellation and skips the cash segments',()=>{
 assert.deepEqual(rewardSegment,['Redemption','Free cancellation before or on Nov 21, 2026','Member Rate','151,000','Points / Stay','Select']);
 const out=parseMarriottRoomPoints(reward(),pq);
 assert.deepEqual(out,{status:'parsed',room:observedRewardRoomName,roomCode:marriottRoomCode(observedRewardRoomName),match:'cash-room',skipped:3,rates:[
  {title:'Redemption',points:151000,cancellation:'Free cancellation before or on Nov 21, 2026',deadline:'2026-11-21'}]});
 // A reward room other than the cash room keeps its own match.
 assert.equal((parseMarriottRoomPoints(reward(undefined,{match:'other-room'}),pq) as {match:string}).match,'other-room');
 for(const [text,value] of [['151,000',151000],['1500',1500],['10,000,000',10000000]] as const)assert.equal(marriottPoints(text),value,text);
 for(const text of ['0','151,00','151,000.5','$151,000','151000 ','1,51,000','10,000,001','-1','151 000',''])assert.equal(marriottPoints(text),null,text);
});
test('reward points need a complete changed points-mode card and the exact Points / Stay segment; cash is never mixed in',()=>{
 const unparsed=(rows:readonly string[],reason:string,extra:Partial<MarriottRoomPointsEvidence>={})=>assert.equal((parseMarriottRoomPoints(reward(rows,extra),pq) as {status:string;reason?:string}).reason,reason,JSON.stringify(rows.slice(6))+JSON.stringify(extra));
 unparsed(observedRewardRoomRows,'room-unnamed',{name:''});
 unparsed(observedRewardRoomRows,'rows-incomplete',{omitted:1});
 unparsed(observedRewardRoomRows,'rows-incomplete',{change:'unchanged'});
 unparsed(observedRewardRoomRows.slice(0,-1),'rows-incomplete');
 unparsed(['Other room',...observedRewardRoomRows.slice(1)],'preface-mismatch');
 unparsed(observedRewardRoomRows.filter(row=>row!=='Hide Rates'),'preface-mismatch');
 // The headline alone ("Rates from 151,000 Points / Stay") is never a rate.
 unparsed([...rewardPreface.slice(0,5),'Select'],'preface-mismatch');unparsed([...rewardPreface],'rows-incomplete');
 // Malformed units or amounts fail the whole card.
 for(const plan of [rewardPlan({unit:'Points / Night'}),rewardPlan({unit:'Points'}),rewardPlan({points:'151,000.5'}),rewardPlan({points:'$151,000'}),rewardPlan({points:'0'}),rewardPlan({points:'151,00'}),rewardPlan({audience:'Non-Member Rate'}),rewardPlan({audience:'Package Rate'}),
  // Cash wording inside a points segment (fee or total leakage), or a points + cash tail.
  rewardPlan({extra:['Taxes and all fees included']}),rewardPlan({extra:['948 Total Per Room']}),rewardPlan({extra:['USD Avg / Night']}),['Redemption','Free cancellation before or on Nov 21, 2026','Member Rate','100,000','Points + 50 USD','Select']])
  unparsed([...rewardPreface,...plan,...cashSegments],'segment-shape');
 // Missing, late or restricted cancellation terms are skipped; with no other reward, nothing is priced.
 for(const plan of [rewardPlan({policy:null}),rewardPlan({policy:'Free cancellation before or on Nov 24, 2026'}),rewardPlan({policy:'Free cancellation before or on Nov 31, 2026'}),rewardPlan({title:'Prepay Non-Refundable Points'}),rewardPlan({extra:['Most Popular','Includes breakfast']})])
  assert.deepEqual(parseMarriottRoomPoints(reward([...rewardPreface,...plan,...cashSegments]),pq),{status:'unparsed',reason:'no-reward-rate',skipped:4},JSON.stringify(plan));
 // Only cash segments on the card: no reward rate, and no cash amount becomes points.
 assert.deepEqual(parseMarriottRoomPoints(reward([...rewardPreface,...cashSegments]),pq),{status:'unparsed',reason:'no-reward-rate',skipped:3});
 // A badge is allowed; a timed hotel-local cutoff round-trips.
 const timed='Free cancellation before 05:59 PM hotel time on Sat, 21 Nov, 2026';
 const out=parseMarriottRoomPoints(reward([...rewardPreface,...rewardPlan({extra:['Most Popular'],policy:timed})]),pq);
 assert.deepEqual(out.status==='parsed'&&out.rates,[{title:'Redemption',points:151000,cancellation:timed,deadline:'2026-11-21T17:59'}]);
});
const rewardOffer=(over:Partial<HotelOffer>={},query=pq):HotelOffer=>({id:'marriott-x:room-points:'+marriottRoomCode(observedRewardRoomName)+':0',payment:'points',rateCode:'marriott-room-points-0-redemption',rateName:'Redemption',productLabel:'Reward room rate (Member Rate)',
 rooms:[{code:marriottRoomCode(observedRewardRoomName),name:observedRewardRoomName,quantity:1}],scope:{unit:'all_rooms_stay',occupancy:structuredClone(query.occupancy),checkIn:query.checkIn,checkOut:query.checkOut},
 cancellation:{refundable:true,description:'Free cancellation before or on Nov 21, 2026',deadline:'2026-11-21'},capturedAt:new Date().toISOString(),points:{program:'Marriott Bonvoy',amount:151000},
 providerEvidence:{kind:'reward-room-points',unitLabel:'Points / Stay',audienceLabel:'Member Rate',roomMatch:'cash-room'},...over});
const rewardEvidence=(offer:HotelOffer)=>offer.providerEvidence as Extract<NonNullable<HotelOffer['providerEvidence']>,{kind:'reward-room-points'}>;
test('reward room offers pass only the exact reward contract: stay points, no cash part, actual cancellation',()=>{
 for(const adults of [1,2,3]){const query={...pq,occupancy:[{adults,childAges:[]}]};validateOffer(rewardOffer({},query),query);}
 validateOffer(rewardOffer({providerEvidence:{...rewardEvidence(rewardOffer()),roomMatch:'other-room'}}),pq);
 const base=rewardOffer(),proof=rewardEvidence(base);
 for(const bad of [
  // No cash part of any kind: never $0, never borrowed taxes or fees from the cash room.
  rewardOffer({cash:{currency:'USD',amount:0,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]}}),
  rewardOffer({cash:{currency:'USD',amount:948,total:948,taxesIncluded:'included',feesIncluded:'included',mandatoryCharges:'verified',charges:[],feeInformation:[]}}),
  rewardOffer({providerEvidence:{kind:'room-rate-total',totalLabel:'Total Per Room',feeStatement:'Taxes and all fees included',audienceLabel:'Member Rate'}}),
  rewardOffer({mixed:{mechanism:'x',cashRefundRules:'x',pointsRefundRules:'x',splitCoverage:'complete'}}),
  rewardOffer({payment:'cash'}),rewardOffer({scope:{...base.scope,unit:'per_room_night'}}),rewardOffer({productLabel:'Displayed points'}),
  rewardOffer({points:{program:'Hilton Honors',amount:151000}}),rewardOffer({points:{program:'Marriott Bonvoy',amount:151000.5}}),rewardOffer({points:{program:'Marriott Bonvoy',amount:0}}),rewardOffer({points:{program:'Marriott Bonvoy',amount:10000001}}),
  rewardOffer({providerEvidence:{...proof,unitLabel:'Points / Night' as never}}),rewardOffer({providerEvidence:{...proof,audienceLabel:'Non-Member Rate' as never}}),rewardOffer({providerEvidence:{...proof,roomMatch:'any' as never}}),rewardOffer({providerEvidence:{...proof,extra:1} as never}),
  rewardOffer({cancellation:{refundable:true,description:'Free cancellation before or on Nov 20, 2026',deadline:'2026-11-21'}}),rewardOffer({cancellation:{refundable:true,description:'Free cancellation before or on Nov 24, 2026',deadline:'2026-11-24'}}),rewardOffer({cancellation:{}}),
  rewardOffer({rooms:[{code:'room-000000000000',name:observedRewardRoomName,quantity:1}]}),rewardOffer({rooms:[{...base.rooms[0]!,quantity:2}]}),rewardOffer({rateName:'Prepay Non-Refundable Points'})])rejected(bad,pq);
 for(const query of [{...pq,source:'ihg' as const},{...pq,occupancy:[{adults:4,childAges:[]}]},{...pq,occupancy:[{adults:2,childAges:[5]}]}])rejected(rewardOffer({},query),query);
});
test('reward room offers render stay points, unverified additional cash, the room match and the actual cancellation',()=>{
 const text=renderOffer(rewardOffer(),'',true,offerEvidenceHooks.marriott.present);
 assert.match(text,/^Guest room, 2 Double \| points \| 151,000 Marriott Bonvoy points for the stay \(as displayed "Points \/ Stay"\); additional cash taxes\/fees unverified \| refundable \| Redemption \| cancel by 2026-11-21/);
 assert.match(text,/none are taken from the cash rates/);assert.match(text,/Same room type as the cash room rates\./);assert.match(text,/date only as displayed/);
 assert.doesNotMatch(text,/USD|0\.00|taxes and all fees included/i);
 assert.match(renderOffer(rewardOffer({providerEvidence:{...rewardEvidence(rewardOffer()),roomMatch:'other-room'}}),'',true,offerEvidenceHooks.marriott.present),/A different room type from the cash room rates\./);
 assert.equal(offerEligibility(rewardOffer(),{budgets:{points:{program:'Marriott Bonvoy',max:150000}}}),'over-budget');
 assert.equal(offerEligibility(rewardOffer(),{budgets:{points:{program:'Marriott Bonvoy',max:160000}}}),'eligible');
});

// Curated policy spelling observed on Marriott's public reward card; amounts are synthetic.
test('single-digit dated policies preserve optional padding through cash, points and publication',()=>{
 const query={...pq,checkIn:'2026-11-09',checkOut:'2026-11-12'};
 for(const day of ['8','08']){
  const policy=`Free cancellation before or on Nov ${day}, 2026`,deadline='2026-11-08';
  const cash=parseMarriottRoomOffers(evidence([...preface,...flexible('Flexible Rate','Member Rate','948').map(s=>s.startsWith('Free cancellation')?policy:s)]),query);
  const points=parseMarriottRoomPoints(reward([...rewardPreface,...rewardPlan({policy})]),query);
  for(const parsed of [cash,points]){
   assert.equal(parsed.status,'parsed');
   if(parsed.status==='parsed'){assert.equal(parsed.rates[0]!.cancellation,policy);assert.equal(parsed.rates[0]!.deadline,deadline);}
  }
  const cancellation={refundable:true,description:policy,deadline};
  for(const offer of [roomOffer({cancellation},query),rewardOffer({cancellation},query)])validateOffer(offer,query);
 }
 for(const day of ['008','00','012','31','10']){
  const policy=`Free cancellation before or on Nov ${day}, 2026`;
  assert.equal(parseMarriottRoomOffers(evidence([...preface,...flexible('Flexible Rate','Member Rate','948').map(s=>s.startsWith('Free cancellation')?policy:s)]),query).status,'unparsed');
  assert.equal(parseMarriottRoomPoints(reward([...rewardPreface,...rewardPlan({policy})]),query).status,'unparsed');
 }
 const policy='Free cancellation before or on Nov 08, 2026';
 for(const cancellation of [
  {refundable:true,description:policy,deadline:'2026-11-07'},
  {refundable:true,description:policy,deadline:'2026-11-08T00:00'},
  {refundable:true,description:policy.replace('08','8'),deadline:'2026-11-8'},
  {refundable:true,description:[policy] as never,deadline:'2026-11-08'}
 ])for(const offer of [roomOffer({cancellation},query),rewardOffer({cancellation},query)])rejected(offer,query);
});

test('cash accepts only a title and optional badge when cancellation was not displayed',()=>{
 const tail=(audience:string)=>['Taxes and all fees included',audience,'630','USD Avg / Night','1,892 Total Per Room','Select'];
 for(const audience of ['Member Rate','Non-Member Rate'])for(const badge of [[],['Most Popular']]){
  const parsed=parseMarriottRoomOffers(evidence([...preface,'Flexible Rate',...badge,...tail(audience)]),q);
  assert.equal(parsed.status,'parsed');
  if(parsed.status==='parsed')assert.deepEqual(parsed.rates,[{title:'Flexible Rate',audience,total:1892,cancellation:null,deadline:null}]);
 }
 for(const head of [['Most Popular'],[''],['Free cancellation before or on Nov 21, 2026'],['Free cancellation before or on Nov 31, 2026'],['Prepay Non-Refundable'],['Flexible Rate','Includes breakfast'],['Flexible Rate','Unknown row'],['Flexible Rate','Free cancellation before or on Nov 31, 2026']]){
  assert.equal(parseMarriottRoomOffers(evidence([...preface,...head,...tail('Member Rate')]),q).status,'unparsed',head.join('|'));
 }
 assert.equal(parseMarriottRoomOffers(evidence([...preface,'Flexible Rate',...tail('Package Rate')]),q).status,'unparsed');
 assert.equal(parseMarriottRoomPoints(reward([...rewardPreface,...rewardPlan({policy:null})]),pq).status,'unparsed');
});

test('only cash room evidence permits exactly empty cancellation and renders its uncertainty',()=>{
 const cash=roomOffer({cancellation:{}});validateOffer(cash,q);
 const text=renderOffer(cash,'',true,offerEvidenceHooks.marriott.present);
 assert.match(text,/cancellation unverified/);assert.match(text,/Cancellation terms were not captured for this rate; refundability and deadline unverified/);
 assert.doesNotMatch(text,/cancel by|Cancellation policy:|date only|Cancellation cutoff/);
 for(const cancellation of [null,[],{refundable:true},{deadline:'2026-11-21'},{description:'Free cancellation before or on Nov 21, 2026'},{unknown:true},{refundable:true,deadline:'2026-11-21'}])rejected(roomOffer({cancellation:cancellation as HotelOffer['cancellation']}));
 rejected(roomOffer({cancellation:{},rateName:'Prepay Non-Refundable'}));
 rejected(rewardOffer({cancellation:{}}),pq);
});

// Live room cards: a rate's Rate Details sentence and a points-mode rate's own text.
test('a Rate Details cancellation sentence reads as a deadline, non-refundable, or description only', async () => {
    const {marriottPolicyCancellation} = await import('../src/providers/marriott/room-offers.js');
    const checkIn = '2026-11-23';
    assert.deepEqual(marriottPolicyCancellation('You may cancel your reservation for no charge until 11:59 PM hotel time on Saturday, November 21, 2026 (2 days before arrival).', checkIn),
        {refundable: true, description: 'You may cancel your reservation for no charge until 11:59 PM hotel time on Saturday, November 21, 2026 (2 days before arrival).', deadline: '2026-11-21T23:59'});
    assert.deepEqual(marriottPolicyCancellation('Free cancellation before or on Nov 21, 2026', checkIn), {refundable: true, description: 'Free cancellation before or on Nov 21, 2026', deadline: '2026-11-21'});
    assert.deepEqual(marriottPolicyCancellation('Prepay in full, non-refundable if cancelled more than 1 day after booking.', checkIn), {refundable: false, description: 'Prepay in full, non-refundable if cancelled more than 1 day after booking.'});
    // A date after check-in, or wording without a free-cancellation statement, is no deadline.
    assert.deepEqual(marriottPolicyCancellation('You may cancel for no charge until November 30, 2026.', checkIn), {description: 'You may cancel for no charge until November 30, 2026.'});
    assert.deepEqual(marriottPolicyCancellation('Cancellations are subject to the hotel policy.', checkIn), {description: 'Cancellations are subject to the hotel policy.'});
});
test('a points-mode rate prices only one explicit stay figure in points without a cash part', async () => {
    const {marriottOfferStayPoints} = await import('../src/providers/marriott/room-offers.js');
    assert.deepEqual(marriottOfferStayPoints('Member Rate 45,000 Points / Night 90,000 Points / Stay'), {points: 90000, label: 'Points / Stay'});
    assert.deepEqual(marriottOfferStayPoints('Includes 30 USD Destination Fee Member Rate 90,000 Total Points'), {points: 90000, label: 'Total Points'});
    assert.equal(marriottOfferStayPoints('Member Rate 30,000 Points + 120 USD / Night'), null);
    assert.equal(marriottOfferStayPoints('Member Rate 45,000 Points / Night'), null);
    assert.equal(marriottOfferStayPoints('90,000 Points / Stay 85,000 Points / Stay'), null);
});
test('live 2026-10-20 points slide offer: a daily destination-fee label is no cash part; points + cash still is', async () => {
    const {marriottOfferStayPoints} = await import('../src/providers/marriott/room-offers.js');
    assert.deepEqual(marriottOfferStayPoints('30 USD daily Destination Fee Member Rate 109,000 Points / Stay'), {points: 109000, label: 'Points / Stay'});
    assert.deepEqual(marriottOfferStayPoints('Includes 30 USD Destination Fee Member Rate 100,000 Points / Stay'), {points: 100000, label: 'Points / Stay'});
    assert.equal(marriottOfferStayPoints('Member Rate 30,000 Points + 120 USD / Night'), null);
});
test('live 2026-10-20: the room page text a dialog read once captured is never a cancellation dialog', async () => {
    const {cardText, cancellationSentence} = await import('../src/providers/marriott/connector-room-modes.js');
    const captured = 'Show with taxes and fees $ USD ALMOST SOLD OUT Executive King, Guest room, 1 King, Sofa bed Room Details Rates from 235USD Avg / Night 471 Total Per Room Taxes and all fees included Hide Rates Flexible Rate MOST POPULAR Free cancellation before or on Nov 02, 2026';
    assert.equal(cardText(captured), true);
    assert.equal(cardText('Rate Details Cancellation Policy You may cancel your reservation for no charge until 11:59 PM hotel time on Monday, November 2, 2026.'), false);
    assert.equal(cancellationSentence('Rate Details Cancellation Policy You may cancel your reservation for no charge until 11:59 PM hotel time on Monday, November 2, 2026.'), 'Rate Details Cancellation Policy You may cancel your reservation for no charge until 11:59 PM hotel time on Monday, November 2, 2026.');
});
