import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {recoverRoutedCredentials,type callCredentialAccessor,type AccessorResult} from '../src/credential-accessor.js';
import {coordinateRoutes,routePolicy,type Attempt,type FixedRouteCandidate,type RecoveryOutcome} from '../src/provider-routes.js';
import {routedSearch,routeFailure,type RoutedSearchAdapter} from '../src/route-search.js';
import {FlightError,IdentityRequiredError,renderError,failureReasons} from '../src/errors.js';
import {withDiagnostics,reportFailure} from '../src/diagnostics.js';
import type {FlightSearch} from '../src/types.js';
import type {RoutedRecoveryOutcome} from '../../credential-worker/src/outcome.js';

// Synthetic adapters only: no helper process, browser, socket, credential access,
// or profile reads. A forced refresh fails before any cache read/write occurs.
for(const source of ['delta','united'] as const)for(const mode of ['native-result','thrown-validation-error'] as const)test(`${source} ${mode} preserves access-denied guidance and never tries another credential route`,async()=>{
 const calls:string[]=[];let attempts:Attempt[]=[];
 const query:FlightSearch={provider:source,profile:'synthetic',origin:'SEA',destination:'SFO',depart:'2099-02-02',adults:1,children:0,points:false};
 const adapters:RoutedSearchAdapter[]=routePolicy[source].map(route=>({route,cacheProvenance:()=>route+':synthetic',search:async()=>{calls.push(route+':session');throw new IdentityRequiredError();}}));
 const invoke:typeof callCredentialAccessor=async(operation,_source,_profile,_ready,_events,options)=>{
  assert.equal(operation,'recover');assert.equal(_source,source);assert.equal(_profile,'synthetic');calls.push(options!.route!.browser+':recover');
  if(mode==='thrown-validation-error'){const error=new FlightError('KEYCHAIN_ACCESS_DENIED');error.message='SYNTHETIC_PRIVATE_DETAIL';throw error;}
  return 'access-denied';
 };
 await assert.rejects(routedSearch(source,'/synthetic/not-a-real-profile',query,{refresh:true},adapters,{
  recover:(s,p,r,c)=>recoverRoutedCredentials(s,p,r,c,invoke),record:value=>{attempts=[...value];},
 }),error=>{
  assert.ok(error instanceof FlightError);assert.equal(error.code,'KEYCHAIN_ACCESS_DENIED');
  assert.match(renderError(error).text,/Keychain Accessor access/);assert.doesNotMatch(renderError(error).text,/binding|corrupt|re-enroll|SYNTHETIC_PRIVATE_DETAIL/i);return true;
 });
 assert.deepEqual(calls,[...routePolicy[source].map(route=>route+':session'),routePolicy[source][0]+':recover']);
 const final=attempts.at(-1)!;assert.equal(final.reason,'credential-access-denied');assert.equal(final.eligibility,'terminal');
 assert.equal(final.evidence,'unverified');assert.equal(final.passwordSubmission,'unknown');assert.equal(final.cleanup,'unknown');assert.equal(final.human,'none');
 assert.doesNotMatch(JSON.stringify(attempts),/SYNTHETIC_PRIVATE_DETAIL/);
});

