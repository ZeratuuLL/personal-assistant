import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performUnitedSearch} from '../src/united-search-flow.js';
import {validUnitedExecution,validUnitedSearchResult,validUnitedTimingPrefix,validUnitedCost,type UnitedSearchRequest} from '../src/united-search-protocol.js';
import type {TabsApi} from '../src/account-tabs.js';
const identity='SYNTHETIC_ACCOUNT',salt='a'.repeat(64);
const request:UnitedSearchRequest={action:'united-search',source:'united',profile:'fixture',expected:{salt,identityDigest:createHash('sha256').update(salt+'\0'+identity).digest('hex')},query:{origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:'UA677',outboundFare:'Economy Basic'}};
function assertFailure(result:Awaited<ReturnType<typeof performUnitedSearch>>,expected:unknown){
 assert.ok(validUnitedSearchResult(result));assert.equal(result.status,'search-error');
 if(result.status!=='search-error')throw Error('Expected failure');
 const {timings,cost,responseComparison,...failure}=result;assert.deepEqual(failure,expected);
 assert.ok(validUnitedTimingPrefix(timings));assert.ok(validUnitedCost(cost));
}
function browser(mode:'panel-never'|'panel-before-deadline'|'panel-late-rejection'|'panel-injection'|'panel-timeout'|'parser'|'readiness'|'injection'|'timeout'|'pending'|'error-pending'|'error-only',pending='results-loading',advance=()=>{},initialError:'page-unrecognized'|'query-mismatch'='page-unrecognized'){
 let url='about:blank',document=0,removed=0,searchProbes=0,parserCalls=0;
 const api:TabsApi={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{create:async()=>({id:2}),update:async(_id,o)=>{if(o.url){url=o.url;document++;}return {id:2};},get:async()=>({id:2,url}),remove:async()=>{removed++;}},
  scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
   let result:unknown;
   if(!o.target.documentIds){
    if(url.includes('/choose-flights')&&++searchProbes===2&&mode==='readiness')return new Promise(()=>{});
    result='ready';
   }else if(o.func.name==='unitedFlightObserver')result=null;
   else if(o.func.name==='airlineIdentity')result={state:'watching'};
   else if(o.func.name==='unitedAccountSummaryIdentity')result={state:'authenticated',identity};
   else if(o.func.name==='unitedSearchPage'){
    parserCalls++;
    if(mode==='pending'||mode==='error-pending'||mode==='error-only'){
     if(mode==='error-only'){advance();result={state:'error',reason:initialError};}
     else if(mode==='error-pending'&&parserCalls===1)result={state:'error',reason:initialError};
     else{advance();result={state:'waiting',pending};}
     return [{result:result as T,documentId:'fixture-document-'+document}];
    }
    if(o.args[0]==='capture-details'){
     if(mode==='panel-never')return new Promise(()=>{});
     if(mode==='panel-before-deadline')return new Promise<{result?:T;documentId?:string}[]>(resolve=>setTimeout(()=>resolve([{result:{state:'error',reason:'fare-unrecognized'} as T,documentId:'fixture-document-'+document}]),4800));
     if(mode==='panel-late-rejection')return new Promise((_,reject)=>setTimeout(()=>reject(Error('PRIVATE_LATE_REJECTION')),5200));
    }
    if(mode==='injection'||mode==='panel-injection'&&o.args[0]==='capture-details')throw Error('PRIVATE_INJECTION_MESSAGE');
    if(mode==='panel-timeout'&&o.args[0]==='capture-details')return [{result:{state:'error',reason:'timed-out'} as T,documentId:'fixture-document-'+document}];
    if(mode==='timeout')return new Promise(()=>{});
    result=o.args[0]==='state'?{state:'rows',rows:[{key:'fixture-row',origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDate:'2026-11-09',durationMinutes:135,stops:0,cabins:['ECO-BASIC']}]}:{state:'error',reason:'page-unrecognized'};
   }else throw Error('Unexpected fixture operation');
   return [{result:result as T,documentId:'fixture-document-'+document}];
  }},
 };
 return {api,document:()=> 'fixture-document-'+document,removed:()=>removed,parserCalls:()=>parserCalls};
}
test('United failure context rejects arbitrary strings, private additions and malformed optional objects',()=>{
 const execution={stage:'outbound-read-fares-run',cause:'injection-failed'};
 assert.ok(validUnitedExecution(execution));assert.ok(validUnitedSearchResult({status:'search-error',reason:'page-unrecognized',execution}));
 assert.ok(validUnitedSearchResult({status:'search-error',reason:'page-unrecognized'}));
 for(const invalid of [null,{},'PRIVATE',{...execution,stage:'PRIVATE'},{...execution,cause:'PRIVATE'},{...execution,url:'PRIVATE'}]){
  assert.equal(validUnitedExecution(invalid),false);assert.equal(validUnitedSearchResult({status:'search-error',reason:'page-unrecognized',execution:invalid}),false);
 }
});
test('United records parser refusal at the actual outbound action and closes its owned tab',async()=>{
 const f=browser('parser'),result=await performUnitedSearch(request,f.api,new AbortController().signal);
 assertFailure(result,{status:'search-error',reason:'page-unrecognized',execution:{stage:'outbound-capture-details-run',cause:'page-unrecognized'}});
 assert.equal(f.parserCalls(),2);assert.equal(f.removed(),1);assert.ok(validUnitedSearchResult(result));
});
test('United recovers a stalled readiness probe before executing its parser',async()=>{
 const f=browser('readiness'),result=await performUnitedSearch(request,f.api,new AbortController().signal);
 assertFailure(result,{status:'search-error',reason:'page-unrecognized',execution:{stage:'outbound-capture-details-run',cause:'page-unrecognized'}});
 assert.equal(f.parserCalls(),2);assert.equal(f.removed(),1);
});
test('United preserves the injection failure type without leaking the underlying exception',async()=>{
 const f=browser('injection'),result=await performUnitedSearch(request,f.api,new AbortController().signal);
 assertFailure(result,{status:'search-error',reason:'page-unrecognized',execution:{stage:'outbound-state-run',cause:'injection-failed'}});
 assert.equal(f.parserCalls(),1);assert.equal(f.removed(),1);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
});
test('United overall timeout retains its pending stage and is not mislabeled cancellation',async()=>{
 const f=browser('timeout'),result=await performUnitedSearch(request,f.api,new AbortController().signal,500);
 assertFailure(result,{status:'search-error',reason:'timed-out',execution:{stage:'outbound-state-run',cause:'timed-out'}});
 assert.equal(f.parserCalls(),1);assert.equal(f.removed(),1);
});

