import test from 'node:test';
import assert from 'node:assert/strict';
import {validUnitedTimings,validUnitedQuery,validUnitedSearchRequest,validUnitedSearchResult,validUnitedPageResult,unitedSearchUrl} from '../src/united-search-protocol.js';
const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
const request={action:'united-search',source:'united',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query};
test('United wire query accepts only explicit bounded source criteria and no browser commands or credentials',()=>{
 assert.ok(validUnitedQuery(query));assert.ok(validUnitedSearchRequest(request));const u=new URL(unitedSearchUrl(query));assert.equal(u.origin,'https://www.united.com');assert.equal(u.searchParams.get('f'),'SEA');assert.equal(u.searchParams.get('tqp'),'R');
 for(const change of [{depart:'2026-02-30'},{returnDate:'2026-11-08'},{origin:'SEA&f=LAX'},{outboundFlight:'UA1'},{outboundFare:'Main'},{adults:1},{url:'https://evil.example/'},{script:'anything'}])assert.equal(validUnitedQuery({...query,...change}),false);
 for(const change of [{source:'delta'},{credential:{password:'PRIVATE'}},{expected:null},{profile:'../fixture'},{query:{...query,url:'https://evil.example/'}}])assert.equal(validUnitedSearchRequest({...request,...change}),false);
 assert.equal(validUnitedQuery({...query,outboundFlight:'UA5955,UA1853',outboundFare:'Economy Standard'}),true);
});
test('United result envelope cannot return private account data, scripts or arbitrary errors',()=>{
 assert.ok(validUnitedSearchResult({status:'search-error',reason:'incomplete-results'}));
 for(const value of [{status:'search-error',reason:'PRIVATE'},{status:'search-error',reason:'timed-out',body:'PRIVATE'},{status:'captured',data:{phase:'outbound',options:[],selectedOutbound:null,secret:'PRIVATE'}},{status:'account-required',account:{status:'authenticated',identity:'PRIVATE'}},{state:'rows',rows:[],secret:'PRIVATE'}])assert.equal(validUnitedSearchResult(value),false);
 // Exact-airport filtering can legitimately discard every nearby suggestion.
 assert.ok(validUnitedSearchResult({status:'captured',data:{phase:'outbound',options:[],selectedOutbound:null}}));
 assert.ok(validUnitedPageResult({state:'waiting'}));assert.equal(validUnitedPageResult({state:'acted',password:'PRIVATE'}),false);
});
test('every displayed row is validated as a row, independent of its array index',()=>{
 const row={key:'one',origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDate:'2026-11-09',durationMinutes:135,stops:0,cabins:['ECO-BASIC']};
 assert.ok(validUnitedPageResult({state:'rows',rows:[row,{...row,key:'two'},{...row,key:'three'}]}));
 assert.equal(validUnitedPageResult({state:'rows',rows:[row,{...row,departureTime:'25:00'}]}),false);
});

test('United timing metadata is finite, ordered, phase-specific and excludes private values',()=>{
 const outbound=['account-before','search-navigation','outbound-capture','account-after'].map((stage,i)=>({stage,elapsedMs:i*100}));
 const back=['account-before','search-navigation','outbound-capture','return-capture','account-after'].map((stage,i)=>({stage,elapsedMs:i*100}));
 assert.ok(validUnitedTimings(outbound,'outbound'));assert.ok(validUnitedTimings(back,'return'));
 assert.equal(validUnitedTimings(outbound,'return'),false);assert.equal(validUnitedTimings(back,'outbound'),false);
 for(const invalid of [[],outbound.slice(1),[...outbound].reverse(),outbound.map((v,i)=>i===1?{...v,stage:'PRIVATE'}:v),outbound.map((v,i)=>i===1?{...v,elapsedMs:-1}:v),outbound.map((v,i)=>i===1?{...v,elapsedMs:1.2}:v),outbound.map((v,i)=>i===1?{...v,elapsedMs:Number.MAX_SAFE_INTEGER+1}:v),outbound.map((v,i)=>i===1?{...v,url:'PRIVATE'}:v)])assert.equal(validUnitedTimings(invalid),false);
 const option={key:'one',origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDate:'2026-11-09',durationMinutes:135,stops:0,cabins:['ECO-BASIC'],segments:[{origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDayOffset:0,durationMinutes:135,connectionMinutes:null,flightNumber:'UA677',operatingAirline:null}],fares:[{product:'Economy Basic',amount:157,from:true}]};
 const result={status:'captured',data:{phase:'outbound',options:[option],selectedOutbound:null}};
 assert.ok(validUnitedSearchResult(result));assert.ok(validUnitedSearchResult({...result,timings:outbound}));
 assert.equal(validUnitedSearchResult({...result,timings:back}),false);assert.equal(validUnitedSearchResult({...result,timings:outbound,account:'PRIVATE'}),false);
});

