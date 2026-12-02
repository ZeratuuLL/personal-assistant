import test from 'node:test';
import assert from 'node:assert/strict';
import {coordinateRoutes,dispatchSource,routePolicy,type FixedRouteCandidate,type SearchOutcome,type RecoveryOutcome,type Route} from '../src/provider-routes.js';

type Value={flights:string[]};
const sources=['delta','united'] as const;
const good=(flights:string[]=[],cache:'live'|'cache'='live'):SearchOutcome<Value>=>({kind:'success',value:{flights},cleanup:'confirmed',provenance:'verified',cache});
const needs:SearchOutcome<Value>={kind:'failure',phase:'session',reason:'session-required',eligibility:'credentials',cleanup:'confirmed'};
const unavailable:SearchOutcome<Value>={kind:'failure',phase:'setup',reason:'browser-unavailable',eligibility:'next-route',cleanup:'not-owned'};
const providerFailure:SearchOutcome<Value>={kind:'failure',phase:'search',reason:'provider-failure',eligibility:'next-route',cleanup:'confirmed'};
const recovery=(change:Partial<RecoveryOutcome>={}):RecoveryOutcome=>({kind:'failure',reason:'provider-failure',evidence:'validated-v2',passwordSubmission:false,cleanup:'confirmed',human:'none',eligibility:'next-route',...change});
const authenticated=(change:Partial<RecoveryOutcome>={}):RecoveryOutcome=>recovery({kind:'authenticated',reason:'none',passwordSubmission:true,...change});
type Step<T>=T|Error|(()=>T|Promise<T>);
function fixture(route:Route,searches:Step<SearchOutcome<Value>>[],recoveries:Step<RecoveryOutcome>[]|undefined,events:string[]):FixedRouteCandidate<Value>{
 const take=async<T>(steps:Step<T>[]):Promise<T>=>{assert.ok(steps.length,'Unexpected extra operation');const step=steps.shift()!;if(step instanceof Error)throw step;return typeof step==='function'?(step as ()=>T|Promise<T>)():step;};
 return {route,searchSession:async c=>{events.push(route+':search:'+(c.afterRecovery?'resumed':'session'));return take(searches);},...(recoveries?{recover:async(c:{signal:AbortSignal;humanPolicy:'allow'|'after-password'})=>{events.push(route+':recover:'+c.humanPolicy);return take(recoveries);}}:{})};
}
function options(controller=new AbortController()){let tick=0;return{signal:controller.signal,now:()=>++tick};}
function single(searches:Step<SearchOutcome<Value>>[],recoveries:Step<RecoveryOutcome>[]|undefined=[]){const events:string[]=[];return{events,candidates:[fixture('chrome',searches,recoveries,events)]};}

