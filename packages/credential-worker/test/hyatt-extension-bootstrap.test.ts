import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {bootstrapHyattExtensionAccount,type HyattBootstrapHost} from '../src/hyatt-extension-bootstrap.js';
import type {HyattBootstrapStateAccess,HyattUnboundWorkerState,HyattWorkerBinding} from '../src/hyatt-state.js';
import type {HyattBootstrapResult} from '../../browser-extension/src/hotel/hyatt-bootstrap-protocol.js';
import type {Credential} from '../src/recovery.js';
import {recoveryEvents,hyattBootstrapFreshStatuses} from '../src/outcome.js';
import {HotelHostError} from '../../browser-extension/src/hotel/host.js';

function fixture(options:{initial?:'authenticated'|'challenge'|'site-changed';fresh?:typeof hyattBootstrapFreshStatuses[number];freshStage?:string;answer?:HyattBootstrapResult;suppressed?:boolean;closeFails?:boolean;drift?:'dispatch'|'close';establishFails?:boolean;wrongSalt?:boolean;
 missing?:'prepareHyattBootstrap'|'bootstrapHyatt'|'checkHyatt';prepareError?:Error;dispatchError?:Error;freshError?:Error;clock?:{at:number};clockAfterDispatch?:number}={}){
 const timeouts:(number|undefined)[]=[],automatic:number[]=[];
 const profile='fixture',directory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles','hyatt',profile),order:string[]=[],events:string[]=[],salts:string[]=[];
 const state:HyattUnboundWorkerState={connection:{version:2,token:'c'.repeat(64),port:12345,publicKey:'synthetic',extensionId:'a'.repeat(32),extensionDirectory:'extension'},route:{version:1,source:'hyatt',profile,transport:{source:'hilton',profile:'chrome'}}};
 let marker=!!options.suppressed,submitted=0,closed=false,binding:HyattWorkerBinding|undefined;
 const access:HyattBootstrapStateAccess={readUnbound:()=>{if(binding||options.drift==='dispatch'&&submitted||options.drift==='close'&&closed)throw Error('state drift');return state;},suppressed:()=>marker,suppress:()=>{order.push('suppress');marker=true;},clear:()=>{order.push('clear');assert.equal(closed,true);assert.ok(binding);marker=false;return true;},establish:(_directory,_profile,proof)=>{order.push('establish');assert.equal(closed,true);if(options.establishFails)throw Error('binding exists');binding={version:1,source:'hyatt',profile,transport:{source:'hilton',profile:'chrome',extensionId:'a'.repeat(32)},...proof,establishedAt:1};return binding;}};
 const host:HyattBootstrapHost={wait:async()=>{order.push('wait');},checkHyatt:async(request,_signal,timeout)=>{
  order.push('attach-check');timeouts.push(timeout);assert.equal(request.action,'attach');if(request.action!=='attach')throw Error();salts.push(request.salt);
  if(salts.length===1&&options.initial!=='authenticated')return {status:options.initial??'signed-out'};
  if(salts.length>1&&options.freshError)throw options.freshError;
  if(salts.length>1&&options.fresh)return {status:options.fresh,...(options.freshStage===undefined?{}:{stage:options.freshStage})};return {status:'authenticated',proof:{salt:options.wrongSalt?'f'.repeat(64):request.salt,identityDigest:'b'.repeat(64)}};
 },prepareHyattBootstrap:async()=>{order.push('prepare');assert.equal(marker,!!options.suppressed);if(options.prepareError)throw options.prepareError;},
 bootstrapHyatt:async request=>{order.push('bootstrap');submitted++;assert.equal(marker,true);assert.deepEqual(request.credential,{username:'member',lastName:'SURNAME_CANARY',password:'PASSWORD_CANARY'});automatic.push(request.automaticTimeoutMs);if(options.clock&&options.clockAfterDispatch!==undefined)options.clock.at=options.clockAfterDispatch;if(options.dispatchError)throw options.dispatchError;return options.answer??{status:'submitted'};},close:async()=>{order.push('close');closed=true;if(options.closeFails)throw Error('cleanup');}};
 if(options.missing)delete host[options.missing];
 const credential:Credential={username:'member',lastName:'SURNAME_CANARY',password:'PASSWORD_CANARY'};
 const clock=options.clock;
 const runtime={signal:new AbortController().signal,startedAt:clock?0:Date.now(),...(clock?{now:()=>clock.at}:{}),onEvent:(value:any)=>events.push(value),hostFactory:async()=>host,state:access};
 return {profile,directory,credential,runtime,order,events,salts,timeouts,automatic,counts:()=>({marker,submitted,binding})};
}
test('bootstrap establishes only the separate fresh attach proof after clean close',async()=>{
 const f=fixture();assert.equal(await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime),'authenticated');assert.deepEqual(f.order,['wait','attach-check','prepare','suppress','bootstrap','attach-check','close','establish','clear']);
 for(const stage of ['hyatt-bootstrap-attach-signed-out','hyatt-bootstrap-armed','account-bound','session-authenticated'])assert.ok(f.events.includes(stage),stage);
 assert.equal(f.events.includes('password-effect-unknown'),false);
 assert.equal(f.salts.length,2);assert.notEqual(f.salts[0],f.salts[1]);assert.equal(f.counts().binding?.salt,f.salts[1]);assert.equal(f.counts().marker,false);assert.deepEqual(f.credential,{username:'',lastName:'',password:''});assert.doesNotMatch(JSON.stringify(f.events),/CANARY/);
});
test('bootstrap session reuse binds without submission or newly arming suppression',async()=>{
 const f=fixture({initial:'authenticated'});assert.equal(await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime),'authenticated');assert.deepEqual(f.order,['wait','attach-check','close','establish']);assert.equal(f.counts().submitted,0);
});
test('bootstrap existing suppression blocks credentials after read-only session check',async()=>{
 const f=fixture({suppressed:true});assert.equal(await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime),'unknown-page');assert.deepEqual(f.order,['wait','attach-check','close']);assert.equal(f.counts().marker,true);
});
for(const options of [{fresh:'signed-out' as const},{fresh:'challenge' as const},{closeFails:true},{drift:'dispatch' as const},{drift:'close' as const},{establishFails:true},{wrongSalt:true},{answer:{status:'credential-rejected' as const}},{answer:{status:'challenge' as const}},{answer:{status:'password-effect-unknown' as const}},{answer:{status:'submitted',proof:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)}} as unknown as HyattBootstrapResult}])test(`bootstrap failure retains marker and never claims binding success ${JSON.stringify(options)}`,async()=>{
 const f=fixture(options),r=await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);assert.notEqual(r,'authenticated');assert.equal(f.counts().marker,true);assert.equal(f.counts().binding,undefined);assert.equal(f.order.includes('clear'),false);assert.equal(f.events.includes('session-authenticated'),false);
 assert.ok(f.events.includes('hyatt-bootstrap-armed'));
});

