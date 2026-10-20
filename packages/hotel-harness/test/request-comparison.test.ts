import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareHotels,comparisonJSON,comparisonPaymentPlan,renderComparison,type HotelComparisonRequest } from '../src/comparison.js';
import { HotelError } from '../src/errors.js';
import { validateIhgOrdinarySearch } from '../src/providers/ihg/search.js';
import { comparisonTargets,expandStays,parseMaxDistance,parseOccupancy,parsePayments,validateCriteria } from '../src/request.js';
import { searchHotels } from '../src/search.js';
import type { HotelQuery } from '../src/types.js';
import { resultFixture } from './fixtures/result.js';
const query:HotelQuery={source:'ihg',profile:'synthetic',destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']};

test('occupancy is one room with 1-3 adults and no children',()=>{
 assert.deepEqual(parseOccupancy(undefined),[{adults:1,childAges:[]}]);
 assert.deepEqual(parseOccupancy('3'),[{adults:3,childAges:[]}]);
 for(const adults of ['0','4','9','2.5',' 1'])assert.throws(()=>parseOccupancy(adults),{code:'INVALID_OCCUPANCY'});
});
test('an unsupported currency is rejected before any browser or account operation',async()=>{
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
 for(const criteria of [{limit:null},{roomLimit:null},{budgets:null},{budgets:{cash:null}},{budgets:{cash:{max:10,extra:true}}},{budgets:{points:{program:'IHG One Rewards',max:1.5}}}] as any[])assert.throws(()=>validateCriteria(criteria),HotelError);
 assert.doesNotThrow(()=>validateCriteria({name:'Airport',brand:'Holiday Inn',maxDistanceKm:10,limit:2,roomLimit:1,budgets:{cash:{min:0,max:200},points:{program:'IHG One Rewards',min:1000,max:20000}}}));
 assert.equal(parseMaxDistance('30','mi'),48.28032);assert.equal(parseMaxDistance('12.5','km'),12.5);assert.equal(parseMaxDistance(undefined,undefined),undefined);
 for(const pair of [[undefined,'mi'],['30',undefined],['0','km'],['-1','km'],['Infinity','km'],['NaN','km'],['1','miles'],['','km']] as const)assert.throws(()=>parseMaxDistance(pair[0],pair[1]),error=>error instanceof HotelError&&error.step==='max-distance'&&/maximum is 100 mi .*IHG and Hilton.*50 mi .*Marriott/.test(error.message)&&!/check-in|checkout|calendar/.test(error.message));
 assert.throws(()=>validateIhgOrdinarySearch(query,{maxDistanceKm:160.9345}),error=>error instanceof HotelError&&error.step==='max-distance'&&/160\.9344 km/.test(error.message));
 assert.deepEqual(comparisonTargets(['ihg','hilton'],['selected']),[{source:'ihg',profile:'selected'},{source:'hilton',profile:'selected'}]);
 assert.deepEqual(comparisonTargets(['ihg','hilton'],['first','second']),[{source:'ihg',profile:'first'},{source:'hilton',profile:'second'}]);
 for(const [sources,profiles] of [[['ihg'],[]],[['ihg','hilton'],['a','b','c']],[['ihg','ihg'],['a']]])assert.throws(()=>comparisonTargets(sources!,profiles!),{code:'INVALID_COMPARISON'});
});
test('connector setup and upgrade errors include every installer-required artifact flag',()=>{
 for(const code of ['HOTEL_BROWSER_SETUP_REQUIRED','HOTEL_BROWSER_BUILD_REQUIRED','HOTEL_BROWSER_UPDATE_REQUIRED'] as const){
  const message=new HotelError(code).message;
  for(const flag of ['--build SHA256','--worker <PersonalAssistantWorker.app>','--worker-sha256 <sha256 of its Contents/Resources/worker/entry.js>'])assert.ok(message.includes(flag),`${code} ${flag}`);
  assert.doesNotMatch(message,/install\|upgrade/);
 }
});
test('comparison projects payment capabilities and reports skipped products',async()=>{
 assert.deepEqual(comparisonPaymentPlan('hilton',['cash','points','cash_points']),{requested:['cash','points','cash_points'],attempted:['cash','points','cash_points'],unsupported:[]});
 assert.deepEqual(comparisonPaymentPlan('marriott',['points']),{requested:['points'],attempted:['points'],unsupported:[]});
 assert.deepEqual(comparisonPaymentPlan('ihg',['points']),{requested:['points'],attempted:['points'],unsupported:[]});
 const calls:HotelQuery[]=[];
 const request:HotelComparisonRequest={targets:[{source:'hilton',profile:'one'},{source:'marriott',profile:'two'}],destination:'Miami',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points','cash_points'],stays:{checkIn:'2099-11-23',checkOut:'2099-11-25'}};
 const result=await compareHotels(request,{},async q=>{calls.push(q);return resultFixture(q);});
 assert.deepEqual(calls.map(call=>[call.source,call.payments]),[['hilton',['cash','points','cash_points']],['marriott',['cash','points']]]);
 assert.match(result.coverage,/marriott attempted cash, points; unsupported cash_points/);
 assert.match(renderComparison(result),/Payments requested: cash, points, cash_points; attempted: cash, points; unsupported: cash_points/);
 // Reward-only IHG comparisons dispatch the requested modes without adding cash.
 for(const payments of [['points'],['cash_points'],['points','cash_points']] as HotelQuery['payments'][]){
  const ihgCalls:HotelQuery[]=[];
  const reward=await compareHotels({...request,targets:[{source:'ihg',profile:'selected'}],payments},{},async q=>{ihgCalls.push(q);return resultFixture(q);});
  assert.deepEqual(ihgCalls.map(call=>call.payments),[payments]);
  assert.equal(reward.outcomes[0]?.status,'success');assert.equal(reward.attemptedStays.length,1);
  assert.doesNotMatch(renderComparison(reward),/PAYMENT_UNSUPPORTED|unsupported points|unsupported cash_points/);
 }
 // Marriott points-only is now attempted by the payment plan; only Points & Cash stays unsupported.
 const unsupported=await compareHotels({...request,targets:[{source:'marriott',profile:'two'}],payments:['cash_points']},{},async()=>{throw Error('must not run');});
 assert.equal(unsupported.outcomes[0]?.status,'unsupported');assert.equal(unsupported.attemptedStays.length,0);assert.match(renderComparison(unsupported),/PAYMENT_UNSUPPORTED/);
});

test('comparison preserves distinct-source concurrency, sequential per-source stays and exact attempted dates without sampling',async()=>{
 const request:HotelComparisonRequest={targets:[{source:'ihg',profile:'first'},{source:'hilton',profile:'second'},{source:'marriott',profile:'third'}],destination:query.destination,occupancy:query.occupancy,currency:query.currency,payments:query.payments,stays:{arrivalFrom:'2099-11-23',arrivalThrough:'2099-11-25',nights:2}};
 const events:string[]=[];const active=new Map<string,number>();let started=0;
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 const result=await compareHotels(request,{},async q=>{
  assert.equal(active.get(q.source)??0,0);active.set(q.source,1);events.push(`${q.source}:${q.checkIn}`);
  // Every source's first stay must be in flight before any source may finish.
  if(q.checkIn==='2099-11-23'&&++started===3)release();
  if(q.checkIn==='2099-11-23')await gate;
  await Promise.resolve();active.set(q.source,0);
  if(q.source==='marriott')throw new HotelError('NETWORK_ERROR');
  return resultFixture(q);
 });
 assert.equal(result.outcomes.length,9);assert.equal(result.outcomes.filter(outcome=>outcome.status==='error').length,3);
 assert.deepEqual(events.slice(0,3),['ihg:2099-11-23','hilton:2099-11-23','marriott:2099-11-23']);
 for(const source of ['ihg','hilton','marriott'])assert.deepEqual(events.filter(event=>event.startsWith(source)),['2099-11-23','2099-11-24','2099-11-25'].map(date=>`${source}:${date}`));
 assert.deepEqual(result.outcomes.map(outcome=>outcome.query.source+':'+outcome.query.checkIn),['ihg:2099-11-23','hilton:2099-11-23','marriott:2099-11-23','ihg:2099-11-24','hilton:2099-11-24','marriott:2099-11-24','ihg:2099-11-25','hilton:2099-11-25','marriott:2099-11-25']);
 assert.equal(comparisonJSON(result).outcomes.length,9);assert.match(renderComparison(result),/NETWORK_ERROR/);assert.match(renderComparison(result),/2099-11-25 → 2099-11-27/);
});

test('terminal access failure stops later provider dates while other providers continue',async()=>{
 const request:HotelComparisonRequest={targets:[{source:'ihg',profile:'first'},{source:'hilton',profile:'second'}],destination:query.destination,occupancy:query.occupancy,currency:query.currency,payments:query.payments,stays:{arrivalFrom:'2099-11-23',arrivalThrough:'2099-11-25',nights:2}};
 for(const code of ['NETWORK_ERROR','SITE_CHANGED','ACCESS_DENIED','SIGNED_OUT','LOGIN_UNCONFIRMED','PROFILE_BUSY','HOTEL_BROWSER_CONNECTION_REQUIRED','LOGIN_CANCELLED','PRICING_UNAVAILABLE'] as const){
  let hiltonCalls=0;
  const result=await compareHotels(request,{},async q=>{
   if(q.source==='hilton'){hiltonCalls++;throw new HotelError(code);}
   return resultFixture(q);
  });
  assert.equal(hiltonCalls,1);assert.equal(result.outcomes.filter(outcome=>outcome.status==='not-run').length,2);
  assert.equal(result.outcomes.filter(outcome=>outcome.status==='success').length,3);
  assert.equal(result.plannedStays.length,3);assert.equal(result.attemptedStays.length,3);
  assert.match(renderComparison(result),new RegExp('Not run after '+code));
 }
 const allStopped=await compareHotels(request,{},async()=>{throw new HotelError('ACCESS_DENIED');});
 assert.equal(allStopped.attemptedStays.length,1);assert.equal(allStopped.plannedStays.length,3);
});

test('comparison renders only a closed Hilton failure phase',async()=>{
 const request:HotelComparisonRequest={targets:[{source:'hilton',profile:'selected'}],destination:query.destination,occupancy:query.occupancy,currency:query.currency,payments:query.payments,stays:{checkIn:'2099-11-23',checkOut:'2099-11-25'}};
 const catalog=await compareHotels(request,{},async()=>{throw new HotelError('NETWORK_ERROR','hilton-catalog-response-received');});
 assert.match(renderComparison(catalog),/NETWORK_ERROR:[^\n]+\nStage: catalog\nCatalog progress: response-received/);
 const unrecognizedCatalog=await compareHotels(request,{},async()=>{throw new HotelError('NETWORK_ERROR','hilton-catalog-private-progress');});
 assert.match(renderComparison(unrecognizedCatalog),/Stage: catalog/);assert.doesNotMatch(renderComparison(unrecognizedCatalog),/Catalog progress:|private-progress/);
 const reason=await compareHotels(request,{},async()=>{throw new HotelError('SITE_CHANGED','hilton-catalog-environment-contract');});
 assert.match(renderComparison(reason),/Stage: catalog\nCatalog failure: environment-contract/);
 const progressReason=await compareHotels(request,{},async()=>{throw new HotelError('NETWORK_ERROR','hilton-catalog-fetch-sent-request-failed');});
 assert.match(renderComparison(progressReason),/Catalog progress: fetch-sent\nCatalog failure: request-failed/);
 const continuity=await compareHotels(request,{},async()=>{throw new HotelError('SITE_CHANGED','hilton-catalog-fetch-sent-continuity-navigation-pending-landing-hilton-sign-in');});
 assert.match(renderComparison(continuity),/Catalog progress: fetch-sent\nCatalog failure: continuity-navigation-pending\nCatalog landing: hilton-sign-in/);
 const continuityOnly=await compareHotels(request,{},async()=>{throw new HotelError('SITE_CHANGED','hilton-catalog-continuity-blank-landing-pending');});
 assert.match(renderComparison(continuityOnly),/Stage: catalog\nCatalog failure: continuity-blank\nCatalog landing: pending/);
 const mismatched=await compareHotels(request,{},async()=>{throw new HotelError('SITE_CHANGED','hilton-catalog-environment-contract-landing-pending');});
 assert.doesNotMatch(renderComparison(mismatched),/Catalog failure:|Catalog landing:/);
 const unknownLanding=await compareHotels(request,{},async()=>{throw new HotelError('SITE_CHANGED','hilton-catalog-continuity-blank-landing-private');});
 assert.doesNotMatch(renderComparison(unknownLanding),/Catalog failure:|Catalog landing:|landing-private/);
 const arbitrary=await compareHotels(request,{},async()=>{throw new HotelError('NETWORK_ERROR','private provider detail');});
 assert.doesNotMatch(renderComparison(arbitrary),/Stage:|private provider detail/);
 const named=await compareHotels(request,{},async()=>{const error=new HotelError('DESTINATION_AMBIGUOUS','hilton-catalog');error.message+=' Matched location: Miami, Australia.';throw error;});
 assert.match(renderComparison(named),/DESTINATION_AMBIGUOUS:.*Matched location: Miami, Australia\.\nStage: catalog/);
 const pricing=await compareHotels(request,{},async()=>{throw new HotelError('SITE_CHANGED','hilton-pricing-site-changed-shop-availability-hotel-3-reads-27-at-fetch-availability-code-buffer-exhausted');});
 assert.match(renderComparison(pricing),/Stage: pricing\nStep: hilton-pricing-site-changed-shop-availability-hotel-3-reads-27-at-fetch-availability-code-buffer-exhausted/);
 const bare=await compareHotels(request,{},async()=>{throw new HotelError('SITE_CHANGED','hilton-pricing-hotel-1-reads-9-at-document-absent-after-loading-route');});
 assert.match(renderComparison(bare),/Step: hilton-pricing-hotel-1-reads-9-at-document-absent-after-loading-route/);
 const open=await compareHotels(request,{},async()=>{throw new HotelError('SITE_CHANGED','hilton-pricing-MIABVHX');});
 assert.doesNotMatch(renderComparison(open),/Step:|MIABVHX/);
});

test('comparison applies provider distance to every provider while rejecting property-count selection',async()=>{
 const request:HotelComparisonRequest={destination:'Miami',occupancy:query.occupancy,currency:'USD',payments:['cash'],targets:[{source:'ihg',profile:'synthetic'},{source:'marriott',profile:'synthetic'},{source:'hilton',profile:'synthetic'}],stays:{checkIn:query.checkIn,checkOut:query.checkOut},criteria:{maxDistanceKm:24.14016,name:'Airport',limit:2}};
 const calls:{source:string;maxDistanceKm:number|undefined;name:string|undefined}[]=[];
 const result=await compareHotels(request,{refresh:true},async(q,options={})=>{
  if(q.source==='ihg')validateIhgOrdinarySearch(q,options);
  assert.equal(options.refresh,true);assert.equal(options.limit,2);
  calls.push({source:q.source,maxDistanceKm:options.maxDistanceKm,name:options.name});
  return resultFixture(q);
 });
 assert.deepEqual(calls,[{source:'ihg',maxDistanceKm:24.14016,name:'Airport'},{source:'marriott',maxDistanceKm:24.14016,name:'Airport'},{source:'hilton',maxDistanceKm:24.14016,name:'Airport'}]);
 assert.ok(result.outcomes.every(outcome=>outcome.status==='success'));
 assert.match(result.coverage,/24.14016 km applies independently to ihg, marriott, hilton provider-reported straight-line distance/);
});

test('comparison displays finite IHG stages only for IHG',async()=>{
 const request:HotelComparisonRequest={destination:'Miami',occupancy:query.occupancy,currency:'USD',payments:['cash'],targets:[{source:'ihg',profile:'synthetic'}],stays:{checkIn:query.checkIn,checkOut:query.checkOut}};
 const run=async(source:'ihg'|'hilton',step:string)=>renderComparison(await compareHotels({...request,targets:[{source,profile:'synthetic'}]}, {},async()=>{throw new HotelError('HOTEL_SEARCH_TIMEOUT',step);}));
 assert.match(await run('ihg','ihg-offers-fetch'),/Stage: offers-fetch/);
 assert.match(await run('ihg','ihg-host-timeout'),/Browser connection: request timed out; search stage unavailable/);
 assert.doesNotMatch(await run('hilton','ihg-offers-fetch'),/Stage: offers-fetch/);
 assert.doesNotMatch(await run('ihg','ihg-offers-fetch-private'),/Stage:|private/);
});

test('a failing or slow source does not block other sources and attempted stays follow planned order',async()=>{
 const request:HotelComparisonRequest={targets:[{source:'ihg',profile:'first'},{source:'hilton',profile:'second'},{source:'marriott',profile:'third'}],destination:query.destination,occupancy:query.occupancy,currency:query.currency,payments:['cash'],stays:{arrivalFrom:'2099-11-23',arrivalThrough:'2099-11-24',nights:2}};
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 const done:string[]=[];
 const result=await compareHotels(request,{},async q=>{
  if(q.source==='ihg'){await held;return resultFixture(q);}
  if(q.source==='hilton')throw new HotelError('ACCESS_DENIED');
  const found=resultFixture(q);done.push(q.checkIn);if(done.length===2)release();return found;
 });
 // IHG only finished after Marriott's two stays completed.
 assert.deepEqual(done,['2099-11-23','2099-11-24']);
 assert.deepEqual(result.outcomes.map(outcome=>outcome.status),['success','error','success','success','not-run','success']);
 assert.deepEqual(result.attemptedStays.map(stay=>stay.checkIn),['2099-11-23','2099-11-24']);
});
