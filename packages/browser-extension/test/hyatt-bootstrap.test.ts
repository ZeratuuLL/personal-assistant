import test from 'node:test';
import assert from 'node:assert/strict';
import {performHyattBootstrap,performHyattFormProbe,type HyattBootstrapDependencies,type HyattBootstrapTabs} from '../src/hotel/hyatt-bootstrap-flow.js';
import {validHyattBootstrapRequest,validHyattBootstrapResult,validHyattFormProbeRequest,hyattFormProbeResultMatches,hyattAccountInspectionStages,hyattLoginPinStages,type HyattBootstrapRequest,type HyattFormProbeRequest} from '../src/hotel/hyatt-bootstrap-protocol.js';
import {hyattTraditionalLoginUrl} from '../src/hotel/hyatt-recovery-protocol.js';
import {HotelFlowError,type HotelBrowserApi,type HyattResponseObservation} from '../src/hotel/tabs.js';

const fieldEvidence=(type:string,matchedBy='label-exact')=>({labelExact:'one',labelPrefix:'one',ariaExact:'none',autocomplete:'none',control:'nested',type,matchedBy});
const readyShape={trusted:true,notice:'none',username:fieldEvidence('text'),lastName:fieldEvidence('text','label-prefix'),password:fieldEvidence('password'),passwordInputs:'one',
 submit:{typeAttr:'one',effective:'one',textExact:'one',ariaExact:'none',matched:'one',disabled:false},passwordInForm:true,sameForm:true,fieldsDisabled:false,ready:true};
