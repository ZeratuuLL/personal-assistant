// A read-only Alaska `auth check` that finds the everyday Chrome signed out ends as
// the Alaska check always has: AUTH_INTERACTION_REQUIRED (exit 7) with the
// `session-signed-out` step. Every case enters through the command entry `main`
// and runs the real session, classifier and coordinator. The doubles are the
// account host, the recovery call, the profile lock, the device connection and,
// for the session, the proof lookup. HOME and TMPDIR point into the checkout's
// ignored .dev folder before any harness module loads.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {AccountHost} from '../../credential-worker/src/extension-host.js';
import type {AccountCheck} from '../../browser-extension/src/account-protocol.js';
import type {RecoveryOutcome} from '../src/provider-routes.js';
import type {FlightSearch,SearchResult} from '../src/types.js';

const sandbox=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','..','..','.dev','test-scratch',`alaska-check-${process.pid}`);
fs.rmSync(sandbox,{recursive:true,force:true});fs.mkdirSync(path.join(sandbox,'tmp'),{recursive:true});
process.env.HOME=sandbox;process.env.TMPDIR=path.join(sandbox,'tmp');
test.after(()=>fs.rmSync(sandbox,{recursive:true,force:true}));

const {main}=await import('../src/cli.js');
const {profiles}=await import('../src/profile.js');
const {adapterFor}=await import('../src/providers/registry.js');
const {routedSession}=await import('../src/providers/routed-session.js');
const {routedSearch}=await import('../src/route-search.js');
const {searchAlaska}=await import('../src/providers/alaska-search.js');
const {exitCodes,failureReasons,signedOutReason}=await import('../src/errors.js');
const {establishExtensionBinding,readExtensionBinding}=await import('../src/extension-binding.js');

type Source='alaska'|'delta'|'united';
type Status=Exclude<AccountCheck,{status:'authenticated'}>['status'];
type T=Parameters<NonNullable<Parameters<typeof test>[0]>>[0];
const proof={salt:'a'.repeat(64),identityDigest:'d'.repeat(64)};
const authenticated:RecoveryOutcome={kind:'authenticated',reason:'none',evidence:'validated-v2',passwordSubmission:true,cleanup:'confirmed',human:'none',eligibility:'terminal'};
function scene(source:Source,status:Status,onClose?:()=>void|Promise<void>) {
 profiles.create(source,'fixture');
 const directory=profiles.require(source,'fixture'),f={requests:[] as string[],recoveries:0,signedIn:false};
 // The search reads its identity proof from the profile itself.
 if(source==='alaska'&&!readExtensionBinding(directory,'alaska','fixture','a'.repeat(32)))establishExtensionBinding(directory,'alaska','fixture','a'.repeat(32),'SYNTHETIC_PERSON',{passwordAttempted:true});
 const failure={status,stage:'session',lastPageState:status==='login-required'?'login-entry':'identifier'} as AccountCheck;
 const store={require:()=>directory,withLock:async<V>(_source:string,_profile:string,work:(directory:string)=>Promise<V>)=>work(directory)};
 const connection=()=>({version:2 as const,token:'0'.repeat(64),port:12345,publicKey:'synthetic-public-key',extensionId:'a'.repeat(32),extensionDirectory:'/synthetic/not-installed'});
 const proofs=()=>({expected:proof,binding:{...proof,version:2 as const,transport:'extension' as const,source,profile:'fixture',extensionId:'a'.repeat(32),establishedAt:1},cacheProvenance:'chrome:synthetic'});
 const host=(async()=>({wait:async()=>{},close:async()=>{await onClose?.();},run:(async(request:{action:string})=>{
  f.requests.push(request.action);
  if(request.action==='alaska-search')return f.signedIn?{status:'search-error',reason:'page-unrecognized'}:{status:'account-required',account:failure};
  return f.signedIn?{status:'authenticated',verified:true}:failure;
 }) as unknown as AccountHost['run']})) as unknown as typeof import('../../credential-worker/src/extension-host.js').createAccountHost;
 const recover=(async()=>{f.recoveries++;f.signedIn=true;return authenticated;}) as unknown as typeof import('../src/credential-accessor.js').recoverRoutedCredentials;
 const session=routedSession(source,store,{connection,proofs,host,recover});
 const search=(query:FlightSearch,options={}):Promise<SearchResult>=>routedSearch('alaska',directory,query,options,
  [{route:'chrome',cacheProvenance:()=>'chrome:synthetic',search:(q,_scope,signal)=>searchAlaska(q,store as never,{connection,host,signal})}],{recover});
 return Object.assign(f,{session,search});
}
async function run(t:T,argv:string[],search?:Parameters<typeof main>[1]) {
 const out:string[]=[],err:string[]=[];
 t.mock.method(console,'log',(value:unknown)=>{out.push(String(value));});t.mock.method(console,'error',(value:unknown)=>{err.push(String(value));});
 const exit=await main(argv,search);
 t.mock.restoreAll();
 const log=err.join('\n').match(/Logs saved at (.+)$/m)?.[1];
 const diagnostic=log?JSON.parse(fs.readFileSync(log,'utf8')) as {code?:string;events:{step:string}[];routeAttempts?:{reason:string;eligibility:string;operation:string}[]}:undefined;
 return {exit,out:out.join('\n'),err:err.join('\n'),code:diagnostic?.code,steps:diagnostic?.events.map(event=>event.step)??[],attempts:diagnostic?.routeAttempts??[]};
}
const args=(command:string[],source:Source)=>[...command,'--source',source,'--profile','fixture'];

