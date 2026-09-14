import test from 'node:test';
import assert from 'node:assert/strict';
import {coordinateRoutes,dispatchSource,type FixedRouteCandidate,type SearchOutcome,type RecoveryOutcome,type Route,type Reason} from '../src/provider-routes.js';

type Value={flights:string[]};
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
function pair(ff:Step<SearchOutcome<Value>>[],chrome:Step<SearchOutcome<Value>>[],fr:Step<RecoveryOutcome>[]|undefined=[],cr:Step<RecoveryOutcome>[]|undefined=[]){const events:string[]=[];return{events,candidates:[fixture('firefox',ff,fr,events),fixture('chrome',chrome,cr,events)]};}

test('healthy primary, including empty result, succeeds without fallback or credentials',async()=>{
 for(const flights of [[],['synthetic-flight']]){
  const f=pair([good(flights)],[]),result=await coordinateRoutes('delta',f.candidates,options());
  assert.equal(result.ok,true);if(!result.ok)throw Error('expected success');
  assert.equal(result.route,'firefox');assert.deepEqual(result.value.flights,flights);assert.deepEqual(f.events,['firefox:search:session']);
 }
});
test('secondary reusable session wins before any Keychain/helper call',async()=>{
 const f=pair([needs],[good(['synthetic-chrome'],'cache')]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,true);if(!r.ok)throw Error('expected success');assert.equal(r.route,'chrome');assert.equal(r.cache,'cache');
 assert.deepEqual(f.events,['firefox:search:session','chrome:search:session']);assert.equal(r.attempts.length,2);
 assert.equal(r.attempts[0]!.reason,'session-required');assert.ok(r.attempts.every(a=>a.durationMs===1));
});
test('unavailable primary before an owned command safely permits Chrome',async()=>{
 const f=pair([unavailable],[good()]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,true);assert.equal(r.attempts[0]!.cleanup,'not-owned');assert.equal(f.events.length,2);
});
test('both sessions precede recovery; validated false and cleanup permit second credentials',async()=>{
 const f=pair([needs],[needs,good(['synthetic-chrome'])],[recovery()],[authenticated()]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,true);if(!r.ok)throw Error('expected success');assert.equal(r.route,'chrome');
 assert.deepEqual(f.events,['firefox:search:session','chrome:search:session','firefox:recover:after-password','chrome:recover:allow','chrome:search:resumed']);
 assert.equal(r.attempts[2]!.passwordSubmission,false);assert.equal(r.attempts[3]!.passwordSubmission,true);
});
for(const submission of [true,'unknown'] as const)test('no second password after '+submission,async()=>{
 const f=pair([needs],[needs],[recovery({passwordSubmission:submission})],[authenticated()]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'password-replay-blocked');
 assert.deepEqual(f.events,['firefox:search:session','chrome:search:session','firefox:recover:after-password']);
});
test('false without a validated v2 receipt cannot authorize replay',async()=>{
 const f=pair([needs],[needs],[recovery({evidence:'unverified'})],[authenticated()]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'invalid-evidence');assert.equal(f.events.length,3);
});
test('false with unknown cleanup cannot authorize replay',async()=>{
 const f=pair([needs],[needs],[recovery({cleanup:'unknown'})],[authenticated()]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'unverified-cleanup');assert.equal(f.events.length,3);
});
test('unverified cleanup of a session search stops even a healthy secondary',async()=>{
 const f=pair([{...providerFailure,cleanup:'unknown'}],[good()]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'unverified-cleanup');assert.equal(f.events.length,1);
});
test('unknown exception is terminal and raw message/stack never enters metadata',async()=>{
 const f=pair([new Error('PRIVATE_ACCOUNT_PASSWORD_STACK')],[good()]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'unknown-error');
 assert.equal(f.events.length,1);assert.doesNotMatch(JSON.stringify(r),/PRIVATE_ACCOUNT|password|stack/i);
});
for(const reason of ['identity-conflict','trust-failure','busy','locked','cancelled','cache-provenance-changed'] as const)test('typed terminal disposition stays terminal: '+reason,async()=>{
 const f=pair([{kind:'failure',phase:reason==='cache-provenance-changed'?'cache-guard':'session',reason,eligibility:'terminal',cleanup:'confirmed'}],[good()]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,reason);assert.equal(f.events.length,1);
});
test('a successful capture followed by failed route provenance guard is not fallback eligible',async()=>{
 let captured=0;const f=pair([()=>{captured++;return {kind:'failure',phase:'cache-guard',reason:'cache-provenance-changed',eligibility:'terminal',cleanup:'confirmed'};}],[good()]);
 const r=await coordinateRoutes('delta',f.candidates,options());assert.equal(captured,1);assert.equal(r.ok,false);assert.equal(f.events.length,1);
 assert.equal(r.attempts[0]!.phase,'cache-guard');assert.equal('value' in r,false);
});
test('already aborted request starts nothing',async()=>{
 const controller=new AbortController();controller.abort();const f=pair([good()],[good()]);const r=await coordinateRoutes('delta',f.candidates,options(controller));
 assert.equal(r.ok,false);assert.deepEqual(f.events,[]);assert.deepEqual(r.attempts,[]);
});
test('cancellation during first search never launches fallback',async()=>{
 const controller=new AbortController(),f=pair([()=>{controller.abort();return needs;}],[good()]);const r=await coordinateRoutes('delta',f.candidates,options(controller));
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'cancelled');assert.equal(f.events.length,1);
});
test('cancellation during recovery never launches second credential attempt',async()=>{
 const controller=new AbortController(),f=pair([needs],[needs],[()=>{controller.abort();throw new Error('PRIVATE_CANCEL');}],[authenticated()]);
 const r=await coordinateRoutes('delta',f.candidates,options(controller));assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');
 assert.equal(r.reason,'cancelled');assert.equal(f.events.length,3);assert.doesNotMatch(JSON.stringify(r),/PRIVATE_CANCEL/);
});
for(const submission of [true,'unknown'] as const)test('verified same-candidate human completion permits search, not more credentials: '+submission,async()=>{
 const f=pair([needs,good(['synthetic-firefox'])],[needs],[authenticated({passwordSubmission:submission,human:'completed'})],[authenticated()]);
 const r=await coordinateRoutes('delta',f.candidates,options());assert.equal(r.ok,true);if(!r.ok)throw Error('expected success');assert.equal(r.route,'firefox');
 assert.deepEqual(f.events,['firefox:search:session','chrome:search:session','firefox:recover:after-password','firefox:search:resumed']);
});
test('after-password policy rejects reported pre-password human handoff',async()=>{
 const f=pair([needs],[needs],[authenticated({passwordSubmission:false,human:'completed'})],[authenticated()]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'invalid-evidence');assert.equal(f.events.length,3);
});
test('last Chrome route permits human completion without automatic password submission',async()=>{
 const f=pair([unavailable],[needs,good()],[],[authenticated({passwordSubmission:false,human:'completed'})]);const r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,true);assert.deepEqual(f.events,['firefox:search:session','chrome:search:session','chrome:recover:allow','chrome:search:resumed']);
});
test('incomplete human recovery never falls through',async()=>{
 const f=pair([needs],[needs],[recovery({passwordSubmission:'unknown',human:'incomplete',reason:'human-incomplete',eligibility:'terminal'})],[authenticated()]);
 const r=await coordinateRoutes('delta',f.candidates,options());assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'human-incomplete');assert.equal(f.events.length,3);
});
test('password rejection cannot be relabeled as a retry even with false submission',async()=>{
 const f=pair([needs],[needs],[recovery({reason:'credential-rejected'})],[authenticated()]);const r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'invalid-evidence');assert.equal(f.events.length,3);
});
test('resumed search failure cannot unlock another password after submission',async()=>{
 const f=pair([needs,providerFailure],[needs],[authenticated()],[authenticated()]);const r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'password-replay-blocked');assert.equal(f.events.length,4);
});
test('resumed search failure after proven no-submission recovery may try second eligible credentials',async()=>{
 const f=pair([needs,providerFailure],[needs,good()],[authenticated({passwordSubmission:false})],[authenticated()]);const r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,true);assert.deepEqual(f.events,['firefox:search:session','chrome:search:session','firefox:recover:after-password','firefox:search:resumed','chrome:recover:allow','chrome:search:resumed']);
});
test('no eligible credential route returns attempts without invented human handoff',async()=>{
 const f=pair([unavailable],[unavailable]);const r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'no-eligible-credential-path');assert.equal(r.attempts.length,2);assert.equal(f.events.length,2);
});
test('an adapter without recovery capability is not a credential candidate',async()=>{
 const events:string[]=[];const candidates=[fixture('firefox',[needs],undefined,events),fixture('chrome',[unavailable],undefined,events)];const r=await coordinateRoutes('delta',candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'no-eligible-credential-path');assert.equal(events.length,2);
});
test('final exhausted failure retains each candidate disposition separately',async()=>{
 const f=pair([needs],[needs],[recovery()],[recovery({reason:'network-failure'})]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'credential-paths-exhausted');
 assert.deepEqual(r.attempts.map(a=>a.reason),['session-required','session-required','provider-failure','network-failure']);
 assert.deepEqual(r.attempts.slice(2).map(a=>a.humanPolicy),['after-password','allow']);
});
test('successful output requires the candidate provenance and cleanup guard',async()=>{
 const bad={...good(['must-not-return']),provenance:'unverified'} as unknown as SearchOutcome<Value>;const f=pair([bad],[good()]),r=await coordinateRoutes('delta',f.candidates,options());
 assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');assert.equal(r.reason,'invalid-evidence');assert.equal(f.events.length,1);assert.doesNotMatch(JSON.stringify(r),/must-not-return/);
});
test('malformed enums and extra secret fields are discarded rather than logged',async()=>{
 for(const bad of [{...needs,reason:['session-required']},{...needs,secret:'PRIVATE'}, {...needs,reason:'identity-conflict',eligibility:'next-route'}]){
  const f=pair([bad as unknown as SearchOutcome<Value>],[good()]),r=await coordinateRoutes('delta',f.candidates,options());assert.equal(r.ok,false);if(r.ok)throw Error('expected failure');
  assert.equal(r.reason,'invalid-evidence');assert.equal(f.events.length,1);assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
 }
});
test('United uses only Chrome and allow policy',async()=>{
 const events:string[]=[];const c=fixture('chrome',[needs,good()],[authenticated()],events);const r=await coordinateRoutes('united',[c],options());
 assert.equal(r.ok,true);assert.deepEqual(events,['chrome:search:session','chrome:recover:allow','chrome:search:resumed']);
});
test('Firefox is final human route only after positive Chrome setup unavailability',async()=>{
 const f=pair([needs,good()],[unavailable],[authenticated({passwordSubmission:false,human:'completed'})]);
 const r=await coordinateRoutes('delta',f.candidates,options());assert.equal(r.ok,true);
 assert.deepEqual(f.events,['firefox:search:session','chrome:search:session','firefox:recover:allow','firefox:search:resumed']);
});
test('soft Chrome failure cannot authorize Firefox pre-password human handoff',async()=>{
 const f=pair([needs],[providerFailure],[recovery()]);
 const r=await coordinateRoutes('delta',f.candidates,options());assert.equal(r.ok,false);
 assert.deepEqual(f.events,['firefox:search:session','chrome:search:session','firefox:recover:after-password']);
});
test('duplicate, reordered, and unsupported routes fail before any operation',async()=>{
 for(const [source,routes] of [['delta',['chrome','firefox']],['delta',['firefox','firefox']],['united',['firefox']],['united',['chrome','firefox']]] as const){
  const events:string[]=[],cs=routes.map(r=>fixture(r,[good()],[],events));const result=await coordinateRoutes(source,cs,options());
  assert.equal(result.ok,false);if(result.ok)throw Error('expected failure');assert.equal(result.reason,'invalid-route-policy');assert.deepEqual(events,[]);
 }
});
test('Alaska bypass returns the untouched legacy result and invokes legacy once',async()=>{
 const original={flights:['legacy-synthetic']};let calls=0;const result=await dispatchSource({source:'alaska',legacy:async()=>{calls++;return original;}});
 assert.equal(result,original);assert.equal(calls,1);
});
