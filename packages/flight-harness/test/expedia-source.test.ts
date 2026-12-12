// Expedia as a flight source: the catalog entry, which commands exist for it, the
// alias-only profile inventory, device-owner enrollment and the read-only check.
// These are internal checks with stand-in access functions. Nothing here reaches
// Expedia, Keychain, a dialog or the device's real profiles, and none of it is
// evidence that a live Expedia search or sign-in works.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// HOME points into the checkout's ignored .dev folder before any harness module loads.
const sandbox=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','..','..','.dev','test-scratch',`expedia-source-${process.pid}`);
fs.rmSync(sandbox,{recursive:true,force:true});fs.mkdirSync(sandbox,{recursive:true});
process.env.HOME=sandbox;
test.after(()=>fs.rmSync(sandbox,{recursive:true,force:true}));

const {main}=await import('../src/cli.js');
const {parseArgs}=await import('../src/args.js');
const core=await import('../src/core.js');
const {profiles}=await import('../src/profile.js');
const {exitCodes,FlightError}=await import('../src/errors.js');
const {sourceCatalog}=await import('../src/sources.js');
const {isAccountSource}=await import('../src/provider-routes.js');
const {adapterFor}=await import('../src/providers/registry.js');
const {createExpediaSource}=await import('../src/providers/expedia.js');
const {ExpediaAccessError,ExpediaError}=await import('../../expedia/src/index.js');
const {StoreError}=await import('../../expedia/src/credential-store.js');
const {ExpediaPromptError}=await import('../../expedia/src/prompt.js');
type ErrorCode=import('../src/errors.js').ErrorCode;

const account=['--source','expedia','--profile','home'];
// The check and enrollment never search.
const noSearch=async():Promise<never>=>{throw Error('A check or enrollment must not search');};
async function run(argv:string[]):Promise<{code:number;out:string[];err:string[]}> {
 const out:string[]=[],err:string[]=[],log=console.log,error=console.error;
 console.log=(...values:unknown[])=>out.push(values.join(' '));console.error=(...values:unknown[])=>err.push(values.join(' '));
 try{return {code:await main(argv),out,err};}finally{console.log=log;console.error=error;}
}

test('the catalog lists Expedia as a direct-API source with complete round-trip itineraries',()=>{
 assert.ok(profiles.root.startsWith(sandbox));
 assert.deepEqual(sourceCatalog.expedia.flow,{roundTrip:'complete-itineraries',initialRoundTripPrice:'itinerary'});
 assert.match(core.listSources().find(line=>line.startsWith('expedia — '))??'',/^expedia — Expedia · direct-api: /);
 assert.equal(adapterFor('expedia').id,'expedia');
 assert.equal(isAccountSource('expedia'),false);
 for(const airline of ['alaska','delta','united'])assert.equal(isAccountSource(airline),true);
});

test('Expedia has profile, enrollment and check commands; browser, password and migration commands are refused',async t=>{
 const expedia=adapterFor('expedia');let reached=0;
 t.mock.method(expedia,'enrollContact',async()=>{reached++;});t.mock.method(expedia,'checkAuthentication',async()=>{reached++;});
 assert.deepEqual(parseArgs(['profiles','--source','expedia']),{kind:'profiles',source:'expedia'});
 for(const [words,kind] of [[['profile','add'],'profile-add'],[['auth','enroll'],'auth-enroll'],[['auth','check'],'auth-check']] as const)
  assert.deepEqual(parseArgs([...words,...account]),{kind,source:'expedia',profile:'home',confirmed:false});
 for(const words of [['auth','setup'],['auth','login'],['auth','login','--interactive'],['auth','migrate'],['profile','migrate','--from','/absolute/legacy/browser-profiles'],
  ['browser','start'],['browser','status'],['browser','inspect'],['browser','login'],['browser','open']]){
  const argv=[...words.slice(0,2),...account,...words.slice(2)];
  assert.throws(()=>parseArgs(argv),{code:'INVALID_INPUT'},argv.join(' '));
  assert.equal((await run(argv)).code,exitCodes.INVALID_INPUT);
 }
 assert.equal(reached,0);
 assert.equal(fs.existsSync(profiles.directory('expedia','home')),false);
 // The airline commands are the same as before.
 assert.equal(parseArgs(['auth','login','--source','alaska','--profile','home']).kind,'auth-login');
 assert.equal(parseArgs(['profile','migrate','--source','delta','--profile','home','--from','/absolute/legacy/browser-profiles']).kind,'profile-migrate');
});