// Every recorded event must be allowlisted, unique once deduplicated by the
// worker entry, value-free and within the persisted outcome bound.
function assertFiniteEvents(events:string[]){
 const unique=[...new Set(events)];assert.ok(unique.length<=23,'room for worker-started within the 24-event outcome bound');
 for(const event of unique)assert.ok((recoveryEvents as readonly string[]).includes(event),event);
 for(const event of unique)assert.match(event,/^[a-z0-9-]+$/);
 assert.doesNotMatch(JSON.stringify(events),/CANARY|member|state drift|binding exists|not a function/);
}

// Absolute worker deadline: startedAt + 88s - 8s cleanup = 80s on this clock.
test('bootstrap reserves 20s for the fresh attach and gives it only the actual remaining time',async()=>{
 const f=fixture({clock:{at:10000},clockAfterDispatch:50000}),r=await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(r,'authenticated');
 // 70s remain at dispatch: min(60s, 70s - 20s reserve).
 assert.deepEqual(f.automatic,[50000]);
 // First attach keeps its 15s cap; the fresh attach gets the 30s actually left.
 assert.deepEqual(f.timeouts,[15000,30000]);
});

test('bootstrap never inflates a consumed reserve and fails bounded before the fresh attach',async()=>{
 const f=fixture({clock:{at:10000},clockAfterDispatch:79500}),r=await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(r,'failed');assert.deepEqual(f.timeouts,[15000]);assert.equal(f.counts().marker,true);assert.equal(f.counts().binding,undefined);
 for(const event of ['hyatt-bootstrap-armed','hotel-budget-insufficient','hyatt-bootstrap-fresh-attach-failed','password-effect-unknown'])assert.ok(f.events.includes(event),event);
 assertFiniteEvents(f.events);
});