test('United loading tags are finite and only allowed on waiting results',()=>{
 for(const pending of ['results-loading','results-count-missing','results-count-multiple','results-rows-incomplete'])assert.ok(validUnitedPageResult({state:'waiting',pending}));
 for(const value of [{state:'waiting',pending:'PRIVATE'},{state:'waiting',pending:'results-loading',body:'PRIVATE'},{state:'acted',pending:'results-loading'}])assert.equal(validUnitedPageResult(value),false);
});

test('United failures allow a strict completed timing prefix and four finite costs',async()=>{
 const {validUnitedTimingPrefix,validUnitedCost}=await import('../src/united-search-protocol.js');
 const stages=['account-before','search-navigation','outbound-capture','return-capture','account-after'];
 const timings=stages.map((stage,i)=>({stage,elapsedMs:i*100}));
 const cost={calls:20,readyMs:100,runMs:300,pollMs:150};
 const failure={status:'search-error',reason:'timed-out',timings:timings.slice(0,4),cost};
 assert.ok(validUnitedSearchResult(failure));assert.ok(validUnitedCost(cost));
 for(let i=0;i<=5;i++)assert.ok(validUnitedTimingPrefix(timings.slice(0,i)));
 for(const invalid of [timings.slice(1),[...timings].reverse(),[...timings,timings[0]],timings.map((t,i)=>i===1?{...t,elapsedMs:-1}:t),[{stage:'PRIVATE',elapsedMs:0}],[{...timings[0],private:'PRIVATE'}]])assert.equal(validUnitedSearchResult({...failure,timings:invalid}),false);
 for(const invalid of [{...cost,private:'PRIVATE'},{...cost,calls:Number.MAX_SAFE_INTEGER+1},{...cost,readyMs:Number.MAX_SAFE_INTEGER+1},{...cost,runMs:-1},{...cost,pollMs:1.5},null,{}])assert.equal(validUnitedSearchResult({...failure,cost:invalid}),false);
 assert.equal(validUnitedSearchResult({...failure,private:'PRIVATE'}),false);
 // Partial metadata is valid only for a failure, never a successful capture.
 const row={key:'one',origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDate:'2026-11-09',durationMinutes:135,stops:0,cabins:['ECO-BASIC'],segments:[{origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDayOffset:0,durationMinutes:135,connectionMinutes:null,flightNumber:'UA677',operatingAirline:null}],fares:[{product:'Economy Basic',amount:157,from:true}]};
 assert.equal(validUnitedSearchResult({status:'captured',data:{phase:'outbound',options:[row],selectedOutbound:null},timings:timings.slice(0,3),cost}),false);
});

test('United scope contract permits empty captures only with validated nonempty coverage',()=>{
 const captureFilters={outboundDeparture:[[1020,1022]]};
 assert.ok(validUnitedSearchRequest({...request,captureFilters}));
 assert.ok(validUnitedSearchResult({status:'captured',data:{phase:'outbound',options:[],selectedOutbound:null,captureFilters}}));
 for(const scope of [{},null,{maxCash:100},{tiers:['Unknown']},{outboundDeparture:[[0,1440]]}]){
  assert.equal(validUnitedSearchRequest({...request,captureFilters:scope}),false);
  assert.equal(validUnitedSearchResult({status:'captured',data:{phase:'outbound',options:[],selectedOutbound:null,captureFilters:scope}}),false);
 }
 assert.equal(validUnitedSearchResult({status:'captured',data:{phase:'return',options:[],selectedOutbound:null,captureFilters}}),false);
});