test('the inventory shows aliases only, and enrollment and the check need an alias that already exists',async t=>{
 const expedia=adapterFor('expedia'),calls:string[]=[];
 t.mock.method(expedia,'enrollContact',async(profile:string)=>{calls.push('enroll:'+profile);});
 t.mock.method(expedia,'checkAuthentication',async(profile:string)=>{calls.push('check:'+profile);});
 assert.deepEqual(await run(['profiles','--source','expedia']),{code:0,out:['No profiles configured for expedia. Use profile add --source expedia --profile NAME.'],err:[]});
 // Without the alias neither step starts, and neither creates it.
 for(const words of [['auth','enroll'],['auth','check']])assert.equal((await run([...words,...account])).code,exitCodes.PROFILE_NOT_FOUND);
 assert.deepEqual(calls,[]);
 const directory=path.join(sandbox,'Library','Application Support','Personal Assistant','browser-profiles','expedia','home');
 assert.equal(fs.existsSync(directory),false);

 assert.deepEqual(await run(['profile','add',...account]),{code:0,out:["Created expedia profile 'home'."],err:[]});
 const marker=path.join(directory,'.harness-profile.json');
 assert.deepEqual(JSON.parse(fs.readFileSync(marker,'utf8')),{version:1,source:'expedia',profile:'home'});
 assert.equal(fs.statSync(marker).mode&0o777,0o600);assert.equal(fs.statSync(directory).mode&0o777,0o700);
 assert.deepEqual(fs.readdirSync(directory),['.harness-profile.json']);
 // Listing reads local names only: no contact, no token, no access call.
 assert.deepEqual(await run(['profiles','--source','expedia']),{code:0,out:['home · expedia'],err:[]});
 assert.deepEqual(calls,[]);
 assert.deepEqual(profiles.list('alaska'),[]);

 const enrolled=await run(['auth','enroll',...account]);
 assert.equal(enrolled.code,0);assert.deepEqual(calls,['enroll:home']);
 assert.deepEqual(enrolled.out,["Enter the contact email for Expedia profile 'home' in the dialog on this Mac.",
  'Expedia contact saved in macOS Keychain. Expedia was not contacted; access has not been verified.']);
 // Enrollment output is not a readiness event of a pending search.
 for(const line of enrolled.out)assert.doesNotMatch(line,/Enter the Expedia verification code|Complete login or verification for profile/);
 assert.deepEqual(await run(['auth','check',...account]),{code:0,out:["expedia profile 'home' is authenticated."],err:[]});
 assert.deepEqual(calls,['enroll:home','check:home']);
});