test('bootstrap records finite result, phase and fixed stage categories, never the raw stage',async()=>{
 const cases:[HyattBootstrapResult,string[]][]=[
  [{status:'unknown-page',phase:'form',stage:'login-form-unpinned'},['hyatt-bootstrap-result-unknown-page','hyatt-bootstrap-phase-form','hyatt-bootstrap-stage-login-form-unpinned']],
  [{status:'unknown-page',phase:'form',stage:'login-form-unrecognized'},['hyatt-bootstrap-result-unknown-page','hyatt-bootstrap-phase-form','hyatt-bootstrap-stage-login-form-unrecognized']],
  [{status:'site-changed',phase:'initial-account',stage:'route-changed'},['hyatt-bootstrap-result-site-changed','hyatt-bootstrap-phase-initial-account','hyatt-bootstrap-stage-route-changed']],
  [{status:'timeout',phase:'login-document',stage:'private-free-form-stage'},['hyatt-bootstrap-result-timeout','hyatt-bootstrap-phase-login-document','hyatt-bootstrap-stage-other']],
  [{status:'unknown-page'},['hyatt-bootstrap-result-unknown-page']],
  [{status:'unknown-page',phase:'submission',stage:'submit-still-disabled'},['hyatt-bootstrap-result-unknown-page','hyatt-bootstrap-phase-submission','hyatt-bootstrap-stage-submit-still-disabled']],
  // v6: the initial account inspection's finite reason is recorded, never `other`.
  [{status:'unknown-page',phase:'initial-account',stage:'account-signin-unanchored'},['hyatt-bootstrap-result-unknown-page','hyatt-bootstrap-phase-initial-account','hyatt-bootstrap-stage-account-signin-unanchored']],
  [{status:'unknown-page',phase:'initial-account',stage:'account-labels-missing'},['hyatt-bootstrap-result-unknown-page','hyatt-bootstrap-phase-initial-account','hyatt-bootstrap-stage-account-labels-missing']],
  // v7: the fixed traditional-login pin reason is recorded, never `other`.
  [{status:'unknown-page',phase:'form',stage:'login-pin-query-mismatch'},['hyatt-bootstrap-result-unknown-page','hyatt-bootstrap-phase-form','hyatt-bootstrap-stage-login-pin-query-mismatch']],
  [{status:'site-changed',phase:'login-document',stage:'login-pin-document-unavailable'},['hyatt-bootstrap-result-site-changed','hyatt-bootstrap-phase-login-document','hyatt-bootstrap-stage-login-pin-document-unavailable']],
 ];
 for(const [answer,expected] of cases){
  const f=fixture({answer}),r=await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
  assert.notEqual(r,'authenticated');assert.equal(f.counts().marker,true,'diagnostics never clear the marker');
  for(const event of expected)assert.ok(f.events.includes(event),event);
  assert.doesNotMatch(JSON.stringify(f.events),/private-free-form-stage/);assertFiniteEvents(f.events);
 }
});

// After an accepted answer, the fresh attach outcome is recorded as finite
// status and fixed stage events only; result and marker handling are unchanged.
test('bootstrap records the answer and finite fresh attach outcome, never the raw stage',async()=>{
 const cases:[Parameters<typeof fixture>[0],string[]][]=[
  [{fresh:'site-changed',freshStage:'account-document-unrecognized'},['hyatt-bootstrap-answer-submitted','hyatt-bootstrap-fresh-site-changed','hyatt-bootstrap-fresh-stage-account-document-unrecognized']],
  [{fresh:'site-changed',freshStage:'account-controls-missing'},['hyatt-bootstrap-answer-submitted','hyatt-bootstrap-fresh-site-changed','hyatt-bootstrap-fresh-stage-account-controls-missing']],
  [{fresh:'site-changed',freshStage:'account-identity-read-failed',answer:{status:'session-present'}},['hyatt-bootstrap-answer-session-present','hyatt-bootstrap-fresh-site-changed','hyatt-bootstrap-fresh-stage-account-identity-read-failed']],
  [{fresh:'timeout',freshStage:'private-free-form-stage'},['hyatt-bootstrap-answer-submitted','hyatt-bootstrap-fresh-timeout','hyatt-bootstrap-fresh-stage-other']],
  [{fresh:'signed-out'},['hyatt-bootstrap-answer-submitted','hyatt-bootstrap-fresh-signed-out']],
 ];
 for(const [options,expected] of cases){
  const f=fixture(options),r=await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
  assert.equal(r,'unknown-page');assert.equal(f.counts().marker,true,'diagnostics never clear the marker');assert.equal(f.counts().binding,undefined);assert.equal(f.counts().submitted,1);
  for(const event of [...expected,'password-effect-unknown'])assert.ok(f.events.includes(event),event);
  assert.equal(f.events.some(event=>event.startsWith('hyatt-bootstrap-fresh-stage-')),options!.freshStage!==undefined);
  assert.doesNotMatch(JSON.stringify(f.events),/private-free-form-stage/);assertFiniteEvents(f.events);
 }
 // A successful fresh attach emits the answer event but no fresh-failure evidence.
 const ok=fixture();assert.equal(await bootstrapHyattExtensionAccount(ok.directory,ok.profile,ok.credential,ok.runtime),'authenticated');
 assert.ok(ok.events.includes('hyatt-bootstrap-answer-submitted'));assert.equal(ok.events.some(event=>event.startsWith('hyatt-bootstrap-fresh-')),false);assertFiniteEvents(ok.events);
});