test('United local deadline reports the latest pending condition and never surfaces a stale transient reason',async()=>{
 const realNow=Date.now;let jump=0;
 try{
  Date.now=()=>realNow()+jump;
  // Whether or not a tolerated transient error preceded the loading window, a read
  // that times out while still pending reports timed-out (not the stale reason),
  // and the execution cause carries the exact latest pending condition.
  for(const mode of ['pending','error-pending'] as const)for(const pending of ['results-loading','results-count-missing','results-count-multiple','results-rows-incomplete']){
   jump=0;const f=browser(mode,pending,()=>{jump=pending==='results-loading'?36000:21000;});
   const result=await performUnitedSearch(request,f.api,new AbortController().signal);
   assertFailure(result,{status:'search-error',reason:'timed-out',execution:{stage:'outbound-state-run',cause:pending}});
   assert.equal(f.parserCalls(),mode==='pending'?1:2);assert.equal(f.removed(),1);assert.ok(validUnitedSearchResult(result));
  }
 }finally{Date.now=realNow;}
});

test('United loading read discards a transient query-mismatch on timeout but keeps a terminal mismatch as an error',async()=>{
 const realNow=Date.now;let jump=0;
 try{
  Date.now=()=>realNow()+jump;
  // Regression: correct URL params observed first (heading not yet mounted), then
  // results-loading through the deadline. The early query-mismatch must not be the
  // public reason; report timed-out and carry results-loading as the cause.
  jump=0;let f=browser('error-pending','results-loading',()=>{jump=36000;},'query-mismatch');
  let result=await performUnitedSearch(request,f.api,new AbortController().signal);
  assertFailure(result,{status:'search-error',reason:'timed-out',execution:{stage:'outbound-state-run',cause:'results-loading'}});
  assert.equal(f.parserCalls(),2);assert.equal(f.removed(),1);assert.ok(validUnitedSearchResult(result));
  // A query-mismatch that stays the terminal state (never enters loading) is a
  // genuine mismatch and is still reported as query-mismatch, not masked.
  jump=0;f=browser('error-only','results-loading',()=>{jump=21000;},'query-mismatch');
  result=await performUnitedSearch(request,f.api,new AbortController().signal);
  assertFailure(result,{status:'search-error',reason:'query-mismatch',execution:{stage:'outbound-state-run',cause:'query-mismatch'}});
  assert.equal(f.parserCalls(),1);assert.equal(f.removed(),1);assert.ok(validUnitedSearchResult(result));
 }finally{Date.now=realNow;}
});

