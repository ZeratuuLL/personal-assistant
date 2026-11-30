// A1 human-login window, flight harness (LW-1, LW-2 and the LW-3 outcome).
// Every case enters through the command entry `main` and runs on a controlled
// clock: no real browser, accessor, extension, provider, account or password.
// HOME and TMPDIR point into the checkout's ignored .dev folder before any
// harness module loads, so profiles, locks, observations and diagnostic logs of
// these runs never touch the device's real state.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Page} from 'playwright-core';
import type {withBrowser} from '../src/browser.js';
import type {AirlineSessionState,LoginOptions} from '../src/providers/airline-session.js';
import type {callCredentialAccessor,AccessorResult} from '../src/credential-accessor.js';
import type {ErrorCode} from '../src/errors.js';
import type {ProfileStore} from '../src/profile.js';
import type {Route} from '../src/provider-routes.js';
import type {RoutedSearchAdapter} from '../src/route-search.js';
import type {FlightSearch,SearchResult} from '../src/types.js';
import type {AccountConnection,AccountProofs} from '../src/browser-transport.js';
import type {AccountHost} from '../../credential-worker/src/extension-host.js';
import type {RoutedRecoveryOutcome,RecoveryEvent} from '../../credential-worker/src/outcome.js';
import type {AccountCheck,AccountProof} from '../../browser-extension/src/account-protocol.js';

const realHome=os.homedir();
const sandbox=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','..','..','.dev','lf-login-window',String(process.pid));
fs.rmSync(sandbox,{recursive:true,force:true});
fs.mkdirSync(path.join(sandbox,'tmp'),{recursive:true});
// The profile lock runs through uv; keep its interpreter and cache where they are.
process.env.UV_CACHE_DIR??=path.join(realHome,'.cache','uv');
process.env.UV_PYTHON_INSTALL_DIR??=path.join(realHome,'.local','share','uv','python');
process.env.HOME=sandbox;process.env.TMPDIR=path.join(sandbox,'tmp');
test.after(()=>fs.rmSync(sandbox,{recursive:true,force:true}));

const {main}=await import('../src/cli.js');
const {createSearchService}=await import('../src/core.js');
const {createAuthSetup}=await import('../src/auth-setup.js');
const {profiles}=await import('../src/profile.js');
const {adapterFor}=await import('../src/providers/registry.js');
const {alaskaLogin}=await import('../src/providers/alaska.js');
const {routedSession}=await import('../src/providers/routed-session.js');
const {extensionSession,requireVerifiedAccount}=await import('../src/providers/extension-session.js');
const {routedSearch}=await import('../src/route-search.js');
const {recoverCredentials,recoverRoutedCredentials}=await import('../src/credential-accessor.js');
const {exitCodes,loginTimeoutMessage,humanLoginWindowMs,renderError,FlightError,SignedOutError,IdentityRequiredError}=await import('../src/errors.js');
const {AccountHostError}=await import('../../credential-worker/src/extension-host.js');
const {fixtureAccount}=await import('./account-fixture.js');

const S='Human login is still needed. This attempt timed out after 10 minutes. Make sure the person is available to sign in before calling this tool again.';
const MINUTE=60_000,WINDOW=10*MINUTE,EARLIER=3*MINUTE;
type T=Parameters<NonNullable<Parameters<typeof test>[0]>>[0];
const occurrences=(text:string,part:string)=>text.split(part).length-1;

