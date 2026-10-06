import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeHyattInitialPrices,validHyattInitialPriceData} from '../src/hotel/hyatt-initial-price.js';
import {emptyHyattPublicPrices,hyattPublicPricesMatch,type HyattInitialPriceResult} from '../src/hotel/hyatt-public-price-protocol.js';
import {initialRequest as request,initialHref,initialModel,parsedInitial} from './hyatt-initial-price-fixture.js';
const normalize=(model=initialModel(),scanLimit=40)=>normalizeHyattInitialPrices(parsedInitial(model),{...request,scanLimit},10000);
function ready():HyattInitialPriceResult {return {...emptyHyattPublicPrices(request,'ready'),inspection:'owned-tab',page:null,bindingEvidence:null,operations:{currency:null,guests:null},initialData:normalize(),diagnostic:null};}

test('complete serialized provider shape becomes base nightly cash plus separately typed nightly alternatives',()=>{
 const parsed=parsedInitial();assert.equal(parsed.status,'captured');assert.doesNotMatch(JSON.stringify(parsed),/PRIVATE-SYNTHETIC|userProfile|envVars/);
 const result=normalizeHyattInitialPrices(parsed,request,10000);assert.ok(validHyattInitialPriceData(result,request.query,40));assert.deepEqual(result.properties,[{code:'hyatt-miarm',name:'Synthetic Miami Hotel',amount:198.94,payment:'cash',currency:'USD',unit:'per_room_night',unitSource:'initial-props',modifier:'from-average',reference:initialHref,nightlyIncludingFeesBeforeTaxes:198.94,nightlyAfterTax:224.82}]);assert.equal(result.status,'ready');assert.equal(result.scannedCount,1);assert.equal(result.candidateCount,1);assert.ok(Object.values(result.proof).every(value=>value==='verified'));assert.doesNotMatch(JSON.stringify(result),/points|ratePlanCode|rateFee|taxes|total|PRIVATE/);
});
test('required query siblings never inherit missing dates or guest numbers from the requested URL',()=>{
 const changes:[string,(model:any)=>void][]=[['dates',m=>{m.searchParams.checkinDate=null;}],['dates',m=>{m.quickbookModel.toDateString='2099-11-27';}],['dates',m=>{m.lengthOfStay=4;}],['dates',m=>{m.isDatedSearch=false;}],['occupancy',m=>{m.quickbookModel.children=null;}],['occupancy',m=>{m.searchParams.adults='2.0';}],['occupancy',m=>{m.quickbookModel.rooms=2;}],['occupancy',m=>{m.searchParams.kids='1';}],['occupancy',m=>{m.searchParams.rooms=null;}],['paymentMode',m=>{m.quickbookModel.isUsingPoints=null;}],['paymentMode',m=>{m.aiDefaults.isSearchingWithPoints=true;}],['paymentMode',m=>{m.aiDefaults.defaultCostRateType='TOTAL';}],['paymentMode',m=>{m.searchParams.usePoints='true';}],['denomination',m=>{m.searchParams.currency='EUR';}],['denomination',m=>{m.aiDefaults.currencyCode='EUR';}]];
 for(const [key,change] of changes){const m=initialModel();change(m);const data=normalize(m);assert.equal(data.status,'query-unverified',key);assert.notEqual(data.proof[key as keyof typeof data.proof],'verified');assert.equal(data.properties.length,0);assert.equal(data.scannedCount,0);assert.ok(validHyattInitialPriceData(data,request.query,40));}
 const m=initialModel();m.searchParams.kids='0';m.searchParams.usePoints='false';m.quickbookModel.adultsPerRoom='02';m.lengthOfStay='03';m.aiDefaults.currencyCode=null;assert.equal(normalize(m).status,'ready');
});
test('destination is decoded once, and both page destination and quickbook query must match',()=>{
 for(const value of ['Miami%252C%2520FL%252C%2520USA','Miami%ZZ','Paris',null]){const m=initialModel();m.destination=value;const d=normalize(m);assert.equal(d.status,'query-unverified');assert.equal(d.properties.length,0);assert.ok(validHyattInitialPriceData(d,request.query,40));}
 const m=initialModel();m.quickbookModel.searchQuery='Paris';assert.equal(normalize(m).proof.destination,'mismatch');
});
test('optional currency settings may both be absent, but every accepted rate still requires literal USD',()=>{
 for(const setting of [null,'USD']){const m=initialModel();m.searchParams.currency=setting;m.aiDefaults.currencyCode=setting;const good=normalize(m);assert.equal(good.status,'ready');assert.equal(good.proof.denomination,'verified');assert.equal(good.properties[0]!.payment,'cash');assert.ok(good.properties[0]!.payment==='cash');assert.equal(good.properties[0]!.currency,'USD');m.hotelData.hotelSummaries[0].leadingRate.currencyCode='EUR';const bad=normalize(m);assert.equal(bad.status,'pricing-unavailable');assert.deepEqual(bad.properties,[]);assert.deepEqual(bad.rejections,[{reason:'currency',count:1}]);assert.ok(validHyattInitialPriceData(bad,request.query,40));}
});
test('strict statuses, lower-case stable identity, currency, amount and duplicate rejection have finite counts',()=>{
 const m=initialModel(),valid=m.hotelData.hotelSummaries[0];m.hotelData.hotelSummaries=[valid,structuredClone(valid),{...structuredClone(valid),hotelDetail:{...valid.hotelDetail,spiritCode:'UPPER'}},{...structuredClone(valid),bookabilityStatus:'UNKNOWN'},{...structuredClone(valid),leadingRate:{...valid.leadingRate,status:'SOLD_OUT'}},{...structuredClone(valid),leadingRate:{...valid.leadingRate,currencyCode:'CAD'}},{...structuredClone(valid),leadingRate:{...valid.leadingRate,rate:'0'}}];
 // Distinct valid identities ensure status/currency/amount reach their own checks.
 m.hotelData.hotelSummaries.slice(3).forEach((s:any,i:number)=>{s.hotelDetail.spiritCode='mia'+i;});
 const d=normalize(m);assert.equal(d.properties.length,1);assert.equal(d.scannedCount,7);assert.deepEqual(d.rejections,[{reason:'status',count:2},{reason:'identity',count:1},{reason:'duplicate',count:1},{reason:'currency',count:1},{reason:'amount',count:1}]);assert.ok(validHyattInitialPriceData(d,request.query,40));
 for(const invalid of [0,-1,100000,'100000',' 20','USD 20','0x20','Infinity']){const m=initialModel();m.hotelData.hotelSummaries[0].leadingRate.rate=invalid;assert.equal(normalize(m).status,'pricing-unavailable');}
});
test('alternative amounts are optional and never substituted for invalid base amount',()=>{
 for(const invalid of [0,-1,100000,'not-money',null]){const m=initialModel();m.hotelData.hotelSummaries[0].leadingRate.rateAfterTax=invalid;const d=normalize(m);assert.equal(d.status,'ready');assert.equal(Object.hasOwn(d.properties[0]!,'nightlyAfterTax'),false);assert.ok(validHyattInitialPriceData(d,request.query,40));}
 const m=initialModel();m.hotelData.hotelSummaries[0].leadingRate.rate=null;assert.equal(normalize(m).properties.length,0);
});
test('parser cap and ordinary scan cap are separate and empty results do not become ready',()=>{
 const m=initialModel(),template=m.hotelData.hotelSummaries[0];m.hotelData.hotelSummaries=Array.from({length:55},(_,i)=>({...structuredClone(template),hotelDetail:{...template.hotelDetail,spiritCode:'mia'+i}}));
 const parsed=parsedInitial(m);assert.equal(parsed.counters.cappedSummaries,5);const d=normalizeHyattInitialPrices(parsed,{...request,scanLimit:3},10000);assert.equal(d.candidateCount,55);assert.equal(d.scannedCount,3);assert.equal(d.properties.length,3);assert.equal(d.parserTruncated,true);assert.equal(d.scanTruncated,true);assert.ok(validHyattInitialPriceData(d,request.query,3));
 m.hotelData.hotelSummaries=[];const empty=normalize(m);assert.equal(empty.status,'pricing-unavailable');assert.equal(empty.properties.length,0);
});
test('closed initial branch rejects cross-branch proofs, invalid rates/counts and supplied-tab requests',()=>{
 const result=ready();assert.ok(hyattPublicPricesMatch(result,request));assert.ok(hyattPublicPricesMatch(JSON.parse(JSON.stringify(result)),request));
 for(const patch of [{page:{}},{bindingEvidence:{}},{inspection:'existing-tab'},{operations:{currency:{outcome:'already-usd'},guests:null}},{initialData:undefined},{initialData:null},{unexpected:1}])assert.equal(hyattPublicPricesMatch({...result,...patch},request),false);
 assert.equal(hyattPublicPricesMatch(result,{...request,tabId:1}),false);
 const corrupt=[(d:any)=>{d.properties[0].amount=Infinity;},(d:any)=>{d.properties[0].nightlyAfterTax='224.82';},(d:any)=>{d.properties[0].reference+='&kids=0';},(d:any)=>{d.properties[0].unitSource='card';},(d:any)=>{d.properties[0].extra=true;},(d:any)=>{d.scannedCount=2;},(d:any)=>{d.parserTruncated=true;},(d:any)=>{d.proof.dates='missing';}];for(const change of corrupt){const d=structuredClone(result.initialData);change(d);assert.equal(hyattPublicPricesMatch({...result,initialData:d},request),false);}
 const legacy=emptyHyattPublicPrices(request,'site-changed');assert.ok(hyattPublicPricesMatch(legacy,request));assert.equal(Object.hasOwn(legacy,'initialData'),false);
 const failure={...legacy,initialData:null};assert.ok(hyattPublicPricesMatch(failure,request));assert.equal(JSON.parse(JSON.stringify(failure)).initialData,null);
});

test('two-room initial capture requires both real room counts and preserves unknown amount units',()=>{
 const two={...request,query:{...request.query,rooms:2}},m=initialModel();m.searchParams.rooms='2';m.quickbookModel.rooms=2;
 const good=normalizeHyattInitialPrices(parsedInitial(m),two,10000);assert.equal(good.status,'ready');assert.equal(good.properties[0]!.unit,'unverified');assert.equal(good.properties[0]!.amount,198.94);assert.ok(validHyattInitialPriceData(good,two.query,40));
 const promoted=structuredClone(good);promoted.properties[0]!.unit='per_room_night';assert.equal(validHyattInitialPriceData(promoted,two.query,40),false);
 for(const mutate of [(m:any)=>{m.searchParams.rooms='1';},(m:any)=>{m.quickbookModel.rooms=1;},(m:any)=>{m.quickbookModel.rooms=null;},(m:any)=>{m.quickbookModel.adultsPerRoom=4;}]){const bad=structuredClone(m);mutate(bad);const result=normalizeHyattInitialPrices(parsedInitial(bad),two,10000);assert.equal(result.status,'query-unverified');assert.equal(result.properties.length,0);}
});
