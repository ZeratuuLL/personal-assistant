// A1 human-login window through the real caller chain (LW-2 and LW-3, node LC).
//
// `login-window.test.ts` shows the flight harness's own rules with doubles at its
// seams. These cases put the real callers back, with their own limits running:
//
// Chain A (LW-3, delta and united, `manual` and `recover`): the flight command
//   drives the real account host (`credential-worker/src/extension-host.ts`, 75 s
//   request limit) on its loopback socket; a browser double connects to it and
//   runs the real extension account operation against a fake tab interface. For
//   `recover` the worker's real routed recovery runs in this process in place of
//   the accessor process and the signed worker's entry.
// Chain B (LW-2 alaska, and the LW-3 recovery fallback for delta and united): the
//   flight command calls the real accessor client (`credential-client/src/client.ts`,
//   110 s limit, 15 s kill) and a stand-in process takes the accessor's place.
//
// One controlled clock (setTimeout and Date) covers the command, the host, the
// extension flow and the client. It stands still while real work is in flight
// (socket frames, the profile lock's helper, the stand-in process), so no real
// latency is counted. No real browser, accessor, provider, account or password.
// HOME and TMPDIR point into the checkout's ignored .dev folder before any harness
// module loads; the stand-in accessor bundle is installed there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {withBrowser} from '../src/browser.js';
import type {callCredentialAccessor,AccessorResult} from '../src/credential-accessor.js';
import type {ProfileStore} from '../src/profile.js';
import type {AccountConnection,AccountProofs} from '../src/browser-transport.js';
import type {AccountHost,createAccountHost as CreateAccountHost} from '../../credential-worker/src/extension-host.js';
import type {RoutedRecoveryOutcome,RecoveryEvent} from '../../credential-worker/src/outcome.js';
import type {AccountCheck} from '../../browser-extension/src/account-protocol.js';
import type {HumanPage,PageDouble} from './fixtures/login-window/browser-double.js';