// One controlled clock for the command, its waits and the doubles. `io` reports
// real work in progress (the profile lock's helper process), during which the
// clock stands still.
interface Run {exit:number;out:string[];err:string[];endedAt:number;promptAt:number|undefined;prompts:number;code:string|undefined}
async function run(t:T,argv:string[],seams:{search?:Parameters<typeof main>[1];setup?:Parameters<typeof main>[2];io?:()=>boolean;prompt?:RegExp}={}):Promise<Run> {
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 const out:string[]=[],err:string[]=[];let promptAt:number|undefined,prompts=0,endedAt=0;
 const prompt=seams.prompt??/Complete login or verification|Sign in in the dedicated browser/;
 t.mock.method(console,'log',(value:unknown)=>{const line=String(value);out.push(line);if(prompt.test(line)){prompts++;promptAt??=Date.now();}});
 t.mock.method(console,'error',(value:unknown)=>{err.push(String(value));});
 let exit:number|undefined;
 const command=main(argv,seams.search,seams.setup).then(value=>{exit=value;endedAt=Date.now();});
 const started=performance.now(),simulatedStart=Date.now();
 while(exit===undefined){
  assert.ok(performance.now()-started<9_000,'No case may take ten seconds of real time');
  assert.ok(Date.now()-simulatedStart<40*MINUTE,'The command did not end within forty simulated minutes');
  if(!seams.io?.())t.mock.timers.tick(500);
  await new Promise<void>(resolve=>setImmediate(resolve));
 }
 await command;
 const log=err.join('\n').match(/Logs saved at (.+)$/m)?.[1];
 const code=log?JSON.parse(fs.readFileSync(log,'utf8')).code as string:undefined;
 t.mock.timers.reset();t.mock.restoreAll();
 return {exit:exit!,out,err,endedAt,promptAt,prompts,code};
}
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
// T22: the flight outcome is `LOGIN_TIMEOUT: ` + S on standard error, once.
function assertTimeout(r:Run,operation:string,source:string):void {
 assert.equal(r.exit,57);assert.equal(r.exit,exitCodes.LOGIN_TIMEOUT);assert.equal(r.code,'LOGIN_TIMEOUT');
 assert.equal(r.err.length,1);
 assert.ok(r.err[0]!.startsWith(`Profile 'fixture' could not complete ${operation} with source '${source}'. LOGIN_TIMEOUT: ${S} Logs saved at `),r.err[0]);
 assert.equal(occurrences(r.err.join('\n')+r.out.join('\n'),S),1);
 assert.doesNotMatch(r.err.join('\n')+r.out.join('\n'),/\b(?:5|15|20|five|fifteen|twenty) minutes/i);
 assert.ok(r.promptAt!==undefined);assert.equal(r.prompts,1);
 assert.equal(r.endedAt-r.promptAt!,WINDOW,'The timeout comes ten minutes after the prompt, not earlier');
}
function assertOther(r:Run,code:ErrorCode):void {
 assert.equal(r.exit,exitCodes[code]);assert.equal(r.code,code);
 assert.doesNotMatch(r.err.join('\n')+r.out.join('\n'),/LOGIN_TIMEOUT|timed out after 10 minutes/);
}
const result=(query:FlightSearch):SearchResult=>({query,searchedAt:new Date().toISOString(),coverage:'initial-results',warnings:[],outbound:[{
 segments:[{marketingAirline:'Synthetic',flightNumber:'ZZ 123',origin:query.origin,destination:query.destination,departure:query.depart+'T17:30:00-07:00',arrival:query.depart+'T19:30:00-07:00'}],
 duration:'2h',durationMinutes:120,stops:0,fares:[{product:'Main',available:true,cash:123,currency:'USD',priceBasis:'per-person',priceScope:'one-way'}],
}]});
const searchArgs=(source:string)=>['search','--source',source,'--profile','fixture','--origin','SEA','--destination','SFO','--depart','2099-09-15','--refresh'];
const loginArgs=(source:string,interactive=false)=>['auth','login','--source',source,'--profile','fixture',...(interactive?['--interactive']:[])];
const setupArgs=(source:string)=>['auth','setup','--source',source,'--profile','fixture'];

test('the timeout has its own code, exit status and the exact sentence',()=>{
 assert.equal(loginTimeoutMessage,S);assert.equal(humanLoginWindowMs,WINDOW);
 assert.equal(exitCodes.LOGIN_TIMEOUT,57);
 assert.equal(Object.values(exitCodes).filter(value=>value===57).length,1);
 assert.deepEqual(renderError(new FlightError('LOGIN_TIMEOUT')),{text:'LOGIN_TIMEOUT: '+S,exitCode:57});
});