for(const status of ['signed-out','login-required'] as const){
 test(`alaska auth check, extension reports ${status}: exit 7 with the signed-out step, as the Alaska check always has`,async t=>{
  const f=scene('alaska',status);t.mock.method(adapterFor('alaska'),'checkAuthentication',f.session.checkAuthentication);
  const r=await run(t,args(['auth','check'],'alaska'));
  assert.equal(r.exit,7);assert.equal(r.exit,exitCodes.AUTH_INTERACTION_REQUIRED);assert.equal(r.code,'AUTH_INTERACTION_REQUIRED');
  // The code is unchanged everywhere; the confirmed sign-out is a reason and one classified detail line.
  assert.ok(r.err.startsWith(`Profile 'fixture' could not complete auth-check with source 'alaska'. ${signedOutReason}\nError code: AUTH_INTERACTION_REQUIRED\nError detail: SESSION_SIGNED_OUT\nLogs saved at `),r.err);
  assert.equal(signedOutReason,'The source shows this profile signed out. The check did not sign in.');
  assert.equal(failureReasons.AUTH_INTERACTION_REQUIRED,'Source access could not be confirmed; an expired login is not established.');
  assert.ok(r.steps.includes('session-signed-out'),r.steps.join(','));assert.equal(r.steps.filter(step=>step==='session-signed-out').length,1);
  // The read itself is recorded as before, and nothing was recovered.
  assert.deepEqual(r.attempts.map(a=>[a.operation,a.reason,a.eligibility]),[['session-search','session-required','credentials']]);
  assert.deepEqual(f.requests,['check']);assert.equal(f.recoveries,0);assert.equal(r.out,'');
 });
 for(const source of ['delta','united'] as const)test(`${source} auth check, extension reports ${status}: still exit 36`,async t=>{
  const f=scene(source,status);t.mock.method(adapterFor(source),'checkAuthentication',f.session.checkAuthentication);
  const r=await run(t,args(['auth','check'],source));
  assert.equal(r.exit,36);assert.equal(r.code,'ACCOUNT_VERIFICATION_REQUIRED');
  assert.equal(r.steps.includes('session-signed-out'),false);assert.deepEqual(f.requests,['check']);assert.equal(f.recoveries,0);
 });
 test(`alaska auth login and search, extension reports ${status}: one recovery, as today`,async t=>{
  const login=scene('alaska',status);t.mock.method(adapterFor('alaska'),'login',login.session.login);
  const signedIn=await run(t,args(['auth','login'],'alaska'));
  assert.equal(signedIn.exit,0,signedIn.err);assert.equal(login.recoveries,1);assert.deepEqual(login.requests,['check','check']);
  assert.match(signedIn.out,/alaska profile 'fixture' is authenticated\./);

  const searching=scene('alaska',status);
  const searched=await run(t,[...args(['search'],'alaska'),'--origin','SEA','--destination','SFO','--depart','2099-09-15','--refresh'],searching.search);
  // The recovery ran once and the same search was resumed; the stand-in page then
  // ends the search, which is not what this case is about.
  assert.equal(searching.recoveries,1);assert.deepEqual(searching.requests,['alaska-search','alaska-search']);
  assert.equal(searched.steps.includes('session-signed-out'),false);assert.notEqual(searched.exit,7);
  assert.deepEqual(searched.attempts.map(a=>a.operation),['session-search','recovery','recovered-search']);
 });
}
test('alaska auth check: an unbound account, a pending verification and another account keep their codes',async t=>{
 for(const [status,code] of [['account-unbound','ACCOUNT_VERIFICATION_REQUIRED'],['verification-required','ACCOUNT_VERIFICATION_REQUIRED'],['identity-mismatch','IDENTITY_MISMATCH'],['binding-conflict','IDENTITY_MISMATCH']] as const){
  const f=scene('alaska',status);t.mock.method(adapterFor('alaska'),'checkAuthentication',f.session.checkAuthentication);
  const r=await run(t,args(['auth','check'],'alaska'));
  assert.equal(r.code,code,status);assert.equal(r.exit,exitCodes[code]);
  assert.equal(r.steps.includes('session-signed-out'),false);assert.equal(f.recoveries,0);
 }
});
test('alaska auth check that is signed in still succeeds without the step',async t=>{
 const f=scene('alaska','signed-out');f.signedIn=true;t.mock.method(adapterFor('alaska'),'checkAuthentication',f.session.checkAuthentication);
 const r=await run(t,args(['auth','check'],'alaska'));
 assert.equal(r.exit,0,r.err);assert.match(r.out,/alaska profile 'fixture' is authenticated\./);
});