test('Delta and United each have exactly one route, Chrome',()=>{
 assert.deepEqual(routePolicy,{delta:['chrome'],united:['chrome']});
});
for(const source of sources){
 test(`${source}: a healthy session, including an empty result, succeeds without credentials`,async()=>{
  for(const flights of [[],['synthetic-flight']]){
   const f=single([good(flights)]),result=await coordinateRoutes(source,f.candidates,options());
   assert.equal(result.ok,true);if(!result.ok)throw Error('expected success');
   assert.equal(result.route,'chrome');assert.deepEqual(result.value.flights,flights);assert.deepEqual(f.events,['chrome:search:session']);
   assert.ok(result.attempts.every(a=>a.durationMs===1));
  }
 });
 test(`${source}: a search and a recovery each plan exactly the Chrome route, with the allow policy`,async()=>{
  const f=single([needs,good(['synthetic-chrome'])],[authenticated()]),r=await coordinateRoutes(source,f.candidates,options());
  assert.equal(r.ok,true);if(!r.ok)throw Error('expected success');assert.equal(r.route,'chrome');
  assert.deepEqual(f.events,['chrome:search:session','chrome:recover:allow','chrome:search:resumed']);
  assert.deepEqual(r.attempts.map(a=>[a.route,a.operation]),[['chrome','session-search'],['chrome','recovery'],['chrome','recovered-search']]);
  assert.equal(r.attempts[1]!.humanPolicy,'allow');assert.equal(r.attempts[1]!.passwordSubmission,true);
 });
 test(`${source}: human completion without an automatic password submission is accepted`,async()=>{
  const f=single([needs,good()],[authenticated({passwordSubmission:false,human:'completed'})]);const r=await coordinateRoutes(source,f.candidates,options());
  assert.equal(r.ok,true);assert.deepEqual(f.events,['chrome:search:session','chrome:recover:allow','chrome:search:resumed']);
 });
 test(`${source}: an unavailable browser or a route without recovery offers no other route`,async()=>{
  const f=single([unavailable]);const r=await coordinateRoutes(source,f.candidates,options());
  assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'no-eligible-credential-path');assert.equal(r.attempts.length,1);assert.deepEqual(f.events,['chrome:search:session']);
  const events:string[]=[];const s=await coordinateRoutes(source,[fixture('chrome',[needs],undefined,events)],options());
  assert.equal(s.ok,false);if(s.ok)throw Error('expected failure');assert.equal(s.reason,'no-eligible-credential-path');assert.equal(events.length,1);
 });
 test(`${source}: a failed recovery ends the request; no second password is tried`,async()=>{
  for(const [change,reason] of [[{},'credential-paths-exhausted'],[{passwordSubmission:true},'password-replay-blocked'],[{passwordSubmission:'unknown'},'password-replay-blocked'],
   [{evidence:'unverified'},'invalid-evidence'],[{cleanup:'unknown'},'unverified-cleanup'],[{reason:'credential-rejected'},'invalid-evidence'],
   [{passwordSubmission:'unknown',human:'incomplete',reason:'human-incomplete',eligibility:'terminal'},'human-incomplete'],
   [{reason:'login-timeout',eligibility:'terminal',human:'incomplete',passwordSubmission:true},'login-timeout']] as const){
   const f=single([needs],[recovery(change as Partial<RecoveryOutcome>)]),r=await coordinateRoutes(source,f.candidates,options());
   assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,reason);
   assert.deepEqual(f.events,['chrome:search:session','chrome:recover:allow']);
  }
 });
 test(`${source}: a resumed search that fails after recovery is not followed by more credentials`,async()=>{
  for(const [recovered,reason] of [[authenticated(),'password-replay-blocked'],[authenticated({passwordSubmission:false}),'credential-paths-exhausted']] as const){
   const f=single([needs,providerFailure],[recovered]);const r=await coordinateRoutes(source,f.candidates,options());
   assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,reason);assert.equal(f.events.length,3);
  }
 });
}
test('unverified cleanup of a session search is terminal',async()=>{
 const f=single([{...providerFailure,cleanup:'unknown'}]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'unverified-cleanup');assert.equal(f.events.length,1);
});
test('unknown exception is terminal and raw message/stack never enters metadata',async()=>{
 const f=single([new Error('PRIVATE_ACCOUNT_PASSWORD_STACK')]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'unknown-error');
 assert.equal(f.events.length,1);assert.doesNotMatch(JSON.stringify(r),/PRIVATE_ACCOUNT|password|stack/i);
});
for(const reason of ['identity-conflict','trust-failure','busy','locked','cancelled','cache-provenance-changed'] as const)test('typed terminal disposition stays terminal: '+reason,async()=>{
 const f=single([{kind:'failure',phase:reason==='cache-provenance-changed'?'cache-guard':'session',reason,eligibility:'terminal',cleanup:'confirmed'}]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,reason);assert.equal(f.events.length,1);
});
test('a successful capture followed by failed route provenance guard returns no value',async()=>{
 let captured=0;const f=single([()=>{captured++;return {kind:'failure',phase:'cache-guard',reason:'cache-provenance-changed',eligibility:'terminal',cleanup:'confirmed'};}]);
 const r=await coordinateRoutes('delta',f.candidates,options());assert.equal(captured,1);assert.equal(r.ok,false);assert.equal(f.events.length,1);
 assert.equal(r.attempts[0]!.phase,'cache-guard');assert.equal('value' in r,false);
});
test('already aborted request starts nothing',async()=>{
 const controller=new AbortController();controller.abort();const f=single([good()]);const r=await coordinateRoutes('delta',f.candidates,options(controller));
 assert.equal(r.ok,false);assert.deepEqual(f.events,[]);assert.deepEqual(r.attempts,[]);
});
test('cancellation during the search never starts recovery',async()=>{
 const controller=new AbortController(),f=single([()=>{controller.abort();return needs;}],[authenticated()]);const r=await coordinateRoutes('delta',f.candidates,options(controller));
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'cancelled');assert.equal(f.events.length,1);
});
test('cancellation during recovery never resumes the search',async()=>{
 const controller=new AbortController(),f=single([needs],[()=>{controller.abort();throw new Error('PRIVATE_CANCEL');}]);
 const r=await coordinateRoutes('delta',f.candidates,options(controller));assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');
 assert.equal(r.reason,'cancelled');assert.equal(f.events.length,2);assert.doesNotMatch(JSON.stringify(r),/PRIVATE_CANCEL/);
});
test('successful output requires the candidate provenance and cleanup guard',async()=>{
 const bad={...good(['must-not-return']),provenance:'unverified'} as unknown as SearchOutcome<Value>;const f=single([bad]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'invalid-evidence');assert.equal(f.events.length,1);assert.doesNotMatch(JSON.stringify(r),/must-not-return/);
});
test('malformed enums and extra secret fields are discarded rather than logged',async()=>{
 for(const bad of [{...needs,reason:['session-required']},{...needs,secret:'PRIVATE'}, {...needs,reason:'identity-conflict',eligibility:'next-route'}]){
  const f=single([bad as unknown as SearchOutcome<Value>]),r=await coordinateRoutes('delta',f.candidates,options());assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');
  assert.equal(r.reason,'invalid-evidence');assert.equal(f.events.length,1);assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
 }
});
test('a Firefox route, a duplicate or a second route fails before any operation',async()=>{
 const former='firefox' as Route;
 for(const [source,routes] of [['delta',[former,'chrome']],['delta',[former]],['delta',['chrome','chrome']],['united',[former]],['united',['chrome',former]],['delta',[]]] as const){
  const events:string[]=[],cs=routes.map(r=>fixture(r,[good()],[],events));const result=await coordinateRoutes(source,cs,options());
  assert.equal(result.ok,false);if(result.ok)throw Error('expected failure');assert.equal(result.reason,'invalid-route-policy');assert.deepEqual(events,[]);
 }
});
test('Alaska bypass returns the untouched legacy result and invokes legacy once',async()=>{
 const original={flights:['legacy-synthetic']};let calls=0;const result=await dispatchSource({source:'alaska',legacy:async()=>{calls++;return original;}});
 assert.equal(result,original);assert.equal(calls,1);
});