test('United completeness failures retain finite stage-specific causes without page data',()=>{
 for(const reason of ['results-count-partial','results-limit','results-duplicate-rows','results-changed']) {
  const stage=reason==='results-changed'?'validate-capture':'outbound-state-run';
  assert.ok(validUnitedPageResult({state:'error',reason}));
  assert.ok(validUnitedSearchResult({status:'search-error',reason,execution:{stage,cause:reason}}));
  assert.equal(validUnitedPageResult({state:'error',reason,body:'PRIVATE'}),false);
  assert.equal(validUnitedSearchResult({status:'search-error',reason,execution:{stage,cause:reason,rows:'PRIVATE'}}),false);
 }
 assert.equal(validUnitedPageResult({state:'error',reason:'results-PRIVATE'}),false);
});

 test('United partial-list diagnostics accept only bounded categories',async()=>{
 const {validUnitedListDiagnostic}=await import('../src/united-search-protocol.js');
 const list={displayed:20,total:80,visibleRows:20,truncated:false,controls:[{label:'show-more',enabled:true,counterDepth:1}]};
 assert.ok(validUnitedListDiagnostic(list));assert.ok(validUnitedPageResult({state:'error',reason:'results-count-partial',list}));assert.ok(validUnitedSearchResult({status:'search-error',reason:'results-count-partial',list}));
 for(const bad of [{...list,secret:'PRIVATE'},{...list,total:10001},{...list,displayed:-1},{...list,visibleRows:1.5},{...list,controls:Array(9).fill(list.controls[0])},{...list,controls:[{...list.controls[0],label:'PRIVATE'}]},{...list,controls:[{...list.controls[0],url:'PRIVATE'}]}]){assert.equal(validUnitedListDiagnostic(bad),false);assert.equal(validUnitedPageResult({state:'error',reason:'results-count-partial',list:bad}),false);assert.equal(validUnitedSearchResult({status:'search-error',reason:'results-count-partial',list:bad}),false);}
 assert.equal(validUnitedSearchResult({status:'search-error',reason:'timed-out',list}),false);
 });

test('United250-row protocol stays within transport or returns a bounded refusal',async()=>{
 const {unitedProducts,unitedCaptureFitsTransport,unitedResultFitsTransport}=await import('../src/united-search-protocol.js');
 const row={key:'k'.repeat(600),origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDate:'2026-11-09',durationMinutes:135,stops:3,cabins:['ECO-BASIC'],segments:Array.from({length:4},()=>({origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDayOffset:3,durationMinutes:10080,connectionMinutes:10080,flightNumber:'UA9999',operatingAirline:'漢'.repeat(160)})),fares:Object.keys(unitedProducts).map(product=>({product,amount:1000000,from:true}))};
 const data:any={phase:'outbound',options:Array.from({length:250},(_,i)=>({...row,key:String(i).padStart(600,'k')})),selectedOutbound:null};
 assert.equal(unitedCaptureFitsTransport(data),false);assert.equal(validUnitedSearchResult({status:'captured',data}),false);
 for(const option of data.options)option.segments=option.segments.map((s:any)=>({...s,operatingAirline:'United'}));
 assert.ok(unitedCaptureFitsTransport(data));const cyclic:any={};cyclic.self=cyclic;assert.equal(unitedResultFitsTransport(cyclic),false);assert.equal(unitedResultFitsTransport({number:1n}),false);assert.equal(unitedResultFitsTransport({data,metadata:'漢'.repeat(200000)}),false);assert.ok(unitedResultFitsTransport({status:'captured',data}));assert.ok(validUnitedSearchResult({status:'captured',data}));assert.ok(Buffer.byteLength(JSON.stringify({status:'captured',data}))<1000000);
 assert.ok(validUnitedPageResult({state:'rows',rows:data.options.map(({segments,fares,...r}:any)=>r)}));data.options.push({...data.options[0],key:'extra'});assert.equal(validUnitedSearchResult({status:'captured',data}),false);
});