const departed=(documentId='account',href='https://www.hyatt.com/en-US/home'):HyattResponseObservation=>({state:'departed',documentId,href});
const pending:HyattResponseObservation={state:'pending'};
function fixture(options:{initial?:'authenticated'|'challenge'|'access-denied';submission?:string;after?:string;cleanup?:boolean;pinChanged?:boolean;lostResponse?:boolean;
 // Scripted passive observations after submission; the last one repeats.
 observations?:(HyattResponseObservation|Error)[];cycle?:boolean;
 // Pre-form investigation: never pinned, or a pinned form read as another state.
 noPin?:boolean;formState?:string;shape?:unknown;pendingStage?:string;pinReason?:string;pinThrow?:string;pinAfter?:number;
 // v19: an account v12 member-profile stop returned by inspection.
 stopStage?:string}={}){
 let time=1000,submits=0,shows=0,closed=0,navigations=0,observed=0,pinAttempts=0;const log:string[]=[];
 const request:HyattBootstrapRequest={source:'hyatt',profile:'fixture',action:'bootstrap',credential:{username:'synthetic-member',lastName:'SURNAME_CANARY',password:'PASSWORD_CANARY'},automaticTimeoutMs:70000};
 const pin={documentId:'login',href:hyattTraditionalLoginUrl} as const;
 const script=options.observations??(options.after?[{state:'traditional',pin}]:[departed()]);
 const tabs:HyattBootstrapTabs={initialize:async()=>{},openAccount:async()=>17,openAccountOverview:async()=>{throw Error('bootstrap never opens the overview probe route');},openLoyalty:async()=>{throw Error('bootstrap never opens the legacy loyalty route');},openTraditional:async()=>{throw Error('bootstrap never opens the login-route probe tab');},
  inspect:async(_id,proof)=>options.stopStage!==undefined?(log.push('inspect'),{state:'site-changed',stage:options.stopStage} as never):options.pendingStage!==undefined?{state:'pending',stage:options.pendingStage} as never:options.initial==='authenticated'?{state:'authenticated',proof}:options.initial?{state:options.initial}:{state:'signed-out'},
  navigateTraditional:async(_id,url)=>{assert.equal(url,hyattTraditionalLoginUrl);navigations++;},
  pinTraditional:async(_id,expected,onReason)=>{
   // Diagnostics: an unpinned attempt may report a fixed reason; `pinThrow` reports then throws.
   if(!expected&&options.pinThrow){onReason?.(options.pinThrow as never);throw new HotelFlowError('site-changed');}
   if(!expected&&(options.noPin||options.pinAfter!==undefined&&++pinAttempts<=options.pinAfter)){if(options.pinReason)onReason?.(options.pinReason as never);return null;}
   return options.noPin||options.pinChanged&&expected?null:pin;
  },
  observeResponse:async id=>{assert.equal(id,17);assert.equal(submits,1);const index=observed++,next=script[options.cycle?index%script.length:Math.min(index,script.length-1)]!;if(next instanceof Error){log.push('observe:error');throw next;}log.push('observe:'+next.state);return next;},
  show:async()=>{shows++;},close:async()=>{closed++;log.push('close');return options.cleanup!==false;},
 };
 const api={scripting:{executeScript:async({args,target,world,func}:any)=>{
  assert.deepEqual(target,{tabId:17,documentIds:['login']});
  assert.equal(func.name,'hyattRecoveryPage');
  if(args[0]==='shape'){assert.equal(world,'ISOLATED');assert.deepEqual(args,['shape']);log.push('shape');return [{documentId:'login',result:options.shape??readyShape}];}
  assert.equal(world,'MAIN');
  if(args[0]==='inspect')return [{documentId:'login',result:submits?(options.after??'ready'):(options.formState??'ready')}];
  assert.equal(args[0],'fill-submit');assert.deepEqual(args[1],{username:'synthetic-member',lastName:'SURNAME_CANARY',password:'PASSWORD_CANARY'});submits++;
  if(options.lostResponse)throw Error('lost response');return [{documentId:'login',result:options.submission??'submitted'}];
 }}} as unknown as HotelBrowserApi;
 const dependencies:HyattBootstrapDependencies={now:()=>time,pause:async ms=>{time+=ms;},tabs:()=>tabs};
 return {api,request,dependencies,log,counts:()=>({submits,shows,closed,navigations})};
}
test('bootstrap protocol rejects identity/proof authority and extra credential fields',()=>{
 const f=fixture();assert.equal(validHyattBootstrapRequest(f.request),true);
 for(const patch of [{expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)}},{salt:'a'.repeat(64)},{action:'recover'},{credential:{...f.request.credential,extra:true}}])assert.equal(validHyattBootstrapRequest({...f.request,...patch}),false);
 for(const value of [{status:'submitted',proof:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)}},{status:'session-present',identity:'member'},{status:'authenticated'},{status:'submitted',phase:'response'}])assert.equal(validHyattBootstrapResult(value),false);
 assert.equal(validHyattBootstrapResult({status:'submitted'}),true);assert.equal(validHyattBootstrapResult({status:'challenge',phase:'form'}),true);
});
test('bootstrap submits three fields once and returns no identity claim',async()=>{
 const f=fixture(),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.deepEqual(r,{result:{status:'submitted'},cleanupComplete:true});assert.deepEqual(f.counts(),{submits:1,shows:0,closed:1,navigations:1});assert.deepEqual(f.request.credential,{username:'',lastName:'',password:''});assert.doesNotMatch(JSON.stringify(r),/CANARY|proof|salt|identity/);
});
test('bootstrap preserves session-first behavior without credential submission',async()=>{
 const f=fixture({initial:'authenticated'}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.deepEqual(r.result,{status:'session-present'});assert.deepEqual(f.counts(),{submits:0,shows:0,closed:1,navigations:0});
});
for(const status of ['challenge','credential-rejected','access-denied'])test(`bootstrap ${status} is terminal and never opens human UI`,async()=>{
 const f=fixture({after:status}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.equal(r.result.status,status);assert.equal(f.counts().submits,1);assert.equal(f.counts().shows,0);
});
test('bootstrap document drift prevents the only submission',async()=>{
 const f=fixture({pinChanged:true}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.equal(r.result.status,'site-changed');assert.equal(f.counts().submits,0);assert.equal(f.counts().closed,1);
});
test('bootstrap lost submission response is unknown effect with no retry',async()=>{
 const f=fixture({lostResponse:true}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.equal(r.result.status,'password-effect-unknown');assert.equal(f.counts().submits,1);
});
test('bootstrap waits through pending navigation and closes only after a stable departure',async()=>{
 const f=fixture({observations:[pending,pending,departed(),departed()]}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 // Lifecycle evidence only: `submitted` still needs the worker's separate attach proof.
 assert.deepEqual(r,{result:{status:'submitted'},cleanupComplete:true});assert.equal(f.counts().submits,1);assert.equal(f.counts().closed,1);
 assert.deepEqual(f.log,['observe:pending','observe:pending','observe:departed','observe:departed','close']);
});
test('bootstrap reads a traditional credential rejection after pending navigation',async()=>{
 const f=fixture({after:'credential-rejected',observations:[pending,{state:'traditional',pin:{documentId:'login',href:hyattTraditionalLoginUrl}}]}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.equal(r.result.status,'credential-rejected');assert.equal(f.counts().submits,1);assert.deepEqual(f.log,['observe:pending','observe:traditional','close']);
});
test('bootstrap navigation that never settles is an unknown effect with no replay',async()=>{
 const f=fixture({observations:[pending]}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.equal(r.result.status,'password-effect-unknown');assert.equal(f.counts().submits,1);assert.equal(f.counts().closed,1);
 assert.ok(f.log.filter(entry=>entry==='observe:pending').length>2);assert.equal(f.log.at(-1),'close');assert.equal(f.log.indexOf('close'),f.log.length-1);
});
test('bootstrap off-origin commit fails closed as an unknown effect',async()=>{
 const f=fixture({observations:[pending,new HotelFlowError('site-changed')]}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.equal(r.result.status,'password-effect-unknown');assert.equal(f.counts().submits,1);assert.deepEqual(f.log,['observe:pending','observe:error','close']);
});
test('bootstrap changing or interrupted departures never count as stable',async()=>{
 // Each pattern cycles until the response budget ends; no two consecutive polls match.
 for(const observations of [[departed('a'),departed('b')],[departed('a'),departed('a','https://www.hyatt.com/en-US/other')],[departed('a'),pending]]){
  const f=fixture({observations,cycle:true}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
  assert.equal(r.result.status,'password-effect-unknown',JSON.stringify(observations));assert.equal(f.counts().submits,1);
  assert.ok(f.log.filter(entry=>entry==='observe:departed').length>2);assert.equal(f.log.at(-1),'close');assert.equal(f.log.indexOf('close'),f.log.length-1);
 }
});
test('bootstrap maps a filled form whose submit never enabled to a fixed no-click stage',async()=>{
 const f=fixture({submission:'submit-unavailable'}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.deepEqual(r.result,{status:'unknown-page',phase:'submission',stage:'submit-still-disabled'});
 assert.equal(validHyattBootstrapResult(r.result),true);assert.equal(f.counts().submits,1);assert.equal(f.log.includes('observe:pending'),false,'no response observation without a click');
 assert.deepEqual(f.request.credential,{username:'',lastName:'',password:''});
});
test('bootstrap form phase records fixed unpinned or unrecognized stages and never submits',async()=>{
 const unpinned=fixture({noPin:true}),a=await performHyattBootstrap(unpinned.request,unpinned.api,new AbortController().signal,unpinned.dependencies);
 assert.deepEqual(a.result,{status:'unknown-page',phase:'form',stage:'login-form-unpinned'});assert.equal(unpinned.counts().submits,0);
 const unknown=fixture({formState:'unknown-page'}),b=await performHyattBootstrap(unknown.request,unknown.api,new AbortController().signal,unknown.dependencies);
 assert.deepEqual(b.result,{status:'unknown-page',phase:'form',stage:'login-form-unrecognized'});assert.equal(unknown.counts().submits,0);
 assert.equal(validHyattBootstrapResult(a.result)&&validHyattBootstrapResult(b.result),true);
});

const probe=():HyattFormProbeRequest=>({source:'hyatt',profile:'fixture',action:'probe-form',automaticTimeoutMs:70000});
const runProbe=(options:Parameters<typeof fixture>[0]={})=>{const f=fixture(options);return {f,result:performHyattFormProbe(probe(),f.api,new AbortController().signal,f.dependencies)};};
test('form probe request carries no credential and its result is finite and value-free',()=>{
 assert.equal(validHyattFormProbeRequest(probe()),true);
 for(const patch of [{credential:{username:'x',lastName:'y',password:'z'}},{action:'bootstrap'},{automaticTimeoutMs:999},{profile:'Bad Profile'}])assert.equal(validHyattFormProbeRequest({...probe(),...patch}),false);
 const scope={source:'hyatt' as const,profile:'fixture'};
 assert.equal(hyattFormProbeResultMatches({status:'form-ready',shape:readyShape},scope),true);
 for(const value of [{status:'form-ready',shape:{...readyShape,label:'Password'}},{status:'form-ready',shape:{...readyShape,username:'one'}},{status:'form-ready',shape:{...readyShape,username:{...readyShape.username,text:'Membership'}}},{status:'form-ready',shape:{...readyShape,submit:{...readyShape.submit,matched:2}}},{status:'form-ready',shape:{...readyShape,password:{...readyShape.password,matchedBy:'placeholder'}}},{status:'form-ready'},{status:'session-present',identity:'x'},{status:'authenticated'}])assert.equal(hyattFormProbeResultMatches(value,scope),false);
 // Stage output is enum-only: production stages and the two fixed form stages.
 assert.equal(hyattFormProbeResultMatches({status:'unknown-page',phase:'form',stage:'login-form-unpinned'},scope),true);
 assert.equal(hyattFormProbeResultMatches({status:'site-changed',phase:'initial-account',stage:'route-changed'},scope),true);
 for(const stage of ['private-free-form-stage','member-12345','sdk-missing'])assert.equal(hyattFormProbeResultMatches({status:'unknown-page',phase:'form',stage},scope),false,stage);
});
test('form probe reaches the pinned form, reads only shape evidence and never fills or submits',async()=>{
 const {f,result}=runProbe(),r=await result;
 assert.deepEqual(r,{result:{status:'form-ready',shape:readyShape},cleanupComplete:true});
 assert.deepEqual(f.counts(),{submits:0,shows:0,closed:1,navigations:1});assert.deepEqual(f.log,['shape','close']);
 const disabled={...readyShape,ready:false,submit:{...readyShape.submit,disabled:true}};
 const g=runProbe({formState:'unknown-page',shape:disabled}),u=await g.result;
 assert.deepEqual(u.result,{status:'form-unrecognized',shape:disabled});assert.equal(g.f.counts().submits,0);
});
test('form probe reports session reuse, unpinned forms and page refusals without credentials',async()=>{
 assert.deepEqual((await runProbe({initial:'authenticated'}).result).result,{status:'session-present'});
 assert.deepEqual((await runProbe({noPin:true}).result).result,{status:'unknown-page',phase:'form',stage:'login-form-unpinned'});
 assert.deepEqual((await runProbe({formState:'challenge'}).result).result,{status:'challenge',phase:'form'});
 // A production stage is kept; any other stage string is dropped, never echoed.
 assert.deepEqual((await runProbe({pendingStage:'account-navigation'}).result).result,{status:'unknown-page',phase:'initial-account',stage:'account-navigation'});
 assert.deepEqual((await runProbe({pendingStage:'private-free-form-stage'}).result).result,{status:'unknown-page',phase:'initial-account'});
 // v6: every fixed account-inspection stage reaches the probe result unchanged.
 for(const stage of hyattAccountInspectionStages)assert.deepEqual((await runProbe({pendingStage:stage}).result).result,{status:'unknown-page',phase:'initial-account',stage},stage);
 // v7: the last fixed pin reason replaces the generic unpinned stage.
 assert.deepEqual((await runProbe({noPin:true,pinReason:'query-mismatch'}).result).result,{status:'unknown-page',phase:'form',stage:'login-pin-query-mismatch'});
 for(const stage of hyattLoginPinStages)assert.deepEqual((await runProbe({noPin:true,pinReason:stage.slice('login-pin-'.length)}).result).result,{status:'unknown-page',phase:'form',stage},stage);
 // A thrown pin attempt keeps its error status and carries the fixed reason.
 assert.deepEqual((await runProbe({pinThrow:'document-unavailable'}).result).result,{status:'site-changed',phase:'login-document',stage:'login-pin-document-unavailable'});
 // A later successful pin clears the stale reason: an unrecognized form stays unrecognized.
 const later=fixture({pinAfter:2,pinReason:'document-loading',formState:'unknown-page'});
 assert.deepEqual((await performHyattBootstrap(later.request,later.api,new AbortController().signal,later.dependencies)).result,{status:'unknown-page',phase:'form',stage:'login-form-unrecognized'});assert.equal(later.counts().submits,0);
 // Bootstrap reports the same stage and never submits.
 const f=fixture({pendingStage:'account-signin-unanchored'}),answer=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.deepEqual(answer.result,{status:'unknown-page',phase:'initial-account',stage:'account-signin-unanchored'});assert.equal(f.counts().submits,0);
 const bad=await performHyattFormProbe({...probe(),credential:{username:'x'}} as never,fixture().api,new AbortController().signal,fixture().dependencies);
 assert.deepEqual(bad,{result:{status:'site-changed'},cleanupComplete:true});
});
test('bootstrap requires cleanup and respects pre-cancellation',async()=>{
 const f=fixture({cleanup:false}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);assert.deepEqual(r,{result:{status:'cleanup-failed',phase:'cleanup'},cleanupComplete:false});
 const g=fixture(),c=new AbortController();c.abort();const cancelled=await performHyattBootstrap(g.request,g.api,c.signal,g.dependencies);assert.equal(cancelled.result.status,'cancelled');assert.equal(g.counts().submits,0);assert.equal(g.counts().closed,1);
});

test('v19: a member-profile HTTP stop ends the pre-form check after one inspection with no form, credential or submit',async()=>{
 const f=fixture({stopStage:'account-profile-http-429'}),r=await performHyattBootstrap(f.request,f.api,new AbortController().signal,f.dependencies);
 assert.deepEqual(r.result,{status:'site-changed',phase:'initial-account',stage:'account-profile-http-429'});
 assert.deepEqual(f.counts(),{submits:0,shows:0,closed:1,navigations:0});assert.deepEqual(f.log,['inspect','close']);
 assert.deepEqual(f.request.credential,{username:'',lastName:'',password:''},'the credential is cleared unused');
 const p=fixture({stopStage:'account-profile-http-429'}),probe:HyattFormProbeRequest={source:'hyatt',profile:'fixture',action:'probe-form',automaticTimeoutMs:60000};
 const answer=await performHyattFormProbe(probe,p.api,new AbortController().signal,p.dependencies);
 assert.deepEqual(answer.result,{status:'site-changed',phase:'initial-account',stage:'account-profile-http-429'});assert.deepEqual(p.log,['inspect','close']);
});