const route={browser:'firefox',humanPolicy:'after-password'} as const;
const mappings=[
 ['access-denied','credential-access-denied','KEYCHAIN_ACCESS_DENIED'],['vault-locked','locked','KEYCHAIN_LOCKED'],
 ['profile-busy','busy','PROFILE_BUSY'],['cancelled','cancelled','LOGIN_CANCELLED'],
 ['accessor-invalid','credential-setup-required','KEYCHAIN_SETUP_REQUIRED'],['not-enrolled','credential-setup-required','KEYCHAIN_SETUP_REQUIRED'],
 ['invalid-input','credential-setup-required','KEYCHAIN_SETUP_REQUIRED'],['unsupported','recovery-unavailable','KEYCHAIN_RECOVERY_UNAVAILABLE'],
 ['verification-required','human-incomplete','VERIFICATION_REQUIRED'],['credential-rejected','credential-rejected','CREDENTIAL_REJECTED'],
 ['failed','invalid-evidence','UNEXPECTED_RESPONSE'],
] as const;
for(const operation of ['recover','enroll'] as const)for(const [native,reason,code]of mappings)test(`${operation} native ${native} retains terminal ${reason}`,async()=>{
 const calls:string[]=[];
 const invoke:typeof callCredentialAccessor=async(op)=>{calls.push(op);return operation==='enroll'&&calls.length===1?'not-enrolled':native as AccessorResult;};
 const result=await recoverRoutedCredentials('delta','synthetic',route,{signal:new AbortController().signal,allowEnrollment:operation==='enroll'},invoke);
 assert.deepEqual(calls,operation==='enroll'?['recover','enroll']:['recover']);
 assert.deepEqual(result,{kind:'failure',reason,evidence:'unverified',passwordSubmission:'unknown',cleanup:'unknown',human:'none',eligibility:'terminal'});
 assert.equal(routeFailure(reason).code,code);
});

for(const passwordSubmission of [false,true,'unknown'] as const)test(`access denial cannot become replay eligibility with submission=${passwordSubmission}`,async()=>{
 const calls:string[]=[];
 const candidates:FixedRouteCandidate<void>[]=routePolicy.delta.map(route=>({route,
  searchSession:async()=>({kind:'failure',phase:'session',reason:'session-required',eligibility:'credentials',cleanup:'confirmed'}),
  recover:async()=>{calls.push(route);return {kind:'failure',reason:'credential-access-denied',evidence:'validated-v2',passwordSubmission,cleanup:'confirmed',human:'none',eligibility:'next-route'} as RecoveryOutcome;},
 }));
 const result=await coordinateRoutes('delta',candidates,{signal:new AbortController().signal});
 assert.equal(result.ok,false);if(result.ok)throw Error('Expected rejection');assert.equal(result.reason,'invalid-evidence');assert.deepEqual(calls,['firefox']);
});

test('validated browser/account trust failure keeps its distinct binding guidance',async()=>{
 const receipt:RoutedRecoveryOutcome={version:2,source:'delta',route,helperPid:123,startedAt:456,result:'failed',events:['worker-started'],disposition:'trust-failure',passwordSubmission:false,cleanup:'confirmed',human:'none'};
 const invoke:typeof callCredentialAccessor=async(_op,_s,_p,_ready,_events,options)=>{options?.onOutcome?.(receipt);return 'failed';};
 const result=await recoverRoutedCredentials('delta','synthetic',route,{signal:new AbortController().signal},invoke);
 assert.equal(result.reason,'trust-failure');assert.equal(result.evidence,'validated-v2');assert.equal(result.eligibility,'terminal');assert.equal(routeFailure(result.reason).code,'ACCOUNT_BINDING_INVALID');
 assert.match(failureReasons.KEYCHAIN_ACCESS_DENIED!,/Keychain Accessor access/);assert.doesNotMatch(failureReasons.KEYCHAIN_ACCESS_DENIED!,/binding|corrupt|re-enroll/i);
});

test('synthetic diagnostics report enrollment only after explicit permission',async t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'credential-access-diagnostic-test-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 for(const allowEnrollment of [undefined,false,true])await withDiagnostics(async()=>{
  const calls:string[]=[];const invoke:typeof callCredentialAccessor=async op=>{calls.push(op);return op==='recover'?'not-enrolled':'access-denied';};
  const result=await recoverRoutedCredentials('delta','synthetic',route,{signal:new AbortController().signal,allowEnrollment},invoke);
  assert.notEqual(result.reason,'none');if(result.reason==='none')throw Error('Expected native failure');
  const log=reportFailure(routeFailure(result.reason),{},directory);assert.ok(log.logPath);
  const saved=JSON.parse(fs.readFileSync(log.logPath,'utf8'));
  assert.deepEqual(saved.events.map((event:{step:string})=>event.step),['credential-recovery','credential-missing',...(allowEnrollment===true?['credential-enrollment']:[])]);
  assert.deepEqual(calls,allowEnrollment===true?['recover','enroll']:['recover']);
 });
});