// ---------------------------------------------------------------------------
// LW-1. Alaska sign-in in the dedicated visible browser (auth login --interactive).
// The browser double takes the real profile lock, as the real launcher does.
// ---------------------------------------------------------------------------
profiles.create('alaska','fixture');fixtureAccount(profiles);
interface Dedicated {
 state:(sincePrompt:number|undefined,f:Dedicated)=>AirlineSessionState|Promise<AirlineSessionState>;
 navigate?:(url:string,f:Dedicated)=>Promise<void>;
 check?:()=>Promise<void>;
 navigations:string[];launches:number;closed:number;io:number;checks:number;recoveries:number;promptAt:number|undefined;page?:{shut:boolean};
}
function dedicated(t:T,script:Pick<Dedicated,'state'|'navigate'|'check'>):Dedicated {
 const f:Dedicated={...script,navigations:[],launches:0,closed:0,io:0,checks:0,recoveries:0,promptAt:undefined};
 const browser=(async(source,profile,_headless,work,store=profiles)=>{
  f.io++;
  try{return await store.withLock(source,profile,async()=>{
   f.io--;f.launches++;
   const page={shut:false,isClosed:()=>page.shut,context:()=>({pages:()=>[page]}),opener:async()=>null,bringToFront:async()=>{},
    goto:async(url:string)=>{
     // Earlier work in the same command: three simulated minutes before the prompt.
     if(!f.navigations.length)await sleep(EARLIER);
     f.navigations.push(url);await f.navigate?.(url,f);return {status:()=>200};
    }};
   f.page=page;
   try{return await work(page as unknown as Page);}
   finally{page.shut=true;f.closed++;f.io++;}
  });}finally{f.io--;}
 }) as typeof withBrowser;
 const login=alaskaLogin({browser,
  inspect:async()=>f.state(f.promptAt===undefined?undefined:Date.now()-f.promptAt,f),
  check:async()=>{f.checks++;await f.check?.();},
  recover:async()=>{f.recoveries++;return assert.fail('Interactive sign-in never reads saved credentials');}});
 t.mock.method(adapterFor('alaska'),'login',(profile:string,options?:LoginOptions)=>login(profile,{...options,onManualLoginReady:()=>{f.promptAt??=Date.now();options?.onManualLoginReady?.();}}));
 return f;
}
const dedicatedRun=(t:T,f:Dedicated)=>run(t,loginArgs('alaska',true),{io:()=>f.io>0,prompt:/Sign in in the dedicated browser/});
const lockIsFree=()=>profiles.withLock('alaska','fixture',async()=>'free');

test('LW-1 T21a: a sign-in 9 min 59 s after the prompt is accepted and the command finishes',async t=>{
 const f=dedicated(t,{state:since=>since!==undefined&&since>=WINDOW-1000?'authenticated':'signed-out'});
 const r=await dedicatedRun(t,f);
 assert.equal(r.exit,0,r.err.join('\n'));assert.equal(r.err.length,0);
 assert.match(r.out.join('\n'),/alaska profile 'fixture' is authenticated\./);
 assert.equal(f.launches,2);assert.equal(f.closed,2);assert.equal(f.checks,1);assert.equal(f.navigations.length,3);
 // Prompt, 599 s of waiting, then the three stable observations base requires.
 assert.ok(r.endedAt-r.promptAt!>=WINDOW&&r.endedAt-r.promptAt!<WINDOW+5_000);
});
test('LW-1 T21b, T22, T24: no sign-in ends at ten minutes with LOGIN_TIMEOUT and nothing further',async t=>{
 const f=dedicated(t,{state:()=>'signed-out'});
 const r=await dedicatedRun(t,f);
 assertTimeout(r,'auth-login','alaska');
 // The prompt came after three minutes of earlier work plus the ten-second
 // pre-check, and still got the whole window.
 assert.equal(r.promptAt,f.promptAt);
 assert.deepEqual(f.navigations,['https://www.alaskaair.com/account/login'],'No further provider request');
 assert.equal(f.launches,1);assert.equal(f.closed,1,'The owned browser is closed');
 assert.equal(f.checks,0);assert.equal(f.recoveries,0,'No credential is submitted');
 assert.equal(await lockIsFree(),'free');
 assert.doesNotMatch(r.out.join('\n'),/is authenticated/);
});
test('LW-1 T21c: polling, a challenge and a corrected form error never restart the window',async t=>{
 const seen=new Set<AirlineSessionState>();let polls=0;
 const f=dedicated(t,{state:since=>{
  const state:AirlineSessionState=since===undefined||since<2*MINUTE?'signed-out':since<4*MINUTE?'challenge':since<6*MINUTE?'login-error':since<8*MINUTE?'signed-out':'unknown';
  if(since!==undefined){polls++;seen.add(state);}
  return state;
 }});
 const r=await dedicatedRun(t,f);
 assertTimeout(r,'auth-login','alaska');
 assert.deepEqual([...seen],['signed-out','challenge','login-error','unknown']);
 assert.equal(polls,WINDOW/500+1,'The page is read at the normal interval for the whole window');
 assert.equal(f.launches,1);assert.equal(await lockIsFree(),'free');
});
test('LW-1 T21: a sign-in first seen after the window has ended does not count',async t=>{
 // Regression. A challenge is still pending at 599 s; that reading of the page
 // is slow and returns a signed-in state at 601 s. The window is not extended.
 const reads:number[]=[];
 const f=dedicated(t,{state:async since=>{
  if(since===undefined)return 'signed-out';
  reads.push(since);
  if(since<WINDOW-1000)return 'challenge';
  await sleep(2000);return 'authenticated';
 }});
 const r=await dedicatedRun(t,f);
 assertTimeout(r,'auth-login','alaska');
 assert.equal(reads.at(-1),WINDOW-1000,'Nothing is read after the window has ended');
 assert.deepEqual(f.navigations,['https://www.alaskaair.com/account/login']);
 assert.equal(f.launches,1);assert.equal(f.closed,1);assert.equal(f.checks,0);
 assert.equal(await lockIsFree(),'free');
 assert.doesNotMatch(r.out.join('\n'),/is authenticated/);
});
test('LW-1 T21: a sign-in seen only at the very end of the window is not yet a completed login',async t=>{
 // Visible from 9 min 59.5 s: two readings by the deadline, where base needs three.
 const f=dedicated(t,{state:since=>since!==undefined&&since>=WINDOW-500?'authenticated':'signed-out'});
 const r=await dedicatedRun(t,f);
 assertTimeout(r,'auth-login','alaska');
 assert.equal(f.launches,1);assert.equal(f.checks,0);
});
test('LW-1 T23: a closed tab, a refusal, a network failure and a wrong account keep their outcomes',async t=>{
 const signedInAt=(minutes:number)=>(since:number|undefined):AirlineSessionState=>since!==undefined&&since>=minutes*MINUTE?'authenticated':'signed-out';
 await t.test('a. the person closes the tab',async t=>{
  const f=dedicated(t,{state:(since,d)=>{if(since!==undefined&&since>=4*MINUTE)d.page!.shut=true;return 'signed-out';}});
  const r=await dedicatedRun(t,f);assertOther(r,'BROWSER_CLOSED');
  assert.equal(r.endedAt-r.promptAt!,4*MINUTE+500);assert.equal(await lockIsFree(),'free');
 });
 await t.test('b. an access challenge met outside the human step',async t=>{
  const f=dedicated(t,{state:(since,d)=>d.navigations.length>1?'challenge':signedInAt(5)(since)});
  const r=await dedicatedRun(t,f);assertOther(r,'ACCESS_CHALLENGE');
 });
 await t.test('c. the network fails',async t=>{
  const f=dedicated(t,{state:signedInAt(5),navigate:async(_url,d)=>{if(d.navigations.length>1)throw Error('synthetic transport failure');}});
  const r=await dedicatedRun(t,f);assertOther(r,'NETWORK_ERROR');
 });
 await t.test('d. another account is signed in',async t=>{
  const f=dedicated(t,{state:signedInAt(9),check:async()=>{throw new IdentityRequiredError();}});
  const r=await dedicatedRun(t,f);assertOther(r,'ACCOUNT_VERIFICATION_REQUIRED');
 });
});