test('United final-account timeout retains both capture milestones and measures actual call costs',async()=>{
 let url='about:blank',document=0,homeVisits=0,removed=0,waited=false,parserCalls=0;
 const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
 const api:TabsApi={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{create:async()=>({id:2}),update:async(_id,o)=>{if(o.url){url=o.url;document++;if(url.endsWith('/myunited'))homeVisits++;}return {id:2};},get:async()=>({id:2,url}),remove:async()=>{removed++;}},
  scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
   let result:unknown;
   if(!o.target.documentIds){await delay(10);result='ready';}
   else if(o.func.name==='unitedFlightObserver')result=null;
   else if(o.func.name==='airlineIdentity')result={state:'watching'};
   else if(o.func.name==='unitedAccountSummaryIdentity'){
    if(homeVisits===2)return new Promise(()=>{});
    result={state:'authenticated',identity};
   }else if(o.func.name==='unitedSearchPage'){
    parserCalls++;await delay(20);
    const [action,input]=o.args,back=input.phase==='return';
    const base={origin:back?'SFO':'SEA',destination:back?'SEA':'SFO',departureTime:back?'17:00':'17:23',arrivalTime:back?'19:00':'19:38',durationMinutes:back?120:135};
    if(action==='state'&&!waited){waited=true;result={state:'waiting',pending:'results-loading'};}
    else if(action==='state')result={state:'rows',rows:[{...base,key:back?'back':'out',arrivalDate:back?'2026-11-11':'2026-11-09',stops:0,cabins:['ECO-BASIC']}]};
    else if(action==='capture-details')result={state:'details',segments:[{...base,flightNumber:back?'UA678':'UA677',arrivalDayOffset:0,connectionMinutes:null,operatingAirline:null}]};
    else if(action==='capture-fares')result={state:'fares',fares:[{product:'Economy Basic',amount:157,from:!back}]};
    else result={state:'acted'};
   }else throw Error('Unexpected fixture operation');
   return [{result:result as T,documentId:'fixture-document-'+document}];
  }},
 };
 const result=await performUnitedSearch(request,api,new AbortController().signal,2000);
 assertFailure(result,{status:'search-error',reason:'timed-out',execution:{stage:'account-after',cause:'timed-out'}});
 if(result.status!=='search-error')throw Error();
 assert.deepEqual(result.timings?.map(t=>t.stage),['account-before','search-navigation','outbound-capture','return-capture']);
 assert.equal(result.cost?.calls,parserCalls);assert.ok(result.cost!.readyMs>=parserCalls*8);
 assert.ok(result.cost!.runMs>=parserCalls*18);assert.ok(result.cost!.pollMs>=130);assert.equal(removed,1);
});

for(const mode of ['panel-injection','panel-timeout'] as const)test('United never replays a combined panel after '+mode,async()=>{
 const f=browser(mode),result=await performUnitedSearch(request,f.api,new AbortController().signal);
 assertFailure(result,{status:'search-error',reason:mode==='panel-injection'?'page-unrecognized':'timed-out',execution:{stage:'outbound-capture-details-run',cause:mode==='panel-injection'?'injection-failed':'timed-out'}});
 assert.equal(f.parserCalls(),2,'One state read and one panel attempt');assert.equal(f.removed(),1);
});

for(const mode of ['panel-never','panel-before-deadline','panel-late-rejection'] as const)test('United owns the five-second panel deadline: '+mode,async()=>{
 const unhandled:unknown[]=[],record=(error:unknown)=>unhandled.push(error);process.on('unhandledRejection',record);
 try{
  const f=browser(mode),started=Date.now(),result=await performUnitedSearch(request,f.api,new AbortController().signal);
  const reason=mode==='panel-before-deadline'?'fare-unrecognized':'timed-out';
  assertFailure(result,{status:'search-error',reason,execution:{stage:'outbound-capture-details-run',cause:reason}});
  assert.ok(Date.now()-started>=4700);assert.equal(f.parserCalls(),2);assert.equal(f.removed(),1);
  if(result.status==='search-error')assert.ok(result.cost!.runMs>=4700);
  if(mode==='panel-late-rejection')await new Promise(resolve=>setTimeout(resolve,350));
  assert.deepEqual(unhandled,[]);assert.equal(f.parserCalls(),2);assert.equal(f.removed(),1);
 }finally{process.removeListener('unhandledRejection',record);}
});