const realHome=os.homedir();
const here=path.dirname(fileURLToPath(import.meta.url));
const sandbox=path.join(here,'..','..','..','.dev','lc-login-window',String(process.pid));
fs.rmSync(sandbox,{recursive:true,force:true});
fs.mkdirSync(path.join(sandbox,'tmp'),{recursive:true});
// The profile lock runs through uv; keep its interpreter and cache where they are.
process.env.UV_CACHE_DIR??=path.join(realHome,'.cache','uv');
process.env.UV_PYTHON_INSTALL_DIR??=path.join(realHome,'.local','share','uv','python');
process.env.HOME=sandbox;process.env.TMPDIR=path.join(sandbox,'tmp');
// The accessor client starts whatever is installed under HOME. Install the stand-in
// there: a launcher for the fixture program and the plist the client checks.
const bundle=path.join(sandbox,'Library','Application Support','Personal Assistant','PersonalAssistantKeychainAccessor.app');
const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
fs.mkdirSync(path.join(bundle,'Contents','MacOS'),{recursive:true});
fs.writeFileSync(path.join(bundle,'Contents','Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.personal-assistant.keychain-accessor</string><key>PAAccessorProtocolVersion</key><integer>4</integer></dict></plist>`);
fs.writeFileSync(path.join(bundle,'Contents','MacOS','PersonalAssistantKeychainAccessor'),
 `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(here,'fixtures','login-window','accessor-stand-in.mjs'))} "$@"\n`,{mode:0o700});

const {main}=await import('../src/cli.js');
const {profiles}=await import('../src/profile.js');
const {adapterFor}=await import('../src/providers/registry.js');
const {alaskaLogin}=await import('../src/providers/alaska.js');
const {routedSession}=await import('../src/providers/routed-session.js');
const {routePolicy}=await import('../src/provider-routes.js');
const {recoverCredentials,recoverRoutedCredentials,callCredentialAccessor:realAccessorCall,accessorExecutable}=await import('../src/credential-accessor.js');
const {exitCodes,SignedOutError}=await import('../src/errors.js');
const {identityDigest}=await import('../src/account-binding.js');
const {createAccountHost}=await import('../../credential-worker/src/extension-host.js');
const {recoverRoutedExtensionAccount}=await import('../../credential-worker/src/routed-extension-recovery.js');
const {writeRecoveryOutcome,readRecoveryOutcome,validOutcome}=await import('../../credential-worker/src/outcome.js');
const {wire,pageDouble,attachBrowser,browserLog,placeholderCredential,syntheticIdentity}=await import('./fixtures/login-window/browser-double.js');
assert.ok(accessorExecutable.startsWith(sandbox+path.sep),'The accessor client must resolve to the stand-in');

const S='Human login is still needed. This attempt timed out after 10 minutes. Make sure the person is available to sign in before calling this tool again.';
const SECOND=1000,MINUTE=60*SECOND,WINDOW=10*MINUTE,EARLIER=3*MINUTE;
const HOST_LIMIT=75*SECOND,CLIENT_LIMIT=110*SECOND,CLIENT_KILL=15*SECOND;
type T=Parameters<NonNullable<Parameters<typeof test>[0]>>[0];
type Route='firefox'|'chrome';
type Routed='delta'|'united';
const occurrences=(text:string,part:string)=>text.split(part).length-1;
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
const loginArgs=(source:string,interactive=false)=>['auth','login','--source',source,'--profile','fixture',...(interactive?['--interactive']:[])];

// Runs the command on the controlled clock. `hold` reports real work in flight,
// during which the clock stands still.
interface Run {exit:number;out:string[];err:string[];startedAt:number;endedAt:number;promptAt:number|undefined;prompts:number;code:string|undefined}
async function run(t:T,argv:string[],hold:()=>boolean,begin?:(startedAt:number)=>void):Promise<Run> {
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 const out:string[]=[],err:string[]=[];let promptAt:number|undefined,prompts=0,endedAt=0,exit:number|undefined;
 try{
  t.mock.method(console,'log',(value:unknown)=>{const line=String(value);out.push(line);if(/Complete login or verification/.test(line)){prompts++;promptAt??=Date.now();}});
  t.mock.method(console,'error',(value:unknown)=>{err.push(String(value));});
  const startedAt=Date.now(),started=performance.now();begin?.(startedAt);
  const command=main(argv).then(value=>{exit=value;endedAt=Date.now();});
  while(exit===undefined){
   assert.ok(performance.now()-started<9_000,'No case may take ten seconds of real time');
   assert.ok(Date.now()-startedAt<40*MINUTE,'The command did not end within forty simulated minutes');
   if(!hold())t.mock.timers.tick(100);
   await turn();
  }
  await command;
  const log=err.join('\n').match(/Logs saved at (.+)$/m)?.[1];
  const code=log?JSON.parse(fs.readFileSync(log,'utf8')).code as string:undefined;
  t.diagnostic(`simulated: prompt ${promptAt===undefined?'never':`${(promptAt-startedAt)/SECOND} s after the command started`}; command ended ${promptAt===undefined?`${(endedAt-startedAt)/SECOND} s after it started`:`${(endedAt-promptAt)/SECOND} s after the prompt`}; exit ${exit}${code?' '+code:''}`);
  return {exit,out,err,startedAt,endedAt,promptAt,prompts,code};
 }finally{t.mock.timers.reset();t.mock.restoreAll();}
}
// T22: the flight outcome is `LOGIN_TIMEOUT: ` + S on standard error, once, at
// `after` milliseconds from the first prompt and never the outcome of another limit.
function assertTimeout(r:Run,source:string,after=WINDOW):void {
 assert.equal(r.exit,57,r.err.join('\n'));assert.equal(r.exit,exitCodes.LOGIN_TIMEOUT);assert.equal(r.code,'LOGIN_TIMEOUT');
 assert.equal(r.err.length,1);
 assert.ok(r.err[0]!.startsWith(`Profile 'fixture' could not complete auth-login with source '${source}'. LOGIN_TIMEOUT: ${S} Logs saved at `),r.err[0]);
 const all=r.err.join('\n')+r.out.join('\n');
 assert.equal(occurrences(all,S),1);
 assert.doesNotMatch(all,/\b(?:5|15|20|five|fifteen|twenty) minutes/i);
 assert.doesNotMatch(all,/is authenticated/);
 assert.ok(r.promptAt!==undefined);assert.equal(r.prompts,1);
 assert.equal(r.endedAt-r.promptAt,after,'The timeout comes ten minutes after the first prompt');
}
function assertNoTimeoutReported(r:Run):void {
 assert.doesNotMatch(r.err.join('\n')+r.out.join('\n'),/LOGIN_TIMEOUT|timed out|LOGIN_INCOMPLETE|SEARCH_TIMEOUT/);
}
const lockIsFree=(source:'alaska'|Routed)=>profiles.withLock(source,'fixture',async()=>'free');
const realSleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
// The real profile lock, with its helper process counted as work in flight.
function lockedStore(source:'alaska'|Routed,io:{io:number},prelude?:()=>Promise<void>):Pick<ProfileStore,'require'|'withLock'> {
 const directory=profiles.require(source,'fixture');
 return {require:()=>directory,withLock:async(s,p,work)=>{
  io.io++;
  try{return await profiles.withLock(s,p,async held=>{io.io--;try{await prelude?.();return await work(held);}finally{io.io++;}});}
  finally{io.io--;}
 }};
}
async function freePort():Promise<number> {
 const server=net.createServer();
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const port=(server.address() as net.AddressInfo).port;await new Promise<void>(resolve=>server.close(()=>resolve()));return port;
}
// A closed host no longer holds its device port.
async function assertPortFree(port:number):Promise<void> {
 const server=net.createServer();
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
 await new Promise<void>(resolve=>server.close(()=>resolve()));
}
const salt='f'.repeat(64),proof={salt,identityDigest:identityDigest(salt,syntheticIdentity)};
const extensionId='a'.repeat(32),token='c'.repeat(64),firefoxOrigin='moz-extension://00000000-0000-0000-0000-000000000000';
// What the signed worker records when the extension's human step ends without a
// login after the prompt. Chain A obtains it from the worker's real recovery code;
// chain B's stand-in replays exactly this.
const timeoutRecord={result:'failed',events:['worker-started','verification-ready','password-form-action','extension-identity','extension-page-verification-required'],
 passwordSubmission:true,cleanup:'confirmed',human:'incomplete',disposition:'human-incomplete'} as const satisfies Partial<RoutedRecoveryOutcome>;
const authenticatedRecord={result:'authenticated',events:['worker-started','verification-ready','password-form-action','account-verified','session-authenticated'],
 passwordSubmission:true,cleanup:'confirmed',human:'completed',disposition:'authenticated'} as const satisfies Partial<RoutedRecoveryOutcome>;

// ---------------------------------------------------------------------------
// Chain A. Command -> routed session -> real account host -> loopback socket ->
// browser double -> real extension account operation -> fake tab interface.
// ---------------------------------------------------------------------------
const CONNECT=30*SECOND,PRELUDE=90*SECOND;
type HumanAction='manual'|'recover';
interface ChainA {
 io:number;start:number;route:Route;pages:Record<string,PageDouble>;ports:Record<string,number>;log:ReturnType<typeof browserLog>;
 hostsOpened:number;hostsClosed:number;recoveries:string[];records:RoutedRecoveryOutcome[];
}
async function chainA(t:T,source:Routed,human:(since:number)=>HumanPage,options:{neverPrompt?:boolean}={}):Promise<ChainA> {
 profiles.create(source,'fixture');
 const routes:readonly Route[]=routePolicy[source];
 const f:ChainA={io:0,start:0,route:routes[0]!,pages:{},ports:{},log:browserLog(),hostsOpened:0,hostsClosed:0,recoveries:[],records:[]};
 for(const route of routes){
  f.ports[route]=await freePort();
  f.pages[route]=pageDouble(source,{human,beforeOpen:async action=>{
   if(action!=='manual'&&action!=='recover')return;
   // A tab interface that answers after the host's limit: the prompt never comes.
   if(options.neverPrompt){await sleep(HOST_LIMIT+5*SECOND);return;}
   // The owned tab opens late in the request: at least three simulated minutes
   // into the command, and 50 to 60 s into the host's 75-second allowance.
   const now=Date.now();await sleep(Math.min(now+60*SECOND,Math.max(now+50*SECOND,f.start+EARLIER))-now);
  }});
 }
 const connection=(route:Route):AccountConnection=>({version:2,token,port:f.ports[route]!,publicKey:'synthetic-public-key',extensionId,extensionDirectory:'/synthetic/not-installed',...(route==='firefox'?{origin:firefoxOrigin}:{})});
 const proofs=(value:AccountConnection):AccountProofs=>({expected:proof,
  binding:{...proof,version:2,transport:'extension',source,profile:'fixture',extensionId,establishedAt:1},cacheProvenance:(value.origin?'firefox':'chrome')+':synthetic'});
 // Earlier work in the same command, before any host exists.
 let prelude=true;
 const store=lockedStore(source,f,async()=>{if(prelude){prelude=false;await sleep(PRELUDE);}});
 const closing=new Set<()=>Promise<void>>();
 t.after(async()=>{for(const close of closing)await close().catch(()=>{});});
 // The real host, unchanged. Only the Firefox launch that precedes it is left out;
 // the browser double connects 30 simulated seconds later instead.
 const host=(async(value,hostOptions)=>{
  const route:Route=value.origin?'firefox':'chrome';f.io++;
  try{
   const real=await createAccountHost(value,{...hostOptions,prepare:async()=>{}});f.hostsOpened++;
   const browser=attachBrowser({route,port:value.port,token:value.token,extensionId:value.extensionId,origin:value.origin,page:f.pages[route]!,log:f.log,connectAfterMs:CONNECT});
   let done:Promise<void>|undefined;
   const close=()=>done??=(async()=>{f.io++;try{await real.close();await browser.gone();f.hostsClosed++;}finally{f.io--;closing.delete(close);}})();
   closing.add(close);
   return {wait:real.wait,run:real.run,close};
  }finally{f.io--;}
 }) as typeof CreateAccountHost;
 // In place of the accessor process and the signed worker's entry: hold the
 // profile lock as the accessor does, run the worker's real routed recovery with
 // the placeholder credential, and write and read back its record as they do.
 const workerEntry:typeof callCredentialAccessor=async(operation,s,p,onVerification,_onEvidence,invocation={})=>{
  assert.equal(operation,'recover');assert.equal(s,source);const route=invocation.route;assert.ok(route);
  f.recoveries.push(route.browser+':'+route.humanPolicy);
  const startedAfter=Date.now();
  return store.withLock(s,p,async directory=>{
   const events:RecoveryEvent[]=['worker-started'];
   const recovered=await recoverRoutedExtensionAccount(directory,source,p,{...placeholderCredential},invocation.signal??new AbortController().signal,route,
    event=>{if(!events.includes(event)&&events.length<24)events.push(event);},()=>onVerification?.(),
    {host,connection:(_directory,_root,browser)=>connection(browser as Route),proofs:(_directory,_source,_profile,value)=>proofs(value)});
   writeRecoveryOutcome(directory,{version:2,helperPid:process.pid,startedAt:startedAfter,result:recovered.result,events,...recovered.evidence});
   const record=readRecoveryOutcome(directory,{helperPid:process.pid,startedAfter,result:recovered.result,source,route});
   assert.ok(record&&record.version===2,"The worker's record must be valid");
   f.records.push(record);invocation.onOutcome?.(record);
   return recovered.result;
  });
 };
 const session=routedSession(source,store,{connection:(_directory,route)=>connection(route),proofs:(_directory,_source,_profile,value)=>proofs(value),host,
  recover:(s,p,route,context)=>recoverRoutedCredentials(s,p,route,context,workerEntry)});
 t.mock.method(adapterFor(source),'login',session.login);
 return f;
}
const runA=(t:T,f:ChainA,source:Routed,action:HumanAction)=>run(t,loginArgs(source,action==='manual'),()=>f.io>0||wire.frames>0||wire.connecting>0,startedAt=>{f.start=startedAt;});
// The page before the person acts: the sign-in form (manual) or the verification
// challenge that followed the typed password (recover).
const waitingPage=(action:HumanAction)=>action==='manual'?'identifier' as const:'verification-required' as const;
const sequence=(source:Routed,action:HumanAction,after:string[]=[])=>{
 const first=routePolicy[source][0];
 // An unattended login first reads the saved session on every route.
 return [...(action==='manual'?[first+':check']:routePolicy[source].map(route=>route+':check')),first+':'+action,...after];
};
const firstRecovery=(source:Routed)=>source==='delta'?'firefox:after-password':'chrome:allow';
// The prompt reached the command at the instant the extension showed the tab, late
// in the command and late in the host's allowance for the request.
function assertPrompt(r:Run,f:ChainA,action:HumanAction):{page:PageDouble;command:ChainA['log']['commands'][number]} {
 const page=f.pages[f.route]!,command=f.log.commands.find(c=>c.action===action)!;
 assert.equal(r.promptAt,page.promptAt);assert.equal(page.prompts,1);assert.equal(f.log.progress.length,1);
 assert.ok(r.promptAt!-r.startedAt>=EARLIER,'Earlier work took three simulated minutes before the prompt');
 const waited=page.promptAt!-command.at;
 assert.ok(waited>=50*SECOND&&waited<HOST_LIMIT,`The prompt came ${waited} ms into the host request`);
 return {page,command};
}
// T24, chain A.
async function assertReleasedA(f:ChainA,source:Routed,action:HumanAction,page:PageDouble):Promise<void> {
 const end=page.promptAt!+WINDOW,tab=page.created.find(c=>c.action===action)!;
 assert.equal(page.removed.find(c=>c.id===tab.id)?.at,end,'The extension closes its owned tab when the window ends');
 for(const each of Object.values(f.pages)){assert.equal(each.open.size,0);assert.equal(each.late,0);assert.equal(each.listeners,0);assert.deepEqual(each.unexpected,[]);}
 assert.deepEqual(f.log.results.at(-1),{at:end,route:f.route,action,ok:true,status:'flow-timeout',cleanupComplete:true},'The host receives the final response');
 assert.deepEqual(f.log.commands.map(c=>c.route+':'+c.action),sequence(source,action),'No further account command, and no other route');
 assert.deepEqual(f.log.cancels,[]);
 assert.equal(f.hostsClosed,f.hostsOpened,'Every host is closed');
 for(const port of Object.values(f.ports))await assertPortFree(port);
 assert.equal(await lockIsFree(source),'free');
 // No credential is submitted after the prompt; a recovery typed the placeholder
 // once, before it, and a manual login never types anything.
 assert.deepEqual(page.typed.map(c=>[c.action,c.afterPrompt,c.placeholder]),action==='recover'?[['identifier',false,true],['password',false,true]]:[]);
 if(action==='recover'){
  assert.deepEqual(f.recoveries,[firstRecovery(source)],'No other recovery or route is tried');
  const {result,events,passwordSubmission,cleanup,human,disposition}=f.records.at(-1)!;
  assert.deepEqual({result,events,passwordSubmission,cleanup,human,disposition},timeoutRecord);
 }else assert.deepEqual(f.recoveries,[],'No credential is read');
}
for(const source of ['delta','united'] as const)for(const action of ['manual','recover'] as const){
 const name=`LW-3 chain A ${source} ${action}`;
 test(`${name} T21a: a login 9 min 59 s after the prompt is accepted; the host's 75 s limit does not end the step`,async t=>{
  const f=await chainA(t,source,since=>since>=WINDOW-SECOND?{state:'signed-in',signedIn:true}:{state:waitingPage(action)});
  const r=await runA(t,f,source,action);
  assert.equal(r.exit,0,r.err.join('\n'));assert.equal(r.err.length,0);assertNoTimeoutReported(r);
  assert.match(r.out.join('\n'),new RegExp(`${source} profile 'fixture' is authenticated\\.`));
  const {page}=assertPrompt(r,f,action);
  const accepted=f.log.results.find(c=>c.action===action)!;
  assert.equal(accepted.status,'authenticated');assert.equal(accepted.cleanupComplete,true);
  assert.ok(accepted.at-page.promptAt!>=WINDOW-SECOND&&accepted.at-page.promptAt!<WINDOW,`Accepted ${accepted.at-page.promptAt!} ms after the prompt`);
  // The command continues as after any successful sign-in: the session is read again.
  assert.deepEqual(f.log.commands.map(c=>c.route+':'+c.action),sequence(source,action,[f.route+':check']));
  assert.equal(f.log.results.at(-1)!.status,'authenticated');assert.deepEqual(f.log.cancels,[]);
  assert.ok(r.endedAt-r.promptAt!>=WINDOW-SECOND);
  assert.equal(f.hostsClosed,f.hostsOpened);assert.equal(await lockIsFree(source),'free');
  if(action==='recover'){const {result,events,passwordSubmission,cleanup,human,disposition}=f.records.at(-1)!;assert.deepEqual({result,events,passwordSubmission,cleanup,human,disposition},authenticatedRecord);}
 });
 test(`${name} T21b, T22, T24: no login ends at ten minutes with LOGIN_TIMEOUT; tab, host and lock are released`,async t=>{
  const f=await chainA(t,source,()=>({state:waitingPage(action)}));
  const r=await runA(t,f,source,action);
  assertTimeout(r,source);
  const {page}=assertPrompt(r,f,action);
  assert.ok(page.polls.some(poll=>poll.since>=WINDOW-SECOND),'Still waiting at 9 min 59 s');
  await assertReleasedA(f,source,action,page);
 });
 test(`${name} T21c: polling, keep-alives and page changes never restart the window`,async t=>{
  // A verification challenge, a form error, the corrected form again (a repeated
  // sign-in prompt), then the challenge again. Each is a new document.
  const states=['verification-required','credential-rejected','identifier','verification-required'] as const;
  const f=await chainA(t,source,since=>{const phase=Math.min(3,Math.floor(since/(2*MINUTE)));return {state:states[phase]!,document:phase};});
  const r=await runA(t,f,source,action);
  assertTimeout(r,source);
  const {page}=assertPrompt(r,f,action);
  assert.deepEqual(page.polls.map(poll=>poll.state).filter((state,index,all)=>index===0||all[index-1]!==state),[...states]);
  // The extension's one-second poll and the socket's 20-second keep-alive ran throughout.
  assert.ok(page.polls.length>=WINDOW/SECOND,`${page.polls.length} polls`);
  assert.ok(f.log.pings>=WINDOW/(20*SECOND),`${f.log.pings} keep-alives`);
  await assertReleasedA(f,source,action,page);
 });
}
test("LW-3 chain A control: before any prompt the host's 75 s limit is in effect and is not a login timeout",async t=>{
 const f=await chainA(t,'united',()=>({state:'identifier'}),{neverPrompt:true});
 const r=await runA(t,f,'united','manual');
 assert.equal(r.exit,exitCodes.UNEXPECTED_RESPONSE,r.err.join('\n'));assert.equal(r.prompts,0);assertNoTimeoutReported(r);
 const command=f.log.commands.find(c=>c.action==='manual')!;
 assert.deepEqual(f.log.cancels.map(c=>c.at-command.at),[HOST_LIMIT],'The host ended the request at 75 s');
 assert.equal(f.pages.chrome!.open.size,0);assert.equal(f.hostsClosed,f.hostsOpened);assert.equal(await lockIsFree('united'),'free');
});

// ---------------------------------------------------------------------------
// Chain B. Command -> harness recovery -> real accessor client -> stand-in
// process speaking the accessor's output protocol.
// ---------------------------------------------------------------------------
interface StandIn {pid:number;argv:string[];helloAt:number;signals:{signal:string;at:number}[];noted:number[];tell(command:Record<string,unknown>):void}
interface Plan {
 onTerminate?:'ignore';
 // Simulated milliseconds after the accessor starts.
 promptAfter?:number;
 finish?:{after:number;result:AccessorResult;exit:number;record?:Partial<RoutedRecoveryOutcome>};
 // Standard-error notes the accessor writes while it waits, at these times.
 notes?:number[];
 // A second `verification-ready` line, which the accessor's protocol does not allow.
 secondPromptAfter?:number;
 // When the client is expected to send its termination, if at all.
 terminationAt?(scene:Scene):number|undefined;
}
interface Scene {
 plan:Plan;source:'alaska'|Routed;directory:string;io:number;active:number;returned:number;calls:string[];standIns:StandIn[];
 promptAt:number|undefined;awaiting:(()=>boolean)|undefined;signedIn:boolean;checks:number;requests:string[];requestsAtPrompt:number;
}
let scene:Scene|undefined;
const everyStandIn:number[]=[];
const control=net.createServer(socket=>{
 const current=scene;let buffer='',standIn:StandIn|undefined;
 socket.on('error',()=>{});
 socket.on('data',chunk=>{
  buffer+=String(chunk);
  for(let end=buffer.indexOf('\n');end>=0;end=buffer.indexOf('\n')){
   const message=JSON.parse(buffer.slice(0,end)) as {hello?:{pid:number;argv:string[]};signal?:string;noted?:boolean};buffer=buffer.slice(end+1);
   if(!current)continue;
   if(message.noted&&standIn)standIn.noted.push(Date.now());
   if(message.signal&&standIn)standIn.signals.push({signal:message.signal,at:Date.now()});
   if(!message.hello)continue;
   // The clock stood still while the process started: this is the start time.
   const started:StandIn={...message.hello,helloAt:Date.now(),signals:[],noted:[],tell:command=>{socket.write(JSON.stringify(command)+'\n');}};
   standIn=started;current.standIns.push(started);everyStandIn.push(started.pid);
   const {plan}=current;
   if(plan.promptAfter!==undefined)setTimeout(()=>{current.awaiting=()=>current.promptAt===undefined;started.tell({stdout:'verification-ready\n'});},plan.promptAfter);
   for(const at of plan.notes??[])setTimeout(()=>{const noted=started.noted.length;current.awaiting=()=>started.noted.length===noted;started.tell({note:'synthetic accessor note\n'});},at);
   if(plan.secondPromptAfter!==undefined)setTimeout(()=>{const returned=current.returned;current.awaiting=()=>current.returned===returned;started.tell({stdout:'verification-ready\n'});},plan.secondPromptAfter);
   if(plan.finish){const finish=plan.finish;setTimeout(()=>{
    let record:{file:string;content:string}|undefined;
    if(finish.record){
     const browser=started.argv[started.argv.indexOf('--browser')+1],humanPolicy=started.argv[started.argv.indexOf('--human-policy')+1];
     const outcome={version:2,helperPid:started.pid,startedAt:started.helloAt,source:current.source,route:{browser,humanPolicy},...finish.record};
     assert.ok(validOutcome(outcome),'The replayed record must be one the worker could write');
     record={file:path.join(current.directory,'.recovery-outcome.json'),content:JSON.stringify(outcome)+'\n'};
    }
    if(finish.result==='authenticated')current.signedIn=true;
    const returned=current.returned;current.awaiting=()=>current.returned===returned;
    started.tell({record,stdout:finish.result+'\n',exit:finish.exit});
   },finish.after);}
  }
 });
});
await new Promise<void>((resolve,reject)=>{control.once('error',reject);control.listen(0,'127.0.0.1',resolve);});
const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch{return false;}};
test.after(async()=>{
 // Only processes this file started, by their exact process IDs.
 for(const pid of everyStandIn)if(alive(pid))try{process.kill(pid,'SIGKILL');}catch{}
 await new Promise<void>(resolve=>control.close(()=>resolve()));
 fs.rmSync(sandbox,{recursive:true,force:true});
});
function stage(source:'alaska'|Routed,plan:Plan):Scene {
 profiles.create(source,'fixture');
 fs.writeFileSync(path.join(sandbox,'accessor-stand-in.json'),JSON.stringify({port:(control.address() as net.AddressInfo).port,onTerminate:plan.onTerminate??'exit'}));
 return scene={plan,source,directory:profiles.require(source,'fixture'),io:0,active:0,returned:0,calls:[],standIns:[],promptAt:undefined,awaiting:undefined,signedIn:false,checks:0,requests:[],requestsAtPrompt:-1};
}
// The harness's real accessor call (and with it the real client), observed only.
const observed=(s:Scene):typeof callCredentialAccessor=>async(operation,source,profile,onVerification,onEvidence,options)=>{
 s.calls.push(operation);s.active++;
 try{return await realAccessorCall(operation,source,profile,()=>{if(s.promptAt===undefined){s.promptAt=Date.now();s.requestsAtPrompt=s.requests.length;}onVerification?.();},onEvidence,options);}
 finally{s.active--;s.returned++;}
};
function holdB(s:Scene):boolean {
 if(s.io>0||(s.active>0&&s.standIns.length<s.calls.length)||s.awaiting?.())return true;
 const at=s.plan.terminationAt?.(s);
 if(at===undefined||s.active===0||Date.now()<at)return false;
 // The client has sent its termination: wait for the stand-in to receive it and,
 // unless it ignores it, to exit. An ignored one is killed 15 simulated seconds on.
 if(!s.standIns.at(-1)?.signals.length)return true;
 return s.plan.onTerminate==='ignore'?Date.now()>=at+CLIENT_KILL:true;
}
const windowEnd=(s:Scene)=>s.promptAt===undefined?undefined:s.promptAt+WINDOW;
async function assertGone(s:Scene):Promise<void> {
 for(let i=0;i<100&&s.standIns.some(each=>alive(each.pid));i++)await realSleep(20);
 for(const each of s.standIns)assert.equal(alive(each.pid),false,'The stand-in has exited');
}
// LW-2: the harness keeps the window around the accessor call for alaska.
function alaska(t:T,plan:Plan):Scene {
 const s=stage('alaska',plan);
 const login=alaskaLogin({
  browser:(async()=>assert.fail('The harness opens no browser of its own here')) as typeof withBrowser,
  // Earlier work in the same command: reading the saved session takes 80 s. With
  // the accessor's 100 s before its prompt that is three simulated minutes.
  check:async()=>{if(s.checks++===0){await sleep(EARLIER-100*SECOND);throw new SignedOutError();}},
  recover:(source,profile,prompts)=>recoverCredentials(source,profile,prompts,observed(s))});
 t.mock.method(adapterFor('alaska'),'login',login);
 return s;
}
const runB=(t:T,s:Scene)=>run(t,loginArgs(s.source),()=>holdB(s));
function assertOneAccessorCall(s:Scene,argv:string[]):StandIn {
 assert.deepEqual(s.calls,['recover'],'No further accessor call');assert.equal(s.standIns.length,1);
 assert.deepEqual(s.standIns[0]!.argv,argv);return s.standIns[0]!;
}
test("LW-2 chain B alaska T21a: verification 9 min 59 s after the prompt is accepted; the client's 110 s limit does not end the step",async t=>{
 const s=alaska(t,{promptAfter:100*SECOND,finish:{after:100*SECOND+WINDOW-SECOND,result:'authenticated',exit:0}});
 const r=await runB(t,s);
 assert.equal(r.exit,0,r.err.join('\n'));assert.equal(r.err.length,0);assertNoTimeoutReported(r);
 assert.match(r.out.join('\n'),/alaska profile 'fixture' is authenticated\./);
 const standIn=assertOneAccessorCall(s,['recover','alaska','fixture']);
 assert.equal(r.promptAt,s.promptAt);assert.equal(r.promptAt!-r.startedAt,EARLIER);assert.equal(s.promptAt!-standIn.helloAt,100*SECOND);
 assert.equal(r.endedAt-r.promptAt!,WINDOW-SECOND);
 assert.deepEqual(standIn.signals,[],'Neither the window nor the client limit ended the call');
 assert.equal(s.checks,2,'The session is reopened as after any recovery');
 await assertGone(s);
});
test('LW-2 chain B alaska T21b, T22, T24: the window ends the accessor through its cancel signal; it exits and nothing follows',async t=>{
 const listeners=process.listenerCount('SIGTERM')+process.listenerCount('SIGINT');
 const s=alaska(t,{promptAfter:100*SECOND,terminationAt:windowEnd});
 const r=await runB(t,s);
 assertTimeout(r,'alaska');
 const standIn=assertOneAccessorCall(s,['recover','alaska','fixture']);
 assert.equal(r.promptAt,s.promptAt);assert.equal(r.promptAt!-r.startedAt,EARLIER);
 assert.deepEqual(standIn.signals,[{signal:'SIGTERM',at:s.promptAt!+WINDOW}],'One termination, ten minutes after the prompt');
 await assertGone(s);
 assert.equal(s.checks,1,'No session reopen, route or search after the timeout');
 assert.equal(process.listenerCount('SIGTERM')+process.listenerCount('SIGINT'),listeners,'The client released its signal handlers');
 assert.equal(await lockIsFree('alaska'),'free');
});
// T21c in chain B. Neither the harness nor the client polls during the accessor
// call, and the accessor's output protocol allows nothing between
// `verification-ready` and the result. What the accessor may still do while it
// waits is write notes on standard error; they neither restart nor extend the window.
const everyMinute=Array.from({length:9},(_,index)=>100*SECOND+(index+1)*MINUTE);
test("LW-2 chain B alaska T21c: the accessor's activity while it waits never restarts the window",async t=>{
 const s=alaska(t,{promptAfter:100*SECOND,notes:everyMinute,terminationAt:windowEnd});
 const r=await runB(t,s);
 assertTimeout(r,'alaska');
 const standIn=assertOneAccessorCall(s,['recover','alaska','fixture']);
 assert.equal(r.promptAt,s.promptAt);assert.equal(r.promptAt!-r.startedAt,EARLIER);
 assert.deepEqual(standIn.noted.map(at=>at-s.promptAt!),everyMinute.map(at=>at-100*SECOND),'Nine notes, one a minute after the prompt');
 assert.deepEqual(standIn.signals,[{signal:'SIGTERM',at:s.promptAt!+WINDOW}],'One termination, ten minutes after the first prompt');
 await assertGone(s);assert.equal(s.checks,1);
});
test('LW-2 chain B alaska T21c evidence: the client refuses a second verification-ready, so a repeated prompt cannot reach the harness here',async t=>{
 const again=100*SECOND+2*MINUTE;
 const s=alaska(t,{promptAfter:100*SECOND,secondPromptAfter:again,terminationAt:each=>each.standIns[0]?each.standIns[0].helloAt+again:undefined});
 const r=await runB(t,s);
 // Base behavior of the unchanged client: a protocol violation ends the call at once.
 assert.equal(r.exit,exitCodes.UNEXPECTED_RESPONSE,r.err.join('\n'));assertNoTimeoutReported(r);
 assert.equal(r.prompts,1,'The second line never becomes a prompt');
 assert.equal(r.endedAt-r.promptAt!,2*MINUTE,'The call ends when the line arrives; the window is neither restarted nor extended');
 const standIn=assertOneAccessorCall(s,['recover','alaska','fixture']);
 assert.deepEqual(standIn.signals,[{signal:'SIGTERM',at:s.promptAt!+2*MINUTE}]);
 await assertGone(s);assert.equal(s.checks,1);
});
test("LW-2 chain B alaska: an accessor still busy 15 s after the termination is killed; the outcome is still LOGIN_TIMEOUT",async t=>{
 // The accessor allows its worker 5 s, kills it, allows 5 s more and then up to 6 s
 // for its own threads: at worst a second longer than the client's 15 s.
 const s=alaska(t,{promptAfter:100*SECOND,onTerminate:'ignore',terminationAt:windowEnd});
 const r=await runB(t,s);
 assertTimeout(r,'alaska',WINDOW+CLIENT_KILL);
 const standIn=assertOneAccessorCall(s,['recover','alaska','fixture']);
 assert.deepEqual(standIn.signals,[{signal:'SIGTERM',at:s.promptAt!+WINDOW}]);
 await assertGone(s);assert.equal(s.checks,1);
});
test("LW-2 chain B control: before any prompt the client's 110 s limit is in effect and is not a login timeout",async t=>{
 const s=alaska(t,{terminationAt:each=>each.standIns[0]?each.standIns[0].helloAt+CLIENT_LIMIT:undefined});
 const r=await runB(t,s);
 assert.equal(r.exit,exitCodes.UNEXPECTED_RESPONSE,r.err.join('\n'));assert.equal(r.prompts,0);assertNoTimeoutReported(r);
 const standIn=assertOneAccessorCall(s,['recover','alaska','fixture']);
 assert.deepEqual(standIn.signals,[{signal:'SIGTERM',at:standIn.helloAt+CLIENT_LIMIT}]);
 await assertGone(s);
});
// LW-3 recovery fallback: the window is the extension's; the accessor returns what
// the worker recorded and the harness reports it. The host here only answers the
// saved-session reads around the recovery (chain A runs the real one).
function fallback(t:T,source:Routed,plan:Plan):Scene {
 const s=stage(source,plan);
 const store=lockedStore(source,s);
 const answer=():AccountCheck=>s.signedIn?{status:'authenticated',verified:true}:{status:'signed-out',stage:'session',lastPageState:'unobserved'};
 const session=routedSession(source,store,{
  connection:(_directory,route)=>({version:2,token,port:12345,publicKey:'synthetic-public-key',extensionId,extensionDirectory:'/synthetic/not-installed',...(route==='firefox'?{origin:firefoxOrigin}:{})}),
  proofs:(_directory,_source,_profile,value)=>({expected:proof,binding:{...proof,version:2,transport:'extension',source,profile:'fixture',extensionId,establishedAt:1},cacheProvenance:(value.origin?'firefox':'chrome')+':synthetic'}),
  host:async value=>{
   const route=value.origin?'firefox':'chrome';
   // Earlier work: the saved-session reads take 80 s in all.
   const read=(async(request:Parameters<AccountHost['run']>[0])=>{s.requests.push(route+':'+request.action);await sleep((EARLIER-100*SECOND)/routePolicy[source].length);return answer();}) as AccountHost['run'];
   return {run:read,wait:async()=>{},close:async()=>{}};
  },
  recover:(each,profile,route,context)=>recoverRoutedCredentials(each,profile,route,context,observed(s)),
 });
 t.mock.method(adapterFor(source),'login',session.login);
 return s;
}
for(const source of ['delta','united'] as const){
 const argv=['recover',source,'fixture','--browser',routePolicy[source][0],'--human-policy',source==='delta'?'after-password':'allow'];
 test(`LW-3 chain B ${source} fallback T21a: verification 9 min 59 s after the prompt is accepted; the client's 110 s limit does not end the step`,async t=>{
  const {result,...record}=authenticatedRecord;
  const s=fallback(t,source,{promptAfter:100*SECOND,finish:{after:100*SECOND+WINDOW-SECOND,result,exit:0,record:{result,...record,events:[...record.events]}}});
  const r=await runB(t,s);
  assert.equal(r.exit,0,r.err.join('\n'));assert.equal(r.err.length,0);assertNoTimeoutReported(r);
  assert.match(r.out.join('\n'),new RegExp(`${source} profile 'fixture' is authenticated\\.`));
  const standIn=assertOneAccessorCall(s,argv);
  assert.equal(r.promptAt,s.promptAt);assert.equal(r.promptAt!-r.startedAt,EARLIER);
  assert.deepEqual(standIn.signals,[]);
  // The session is read again after the recovery, as after any successful sign-in.
  assert.deepEqual(s.requests.slice(s.requestsAtPrompt),[routePolicy[source][0]+':check']);
  assert.ok(r.endedAt-r.promptAt!>=WINDOW-SECOND);
  await assertGone(s);assert.equal(await lockIsFree(source),'free');
 });
 test(`LW-3 chain B ${source} fallback T21b, T22, T24: the returned timeout is reported once and nothing follows`,async t=>{
  const {result,...record}=timeoutRecord;
  const s=fallback(t,source,{promptAfter:100*SECOND,finish:{after:100*SECOND+WINDOW,result,exit:1,record:{result,...record,events:[...record.events]}}});
  const r=await runB(t,s);
  assertTimeout(r,source);
  const standIn=assertOneAccessorCall(s,argv);
  assert.equal(r.promptAt,s.promptAt);assert.equal(r.promptAt!-r.startedAt,EARLIER);
  assert.deepEqual(standIn.signals,[],'The harness does not end this call: the extension owns the window');
  assert.equal(s.requests.length,s.requestsAtPrompt,'No account check, route or search follows the timeout');
  await assertGone(s);assert.equal(await lockIsFree(source),'free');
 });
 test(`LW-3 chain B ${source} fallback T21c: the accessor's activity while it waits never restarts the window`,async t=>{
  const {result,...record}=timeoutRecord;
  const s=fallback(t,source,{promptAfter:100*SECOND,notes:everyMinute,finish:{after:100*SECOND+WINDOW,result,exit:1,record:{result,...record,events:[...record.events]}}});
  const r=await runB(t,s);
  assertTimeout(r,source);
  const standIn=assertOneAccessorCall(s,argv);
  assert.equal(r.promptAt,s.promptAt);assert.equal(r.promptAt!-r.startedAt,EARLIER);
  assert.deepEqual(standIn.noted.map(at=>at-s.promptAt!),everyMinute.map(at=>at-100*SECOND));
  assert.deepEqual(standIn.signals,[]);assert.equal(s.requests.length,s.requestsAtPrompt);
  await assertGone(s);assert.equal(await lockIsFree(source),'free');
 });
}
