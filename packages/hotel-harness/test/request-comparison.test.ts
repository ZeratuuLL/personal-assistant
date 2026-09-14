import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseOccupancy,parsePayments,expandStays,validateQuery,validateCriteria,assertProviderQuerySupported,comparisonTargets} from '../src/request.js';
import {cacheKey,searchHotels,validateHotelResult} from '../src/search.js';
import {compareHotels,comparisonJSON,renderComparison,type HotelComparisonRequest} from '../src/comparison.js';
import {HotelError} from '../src/errors.js';
import type {HotelQuery,HotelResult} from '../src/types.js';
const query:HotelQuery={source:'ihg',profile:'synthetic',destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']};

test('canonical occupancy has one array truth and explicit per-room legacy translation',()=>{
 assert.deepEqual(parseOccupancy({}),[{adults:1,childAges:[]}]);
 assert.deepEqual(parseOccupancy({rooms:'2',adults:'2'}),[{adults:2,childAges:[]},{adults:2,childAges:[]}]);
 assert.deepEqual(parseOccupancy({roomAdults:'2,1',childAges:'[[7],[]]'}),[{adults:2,childAges:[7]},{adults:1,childAges:[]}]);
 for(const input of [{rooms:'10'},{adults:'9'},{adults:'0'},{adults:'2',roomAdults:'2,1'},{rooms:'1',roomAdults:'2,1'},{roomAdults:'2,1',childAges:'[[7]]'},{childAges:'[[18]]'},{childAges:'[[-1]]'},{childAges:'[[1,2,3,4,5,6,7]]'},{childAges:'[["7"]]'},{roomAdults:'2, 1'}])assert.throws(()=>parseOccupancy(input),{code:'INVALID_OCCUPANCY'});
 assert.throws(()=>validateQuery({...query,adults:1} as HotelQuery),{code:'INVALID_SEARCH'});
});
test('old IHG single-room path rejects multi-room and children before all browser/account operations',async()=>{
 for(const occupancy of [[{adults:2,childAges:[]},{adults:2,childAges:[]}],[{adults:1,childAges:[7]}],[{adults:5,childAges:[]}]]){
  assert.throws(()=>assertProviderQuerySupported({...query,occupancy}),{code:'OCCUPANCY_UNSUPPORTED'});
  // This nonexistent synthetic profile cannot reach Keychain or browser work: the
  // occupancy guard must reject earlier than account initialization or binding.
  await assert.rejects(searchHotels({...query,occupancy}),{code:'OCCUPANCY_UNSUPPORTED'});
 }
 await assert.rejects(searchHotels({...query,currency:'EUR'}),{code:'CURRENCY_UNSUPPORTED'});
});
test('inclusive flexible stays are bounded and weekdays exclude Friday and Saturday nights',()=>{
 assert.deepEqual(expandStays({arrivalFrom:'2099-11-23',arrivalThrough:'2099-11-25',nights:2}),[{checkIn:'2099-11-23',checkOut:'2099-11-25'},{checkIn:'2099-11-24',checkOut:'2099-11-26'},{checkIn:'2099-11-25',checkOut:'2099-11-27'}]);
 const weekday=expandStays({arrivalFrom:'2099-11-01',arrivalThrough:'2099-11-07',nights:2,weekdaysOnly:true});
 assert.ok(weekday.length<7);
 for(const stay of weekday)for(let t=Date.parse(stay.checkIn);t<Date.parse(stay.checkOut);t+=86400000)assert.ok(![5,6].includes(new Date(t).getUTCDay()));
 for(const selection of [{checkIn:'2099-11-23',checkOut:'2099-11-25',nights:2},{arrivalFrom:'2099-11-01',arrivalThrough:'2099-12-02',nights:2},{checkIn:'2099-02-30',checkOut:'2099-03-02'},{checkIn:'2099-11-23',checkOut:'2099-11-23'},{arrivalFrom:'2099-11-25',arrivalThrough:'2099-11-23',nights:2}])assert.throws(()=>expandStays(selection),{code:'INVALID_SEARCH'});
});
test('payment, budget and source/profile validation is explicit',()=>{
 assert.deepEqual(parsePayments(),['cash','points']);assert.deepEqual(parsePayments('cash_points,cash'),['cash','cash_points']);
 assert.throws(()=>parsePayments('certificate'),{code:'PAYMENT_UNSUPPORTED'});
 assert.throws(()=>parsePayments('points,points'),{code:'INVALID_PAYMENT'});
 assert.throws(()=>validateCriteria({budgets:{cash:{min:10,max:9}}}),{code:'INVALID_BUDGET'});
 assert.throws(()=>validateCriteria({budgets:{points:{program:'',max:2000}}}),{code:'INVALID_BUDGET'});
 assert.throws(()=>validateCriteria({scanLimit:31}),{code:'INVALID_SEARCH'});
 assert.deepEqual(comparisonTargets(['ihg','hilton'],['selected']),[{source:'ihg',profile:'selected'},{source:'hilton',profile:'selected'}]);
 assert.deepEqual(comparisonTargets(['ihg','hilton'],['first','second']),[{source:'ihg',profile:'first'},{source:'hilton',profile:'second'}]);
 for(const [sources,profiles] of [[['ihg'],[]],[['ihg','hilton'],['a','b','c']],[['ihg','ihg'],['a']]])assert.throws(()=>comparisonTargets(sources!,profiles!),{code:'INVALID_COMPARISON'});
});
test('result/cache revisions isolate account, occupancy, currency, payments and native parser coverage',()=>{
 for(const change of [{currency:'EUR'},{occupancy:[{adults:2,childAges:[]}]},{occupancy:[{adults:1,childAges:[7]}]},{payments:['cash'] as HotelQuery['payments']}])assert.notEqual(cacheKey(query,'account-a'),cacheKey({...query,...change},'account-a'));
 assert.notEqual(cacheKey(query,'account-a'),cacheKey(query,'account-b'));
 assert.equal(cacheKey(query,'account-a'),cacheKey({...query,payments:['points','cash']},'account-a'));
 const result:HotelResult={version:5,query,capturedAt:new Date().toISOString(),hotels:[],cached:false,coverage:'Full native listing.'};
 assert.throws(()=>validateHotelResult({...result,version:4} as unknown as HotelResult,query),{code:'SITE_CHANGED'});
 assert.throws(()=>validateHotelResult(result,{...query,payments:['cash','points','cash_points']}),{code:'SITE_CHANGED'});
});
test('comparison preserves sequential per-stay failures and exact attempted dates without sampling',async()=>{
 const request:HotelComparisonRequest={targets:[{source:'ihg',profile:'first'},{source:'hilton',profile:'second'},{source:'marriott',profile:'third'}],destination:query.destination,occupancy:query.occupancy,currency:query.currency,payments:query.payments,stays:{arrivalFrom:'2099-11-23',arrivalThrough:'2099-11-25',nights:2}};
 const events:string[]=[];let active=0;
 const result=await compareHotels(request,{},async q=>{
  assert.equal(active++,0);events.push(`${q.source}:${q.checkIn}`);await Promise.resolve();active--;
  if(q.source==='marriott')throw new HotelError('NETWORK_ERROR');
  return {version:5,query:q,capturedAt:new Date().toISOString(),hotels:[],cached:false,coverage:'No priced quotes in this synthetic regression.'};
 });
 assert.equal(result.outcomes.length,9);assert.equal(result.outcomes.filter(outcome=>outcome.status==='error').length,3);
 assert.deepEqual(events,['ihg:2099-11-23','hilton:2099-11-23','marriott:2099-11-23','ihg:2099-11-24','hilton:2099-11-24','marriott:2099-11-24','ihg:2099-11-25','hilton:2099-11-25','marriott:2099-11-25']);
 assert.equal(comparisonJSON(result).outcomes.length,9);assert.match(renderComparison(result),/NETWORK_ERROR/);assert.match(renderComparison(result),/2099-11-25 → 2099-11-27/);
});

test('terminal access failure stops later provider dates while other providers continue',async()=>{
 const request:HotelComparisonRequest={targets:[{source:'ihg',profile:'first'},{source:'hilton',profile:'second'}],destination:query.destination,occupancy:query.occupancy,currency:query.currency,payments:query.payments,stays:{arrivalFrom:'2099-11-23',arrivalThrough:'2099-11-25',nights:2}};
 for(const code of ['NETWORK_ERROR','SITE_CHANGED','ACCESS_DENIED','SIGNED_OUT','LOGIN_UNCONFIRMED','IDENTITY_UNVERIFIED','PROFILE_BUSY','HOTEL_BROWSER_CONNECTION_REQUIRED','LOGIN_CANCELLED','PRICING_UNAVAILABLE'] as const){
  let hiltonCalls=0;
  const result=await compareHotels(request,{},async q=>{
   if(q.source==='hilton'){hiltonCalls++;throw new HotelError(code);}
   return {version:5,query:q,capturedAt:new Date().toISOString(),hotels:[],cached:false,coverage:'fixture'};
  });
  assert.equal(hiltonCalls,1);assert.equal(result.outcomes.filter(outcome=>outcome.status==='not-run').length,2);
  assert.equal(result.outcomes.filter(outcome=>outcome.status==='success').length,3);
  assert.equal(result.plannedStays.length,3);assert.equal(result.attemptedStays.length,3);
  assert.match(renderComparison(result),new RegExp('Not run after '+code));
 }
 const allStopped=await compareHotels(request,{},async()=>{throw new HotelError('ACCESS_DENIED');});
 assert.equal(allStopped.attemptedStays.length,1);assert.equal(allStopped.plannedStays.length,3);
});

test('Hilton native boundary accepts adult-room and mixed requests but rejects children before host work',async()=>{
 const hilton:HotelQuery={...query,source:'hilton',occupancy:[{adults:2,childAges:[]},{adults:1,childAges:[]}],payments:['cash_points'],currency:'EUR'};
 assert.doesNotThrow(()=>assertProviderQuerySupported(hilton));
 await assert.rejects(searchHotels({...hilton,occupancy:[{adults:1,childAges:[7]}]}),{code:'OCCUPANCY_UNSUPPORTED',step:'hilton-child-pricing-unverified'});
});