test('United partial-list diagnostics survive a refused reveal action',async()=>{
 const f=browser('parser'),original=f.api.scripting.executeScript;
 const list={displayed:20,total:80,visibleRows:20,truncated:false,controls:[{label:'show-more',enabled:true,counterDepth:1}]};
 f.api.scripting.executeScript=async o=>o.func.name==='unitedSearchPage'?[{result:{state:'error',reason:'results-count-partial',...(o.args[0]==='state'?{list}:{})} as any,documentId:f.document()}]:original(o);
 const result=await performUnitedSearch(request,f.api,new AbortController().signal);
 assertFailure(result,{status:'search-error',reason:'results-count-partial',list,execution:{stage:'outbound-show-all-results-run',cause:'results-count-partial'}});assert.equal(f.removed(),1);
});

for(const mode of ['delayed','stalled','injection','final-partial'] as const)test('United reveal flow is once-only and bounded: '+mode,async()=>{
 const f=browser('parser'),original=f.api.scripting.executeScript,realNow=Date.now;
 let show=0,reads=0,jump=0;
 const row={key:'fixture-row',origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDate:'2026-11-09',durationMinutes:135,stops:0,cabins:['ECO-BASIC']};
 try{
  Date.now=()=>realNow()+jump;
  f.api.scripting.executeScript=async o=>{
   if(o.func.name!=='unitedSearchPage')return original(o);
   const action=o.args[0];let result:unknown;
   if(action==='show-all-results'){show++;if(mode==='injection')throw Error('PRIVATE');result={state:'acted'};}
   else if(action==='state'){
    reads++;
    if(mode==='stalled'&&reads>=3)jump+=21000;
    result=reads<=2||mode==='stalled'||mode==='final-partial'&&reads>=4?{state:'error',reason:'results-count-partial'}:{state:'rows',rows:[row]};
   }else throw Error('Unexpected excluded panel');
   return [{result:result as any,documentId:f.document()}];
  };
  const result=await performUnitedSearch({...request,query:{...request.query,outboundFlight:null,outboundFare:null},captureFilters:{outboundDeparture:[[0,1]]}},f.api,new AbortController().signal);
  assert.equal(show,1);assert.equal(f.removed(),1);assert.ok(validUnitedSearchResult(result));
  if(mode==='delayed')assert.equal(result.status,'captured');
  else{assert.equal(result.status,'search-error');if(result.status==='search-error')assert.equal(result.execution?.cause,mode==='injection'?'injection-failed':'results-count-partial');}
 }finally{Date.now=realNow;}
});

test('United reveal refusal keeps its current snapshot instead of the earlier state snapshot',async()=>{
 const f=browser('parser'),original=f.api.scripting.executeScript;
 const previous={displayed:35,total:39,visibleRows:35,truncated:false,controls:[]};
 const current={...previous,visibleRows:34,reveal:{guard:'row-count',matchingButtons:1}};
 f.api.scripting.executeScript=async o=>o.func.name==='unitedSearchPage'?[{result:{state:'error',reason:'results-count-partial',list:o.args[0]==='state'?previous:current} as any,documentId:f.document()}]:original(o);
 const result=await performUnitedSearch(request,f.api,new AbortController().signal);
 assertFailure(result,{status:'search-error',reason:'results-count-partial',list:current,execution:{stage:'outbound-show-all-results-run',cause:'results-count-partial'}});assert.equal(f.removed(),1);
});

test('United propagates actual readiness timeout metadata without turning it into account recovery',async()=>{
 const f=browser('parser'),get=f.api.tabs.get,script=f.api.scripting.executeScript,realNow=Date.now;let jump=0,inSearch=false;
 Date.now=()=>realNow()+jump;
 f.api.tabs.get=async id=>{const tab=await get(id);inSearch=!!tab.url?.includes('/choose-flights');if(inSearch)jump+=21000;return {...tab,status:'complete',frozen:true,discarded:false,autoDiscardable:true};};
 f.api.scripting.executeScript=async o=>inSearch&&!o.target.documentIds?new Promise(()=>{}):script(o);
 try{const result=await performUnitedSearch(request,f.api,new AbortController().signal);assert.ok(validUnitedSearchResult(result));assert.ok(result.status==='search-error');assert.equal(result.reason,'page-unrecognized');assert.equal(result.execution?.cause,'ready-timeout-probe-timeout');assert.equal(result.readiness?.frozen,true);assert.equal(result.readiness?.status,'complete');assert.equal(result.readiness?.attempts,1);assert.equal(result.readiness?.probeTimeouts,1);assert.equal(f.parserCalls(),0);assert.equal(f.removed(),1);}finally{Date.now=realNow;}
});

