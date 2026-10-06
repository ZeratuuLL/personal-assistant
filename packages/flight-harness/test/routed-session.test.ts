import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {routedSession} from '../src/providers/routed-session.js';
import {FlightError} from '../src/errors.js';
import type {AccountConnection,AccountProofs} from '../src/browser-transport.js';
import type {ProfileStore} from '../src/profile.js';
import type {AccountSource,Route,RecoveryOutcome} from '../src/provider-routes.js';
import type {recoverRoutedCredentials} from '../src/credential-accessor.js';
import type {DiagnosticStep} from '../src/diagnostics.js';
import {AccountHostError,type AccountHost,type AccountHostOptions} from '../../credential-worker/src/extension-host.js';
import {firefoxModeAllows} from '../../browser-extension/src/firefox-mode.js';
import {classifyAccountProofs,validAccountRequest,type AccountCheck,type AccountProof,type AccountRequest} from '../../browser-extension/src/account-protocol.js';

// All connection/proof/host values are synthetic. The host never invokes runtime
// preparation, opens a socket, reads a profile, or starts a real browser.
const intended='SYNTHETIC_INTENDED',other='SYNTHETIC_OTHER';
const proof=(identity:string,salt:string):AccountProof=>({salt:salt.repeat(64),identityDigest:createHash('sha256').update(salt.repeat(64)+'\0'+identity).digest('hex')});
const primary=proof(intended,'a'),secondary=proof(intended,'b');
const authenticated:AccountCheck={status:'authenticated',verified:true};
const failure=(status:Exclude<AccountCheck,{status:'authenticated'}>['status']):AccountCheck=>({status,stage:'session',lastPageState:'unobserved'});
type Request=Extract<AccountRequest,{action:'check'|'manual'}>;
interface FixtureOptions {
 identity?:string|null;
 secondary?:AccountProof;
 connectionError?:(route:Route)=>Error|undefined;
 waitError?:(route:Route)=>Error|undefined;
 closeError?:(route:Route)=>Error|undefined;
 manual?:(route:Route,onReady?:()=>void)=>Promise<AccountCheck>;
 check?:(route:Route,ordinal:number)=>AccountCheck|undefined;
 recover?:typeof recoverRoutedCredentials;
}
function fixture(source:AccountSource,options:FixtureOptions={}) {
 const events:string[]=[],steps:DiagnosticStep[]=[],requests:{route:Route;request:Request}[]=[],modes:{route:Route;options:AccountHostOptions}[]=[];
 const identities:Record<Route,string|null>={firefox:options.identity===undefined?intended:options.identity,chrome:options.identity===undefined?intended:options.identity};
 let generation=0,coordinatorRecords=0;
 const store:Pick<ProfileStore,'require'|'withLock'>={require:()=>'/synthetic/not-a-real-profile',withLock:async(_source,_profile,work)=>{events.push('lock');try{return await work('/synthetic/not-a-real-profile');}finally{events.push('unlock');}}};
 const connection=(route:Route):AccountConnection=>({version:2,token:'0'.repeat(64),port:12345,publicKey:'synthetic-public-key',extensionId:'a'.repeat(32),extensionDirectory:'/synthetic/not-installed',...(route==='firefox'?{origin:'moz-extension://00000000-0000-0000-0000-000000000000'}:{})});
 const proofs=(route:Route):AccountProofs=>({expected:primary,secondaryExpected:options.secondary??secondary,
  binding:{...primary,version:2,transport:'extension',source,profile:'synthetic',extensionId:'a'.repeat(32),establishedAt:1},cacheProvenance:route+':'+generation});
 const session=routedSession(source,store,{
  connection:(_directory,route)=>{const error=options.connectionError?.(route);if(error)throw error;return connection(route);},
  proofs:(_directory,_source,_profile,value)=>proofs(value.origin?'firefox':'chrome'),
  host:async(value,hostOptions={})=>{
   const route:Route=value.origin?'firefox':'chrome';events.push(route+':host');modes.push({route,options:hostOptions});let checks=0;
   assert.equal(hostOptions.routed,true);
   const run:AccountHost['run']=(async(request:Parameters<AccountHost['run']>[0],signal:AbortSignal,_timeout?:number|null,onReady?:()=>void)=>{
    assert.ok(validAccountRequest(request));assert.ok(request.action==='check'||request.action==='manual');
    if(route==='firefox')assert.equal(firefoxModeAllows(hostOptions.firefoxMode??'headed',request),true,'Use the real Firefox mode contract');
    if(signal.aborted)throw new AccountHostError('cancelled');
    requests.push({route,request});events.push(route+':'+request.action);
    if(request.action==='manual'){
     assert.equal('secondaryExpected' in request,false,'The legacy manual request keeps its exact contract');
     if(options.manual)return options.manual(route,onReady);
     onReady?.();identities[route]=intended;return authenticated;
    }
    const override=options.check?.(route,++checks);if(override)return override;
    const identity=identities[route];if(identity===null)return failure('signed-out');
    const classified=await classifyAccountProofs(request.expected!,request.secondaryExpected,identity);
    return classified==='match'?authenticated:failure(classified);
   }) as AccountHost['run'];
   return {run,wait:async(signal)=>{assert.equal(signal.aborted,false);const error=options.waitError?.(route);if(error)throw error;},close:async()=>{events.push(route+':close');const error=options.closeError?.(route);if(error)throw error;}};
  },
  recover:options.recover??(async()=>assert.fail('Unexpected credential recovery')),
  step:step=>steps.push(step),record:()=>{coordinatorRecords++;},
 });
 return {session,events,steps,requests,modes,identities,rotate:()=>{generation++;},coordinatorRecords:()=>coordinatorRecords};
}