// ---------------------------------------------------------------------------
// LW-2. Alaska verification during saved-credential recovery. The wait is in the
// signed worker; the harness keeps the window around the accessor call. The
// accessor double stands at the harness's own accessor seam.
// ---------------------------------------------------------------------------
type Step={at:number;prompt:true}|{at:number;result:AccessorResult;evidence?:RecoveryEvent[]};
interface Recovery {
 calls:string[];aborts:number[];signals:number;checks:number;searches:number;enrollments:number;promptAt:number|undefined;
 failAfterRecovery?:ErrorCode;
}
function recovery(steps:Step[]):Recovery&{invoke:typeof callCredentialAccessor;login:(profile:string,options?:LoginOptions)=>Promise<void>} {
 const f:Recovery={calls:[],aborts:[],signals:0,checks:0,searches:0,enrollments:0,promptAt:undefined};
 const invoke:typeof callCredentialAccessor=async(operation,source,profile,onVerification,onEvidence,options)=>{
  assert.equal(source,'alaska');assert.equal(profile,'fixture');f.calls.push(operation);
  assert.equal(operation,'recover');
  if(options?.signal)f.signals++;
  await sleep(EARLIER);
  f.promptAt=Date.now();onVerification?.();
  return new Promise<AccessorResult>(resolve=>{
   // The accessor ends with `cancelled` when it is told to stop.
   options?.signal?.addEventListener('abort',()=>{f.aborts.push(Date.now()-f.promptAt!);resolve('cancelled');},{once:true});
   for(const step of steps)setTimeout(()=>{
    if('prompt' in step){onVerification?.();return;}
    if(step.evidence)onEvidence?.(step.evidence);
    resolve(step.result);
   },step.at);
  });
 };
 const login=alaskaLogin({
  browser:(async()=>assert.fail('The harness opens no browser of its own here')) as typeof withBrowser,
  check:async()=>{
   if(f.checks++===0)throw new SignedOutError();
   if(f.failAfterRecovery)throw new FlightError(f.failAfterRecovery);
  },
  recover:(source,profile,prompts)=>recoverCredentials(source,profile,prompts,invoke)});
 return Object.assign(f,{invoke,login});
}
const alaskaEntries={
 'auth login':(t:T,f:ReturnType<typeof recovery>)=>{t.mock.method(adapterFor('alaska'),'login',f.login);return run(t,loginArgs('alaska'));},
 'auth setup':(t:T,f:ReturnType<typeof recovery>)=>run(t,setupArgs('alaska'),{setup:createAuthSetup(profiles,async()=>true,async()=>{f.enrollments++;},source=>({...adapterFor(source),login:f.login}))}),
 'search':(t:T,f:ReturnType<typeof recovery>)=>run(t,searchArgs('alaska'),{search:createSearchService(profiles,()=>({...adapterFor('alaska'),login:f.login,
  search:async query=>{if(f.searches++===0)throw new SignedOutError();return result(query);}}))}),
} as const;
const operations={'auth login':'auth-login','auth setup':'auth-setup','search':'search'} as const;
for(const entry of ['auth login','auth setup','search'] as const){
 test(`LW-2 ${entry} T21a: verification completed 9 min 59 s after the prompt is accepted`,async t=>{
  const f=recovery([{at:WINDOW-1000,result:'authenticated'}]);
  const r=await alaskaEntries[entry](t,f);
  assert.equal(r.exit,0,r.err.join('\n'));assert.equal(r.err.length,0);
  assert.equal(r.endedAt-r.promptAt!,WINDOW-1000);assert.equal(r.promptAt,f.promptAt);
  assert.deepEqual(f.calls,['recover']);assert.deepEqual(f.aborts,[]);assert.equal(f.checks,2,'The session is reopened as after any recovery');
  if(entry==='search'){assert.equal(f.searches,2);assert.match(r.out.join('\n'),/ZZ 123/);}
  else assert.match(r.out.join('\n'),entry==='auth login'?/is authenticated/:/account verified/);
 });
 test(`LW-2 ${entry} T21b, T22, T24: the window ends the accessor call through its cancel signal`,async t=>{
  const f=recovery([]);
  const r=await alaskaEntries[entry](t,f);
  assertTimeout(r,operations[entry],'alaska');
  assert.equal(f.signals,1);assert.deepEqual(f.aborts,[WINDOW],'Cancelled at ten minutes after the prompt, once');
  assert.deepEqual(f.calls,['recover'],'No further accessor call or login attempt');
  assert.equal(f.checks,1,'No session reopen after the timeout');assert.equal(f.enrollments,0);
  if(entry==='search')assert.equal(f.searches,1,'The search is not resumed');
  assert.doesNotMatch(r.out.join('\n'),/is authenticated|account verified|ZZ 123/);
  assert.equal(await lockIsFree(),'free');
 });
}
test('LW-2 T21c: a repeated prompt never restarts the window',async t=>{
 const f=recovery([{at:2*MINUTE,prompt:true},{at:5*MINUTE,prompt:true},{at:9*MINUTE,prompt:true}]);
 t.mock.method(adapterFor('alaska'),'login',f.login);
 const r=await run(t,loginArgs('alaska'));
 assert.equal(r.exit,57);assert.equal(r.code,'LOGIN_TIMEOUT');assert.equal(r.prompts,4);
 assert.equal(r.endedAt-r.promptAt!,WINDOW,'Ten minutes after the first prompt');assert.deepEqual(f.aborts,[WINDOW]);
 assert.equal(occurrences(r.err.join('\n'),S),1);
});
test('LW-2 T23: a cancellation, a refusal, a network failure and a wrong account keep their outcomes',async t=>{
 const cases:[string,Step,ErrorCode,ErrorCode?][]=[
  ['a. the person cancels',{at:4*MINUTE,result:'cancelled'},'LOGIN_CANCELLED'],
  ['b. the provider rejects the credential',{at:MINUTE,result:'credential-rejected'},'CREDENTIAL_REJECTED'],
  ['b. an access challenge met outside the human step',{at:5*MINUTE,result:'authenticated'},'ACCESS_CHALLENGE','ACCESS_CHALLENGE'],
  ['c. the network fails',{at:3*MINUTE,result:'network-error'},'NETWORK_ERROR'],
  ['d. another account is signed in',{at:WINDOW-1000,result:'failed',evidence:['worker-started','account-mismatch']},'IDENTITY_MISMATCH'],
 ];
 for(const [name,step,code,afterRecovery] of cases)await t.test(name,async t=>{
  const f=recovery([step]);f.failAfterRecovery=afterRecovery;
  t.mock.method(adapterFor('alaska'),'login',f.login);
  const r=await run(t,loginArgs('alaska'));
  assertOther(r,code);assert.deepEqual(f.aborts,[],'The window did not end this call');assert.deepEqual(f.calls,['recover']);
  assert.equal(r.endedAt-r.promptAt!,step.at);
 });
});