// What ends the command after the signed-out read takes precedence over it.
for(const status of ['signed-out','login-required'] as const){
 test(`alaska auth check, ${status} and then interrupted while the host closes: the cancellation outcome`,async t=>{
  // The session's own handler, as a termination signal reaches it.
  const f=scene('alaska',status,()=>{process.emit('SIGTERM');});t.mock.method(adapterFor('alaska'),'checkAuthentication',f.session.checkAuthentication);
  const r=await run(t,args(['auth','check'],'alaska'));
  assert.equal(r.exit,20);assert.equal(r.code,'LOGIN_CANCELLED');assert.equal(r.steps.includes('session-signed-out'),false);
  assert.deepEqual(f.requests,['check']);assert.equal(f.recoveries,0);
 });
 test(`alaska auth check, ${status} and then the host fails to close: the existing unknown-cleanup outcome`,async t=>{
  const f=scene('alaska',status,()=>{throw new Error('synthetic lost close reply');});t.mock.method(adapterFor('alaska'),'checkAuthentication',f.session.checkAuthentication);
  const r=await run(t,args(['auth','check'],'alaska'));
  assert.equal(r.exit,12);assert.equal(r.code,'UNEXPECTED_RESPONSE');assert.equal(r.steps.includes('session-signed-out'),false);
  assert.deepEqual(r.attempts.map(a=>[a.operation,a.reason,a.eligibility]),[['session-search','unknown-error','terminal']]);
  assert.deepEqual(f.requests,['check']);assert.equal(f.recoveries,0);
 });
}
