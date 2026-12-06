import './isolated-home.js';
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {recoverRoutedCredentials,promptedRecoveryAllowanceMs,type callCredentialAccessor} from '../src/credential-accessor.js';
import {routedSearch,routeFailure,type RoutedSearchAdapter} from '../src/route-search.js';
import {FlightError,IdentityRequiredError,humanLoginWindowMs,loginTimeoutMessage,renderError} from '../src/errors.js';
import type {Attempt} from '../src/provider-routes.js';
import type {RoutedRecoveryOutcome} from '../../credential-worker/src/outcome.js';
import type {FlightSearch} from '../src/types.js';

// Stand-ins only: no helper process, browser, socket or credential. The clock is
// controlled, so the ten-minute window and its backstop pass without waiting.
const route={browser:'chrome',humanPolicy:'allow'} as const;
const settle=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
// An extension that prompts after `promptAfter` ms, stays connected and never answers.
// Like the real accessor client, it ends only when its signal is aborted.
function stalled(promptAfter:number){
 const seen={calls:0,cancelled:0};
 const invoke:typeof callCredentialAccessor=(operation,_source,_profile,onVerification,_events,options)=>new Promise((_resolve,reject)=>{
  assert.equal(operation,'recover');seen.calls++;
  setTimeout(()=>onVerification?.(),promptAfter);
  options!.signal!.addEventListener('abort',()=>{seen.cancelled++;reject(new FlightError('UNEXPECTED_RESPONSE'));},{once:true});
 });
 return {invoke,seen};
}

test('a stalled extension that stays connected after the prompt ends as one login timeout',async t=>{
 mock.timers.enable({apis:['setTimeout','Date']});t.after(()=>mock.timers.reset());
 const {invoke,seen}=stalled(90_000);let prompts=0,done:Awaited<ReturnType<typeof recoverRoutedCredentials>>|undefined;
 const run=recoverRoutedCredentials('delta','synthetic',route,{signal:new AbortController().signal,onVerificationReady:()=>{prompts++;}},invoke).then(value=>{done=value;});
 mock.timers.tick(90_000);await settle();assert.equal(prompts,1);
 // The whole window from the actual first prompt, and the cleanup allowance, pass untouched.
 mock.timers.tick(humanLoginWindowMs);await settle();assert.equal(done,undefined);assert.equal(seen.cancelled,0);
 mock.timers.tick(promptedRecoveryAllowanceMs-1);await settle();assert.equal(done,undefined);assert.equal(seen.cancelled,0);
 mock.timers.tick(1);await run;
 assert.deepEqual(done,{kind:'failure',reason:'login-timeout',evidence:'unverified',passwordSubmission:'unknown',cleanup:'unknown',human:'incomplete',eligibility:'terminal'});
 assert.deepEqual(seen,{calls:1,cancelled:1});assert.equal(prompts,1);
 assert.equal(routeFailure('login-timeout').code,'LOGIN_TIMEOUT');
});

test('a search stops at that timeout: the exact sentence, no second recovery and no replayed search',async t=>{
 mock.timers.enable({apis:['setTimeout','Date']});t.after(()=>mock.timers.reset());
 const {invoke,seen}=stalled(0);let searches=0,attempts:Attempt[]=[];
 const query:FlightSearch={provider:'delta',profile:'synthetic',origin:'SEA',destination:'SFO',depart:'2099-02-02',adults:1,children:0,points:false};
 const adapters:RoutedSearchAdapter[]=[{route:'chrome',cacheProvenance:()=>'chrome:synthetic',search:async()=>{searches++;throw new IdentityRequiredError();}}];
 let failure:unknown;
 const run=routedSearch('delta','/synthetic/not-a-real-profile',query,{refresh:true},adapters,{
  recover:(s,p,r,c)=>recoverRoutedCredentials(s,p,r,{...c,onVerificationReady:()=>{}},invoke),record:value=>{attempts=[...value];},
 }).catch(error=>{failure=error;});
 await settle();mock.timers.tick(0);await settle();
 mock.timers.tick(humanLoginWindowMs+promptedRecoveryAllowanceMs);await run;
 assert.ok(failure instanceof FlightError);assert.equal(failure.code,'LOGIN_TIMEOUT');assert.equal(renderError(failure).text,'LOGIN_TIMEOUT: '+loginTimeoutMessage);
 assert.equal(searches,1);assert.deepEqual(seen,{calls:1,cancelled:1});
 assert.deepEqual(attempts.map(a=>[a.operation,a.reason]),[['session-search','session-required'],['recovery','login-timeout']]);
});

test('the extension ending its own window first stays authoritative and the backstop never fires',async t=>{
 mock.timers.enable({apis:['setTimeout','Date']});t.after(()=>mock.timers.reset());
 const receipt:RoutedRecoveryOutcome={version:2,source:'delta',route,helperPid:123,startedAt:456,result:'failed',events:['worker-started','verification-ready'],disposition:'human-incomplete',passwordSubmission:true,cleanup:'confirmed',human:'incomplete'};
 let cancelled=0;
 const invoke:typeof callCredentialAccessor=(_op,_s,_p,onVerification,_events,options)=>new Promise(resolve=>{
  options!.signal!.addEventListener('abort',()=>{cancelled++;});
  onVerification?.();setTimeout(()=>{options!.onOutcome?.(receipt);resolve('failed');},humanLoginWindowMs+5_000);
 });
 const run=recoverRoutedCredentials('delta','synthetic',route,{signal:new AbortController().signal,onVerificationReady:()=>{}},invoke);
 mock.timers.tick(humanLoginWindowMs+5_000);const result=await run;
 assert.deepEqual(result,{kind:'failure',reason:'login-timeout',evidence:'validated-v2',passwordSubmission:true,cleanup:'confirmed',human:'incomplete',eligibility:'terminal'});
 mock.timers.tick(promptedRecoveryAllowanceMs*4);await settle();assert.equal(cancelled,0);
});

test('without a prompt no backstop is armed, and a caller cancellation is still a cancellation',async t=>{
 mock.timers.enable({apis:['setTimeout','Date']});t.after(()=>mock.timers.reset());
 const caller=new AbortController();
 const invoke:typeof callCredentialAccessor=(_op,_s,_p,_ready,_events,options)=>new Promise((_resolve,reject)=>{
  options!.signal!.addEventListener('abort',()=>reject(new FlightError('LOGIN_CANCELLED')),{once:true});
 });
 let done:Awaited<ReturnType<typeof recoverRoutedCredentials>>|undefined;
 const run=recoverRoutedCredentials('delta','synthetic',route,{signal:caller.signal},invoke).then(value=>{done=value;});
 mock.timers.tick(humanLoginWindowMs*3);await settle();assert.equal(done,undefined);
 caller.abort();await run;assert.equal(done!.reason,'cancelled');
});