// ---------------------------------------------------------------------------
// LW-3. Delta and United. The window is the extension's; the harness maps the
// outcome it is handed. The host double and the accessor double replay what the
// extension and the worker report (their own tests show the window itself).
// ---------------------------------------------------------------------------
const proof=(salt:string):AccountProof=>({salt:salt.repeat(64),identityDigest:'d'.repeat(64)});
const authenticated:AccountCheck={status:'authenticated',verified:true};
const failed=(status:Exclude<AccountCheck,{status:'authenticated'}>['status']):AccountCheck=>({status,stage:'identity',lastPageState:'verification-required'});
interface Routed {
 events:string[];requests:string[];recoveries:string[];signedIn:boolean;searches:number;
 manual?:(onReady:()=>void,f:Routed)=>Promise<AccountCheck>;
 accessor?:(route:{browser:Route;humanPolicy:'allow'|'after-password'},onVerification:()=>void,f:Routed)=>Promise<[AccessorResult,Partial<RoutedRecoveryOutcome>]>;
}
function routed(source:'delta'|'united',script:Pick<Routed,'manual'|'accessor'>) {
 profiles.create(source,'fixture');
 const f:Routed={...script,events:[],requests:[],recoveries:[],signedIn:false,searches:0};
 const directory=profiles.require(source,'fixture');
 const store:Pick<ProfileStore,'require'|'withLock'>={require:()=>directory,withLock:async(_source,_profile,work)=>{f.events.push('lock');try{return await work(directory);}finally{f.events.push('unlock');}}};
 const connection=(route:Route):AccountConnection=>({version:2,token:'0'.repeat(64),port:12345,publicKey:'synthetic-public-key',extensionId:'a'.repeat(32),extensionDirectory:'/synthetic/not-installed',...(route==='firefox'?{origin:'moz-extension://00000000-0000-0000-0000-000000000000'}:{})});
 const proofs=(route:Route):AccountProofs=>({expected:proof('a'),secondaryExpected:proof('b'),
  binding:{...proof('a'),version:2,transport:'extension',source,profile:'fixture',extensionId:'a'.repeat(32),establishedAt:1},cacheProvenance:route+':synthetic'});
 const invoke:typeof callCredentialAccessor=async(operation,_source,_profile,onVerification,_onEvidence,options)=>{
  assert.equal(operation,'recover');assert.ok(options?.route);
  f.recoveries.push(options.route.browser+':'+options.route.humanPolicy);
  const [value,receipt]=await f.accessor!(options.route,()=>onVerification?.(),f);
  options.onOutcome?.({version:2,helperPid:4242,startedAt:1,result:value as RoutedRecoveryOutcome['result'],events:['worker-started'],source,route:options.route,
   passwordSubmission:true,cleanup:'confirmed',human:'none',disposition:'unknown-error',...receipt});
  return value;
 };
 const recover:typeof recoverRoutedCredentials=(s,p,route,context)=>recoverRoutedCredentials(s,p,route,context,invoke);
 const session=routedSession(source,store,{
  connection:(_directory,route)=>connection(route),
  proofs:(_directory,_source,_profile,value)=>proofs(value.origin?'firefox':'chrome'),
  host:async value=>{
   const route:Route=value.origin?'firefox':'chrome';f.events.push(route+':host');
   const runRequest=(async(request:Parameters<AccountHost['run']>[0],_signal:AbortSignal,_timeout?:number|null,onReady?:()=>void)=>{
    f.requests.push(route+':'+request.action);
    if(request.action==='manual'){await sleep(EARLIER);return f.manual!(()=>onReady?.(),f);}
    return f.signedIn?authenticated:{status:'signed-out',stage:'session',lastPageState:'unobserved'} satisfies AccountCheck;
   }) as AccountHost['run'];
   return {run:runRequest,wait:async()=>{},close:async()=>{f.events.push(route+':close');}};
  },
  recover,step:()=>{},record:()=>{},
 });
 const routes:Route[]=source==='delta'?['firefox','chrome']:['chrome'];
 const adapters:RoutedSearchAdapter[]=routes.map(route=>({route,cacheProvenance:()=>route+':synthetic',
  search:async query=>{f.searches++;f.requests.push(route+':search');if(!f.signedIn)throw new SignedOutError();return result(query);}}));
 const search:Parameters<typeof main>[1]=(query,options={})=>routedSearch(source,directory,query,options,adapters,{recover,record:()=>{}});
 return Object.assign(f,{session,search});
}
// What the signed worker records for each ending of the extension's human step.
const receipts={
 authenticated:{events:['worker-started','verification-ready','password-form-action','account-verified','session-authenticated'],human:'completed',disposition:'authenticated'},
 timeout:{events:['worker-started','verification-ready','password-form-action','extension-identity','extension-page-verification-required'],human:'incomplete',disposition:'human-incomplete'},
 cancelled:{events:['worker-started','verification-ready','password-form-action','extension-identity','extension-page-verification-required','extension-cancelled'],human:'incomplete',disposition:'cancelled'},
 mismatch:{events:['worker-started','verification-ready','password-form-action','extension-identity','extension-page-signed-in','account-mismatch'],human:'incomplete',disposition:'trust-failure'},
 rejected:{events:['worker-started','password-form-action','extension-password','extension-page-credential-rejected','credential-rejected'],human:'none',disposition:'credential-rejected'},
 beforePrompt:{events:['worker-started','extension-session','extension-page-login-entry','extension-flow-timeout'],passwordSubmission:false,human:'none',disposition:'network-failure'},
} satisfies Record<string,Partial<RoutedRecoveryOutcome>>;
for(const source of ['delta','united'] as const){
 const interactive=(t:T,f:ReturnType<typeof routed>)=>{t.mock.method(adapterFor(source),'login',f.session.login);return run(t,loginArgs(source,true));};
 test(`LW-3 ${source} interactive T21a: a login 9 min 59 s after the prompt is accepted`,async t=>{
  const f=routed(source,{manual:async(onReady,d)=>{onReady();await sleep(WINDOW-1000);d.signedIn=true;return authenticated;}});
  const r=await interactive(t,f);
  assert.equal(r.exit,0,r.err.join('\n'));assert.equal(r.endedAt-r.promptAt!,WINDOW-1000);
  const route=source==='delta'?'firefox':'chrome';
  assert.deepEqual(f.requests,[route+':check',route+':manual',route+':check']);assert.match(r.out.join('\n'),/is authenticated/);
 });
 test(`LW-3 ${source} interactive T21b, T22, T24: an extension timeout after the prompt is LOGIN_TIMEOUT`,async t=>{
  const f=routed(source,{manual:async onReady=>{onReady();await sleep(WINDOW);return failed('flow-timeout');}});
  const r=await interactive(t,f);
  assertTimeout(r,'auth-login',source);
  const route=source==='delta'?'firefox':'chrome';
  assert.deepEqual(f.requests,[route+':check',route+':manual'],'No further account command and no other route');
  assert.deepEqual(f.events,['lock',route+':host',route+':close','unlock'],'The host is closed and the profile lock released');
  assert.deepEqual(f.recoveries,[],'No credential is read');
 });
 test(`LW-3 ${source} interactive: other endings keep their outcomes`,async t=>{
  const cases:[string,NonNullable<Routed['manual']>,ErrorCode,number][]=[
   ['a timeout before any prompt is not a login timeout',async()=>{await sleep(45_000);return failed('flow-timeout');},'NETWORK_ERROR',0],
   ['T23a. the person closes the tab',async onReady=>{onReady();await sleep(4*MINUTE);return failed('cancelled');},'LOGIN_CANCELLED',1],
   ['T23b. the provider reports a site error',async onReady=>{onReady();await sleep(2*MINUTE);return failed('site-error');},'UNEXPECTED_RESPONSE',1],
   ['T23c. the connection to the browser is lost',async onReady=>{onReady();await sleep(3*MINUTE);throw new AccountHostError('connection-required');},'BROWSER_CONNECTION_REQUIRED',1],
   ['T23d. another account is signed in when the window ends',async onReady=>{onReady();await sleep(WINDOW);return failed('identity-mismatch');},'ACCOUNT_VERIFICATION_REQUIRED',1],
  ];
  for(const [name,manual,code,prompts] of cases)await t.test(name,async t=>{
   const f=routed(source,{manual});const r=await interactive(t,f);
   assertOther(r,code);assert.equal(r.prompts,prompts);assert.equal(f.requests.length,2);
  });
 });
 const entries={
  'auth login':(t:T,f:ReturnType<typeof routed>)=>{t.mock.method(adapterFor(source),'login',f.session.login);return run(t,loginArgs(source));},
  'auth setup':(t:T,f:ReturnType<typeof routed>)=>run(t,setupArgs(source),{setup:createAuthSetup(profiles,async()=>true,async()=>assert.fail('No enrollment'),s=>({...adapterFor(s),cacheProvenance:()=>'synthetic-proof',login:f.session.login}))}),
  'search':(t:T,f:ReturnType<typeof routed>)=>run(t,searchArgs(source),{search:f.search}),
 } as const;
 const firstRecovery=source==='delta'?'firefox:after-password':'chrome:allow';
 for(const entry of ['auth login','auth setup','search'] as const){
  test(`LW-3 ${source} ${entry} fallback T21a: verification 9 min 59 s after the prompt is accepted`,async t=>{
   const f=routed(source,{accessor:async(_route,onVerification,d)=>{await sleep(EARLIER);onVerification();await sleep(WINDOW-1000);d.signedIn=true;return ['authenticated',receipts.authenticated];}});
   const r=await entries[entry](t,f);
   assert.equal(r.exit,0,r.err.join('\n'));assert.equal(r.endedAt-r.promptAt!,WINDOW-1000);assert.deepEqual(f.recoveries,[firstRecovery]);
   if(entry==='search')assert.match(r.out.join('\n'),/ZZ 123/);
  });
  test(`LW-3 ${source} ${entry} fallback T21b, T22, T24: the returned timeout is reported once and nothing follows`,async t=>{
   let before=0;
   const f=routed(source,{accessor:async(_route,onVerification,d)=>{await sleep(EARLIER);onVerification();before=d.requests.length;await sleep(WINDOW);return ['failed',receipts.timeout];}});
   const r=await entries[entry](t,f);
   assertTimeout(r,operations[entry],source);
   assert.deepEqual(f.recoveries,[firstRecovery],'No other route or recovery is tried');
   assert.equal(f.requests.length,before,'No account check or search follows the timeout');
   assert.equal(f.events.filter(e=>e==='lock').length,f.events.filter(e=>e==='unlock').length);
   assert.doesNotMatch(r.out.join('\n'),/is authenticated|account verified|ZZ 123/);
  });
 }
 test(`LW-3 ${source} fallback: other endings keep their outcomes`,async t=>{
  const prompted=(wait:number,value:AccessorResult,receipt:Partial<RoutedRecoveryOutcome>):NonNullable<Routed['accessor']>=>async(_route,onVerification)=>{onVerification();await sleep(wait);return [value,receipt];};
  const cases:[string,NonNullable<Routed['accessor']>,ErrorCode,number][]=[
   ['a timeout before any prompt is not a login timeout',async()=>{await sleep(45_000);return ['network-error',receipts.beforePrompt];},'RECOVERY_FAILED',0],
   ['T23a. the person closes the tab',prompted(4*MINUTE,'failed',receipts.cancelled),'LOGIN_CANCELLED',1],
   ['T23b. the provider rejects the credential',async()=>{await sleep(30_000);return ['credential-rejected',receipts.rejected];},'CREDENTIAL_REJECTED',0],
   ['T23d. another account is signed in when the window ends',prompted(WINDOW,'failed',receipts.mismatch),'ACCOUNT_BINDING_INVALID',1],
  ];
  for(const [name,accessor,code,prompts] of cases)await t.test(name,async t=>{
   const f=routed(source,{accessor});const r=await entries['auth login'](t,f);
   assertOther(r,code);assert.equal(r.prompts,prompts);
  });
 });
}

