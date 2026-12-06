// The human-login window of a flight search, through the command entry `main` on a
// controlled clock: no real browser, accessor, extension, provider or account.
import {scratch} from './isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {main} from '../src/cli.js';
import {recoverRoutedCredentials,type callCredentialAccessor,type AccessorResult} from '../src/credential-accessor.js';
import {routedSearch,type RoutedSearchAdapter} from '../src/route-search.js';
import {exitCodes,loginTimeoutMessage,humanLoginWindowMs,SignedOutError} from '../src/errors.js';
import type {FlightSearch,SearchResult} from '../src/types.js';
import type {RoutedRecoveryOutcome} from '../../credential-worker/src/outcome.js';

const S='Human login is still needed. This attempt timed out after 10 minutes. Make sure the person is available to sign in before calling this tool again.';
const WINDOW=10*60_000,EARLIER=3*60_000;
type T=Parameters<NonNullable<Parameters<typeof test>[0]>>[0];
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const result=(query:FlightSearch):SearchResult=>({query,searchedAt:new Date().toISOString(),coverage:'initial-results',warnings:[],outbound:[{
 segments:[{marketingAirline:'Synthetic',flightNumber:'ZZ 123',origin:query.origin,destination:query.destination,departure:query.depart+'T17:30:00-07:00',arrival:query.depart+'T19:30:00-07:00'}],
 duration:'2h',durationMinutes:120,stops:0,fares:[{product:'Main',available:true,cash:123,currency:'USD',priceBasis:'per-person',priceScope:'one-way'}],
}]});
// A signed-out Delta search whose recovery prompts the person three minutes in. `ending`
// is what the worker reports `wait` ms after that prompt.
async function search(t:T,wait:number,ending:[AccessorResult,Partial<RoutedRecoveryOutcome>]) {
 const seen={signedIn:false,searches:0,recoveries:0};
 const invoke:typeof callCredentialAccessor=async(_operation,source,_profile,onVerification,_events,options)=>{
  seen.recoveries++;await sleep(EARLIER);onVerification?.();await sleep(wait);
  if(ending[0]==='authenticated')seen.signedIn=true;
  options!.onOutcome?.({version:2,helperPid:4242,startedAt:1,result:ending[0] as RoutedRecoveryOutcome['result'],events:['worker-started'],source:source as 'delta',route:options!.route!,
   passwordSubmission:true,cleanup:'confirmed',human:'none',disposition:'unknown-error',...ending[1]});
  return ending[0];
 };
 const adapters:RoutedSearchAdapter[]=[{route:'chrome',cacheProvenance:()=>'chrome:synthetic',
  search:async query=>{seen.searches++;if(!seen.signedIn)throw new SignedOutError();return result(query);}}];
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 const out:string[]=[],err:string[]=[];let promptAt:number|undefined,endedAt=0,exit:number|undefined;
 t.mock.method(console,'log',(value:unknown)=>{out.push(String(value));if(/Complete login or verification/.test(String(value)))promptAt??=Date.now();});
 t.mock.method(console,'error',(value:unknown)=>{err.push(String(value));});
 const command=main(['search','--source','delta','--profile','fixture','--origin','SEA','--destination','SFO','--depart','2099-09-15','--refresh'],
  (query,options={})=>routedSearch('delta',scratch('login-window'),query,options,adapters,{recover:(s,p,r,c)=>recoverRoutedCredentials(s,p,r,c,invoke),record:()=>{}}))
  .then(value=>{exit=value;endedAt=Date.now();});
 while(exit===undefined){t.mock.timers.tick(500);await new Promise<void>(resolve=>setImmediate(resolve));}
 await command;t.mock.timers.reset();t.mock.restoreAll();
 return {exit,out:out.join('\n'),err:err.join('\n'),sincePrompt:endedAt-promptAt!,...seen};
}
const timedOut:[AccessorResult,Partial<RoutedRecoveryOutcome>]=['failed',{events:['worker-started','verification-ready','password-form-action','extension-identity','extension-page-verification-required'],human:'incomplete',disposition:'human-incomplete'}];

test('the window starts at the first prompt: a sign-in 9 min 59 s after it is accepted',async t=>{
 const r=await search(t,WINDOW-1000,['authenticated',{events:['worker-started','verification-ready','password-form-action','account-verified','session-authenticated'],human:'completed',disposition:'authenticated'}]);
 assert.equal(r.exit,0,r.err);assert.equal(r.sincePrompt,WINDOW-1000);assert.match(r.out,/ZZ 123/);
});

test('a window that ends without sign-in gives the sentence and exit 57 once',async t=>{
 assert.equal(loginTimeoutMessage,S);assert.equal(humanLoginWindowMs,WINDOW);
 const r=await search(t,WINDOW,timedOut);
 assert.equal(r.exit,57);assert.equal(r.exit,exitCodes.LOGIN_TIMEOUT);assert.equal(r.sincePrompt,WINDOW);
 assert.ok(r.err.startsWith(`Profile 'fixture' could not complete search with source 'delta'. LOGIN_TIMEOUT: ${S}\nError code: LOGIN_TIMEOUT\nLogs saved at `),r.err);
 assert.equal((r.err+r.out).split(S).length-1,1);
});

test('nothing is retried after the timeout',async t=>{
 const r=await search(t,WINDOW,timedOut);
 assert.equal(r.recoveries,1);assert.equal(r.searches,1);assert.doesNotMatch(r.out,/ZZ 123/);
});