test('United confirms expansion when the successful Show all crosses the original read deadline',async()=>{
 const f=browser('parser'),original=f.api.scripting.executeScript,realNow=Date.now;let jump=0,shows=0,reads=0;Date.now=()=>realNow()+jump;
 const row={key:'fixture',origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDate:'2026-11-09',durationMinutes:135,stops:0,cabins:['ECO-BASIC']};
 f.api.scripting.executeScript=async o=>{if(o.func.name!=='unitedSearchPage')return original(o);let result:unknown;
 if(o.args[0]==='show-all-results'){shows++;jump+=21000;result={state:'acted'};}
 else if(o.args[0]==='state'){reads++;result=reads===1?{state:'error',reason:'results-count-partial'}:{state:'rows',rows:[row]};}
 else throw Error('Excluded flight must not expand');return [{result:result as any,documentId:f.document()}];};
 try{const result=await performUnitedSearch({...request,query:{...request.query,outboundFlight:null,outboundFare:null},captureFilters:{outboundDeparture:[[0,1]]}},f.api,new AbortController().signal);assert.ok(validUnitedSearchResult(result));assert.equal(result.status,'captured');assert.equal(shows,1);assert.equal(reads,3);assert.equal(f.removed(),1);}finally{Date.now=realNow;}
});


test('Firefox observation captures verified results beyond former loading and overall deadlines',async()=>{
 const f=browser('parser'),original=f.api.scripting.executeScript,realNow=Date.now;let jump=0,reads=0;Date.now=()=>realNow()+jump;
 f.api.scripting.executeScript=async o=>{
  if(o.func.name!=='unitedSearchPage')return original(o);
  const action=o.args[0];let result:unknown;
  if(action==='state'&&++reads===1){jump=360000;result={state:'waiting',pending:'results-loading'};}
  else if(action==='capture-details')result={state:'details',segments:[{origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',durationMinutes:135,flightNumber:'UA677',arrivalDayOffset:0,connectionMinutes:null,operatingAirline:null}]};
  else if(action==='capture-fares')result={state:'fares',fares:[{product:'Economy Basic',amount:157,from:true}]};
  else return original(o);
  return [{result:result as any,documentId:f.document()}];
 };
 try{
  const result=await performUnitedSearch({...request,query:{...request.query,outboundFlight:null,outboundFare:null}},f.api,new AbortController().signal,10,{observeTiming:true});
  assert.ok(validUnitedSearchResult(result));assert.equal(result.status,'captured');
  if(result.status==='captured')assert.equal(result.data.options[0]?.fares[0]?.amount,157);
  assert.equal(reads,3);assert.equal(f.removed(),1);
 }finally{Date.now=realNow;}
});

for(const point of ['readiness','panel'] as const)test('Firefox observation cancels a pending '+point+' without replay',async()=>{
 const f=browser(point==='panel'?'panel-never':'readiness'),controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),200);
 try{
  const result=await performUnitedSearch(request,f.api,controller.signal,10,{observeTiming:true});
  assert.ok(validUnitedSearchResult(result));assert.equal(result.status,'search-error');
  if(result.status==='search-error')assert.equal(result.reason,'cancelled');
  assert.equal(f.removed(),1);assert.equal(f.parserCalls(),point==='panel'?2:0);
 }finally{clearTimeout(timer);}
});

test('Firefox observation lets a panel exceed both injection and panel limits',async()=>{
 const f=browser('panel-before-deadline'),original=f.api.scripting.executeScript;
 f.api.scripting.executeScript=async o=>{
  if(o.func.name==='unitedSearchPage'&&o.args[0]==='capture-details'){
   assert.equal(o.args[2],true);await new Promise(r=>setTimeout(r,6200));
   return [{result:{state:'error',reason:'fare-unrecognized'} as any,documentId:f.document()}];
  }
  return original(o);
 };
 const result=await performUnitedSearch(request,f.api,new AbortController().signal,10,{observeTiming:true});
 assertFailure(result,{status:'search-error',reason:'fare-unrecognized',execution:{stage:'outbound-capture-details-run',cause:'fare-unrecognized'}});
 assert.equal(f.removed(),1);
});