test('the single-route session and its accessor path map an extension timeout the same way',async()=>{
 // Not reachable from a current command (Delta and United use the routed session);
 // kept consistent with it.
 const timeout:AccountCheck={status:'flow-timeout',stage:'identity',lastPageState:'verification-required'};
 assert.throws(()=>requireVerifiedAccount(timeout,true),{code:'LOGIN_TIMEOUT'});
 assert.throws(()=>requireVerifiedAccount(timeout),{code:'LOGIN_INCOMPLETE'});
 for(const prompt of [true,false]){
  let signal:AbortSignal|undefined;
  const session=extensionSession('delta',undefined,{check:async()=>{throw new SignedOutError();},manual:async()=>assert.fail('No manual fallback after a timeout'),
   recover:(source,profile,prompts)=>recoverCredentials(source,profile,{...prompts,onVerificationReady:()=>{}},async(_operation,_source,_profile,onVerification,onEvidence,options)=>{
    signal=options?.signal;if(prompt)onVerification?.();onEvidence?.(['worker-started','extension-flow-timeout']);return 'network-error';
   })});
  await assert.rejects(session.login('synthetic'),{code:prompt?'LOGIN_TIMEOUT':'LOGIN_INCOMPLETE'});
  assert.equal(signal,undefined,'Only Alaska recovery is ended from the harness');
 }
});
