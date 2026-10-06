import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hiltonNativePaymentCoverage,normalizeHiltonNativeOffers} from '../src/hilton-native-offers.js';
import {aggregatePaymentCoverage,rankEligibleOffers,renderOffer,validateOffer} from '../src/offers.js';
import type {HiltonNativePriceQuote,HiltonNativePriceResult} from '../../browser-extension/src/hotel/native-prices-types.js';
import type {HotelOption,HotelQuery,SearchCriteria} from '../src/types.js';

// Synthetic regression fixtures only. These do not establish provider access,
// real prices, live fee completeness, or ordinary-tool acceptance.
const query:HotelQuery={source:'hilton',profile:'synthetic',destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points','cash_points']};
const hotel:HotelOption={code:'SYNTHHX',name:'Synthetic Hilton',brand:'Hampton',address:'Synthetic City',currency:'USD',availability:'OPEN',priceBasis:'unverified',scanned:true,roomsCapturedAt:'2099-10-01T00:00:00Z',roomLink:'https://www.hilton.com/en/book/reservation/rooms/'};
function quote(payment:HiltonNativePriceQuote['payment']='cash'):HiltonNativePriceQuote {
 const cash=payment==='cash'?34567:payment==='points'?1200:8750;
 return {payment,strategy:payment==='cash'?'cash-refundable':payment,ctyhocn:hotel.code,checkIn:query.checkIn,checkOut:query.checkOut,occupancy:structuredClone(query.occupancy),scope:'all_rooms_stay',
  rooms:[{roomTypeCode:'KING',roomTypeName:'King room',ratePlanCode:payment==='cash'?'FLEX':'REWARD',ratePlanName:payment==='cash'?'Room-only flexible':'Standard room reward',adults:2,childAges:[]}],
  cash:{currency:'USD',totalMinor:cash,totalMajor:cash/100,currencyExponent:2,taxes:10,serviceCharges:2,mandatoryFees:'verified',serviceChargeDetails:[{description:'Destination service charge',amount:2}]},
  points:payment==='cash'?0:payment==='points'?90000:60000,cancellation:{refundable:true,descriptions:['Refundable under the selected stay guarantee.']},
  ...(payment==='cash_points'?{mixed:{mechanism:'hilton-points-and-money' as const,splitCoverage:'one-of-multiple' as const,roomAllocations:['points-and-money' as const]}}:{})};
}
function result(quotes:HiltonNativePriceQuote[]=[quote()],q:HotelQuery=query):HiltonNativePriceResult {
 const rows:HiltonNativePriceResult['coverage']=[{strategy:'cash-refundable',status:quotes.some(q=>q.strategy==='cash-refundable')?'quoted':'unavailable'},
   {strategy:'cash-nonrefundable',status:quotes.some(q=>q.strategy==='cash-nonrefundable')?'quoted':'unavailable'},
   {strategy:'points',status:quotes.some(q=>q.strategy==='points')?'quoted':'unavailable'},
   {strategy:'cash_points',status:quotes.some(q=>q.strategy==='cash_points')?'quoted':'unavailable'}];
 const coverage=rows.filter(row=>q.payments.includes(row.strategy.startsWith('cash-')?'cash':row.strategy as 'points'|'cash_points'));
 return {status:quotes.length===coverage.length?'complete':quotes.length?'partial':'unavailable',phase:'completed',requestCount:8,cacheOrigin:'existing',quotes,coverage};
}
const normalize=(native=quote(),criteria:SearchCriteria={},q=query,h=hotel)=>normalizeHiltonNativeOffers(q,h,result([native],q),criteria)[0]!;

test('final native minor-unit amount, itemized charges and cancellation normalize without arithmetic or mutation',()=>{
 const native=quote();native.cash.totalMajor=345.679;native.cash.serviceChargesIncluded='included';
 const before=structuredClone(native),offer=normalize(native);
 assert.equal(offer.cash?.amount,345.67);assert.equal(offer.cash?.total,345.67,'minor units win; taxes/service charges are not added again');
 assert.equal(offer.cash?.mandatoryCharges,'verified');assert.equal(offer.cash?.taxesIncluded,'included');assert.equal(offer.cash?.feesIncluded,'included');
 assert.deepEqual(offer.cash?.charges.map(charge=>[charge.name,charge.stayAmount,charge.amountScope,charge.includedInStayTotal]),[['Taxes',10,'all_rooms_stay',true],['Service charges',2,'all_rooms_stay',true]]);
 assert.deepEqual(offer.cash?.feeInformation,[{name:'Destination service charge',values:['2'],currency:'USD'},{name:'Parking',description:'Not returned by Hilton native pricing; availability, cost and inclusion unknown',values:[]}]);
 assert.equal(offer.cancellation.refundable,true);assert.match(offer.cancellation.description??'',/selected stay guarantee/);assert.equal(offer.cancellation.deadline,undefined);
 assert.equal(offer.scope.unit,'all_rooms_stay');assert.deepEqual(offer.scope.occupancy,query.occupancy);
 assert.deepEqual(offer.rooms,[{code:'KING',name:'King room',quantity:1}]);assert.equal(offer.sourceLink,hotel.roomLink);assert.equal(offer.capturedAt,hotel.roomsCapturedAt);
 assert.match(renderOffer(offer),/USD 345.67 total with taxes\/fees/);assert.match(renderOffer(offer),/Service charges: USD 2.00 per stay; already included in total/);
 assert.match(renderOffer(offer),/Hotel fee information: Destination service charge; values: 2 USD/);assert.doesNotMatch(renderOffer(offer),/Destination service charge: USD 2.00 per stay/);
 assert.deepEqual(native,before);assert.notEqual(offer.scope.occupancy,query.occupancy);validateOffer(offer,query);
});

test('service-charge inclusion is true only from the explicit native flag; otherwise unverified and never added',()=>{
 // YOTEL-shaped synthetic: amount equals before-tax plus taxes, which proves nothing about the separate service charge.
 const native=quote();native.cash={...native.cash,totalMinor:90965,totalMajor:909.65,taxes:104.65,serviceCharges:117,mandatoryFees:'unverified',serviceChargeDetails:[{description:'Urban destination fee',amount:39}]};
 const offer=normalize(native),charge=offer.cash?.charges.find(c=>c.name==='Service charges');
 assert.equal(charge?.includedInStayTotal,'unverified');assert.equal(charge?.stayAmount,117);
 assert.equal(offer.cash?.amount,909.65,'quoted room+tax amount is preserved without adding the service charge');
 assert.equal(offer.cash?.total,undefined);assert.equal(offer.cash?.feesIncluded,'unverified');assert.equal(offer.cash?.mandatoryCharges,'unverified');
 const text=renderOffer(offer);
 assert.match(text,/Quoted cash covers all requested rooms for the full stay and includes tax; additional hotel charges remain unverified/);
 assert.match(text,/USD 909.65 as quoted; final total unverified/);assert.match(text,/Service charges: USD 117.00 per stay; total inclusion unverified/);
 assert.match(text,/Parking; Not returned by Hilton native pricing; availability, cost and inclusion unknown/);
 native.cash.serviceChargesIncluded='included';
 assert.equal(normalize(native).cash?.charges.find(c=>c.name==='Service charges')?.includedInStayTotal,true);
 assert.equal(normalize(native).cash?.amount,909.65);assert.equal(normalize(native).cash?.total,undefined,'explicit inclusion alone does not prove fee completeness');
 const bad=structuredClone(native) as any;bad.cash.serviceChargesIncluded='excluded';
 assert.throws(()=>normalize(bad),{code:'SITE_CHANGED'});
});

test('zero-, two-, three- and four-decimal currencies use their ISO exponent and reject wrong exponent or reconciliation',()=>{
 for(const [currency,exponent,minor] of [['JPY',0,34567],['USD',2,34567],['KWD',3,345678],['CLF',4,3456789]] as const){
  const q={...query,currency},native=quote();native.cash={...native.cash,currency,currencyExponent:exponent,totalMinor:minor,totalMajor:minor/10**exponent};
  const property={...hotel,currency},offer=normalize(native,{},q,property);assert.equal(offer.cash?.total,minor/10**exponent);
  assert.ok(renderOffer(offer).includes(`${currency} ${(minor/10**exponent).toFixed(exponent)} total with taxes/fees`));
  const bad=structuredClone(native);bad.cash.currencyExponent=exponent===2?0:2;
  assert.throws(()=>normalize(bad,{},q,property),{code:'SITE_CHANGED'});
  const mismatch=structuredClone(native);mismatch.cash.totalMajor+=2/10**exponent;
  assert.throws(()=>normalize(mismatch,{},q,property),{code:'SITE_CHANGED'});
 }
});

test('uncertain fees preserve quote amount but cannot pass or exclude against cash budgets',()=>{
 const native=quote();native.cash.mandatoryFees='unverified';
 for(const cash of [{max:100},{min:1000},{max:1000}]){
  const offer=normalize(native,{budgets:{cash}});assert.equal(offer.cash?.amount,345.67);assert.equal(offer.cash?.total,undefined);assert.equal(offer.eligibility,'budget-unverified');
 }
 assert.match(renderOffer(normalize(native)),/USD 345.67 as quoted; final total unverified/);
 assert.match(renderOffer(normalize(native)),/Taxes: USD 10.00 per stay; already included in total/);
 assert.equal(normalize(native).cash?.amount,345.67,'rendered included taxes do not change the native amount');
 assert.equal(normalize(quote(),{budgets:{cash:{max:300}}}).eligibility,'over-budget');
 assert.equal(normalize(quote(),{budgets:{cash:{min:400}}}).eligibility,'under-budget');
 assert.equal(normalize(quote(),{budgets:{cash:{min:300,max:400}}}).eligibility,'eligible');
 const missing=quote();missing.cash.taxes=null;missing.cash.serviceCharges=null;missing.cash.serviceChargeDetails=[];missing.cash.mandatoryFees='unverified';
 assert.doesNotMatch(renderOffer(normalize(missing)),/full stay and includes tax/);
 const normalized=normalize(missing);assert.equal(normalized.cash?.taxesIncluded,'unverified');assert.equal(normalized.cash?.feesIncluded,'unverified');assert.deepEqual(normalized.cash?.charges,[]);
 const incomplete=quote();incomplete.cash.serviceChargeDetails=[];incomplete.cash.mandatoryFees='unverified';
 assert.equal(normalize(incomplete).cash?.charges[1]?.name,'Service charges');assert.equal(normalize(incomplete).cash?.total,undefined);
});

test('period detail sums never establish stay scope or fee completeness, and explicit native zero is preserved',()=>{
 const native=quote();native.cash.mandatoryFees='unverified';native.cash.serviceChargeDetails=[{description:'Service period A',amount:1},{description:'Service period B',amount:1}];
 const offer=normalize(native);assert.equal(offer.cash?.total,undefined);assert.equal(offer.cash?.charges.filter(charge=>charge.kind==='FEE').length,1);
 assert.deepEqual(offer.cash?.feeInformation.map(rule=>[rule.name,rule.values,rule.frequency,rule.unit]),[['Service period A',['1'],undefined,undefined],['Service period B',['1'],undefined,undefined],['Parking',[],undefined,undefined]]);
 native.cash.serviceChargeDetails[0]!.amount=40;assert.equal(normalize(native).cash?.total,undefined,'neither matching nor mismatching detail sums establish native coverage');
 const zero=quote('points');zero.cash={...zero.cash,totalMinor:0,totalMajor:0,taxes:0,serviceCharges:0,serviceChargeDetails:[]};
 assert.equal(normalize(zero,{budgets:{cash:{max:0}}}).cash?.total,0);assert.equal(normalize(zero,{budgets:{cash:{max:0}}}).eligibility,'eligible');
 zero.cash.mandatoryFees='unverified';assert.equal(normalize(zero,{budgets:{cash:{max:0}}}).cash?.total,undefined);assert.equal(normalize(zero,{budgets:{cash:{max:0}}}).eligibility,'budget-unverified');
});

test('query identity, dates, ordered room occupancy and currency must match the complete selection',()=>{
 const edits:((q:any)=>void)[]=[q=>{q.ctyhocn='OTHERHH';},q=>{q.checkIn='2099-11-24';},q=>{q.checkOut='2099-11-27';},q=>{q.scope='per_room_night';},
  q=>{q.occupancy[0].adults=1;},q=>{q.occupancy[0].childAges=[7];},q=>{q.rooms[0].adults=1;},q=>{q.rooms[0].childAges=[7];},q=>{q.rooms=[];},q=>{q.rooms.push(structuredClone(q.rooms[0]));},q=>{q.cash.currency='EUR';},q=>{q.cash=undefined;}];
 for(const edit of edits){const native=quote();edit(native);assert.throws(()=>normalize(native),{code:'SITE_CHANGED'});}
 assert.throws(()=>normalize(quote(),{},query,{...hotel,currency:'EUR'}),{code:'SITE_CHANGED'});
 assert.throws(()=>normalize(quote(),{},query,{...hotel,roomsCapturedAt:undefined}),{code:'SITE_CHANGED'});
 assert.throws(()=>normalize(quote(),{},{...query,source:'ihg'}),{code:'SITE_CHANGED'});
});

test('native all-room selections retain differing room/rate tuples and never multiply total or points',()=>{
 const occupancy=[{adults:2,childAges:[6]},{adults:1,childAges:[]},{adults:2,childAges:[8,10]}];
 const q={...query,occupancy},native=quote('points');native.occupancy=structuredClone(occupancy);
 native.rooms=occupancy.map((room,i)=>({...room,roomTypeCode:i===1?'TWIN':'KING',roomTypeName:i===1?'Twin room':'King room',ratePlanCode:i===1?'REWARD2':'REWARD',ratePlanName:i===1?'Alternate room reward':'Standard room reward'}));
 const offer=normalize(native,{},q);
 assert.deepEqual(offer.rooms,[{code:'KING',name:'King room',quantity:2},{code:'TWIN',name:'Twin room',quantity:1}]);
 assert.match(renderOffer(offer),/2 × King room \+ Twin room/);
 assert.equal(offer.rateCode,'REWARD + REWARD2');assert.equal(offer.cash?.total,12);assert.equal(offer.points?.amount,90000);assert.deepEqual(offer.scope.occupancy,occupancy);validateOffer(offer,q);
 const reordered=structuredClone(native);[reordered.rooms[0],reordered.rooms[1]]=[reordered.rooms[1]!,reordered.rooms[0]!];assert.throws(()=>normalize(reordered,{},q),{code:'SITE_CHANGED'});
 const inconsistent=structuredClone(native);inconsistent.rooms[2]!.roomTypeName='Different room';assert.throws(()=>normalize(inconsistent,{},q),{code:'SITE_CHANGED'});
 const oneRoom=structuredClone(native);oneRoom.rooms=[oneRoom.rooms[0]!];assert.throws(()=>normalize(oneRoom,{},q),{code:'SITE_CHANGED'});
});

test('pure points retain actual native cash liability and apply only explicit Hilton Honors points budgets',()=>{
 const native=quote('points'),offer=normalize(native,{budgets:{cash:{max:15},points:{program:'Hilton Honors',max:100000}}});
 assert.equal(offer.payment,'points');assert.equal(offer.cash?.amount,12);assert.equal(offer.cash?.total,12);assert.deepEqual(offer.points,{program:'Hilton Honors',amount:90000});assert.equal(offer.eligibility,'eligible');
 assert.equal(normalize(native,{budgets:{cash:{max:10}}}).eligibility,'over-budget');
 assert.equal(normalize(native,{budgets:{points:{program:'Hilton Honors',max:80000}}}).eligibility,'over-budget');
 assert.equal(normalize(native,{budgets:{points:{program:'IHG One Rewards',max:999999}}}).eligibility,'budget-unverified');
 assert.match(renderOffer(offer),/90,000 Hilton Honors points \+ USD 12.00 cash component with taxes\/fees/);
 native.cash.mandatoryFees='unverified';assert.equal(normalize(native,{budgets:{cash:{max:15}}}).eligibility,'budget-unverified');
 assert.match(renderOffer(normalize(native)),/90,000 Hilton Honors points \+ USD 12.00 cash component as quoted; final total unverified/);
 native.cash.totalMinor=0;native.cash.totalMajor=0;native.cash.taxes=0;native.cash.serviceCharges=0;native.cash.serviceChargeDetails=[];
 assert.match(renderOffer(normalize(native)),/90,000 Hilton Honors points \+ USD 0.00 cash component as quoted; final total unverified/);
 assert.doesNotMatch(renderOffer(normalize(native)),/cash purchase|cash-equivalent|conversion value/);
});

test('Hilton Points & Money preserves both amounts and selected cancellation without IHG purchase semantics',()=>{
 const native=quote('cash_points'),offer=normalize(native,{budgets:{cash:{max:100},points:{program:'Hilton Honors',max:65000}}});
 assert.equal(offer.eligibility,'eligible');assert.equal(offer.cash?.total,87.5);assert.equal(offer.points?.amount,60000);
 assert.equal(offer.mixed?.mechanism,'Hilton Points & Money');assert.equal(offer.mixed?.splitCoverage,'one-of-multiple');
 assert.equal(offer.mixed?.cashPurchaseRefundable,undefined);assert.equal(offer.mixed?.pointsPurchased,undefined);assert.equal(offer.mixed?.depositId,undefined);assert.equal(offer.mixed?.purchaseConsent,undefined);
 assert.match(offer.mixed?.cashRefundRules??'',/unverified/);assert.match(offer.mixed?.pointsRefundRules??'',/unverified/);
 const output=renderOffer(offer);
 assert.match(output,/60,000 Hilton Honors points \+ USD 87.50 cash component with taxes\/fees/);assert.match(output,/Hilton Points & Money/);assert.match(output,/one-of-multiple/);assert.match(output,/selected stay guarantee/);
 assert.doesNotMatch(output,/cash purchase|purchase IHG|cash purchase non-refundable|additional reward-stay cash fees unverified/i);
 native.cash.mandatoryFees='unverified';const unknown=normalize(native,{budgets:{cash:{max:1000}}});assert.equal(unknown.eligibility,'budget-unverified');assert.match(renderOffer(unknown),/cash component as quoted; final total unverified/);
});

test('mixed room allocation is explicit in normal offer and payment-coverage prose',()=>{
 const native=quote('cash_points');native.occupancy.push({adults:1,childAges:[]});native.rooms.push({...structuredClone(native.rooms[0]!),ratePlanCode:'RETAIL',ratePlanName:'Retail room rate',adults:1});native.mixed!.roomAllocations.push('cash');
 const q={...query,occupancy:structuredClone(native.occupancy)},offer=normalize(native,{},q),output=renderOffer(offer),coverage=hiltonNativePaymentCoverage(q,result([native],q));
 assert.match(output,/1 room Points & Money plus 1 room cash; one allocation checked, others untested/);
 assert.match(coverage.cash_points.detail!,/1 room Points & Money plus 1 room cash/);assert.match(coverage.cash_points.detail!,/other allocations and splits were not checked/);
 assert.equal(offer.points?.amount,60000);assert.equal(offer.cash?.amount,87.5);assert.doesNotMatch(output,/per.room points|30,000/);
 native.mixed!.roomAllocations=['points-and-money','points-and-money'];assert.match(renderOffer(normalize(native,{},q)),/2 rooms Points & Money; one allocation checked, others untested/);
 for(const edit of [(m:any)=>delete m.roomAllocations,(m:any)=>m.roomAllocations=['points-and-money'],(m:any)=>m.roomAllocations=['cash','cash'],(m:any)=>m.roomAllocations=['points-and-money','invalid']]){
  const bad=structuredClone(native);edit(bad.mixed);assert.throws(()=>normalize(bad,{},q),{code:'SITE_CHANGED'});
 }
});

test('refundable and nonrefundable strategies retain final cancellation or unknown independently',()=>{
 const refundable=quote(),advance=quote();advance.strategy='cash-nonrefundable';advance.rooms[0]!.ratePlanCode='ADVANCE';advance.rooms[0]!.ratePlanName='Room-only advance';advance.cancellation={refundable:false,descriptions:['Selected advance terms.']};
 const offers=normalizeHiltonNativeOffers(query,hotel,result([refundable,advance]));assert.deepEqual(offers.map(offer=>offer.cancellation.refundable),[true,false]);assert.notEqual(offers[0]?.id,offers[1]?.id);
 const award=quote('points');award.cancellation={refundable:null,descriptions:[]};const unknown=normalize(award);assert.equal(unknown.cancellation.refundable,undefined);assert.equal(unknown.cancellation.deadline,undefined);assert.match(renderOffer(unknown),/cancellation unverified/);
});

test('cash, points and mixed remain independent alternatives without cash-equivalent conversion',()=>{
 const q={...query,payments:['cash_points'] as HotelQuery['payments']};
 const native=result([quote(),quote('points'),quote('cash_points')]);const offers=normalizeHiltonNativeOffers(q,hotel,result([quote('cash_points')],q));
 assert.equal(offers.length,1);assert.equal(offers[0]?.payment,'cash_points');
 const all=normalizeHiltonNativeOffers(query,hotel,native);assert.equal(rankEligibleOffers(all,query)[0]?.payment,'cash','a smaller mixed cash component cannot win over a cash-only stay');
 const pointsOnly={...query,payments:['points'] as HotelQuery['payments']};assert.deepEqual(normalizeHiltonNativeOffers(pointsOnly,hotel,result([quote('points')],pointsOnly)).map(offer=>offer.payment),['points']);
 assert.throws(()=>normalizeHiltonNativeOffers(pointsOnly,hotel,native),{code:'SITE_CHANGED'},'a native response containing an unrequested payment fails its exact request check');
});

test('malformed numeric, mixed, text and bounded native envelopes fail with fixed errors',()=>{
 const edits:((q:any)=>void)[]=[q=>{q.cash.totalMinor=-1;},q=>{q.cash.totalMinor=1.5;},q=>{q.cash.totalMinor=Number.MAX_SAFE_INTEGER+1;},q=>{q.cash.totalMajor=NaN;},q=>{q.cash.totalMajor=Infinity;},q=>{q.cash.taxes=-1;},q=>{q.cash.serviceChargeDetails[0].amount='2';},q=>{q.cash.serviceChargeDetails[0].description='';},q=>{q.cash.serviceChargeDetails=Array(101).fill({description:'Fee',amount:0});},q=>{q.rooms[0].ratePlanCode='';},q=>{q.rooms[0].roomTypeName='x'.repeat(513);},q=>{q.cancellation.descriptions=Array(21).fill('Terms');},q=>{q.points=1;},q=>{q.strategy='unknown';}];
 for(const edit of edits){const native=quote();edit(native);assert.throws(()=>normalize(native),{code:'SITE_CHANGED'});}
 for(const edit of [(q:any)=>{q.mixed=undefined;},(q:any)=>{q.mixed.mechanism='purchase-unknown';},(q:any)=>{q.mixed.splitCoverage='complete';},(q:any)=>{q.points=0;},(q:any)=>{q.cash.totalMinor=0;q.cash.totalMajor=0;}]){const native=quote('cash_points');edit(native);assert.throws(()=>normalize(native),{code:'SITE_CHANGED'});}
 for(const edit of [(r:any)=>{r.requestCount=61;},(r:any)=>{r.quotes=Array(5).fill(quote());},(r:any)=>{r.quotes.push(quote());},(r:any)=>{r.coverage.push(r.coverage[0]);},(r:any)=>{r.coverage[0].status='complete';},(r:any)=>{r.status='unknown';}]){const value=result();edit(value);assert.throws(()=>normalizeHiltonNativeOffers(query,hotel,value),{code:'SITE_CHANGED'});}
});

test('only complete selections from partial or timed-out reads may survive; auth/refusal failures cannot retain prices',()=>{
 for(const status of ['partial','timeout'] as const){const value=result();value.status=status;assert.equal(normalizeHiltonNativeOffers(query,hotel,value).length,1);}
 for(const status of ['session-required','account-changed','access-denied','challenge','rate-limited','site-changed','network-error'] as const){const value=result();value.status=status;assert.throws(()=>normalizeHiltonNativeOffers(query,hotel,value),{code:'SITE_CHANGED'});}
 const value:any=result();value.guestId='PRIVATE_SYNTHETIC_GUEST';value.quotes[0].raw='PRIVATE_SYNTHETIC_BODY';value.quotes[0].cash.totalFmt='PRIVATE_SYNTHETIC_FORMAT';
 assert.throws(()=>normalizeHiltonNativeOffers(query,hotel,value),{code:'SITE_CHANGED'},'the shared boundary rejects extra private/raw fields instead of forwarding them');
});

test('native payment coverage keeps bounded availability, unknown, unsupported and explicit unavailability distinct',()=>{
 const unavailable=result([]);unavailable.status='unavailable';const empty=hiltonNativePaymentCoverage(query,unavailable);
 // Bounded room-type reads never establish hotel-wide unavailability.
 assert.equal(empty.cash.status,'unverified');assert.equal(empty.points.status,'unverified');assert.equal(empty.cash_points.status,'unverified');
 assert.match(empty.cash.detail??'',/cash-refundable: none in examined room types; cash-nonrefundable: none in examined room types/);
 const mixedCash=result([quote()]);mixedCash.coverage.find(row=>row.strategy==='cash-nonrefundable')!.status='unavailable';
 const shown=hiltonNativePaymentCoverage(query,mixedCash).cash;assert.equal(shown.status,'available');assert.match(shown.detail??'',/cash-nonrefundable: none in examined room types/);
 const unsupported=result([]);unsupported.status='unsupported';unsupported.coverage.forEach(row=>row.status='unsupported');assert.equal(hiltonNativePaymentCoverage(query,unsupported).cash_points.status,'unsupported');
 const unknown=result([]);unknown.status='partial';for(const row of unknown.coverage)if(row.strategy==='cash-nonrefundable'||row.strategy==='cash_points')row.status='unverified';
 assert.equal(hiltonNativePaymentCoverage(query,unknown).cash.status,'unverified');assert.equal(hiltonNativePaymentCoverage(query,unknown).cash_points.status,'unverified');
 const phantom=result([]);phantom.coverage.find(row=>row.strategy==='points')!.status='quoted';assert.throws(()=>hiltonNativePaymentCoverage(query,phantom),{code:'SITE_CHANGED'},'quoted coverage without a quote violates the shared boundary');
 const all=hiltonNativePaymentCoverage(query,result([quote(),quote('points'),quote('cash_points')]));assert.deepEqual(Object.values(all).map(row=>row.status),['available','available','available']);assert.match(all.cash_points.detail??'',/One native Points & Money allocation.*other allocations and splits were not checked/);
 const cashQuery:HotelQuery={...query,payments:['cash']};const onlyCash=hiltonNativePaymentCoverage(cashQuery,result([quote()],cashQuery));assert.equal(onlyCash.points.status,'not-requested');assert.equal(onlyCash.cash_points.status,'not-requested');
 const timed=result([quote()]);timed.status='timeout';const timedCoverage=hiltonNativePaymentCoverage(query,timed);assert.equal(timedCoverage.cash.status,'available');assert.equal(timedCoverage.cash.failureCount,1);assert.equal(timedCoverage.points.status,'error');assert.match(timedCoverage.cash.detail??'',/timeout; coverage is incomplete/);
});

test('native coverage must exactly match requested payment strategies before offer normalization',()=>{
 const cashQuery:HotelQuery={...query,payments:['cash']},valid=result([quote()],cashQuery);
 assert.deepEqual(valid.coverage.map(row=>row.strategy),['cash-refundable','cash-nonrefundable']);
 assert.equal(normalizeHiltonNativeOffers(cashQuery,hotel,valid).length,1);
 const extra=structuredClone(valid);extra.coverage.push({strategy:'points',status:'unavailable'});
 assert.throws(()=>normalizeHiltonNativeOffers(cashQuery,hotel,extra),{code:'SITE_CHANGED',step:'hilton-native-query'});
 const missing=structuredClone(valid);missing.coverage.pop();
 assert.throws(()=>normalizeHiltonNativeOffers(cashQuery,hotel,missing),{code:'SITE_CHANGED',step:'hilton-native-query'});
 const noQuote=result([],cashQuery);noQuote.coverage.push({strategy:'cash_points',status:'unavailable'});
 assert.throws(()=>normalizeHiltonNativeOffers(cashQuery,hotel,noQuote),{code:'SITE_CHANGED',step:'hilton-native-query'});
});

test('aggregate coverage retains Hilton mixed availability and partial failures while preserving unsupported providers',()=>{
 const native=result([quote('cash_points')]),a={...hotel,paymentCoverage:hiltonNativePaymentCoverage(query,native)};
 assert.equal(aggregatePaymentCoverage(query,[a]).cash_points.status,'available');
 const timed=result([]);timed.status='timeout';const b={...hotel,code:'OTHERHX',paymentCoverage:hiltonNativePaymentCoverage(query,timed)};
 const combined=aggregatePaymentCoverage(query,[a,b]);assert.equal(combined.cash_points.status,'available');assert.equal(combined.cash_points.failureCount,1);assert.match(combined.cash_points.detail??'',/Partial failure/);
 const unsupported=result([]);unsupported.status='unsupported';unsupported.coverage.forEach(row=>row.status='unsupported');assert.equal(aggregatePaymentCoverage(query,[{...hotel,paymentCoverage:hiltonNativePaymentCoverage(query,unsupported)}]).cash_points.status,'unsupported');
 assert.equal(aggregatePaymentCoverage(query,[]).cash_points.status,'unverified');
 assert.equal(aggregatePaymentCoverage({...query,source:'marriott'},[]).cash_points.status,'unsupported');
});

test('optional mixed contract failure has explicit unverified prose while earlier cash and points remain usable',()=>{
 const native=result([quote(),quote('points')]);native.coverage.find(row=>row.strategy==='cash_points')!.status='unverified';native.coverage.find(row=>row.strategy==='cash_points')!.reason='graphql-errors';
 const coverage=hiltonNativePaymentCoverage(query,native),offers=normalizeHiltonNativeOffers(query,hotel,native);
 assert.deepEqual(offers.map(o=>o.payment),['cash','points']);assert.equal(coverage.cash.status,'available');assert.equal(coverage.points.status,'available');assert.equal(coverage.cash_points.status,'unverified');assert.equal(coverage.cash_points.failureCount,1);
 assert.match(coverage.cash_points.detail??'',/mixed-payment totals request could not be verified \(graphql-errors\)/);
 assert.match(coverage.cash_points.detail??'',/earlier verified quotes were retained/);
 const earlier={...hotel,paymentCoverage:hiltonNativePaymentCoverage(query,result([quote('cash_points')]))};
 const combined=aggregatePaymentCoverage(query,[earlier,{...hotel,paymentCoverage:coverage}]);assert.equal(combined.cash_points.status,'available');assert.equal(combined.cash_points.failureCount,1);assert.match(combined.cash_points.detail??'',/graphql-errors/);
});

test('normal coverage names validation gaps without treating them as request failures or no inventory',()=>{
 const native=result([quote()]);native.coverage.find(row=>row.strategy==='cash-nonrefundable')!.status='unverified';native.coverage.find(row=>row.strategy==='cash-nonrefundable')!.validationReason='cancellation';
 native.coverage.find(row=>row.strategy==='points')!.status='unverified';native.coverage.find(row=>row.strategy==='points')!.validationReason='room-metadata';
 native.coverage.find(row=>row.strategy==='cash_points')!.status='unverified';native.coverage.find(row=>row.strategy==='cash_points')!.validationReason='base-award-unverified';
 const coverage=hiltonNativePaymentCoverage(query,native);assert.equal(normalizeHiltonNativeOffers(query,hotel,native).length,1);
 assert.equal(coverage.cash.status,'available');assert.match(coverage.cash.detail!,/cash-nonrefundable: unverified \(cancellation\)/);
 assert.equal(coverage.points.status,'unverified');assert.match(coverage.points.detail!,/points: unverified \(room-metadata\)/);
 assert.equal(coverage.cash_points.status,'unverified');assert.match(coverage.cash_points.detail!,/cash_points: unverified \(base-award-unverified\)/);assert.equal(coverage.cash_points.failureCount,undefined);
 const timedOut={...native,status:'timeout' as const,phase:'payment-totals' as const};assert.match(hiltonNativePaymentCoverage(query,timedOut).points.detail!,/room-metadata/);
});

test('corrective points contract failure names points and retains independently verified cash',()=>{
 const native=result([quote()]),points=native.coverage.find(row=>row.strategy==='points')!;
 points.status='unverified';points.reason='graphql-errors';
 const coverage=hiltonNativePaymentCoverage(query,native);
 assert.equal(normalizeHiltonNativeOffers(query,hotel,native).length,1);
 assert.equal(coverage.cash.status,'available');assert.equal(coverage.points.status,'unverified');
 assert.equal(coverage.points.failureCount,1);
 assert.match(coverage.points.detail??'',/The points totals request could not be verified \(graphql-errors\)/);
 assert.doesNotMatch(coverage.points.detail??'',/mixed-payment|unavailable|insufficient/);
 assert.equal(coverage.cash_points.failureCount,undefined);
});