test('production-shaped host without the bootstrap capability fails before account work or suppression',async()=>{
 for(const missing of ['bootstrapHyatt','prepareHyattBootstrap','checkHyatt'] as const){
  const f=fixture({missing}),r=await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
  assert.equal(r,'failed');assert.deepEqual(f.order,['close']);assert.equal(f.counts().marker,false);assert.equal(f.counts().submitted,0);
  assert.deepEqual(f.events,['extension-reload-required']);assert.deepEqual(f.credential,{username:'',lastName:'',password:''});assertFiniteEvents(f.events);
 }
});

test('old extension capability is refused by the credential-free probe before suppression',async()=>{
 for(const [error,event] of [[new HotelHostError('update-required'),'extension-reload-required'],[new HotelHostError('connection-required'),'extension-connection-required'],[new HotelHostError('busy'),'extension-busy']] as const){
  const f=fixture({prepareError:error}),r=await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
  assert.equal(r,'failed');assert.deepEqual(f.order,['wait','attach-check','prepare','close']);assert.equal(f.counts().marker,false);assert.equal(f.counts().submitted,0);
  assert.deepEqual(f.events,['hyatt-bootstrap-attach-signed-out',event]);assert.equal(f.events.includes('password-effect-unknown'),false);
  assert.deepEqual(f.credential,{username:'',lastName:'',password:''});assertFiniteEvents(f.events);
 }
});

test('uncertain dispatch after arming preserves suppression and records only finite stages',async()=>{
 const cases:[Parameters<typeof fixture>[0],string[]][]=[
  [{dispatchError:new HotelHostError('timeout')},['hyatt-bootstrap-dispatch-failed','extension-network-error']],
  [{dispatchError:new HotelHostError('cleanup-failed')},['hyatt-bootstrap-dispatch-failed','hotel-cleanup-failed']],
  [{dispatchError:new TypeError('host.bootstrapHyatt is not a function')},['hyatt-bootstrap-dispatch-failed']],
  [{answer:{status:'submitted',extra:true} as unknown as HyattBootstrapResult},['hyatt-bootstrap-result-invalid']],
  [{drift:'dispatch'},['hyatt-bootstrap-continuity-changed']],
  [{freshError:new HotelHostError('timeout')},['hyatt-bootstrap-fresh-attach-failed','extension-network-error']],
  [{drift:'close'},['hyatt-bootstrap-continuity-changed']],
  [{establishFails:true},['hyatt-bootstrap-establish-failed']],
 ];
 for(const [options,stages] of cases){
  const f=fixture(options),r=await bootstrapHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
  assert.equal(r,'failed',JSON.stringify(stages));assert.equal(f.counts().marker,true);assert.equal(f.counts().binding,undefined);assert.equal(f.order.includes('clear'),false);
  for(const event of ['hyatt-bootstrap-attach-signed-out','hyatt-bootstrap-armed',...stages,'password-effect-unknown'])assert.ok(f.events.includes(event),event);
  assert.equal(f.events.filter(event=>event==='password-effect-unknown').length,1);
  assert.equal(f.events.includes('session-authenticated'),false);assert.deepEqual(f.credential,{username:'',lastName:'',password:''});assertFiniteEvents(f.events);
 }
});