test('the check and enrollment pass the request signal and keep each failure kind distinct',async()=>{
 const signals:AbortSignal[]=[];
 const source=createExpediaSource({searchFlights:noSearch,checkAccess:async(profile,options)=>{assert.equal(profile,'home');signals.push(options.signal);},
  enrollContact:async(profile,options)=>{assert.equal(profile,'home');signals.push(options.signal);}});
 await source.checkAuthentication('home');await source.enrollContact('home');
 assert.equal(signals.length,2);for(const signal of signals){assert.ok(signal instanceof AbortSignal);assert.equal(signal.aborted,false);}

 const failures:[unknown,ErrorCode][]=[
  [new ExpediaAccessError('not-enrolled'),'KEYCHAIN_SETUP_REQUIRED'],
  [new ExpediaError({kind:'signup-rejected',endpoint:'signup',status:400}),'KEYCHAIN_SETUP_REQUIRED'],
  [new StoreError('keychain-locked'),'KEYCHAIN_LOCKED'],
  [new StoreError('invalid-record'),'ACCOUNT_BINDING_INVALID'],
  [new StoreError('busy'),'PROFILE_BUSY'],
  ...(['lock-lost','timeout','conflict','store-unavailable','closed'] as const).map((kind):[unknown,ErrorCode]=>[new StoreError(kind),'EXPEDIA_STORE_FAILED']),
  [new StoreError('cancelled'),'LOGIN_CANCELLED'],
  [new ExpediaPromptError('cancelled'),'LOGIN_CANCELLED'],
  [new ExpediaPromptError('login-timeout'),'LOGIN_TIMEOUT'],
  [new ExpediaAccessError('code-unusable'),'EXPEDIA_VERIFICATION_FAILED'],
  [new ExpediaError({kind:'verification-locked',endpoint:'verify',status:400}),'EXPEDIA_VERIFICATION_FAILED'],
  [new ExpediaAccessError('verification-required'),'ACCOUNT_VERIFICATION_REQUIRED'],
  [new ExpediaAccessError('access-expired'),'ACCOUNT_VERIFICATION_REQUIRED'],
  [new ExpediaAccessError('tenant-mismatch'),'IDENTITY_MISMATCH'],
  [new ExpediaAccessError('contact-mismatch'),'IDENTITY_MISMATCH'],
  // A refusal and a quota answer are never read as expired access.
  [new ExpediaError({kind:'refused',endpoint:'tenant',status:403}),'EXPEDIA_ACCESS_REFUSED'],
  [new ExpediaError({kind:'rate-limited',endpoint:'tenant',status:429}),'EXPEDIA_RATE_LIMITED'],
  [new ExpediaError({kind:'unavailable',endpoint:'tenant',status:503}),'EXPEDIA_UNAVAILABLE'],
  [new ExpediaError({kind:'network',endpoint:'tenant'}),'EXPEDIA_NETWORK_ERROR'],
  [new ExpediaError({kind:'invalid-request',endpoint:'flights',status:400}),'INVALID_INPUT'],
  [new ExpediaError({kind:'unexpected',endpoint:'tenant',status:418}),'UNEXPECTED_RESPONSE'],
  [new Error('token=synthetic-secret'),'UNEXPECTED_RESPONSE'],
 ];
 for(const [failure,code] of failures){
  const failing=createExpediaSource({searchFlights:noSearch,checkAccess:async()=>{throw failure;},enrollContact:async()=>{throw failure;}});
  for(const attempt of [failing.checkAuthentication('home'),failing.enrollContact('home')])
   await assert.rejects(attempt,error=>error instanceof FlightError&&error.code===code&&!/synthetic-secret/.test(error.message),code);
 }
});

test('an interrupt aborts the pending request and leaves no signal handler behind',async()=>{
 const before={int:process.listenerCount('SIGINT'),term:process.listenerCount('SIGTERM')};
 let signal:AbortSignal|undefined,started=()=>{};const waiting=new Promise<void>(resolve=>{started=resolve;});
 const source=createExpediaSource({searchFlights:noSearch,enrollContact:async()=>{},checkAccess:(_profile,options)=>new Promise<void>((_resolve,reject)=>{
  signal=options.signal;options.signal.addEventListener('abort',()=>reject(new StoreError('cancelled')),{once:true});started();
 })});
 const pending=source.checkAuthentication('home');await waiting;
 assert.deepEqual({int:process.listenerCount('SIGINT'),term:process.listenerCount('SIGTERM')},{int:before.int+1,term:before.term+1});
 // Deliver the interrupt to this request's own handler only.
 (process.rawListeners('SIGINT').at(-1) as ()=>void)();
 await assert.rejects(pending,{code:'LOGIN_CANCELLED'});
 assert.equal(signal?.aborted,true);
 assert.deepEqual({int:process.listenerCount('SIGINT'),term:process.listenerCount('SIGTERM')},before);
});