for(const source of ['delta','united'] as const)for(const action of ['check','login'] as const)test(`${source} ${action} uses its default route and the existing headed account contract`,async()=>{
 const f=fixture(source);await (action==='check'?f.session.checkAuthentication('synthetic'):f.session.login('synthetic'));
 const route=source==='delta'?'firefox':'chrome';assert.deepEqual(f.requests.map(r=>[r.route,r.request.action]),[[route,'check']]);
 assert.equal(f.modes[0]?.options.firefoxMode,source==='delta'?'headed':undefined);
 assert.deepEqual(f.steps,['account-verified','saved-session-reused']);assert.equal(f.coordinatorRecords(),1);
});
for(const source of ['delta','united'] as const)test(`${source} explicit manual is headed, verifies both proofs before and after, and does not claim session reuse`,async()=>{
 const f=fixture(source,{identity:null});let ready=0;
 await f.session.login('synthetic',{interactive:true,onVerificationReady:()=>ready++});
 const route=source==='delta'?'firefox':'chrome';assert.deepEqual(f.requests.map(r=>[r.route,r.request.action]),[[route,'check'],[route,'manual'],[route,'check']]);
 for(const {request}of f.requests)if(request.action==='check')assert.deepEqual(request.secondaryExpected,secondary);
 assert.equal(ready,1);assert.deepEqual(f.steps,['manual-browser-ready','account-verified','manual-login-confirmed']);assert.equal(f.coordinatorRecords(),0);
});
for(const identity of [intended,other])test(`manual conflict stops before readiness when only one proof matches ${identity}`,async()=>{
 const f=fixture('delta',{identity,secondary:proof(other,'c')});let ready=0;
 await assert.rejects(f.session.login('synthetic',{interactive:true,onVerificationReady:()=>ready++}),{code:'IDENTITY_MISMATCH'});
 assert.deepEqual(f.requests.map(r=>[r.route,r.request.action]),[['firefox','check']]);assert.equal(ready,0);assert.equal(f.events.includes('chrome:host'),false);
});
test('a current identity matching neither proof permits deliberate manual correction',async()=>{
 const f=fixture('delta',{identity:other});await f.session.login('synthetic',{interactive:true,onVerificationReady:()=>{}});
 assert.deepEqual(f.requests.map(r=>r.request.action),['check','manual','check']);
});
for(const mode of ['known-failure','lost-reply','no-ready'] as const)test(`manual ${mode} is terminal after dispatch and cannot open a second browser`,async()=>{
 let ready=0;const f=fixture('delta',{identity:null,manual:async(_route,onReady)=>{
  if(mode!=='no-ready')onReady?.();if(mode==='lost-reply')throw new AccountHostError('connection-required');return failure('network-error');
 }});
 await assert.rejects(f.session.login('synthetic',{interactive:true,onVerificationReady:()=>ready++}));
 assert.deepEqual(f.requests.map(r=>[r.route,r.request.action]),[['firefox','check'],['firefox','manual']]);
 assert.equal(ready,mode==='no-ready'?0:1);assert.equal(f.events.includes('chrome:host'),false);assert.equal(f.steps.includes('manual-login-confirmed'),false);
});
for(const unavailable of ['connection','hello','check'] as const)test(`manual can use Chrome when Firefox is positively unavailable at ${unavailable}`,async()=>{
 const f=fixture('delta',{identity:null,
  connectionError:route=>route==='firefox'&&unavailable==='connection'?new FlightError('EXTENSION_SETUP_REQUIRED'):undefined,
  waitError:route=>route==='firefox'&&unavailable==='hello'?new AccountHostError('connection-required'):undefined,
  check:route=>route==='firefox'&&unavailable==='check'?failure('browser-required'):undefined,
 });
 await f.session.login('synthetic',{interactive:true,onVerificationReady:()=>{}});
 assert.deepEqual(f.requests.filter(r=>r.request.action==='manual').map(r=>r.route),['chrome']);
});
for(const status of ['network-error','permission-required','cancelled'] as const)test(`manual ${status} precheck does not invite human intervention or another browser`,async()=>{
 const f=fixture('delta',{check:()=>failure(status)});
 await assert.rejects(f.session.login('synthetic',{interactive:true,onVerificationReady:()=>assert.fail('Unexpected handoff')}));
 assert.deepEqual(f.requests.map(r=>[r.route,r.request.action]),[['firefox','check']]);
});
test('manual completion still requires the final dual check and unchanged provenance',async()=>{
 for(const mode of ['conflict','provenance'] as const){
  const f=fixture('delta',{identity:null,check:(_route,ordinal)=>ordinal===2&&mode==='conflict'?failure('binding-conflict'):undefined});
  await assert.rejects(f.session.login('synthetic',{interactive:true,onVerificationReady:()=>{if(mode==='provenance')f.rotate();}}),{code:mode==='conflict'?'IDENTITY_MISMATCH':'ACCOUNT_BINDING_INVALID'});
  assert.equal(f.events.includes('chrome:host'),false);assert.equal(f.steps.includes('manual-login-confirmed'),false);
 }
});
test('unknown cleanup after manual success stays terminal',async()=>{
 const f=fixture('delta',{identity:null,closeError:()=>new Error('synthetic lost close reply')});
 await assert.rejects(f.session.login('synthetic',{interactive:true,onVerificationReady:()=>{}}),{code:'UNEXPECTED_RESPONSE'});
 assert.equal(f.events.includes('chrome:host'),false);assert.equal(f.steps.includes('manual-login-confirmed'),false);
});
test('normal login keeps both reusable sessions before credentials and defaults enrollment off',async()=>{
 const calls:string[]=[];let f:ReturnType<typeof fixture>;
 f=fixture('delta',{identity:null,recover:async(source,profile,route,context)=>{
  assert.equal(source,'delta');assert.equal(profile,'synthetic');assert.equal(context.allowEnrollment,false);
  assert.deepEqual(f.requests.map(r=>r.route),['firefox','chrome']);calls.push(route.browser+':'+route.humanPolicy);f.identities[route.browser]=intended;
  const result:RecoveryOutcome={kind:'authenticated',reason:'none',evidence:'validated-v2',passwordSubmission:true,cleanup:'confirmed',human:'none',eligibility:'terminal'};return result;
 }});
 await f.session.login('synthetic');assert.deepEqual(calls,['firefox:after-password']);assert.deepEqual(f.requests.map(r=>r.route),['firefox','chrome','firefox']);
 assert.equal(f.steps.includes('saved-session-reused'),false);assert.equal(f.coordinatorRecords(),1);
});
test('checkAuthentication never invokes credentials for signed-out routes',async()=>{
 const f=fixture('delta',{identity:null});await assert.rejects(f.session.checkAuthentication('synthetic'),{code:'ACCOUNT_VERIFICATION_REQUIRED'});
 assert.deepEqual(f.requests.map(r=>r.route),['firefox','chrome']);
});
