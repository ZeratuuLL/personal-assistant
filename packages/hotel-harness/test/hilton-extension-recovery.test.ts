import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {recoverHiltonExtensionAccount} from '../../credential-worker/src/hilton-extension-recovery.js';
import {HotelHostError,type HotelHost,createHotelHost} from '../../browser-extension/src/hotel/host.js';
import {clearRecoveryCredential,recoveryHumanTimeoutMs,type HiltonRecoveryRequest,type HiltonRecoveryResult} from '../../browser-extension/src/hotel/recovery-protocol.js';
import {extensionId,type Connection} from '../../browser-extension/src/install.js';
import {hotelConnectionRoot} from '../src/browser-connection.js';
import {hiltonRecoverySuppressed,readBoundHotelConnection,suppressHiltonRecovery} from '../src/hotel-browser-state.js';
import {Sessions} from '../src/session.js';
import {validOutcome,type RecoveryEvent} from '../../credential-worker/src/outcome.js';
import {hotelRecoveryStep} from '../src/recovery.js';

// Real private connection readers, injected transport, synthetic accounts only.
// No listener, browser, provider, native helper or device credential is used.
const keys=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'},privateKeyEncoding:{type:'pkcs8',format:'der'}});
const publicKey=keys.publicKey.toString('base64');keys.privateKey.fill(0);
const proof={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)};
function fixture(t:TestContext){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hilton-extension-worker-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const directory=new Sessions(root).ensure('hilton','synthetic'),bridge=hotelConnectionRoot(directory);
 const connection:Connection={version:2,token:'a'.repeat(64),port:32125,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 for(const dir of [bridge,path.join(bridge,'extension'),path.join(directory,'.hotel-browser-chrome')])fs.mkdirSync(dir,{mode:0o700});
 const write=(name:string,value:unknown)=>fs.writeFileSync(path.join(bridge,name),JSON.stringify(value),{mode:0o600});
 write('hotel.json',{version:1,source:'hilton',profile:'synthetic',browserSubdir:'.hotel-browser-chrome'});
 write('account.json',{version:1,source:'hilton',profile:'synthetic',extensionId:connection.extensionId,establishedAt:1,...proof});
 write('connection.json',connection);
 return {directory,bridge,connection};
}
function double(options:{wait?:(signal:AbortSignal,timeout:number)=>Promise<void>|void;recover?:(request:HiltonRecoveryRequest,signal:AbortSignal,progress:()=>void)=>Promise<HiltonRecoveryResult>|HiltonRecoveryResult;close?:()=>void|Promise<void>;prepare?:()=>void|Promise<void>;withoutPrepare?:boolean}={}){
 const calls:string[]=[],requests:HiltonRecoveryRequest[]=[],connections:unknown[]=[],hostOptions:unknown[]=[];
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},marriottNativeSearch:async()=>{throw Error("Must not submit Marriott native search");},marriottDestination:async()=>{throw Error("Must not mutate Marriott destination");},cacheAssets:async()=>{throw Error("Must not read static cache");},
  async wait(signal,timeout){calls.push('wait');await options.wait?.(signal,timeout!);},
  async recover(request,signal,progress){
   calls.push('recover');requests.push(structuredClone(request));
   const result=options.recover?options.recover(request,signal,()=>progress?.('verification-ready')):{status:'authenticated',proof:{...request.expected},passwordSubmission:true,human:'none'} as const;
   clearRecoveryCredential(request);return result;
  },
  async close(){calls.push('close');await options.close?.();},
  async prepareHiltonRecovery(){calls.push('prepare');await options.prepare?.();},
  async run(){assert.fail('Worker must use fixed recovery only');},async search(){assert.fail('Worker must not price');},
  async observe(){assert.fail('Worker must not observe searches');},async discover(){assert.fail('Worker must not discover');},
 };
 if(options.withoutPrepare)delete host.prepareHiltonRecovery;
 const hostFactory:typeof createHotelHost=async(connection,settings)=>{connections.push(connection);hostOptions.push(settings);calls.push('host');return host;};
 return {hostFactory,calls,requests,connections,hostOptions};
}
function run(f:ReturnType<typeof fixture>,host:ReturnType<typeof double>,options:{startedAt?:number;now?:()=>number;signal?:AbortSignal;progress?:()=>void}={}){
 const credential={username:'synthetic@example.test',password:'SYNTHETIC_SECRET'},events:RecoveryEvent[]=[];
 const result=recoverHiltonExtensionAccount(f.directory,'synthetic',credential,{signal:options.signal??new AbortController().signal,startedAt:options.startedAt??1000,now:options.now??(()=>1000),hostFactory:host.hostFactory,onEvent:event=>events.push(event),onVerificationReady:options.progress??(()=>assert.fail('Unexpected human verification'))});
 return {result,credential,events};
}

test('signed worker uses the full bound Hotels connection and clears credential references after completion',async t=>{
 const f=fixture(t),host=double({wait:(_signal,timeout)=>assert.equal(timeout,20000)}),attempt=run(f,host);
 assert.equal(await attempt.result,'authenticated');assert.deepEqual(host.connections,[f.connection]);assert.deepEqual(host.hostOptions,[{cleanupTimeoutMs:8000}]);
 assert.deepEqual(host.calls,['host','wait','prepare','recover','close']);assert.deepEqual(host.requests[0],{action:'recover',source:'hilton',profile:'synthetic',expected:proof,credential:{username:'synthetic@example.test',password:'SYNTHETIC_SECRET'},automaticTimeoutMs:80000});
 assert.deepEqual(attempt.credential,{username:'',password:''});assert.deepEqual(attempt.events,['account-verified','session-authenticated','hilton-success-password-accepted']);
 assert.equal(JSON.stringify(attempt.events).includes('SYNTHETIC_SECRET'),false);
});

const suppressed=(f:ReturnType<typeof fixture>)=>hiltonRecoverySuppressed(f.directory,readBoundHotelConnection(f.directory,'hilton','synthetic').binding);
test('Hilton suppression is armed before credential dispatch and kept on uncertain failure',async t=>{
 for(const [label,recover] of [
  ['rejected',async()=>{throw new HotelHostError('cleanup-failed');}],
  ['timeout',async()=>{throw new HotelHostError('timeout');}],
  ['invalid',()=>({status:'unknown-page',phase:'PRIVATE'} as unknown as HiltonRecoveryResult)],
 ] as const){
  const f=fixture(t);let armedAtDispatch=false;
  const attempt=run(f,double({recover:async(request,signal,progress)=>{armedAtDispatch=suppressed(f);return (recover as (...args:unknown[])=>Promise<HiltonRecoveryResult>|HiltonRecoveryResult)(request,signal,progress);}}));
  assert.notEqual(await attempt.result,'authenticated',label);assert.equal(armedAtDispatch,true,label);assert.equal(suppressed(f),true,label);
  const again=double(),second=run(f,again);assert.equal(await second.result,'unknown-page');assert.deepEqual(again.calls,[],'no retry after uncertainty');
 }
});
test('Hilton success clears the marker only after exact proof, clean close and unchanged state',async t=>{
 const ok=fixture(t),success=run(ok,double());assert.equal(await success.result,'authenticated');assert.equal(suppressed(ok),false);
 assert.deepEqual(success.events,['account-verified','session-authenticated','hilton-success-password-accepted']);
 // Binding drift during dispatch keeps the marker and emits no success.
 const drift=fixture(t),drifted=run(drift,double({recover:request=>{
  const file=path.join(drift.bridge,'account.json'),value=JSON.parse(fs.readFileSync(file,'utf8'));value.establishedAt=2;fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
  return {status:'authenticated',proof:{...request.expected},passwordSubmission:true,human:'none'};
 }}));
 assert.equal(await drifted.result,'failed');assert.equal(drifted.events.includes('session-authenticated'),false);
 // A marker removed underneath the worker is a failed clear, not success.
 const lost=fixture(t),missing=run(lost,double({recover:request=>{fs.rmSync(path.join(lost.bridge,'recovery-suppression.json'));return {status:'authenticated',proof:{...request.expected},passwordSubmission:true,human:'none'};}}));
 assert.equal(await missing.result,'failed');assert.equal(missing.events.includes('session-authenticated'),false);
});
test('Hilton automatic timeout is computed after the probe consumed its time',async t=>{
 const f=fixture(t);let now=1000;
 const host=double({prepare:()=>{now+=3000;}}),attempt=run(f,host,{now:()=>now});
 assert.equal(await attempt.result,'authenticated');assert.equal(host.requests[0]?.automaticTimeoutMs,77000);
 const late=fixture(t),exhausted=double({prepare:()=>{now=80500;}});now=1000;
 const empty=run(late,exhausted,{now:()=>now});assert.equal(await empty.result,'network-error');assert.equal(exhausted.calls.includes('recover'),false);
 assert.ok(empty.events.includes('hotel-budget-insufficient'));assert.equal(suppressed(late),false,'nothing armed without dispatch');
});
test('Hilton v12 probe precedes credential dispatch; missing or stale capability never dispatches',async t=>{
 for(const [label,options] of [['missing',{withoutPrepare:true}],['stale',{prepare:()=>{throw new HotelHostError('update-required');}}]] as const){
  const f=fixture(t),host=double(options),attempt=run(f,host);
  assert.equal(await attempt.result,'failed',label);assert.equal(host.calls.includes('recover'),false);assert.equal(host.requests.length,0);
  assert.deepEqual(attempt.events,['extension-reload-required']);assert.deepEqual(attempt.credential,{username:'',password:''});
  assert.equal(fs.existsSync(path.join(f.bridge,'recovery-suppression.json')),false,'no attempt, so no suppression');
 }
});

test('Hilton v16 readiness evidence adds three finite events and keeps the attempt suppressed',async t=>{
 for(const readiness of [{first:'handler-pending',last:'deadline',checks:'10+'},{first:'empty-value',last:'empty-value',checks:'1'}] as const){
  const f=fixture(t),attempt=run(f,double({recover:()=>({status:'password-submit-not-ready',phase:'submission',readiness})}));
  assert.equal(await attempt.result,'unknown-page');
  assert.deepEqual(attempt.events,['password-submit-not-ready','hilton-recovery-submission',`hilton-submit-first-${readiness.first}`,`hilton-submit-last-${readiness.last}`,`hilton-submit-checks-${readiness.checks}`,'unknown-page']);
  assert.equal(attempt.events.includes('hilton-recovery-pre-submit-no-effect'),false,'a filled field is never a pre-submission release');
  assert.equal(validOutcome({version:1,helperPid:1,startedAt:1,result:'unknown-page',events:['worker-started',...attempt.events]}),true);
  assert.equal(hotelRecoveryStep('hilton',attempt.events),`hilton-recovery-submission:hilton-submit-first-${readiness.first}:hilton-submit-last-${readiness.last}:hilton-submit-checks-${readiness.checks}`);
  const again=double(),second=run(f,again);assert.equal(await second.result,'unknown-page');assert.deepEqual(again.calls,[],'suppression blocks a second attempt');
 }
 // Readiness outside its exact status/phase, or with an unknown reason, is an invalid result: no events from it.
 for(const recovered of [{status:'password-submit-not-ready',phase:'form',readiness:{first:'route',last:'route',checks:'1'}},{status:'unknown-page',phase:'submission',readiness:{first:'route',last:'route',checks:'1'}},{status:'password-submit-not-ready',phase:'submission',readiness:{first:'PRIVATE',last:'route',checks:'1'}},{status:'password-submit-not-ready',phase:'submission',readiness:{first:'route',last:'route',checks:'11'}},{status:'password-submit-not-ready',phase:'submission',stage:'document-discovery',readiness:{first:'route',last:'route',checks:'1'}},{status:'password-submit-not-ready',phase:'submission',readiness:{first:'route',last:'route',checks:'1',extra:true}}]){
  const f=fixture(t),attempt=run(f,double({recover:()=>recovered as unknown as HiltonRecoveryResult}));
  assert.equal(await attempt.result,'failed');assert.equal(attempt.events.some(event=>event.startsWith('hilton-submit-')),false);assert.doesNotMatch(JSON.stringify(attempt.events),/PRIVATE/);
 }
});
test('Hilton v12 not-ready and handler-error outcomes stay suppressed with their own events',async t=>{
 for(const status of ['password-submit-not-ready','password-submit-handler-error'] as const){
  const f=fixture(t),attempt=run(f,double({recover:()=>({status,phase:'submission'})}));
  assert.equal(await attempt.result,'unknown-page');assert.deepEqual(attempt.events,[status,'hilton-recovery-submission','unknown-page']);
  const again=double(),second=run(f,again);assert.equal(await second.result,'unknown-page');assert.deepEqual(again.calls,[],'suppression blocks a second attempt');
 }
});

test('remaining automatic time counts helper entry and reconnect while preserving eight seconds cleanup',async t=>{
 const f=fixture(t);let now=16000;
 const host=double({wait:(_signal,timeout)=>{assert.equal(timeout,20000);now+=20000;}}),attempt=run(f,host,{now:()=>now});
 assert.equal(await attempt.result,'authenticated');assert.equal(host.requests[0]?.automaticTimeoutMs,45000);
 const exhausted=double({wait:()=>{now=80501;}}),empty=run(f,exhausted,{now:()=>now});
 assert.equal(await empty.result,'network-error');assert.deepEqual(exhausted.calls,['host','wait','close']);assert.ok(empty.events.includes('hotel-budget-insufficient'));assert.equal(empty.credential.password,'');
 const noTime=double(),late=run(f,noTime,{now:()=>81000});assert.equal(await late.result,'network-error');assert.deepEqual(noTime.calls,[]);assert.equal(late.credential.password,'');
});

test('worker preserves bounded failure categories and rejects mismatched or malformed success',async t=>{
 // Each attempt arms suppression before dispatch, so each uses its own profile.
 for(const [status,result,event] of [
  ['credential-rejected','credential-rejected','credential-rejected'],['identity-mismatch','failed','account-mismatch'],
  ['access-denied','failed','hotel-access-denied'],['unknown-page','unknown-page','unknown-page'],['network-error','network-error','extension-network-error'],
  ['budget-insufficient','network-error','hotel-budget-insufficient'],['permission-required','failed','extension-permission-required'],
 ] as const){
  const f=fixture(t),host=double({recover:()=>({status})}),attempt=run(f,host);
  assert.equal(await attempt.result,result);assert.ok(attempt.events.includes(event));assert.equal(host.requests.length,1);assert.equal(attempt.credential.password,'');
  assert.equal(suppressed(f),true,'any non-proven outcome keeps the marker');
 }
 // Wrong proof, an extra field, the v16 shape without evidence, and invalid evidence values.
 for(const recovered of [{status:'authenticated',proof:{...proof,identityDigest:'f'.repeat(64)},passwordSubmission:true,human:'none'},{status:'authenticated',proof,passwordSubmission:true,human:'none',extra:'RAW_RESPONSE'},{status:'authenticated',proof},{status:'authenticated',proof,passwordSubmission:'dispatched',human:'none'},{status:'authenticated',proof,passwordSubmission:true,human:'partial'}]){
  const f=fixture(t),attempt=run(f,double({recover:()=>recovered as HiltonRecoveryResult}));assert.equal(await attempt.result,'failed');assert.deepEqual(attempt.events,[]);assert.equal(attempt.credential.password,'');
  assert.equal(suppressed(f),true);
 }
});

test('an unknown password effect persists suppression and the next worker never creates a host',async t=>{
 const f=fixture(t),first=run(f,double({recover:()=>({status:'password-effect-unknown',phase:'final-account'})}));
 assert.equal(await first.result,'unknown-page');assert.ok(first.events.includes('password-effect-unknown'));
 assert.equal(hiltonRecoverySuppressed(f.directory,readBoundHotelConnection(f.directory,'hilton','synthetic').binding),true);
 const host=double(),second=run(f,host);assert.equal(await second.result,'unknown-page');assert.deepEqual(host.calls,[]);
 assert.deepEqual(second.events,['password-effect-unknown']);assert.equal(second.credential.password,'');
});
test('value-free post-submit categories are preserved in receipts and all suppress retries',async t=>{
 for(const [status,event] of [['password-native-invalid','password-native-invalid'],['password-submit-not-reached','password-submit-not-reached'],['password-submit-unhandled','password-submit-unhandled'],['password-request-unobserved','password-request-unobserved'],['password-akamai-replay','password-akamai-replay'],['password-rhf-invalid','password-rhf-invalid'],['password-rhf-reset','password-rhf-reset'],['password-submit-no-request','password-submit-no-request'],['password-response-unfinished','password-response-unfinished'],['password-response-unrecognized','password-response-unrecognized']] as const){
  const f=fixture(t),attempt=run(f,double({recover:()=>({status,phase:'response'})}));
  assert.equal(await attempt.result,'unknown-page');assert.ok(attempt.events.includes(event));assert.ok(attempt.events.includes('unknown-page'));
  assert.equal(hiltonRecoverySuppressed(f.directory,readBoundHotelConnection(f.directory,'hilton','synthetic').binding),true);
 }
});

test('cleanup failure overrides authenticated results and host errors stay finite',async t=>{
 const f=fixture(t),failed=run(f,double({close:()=>{throw Error('PRIVATE_EXCEPTION');}}));
 assert.equal(await failed.result,'failed');assert.ok(failed.events.includes('hotel-cleanup-failed'));
 assert.equal(suppressed(f),true,'unclean shutdown keeps the marker');assert.equal(failed.events.includes('session-authenticated'),false);
 for(const [reason,event] of [['update-required','extension-reload-required'],['busy','extension-busy'],['connection-required','extension-connection-required']] as const){
  const g=fixture(t),host=double({wait:()=>{throw new HotelHostError(reason);}}),attempt=run(g,host);
  assert.equal(await attempt.result,'failed');assert.deepEqual(host.calls,['host','wait','close']);assert.ok(attempt.events.includes(event));assert.equal(attempt.credential.password,'');
 }
});

test('finite recovery phase and account stage reach outcome evidence without raw response data',async t=>{
 const f=fixture(t),attempt=run(f,double({recover:()=>({status:'site-changed',phase:'final-account',stage:'native-session-missing'})}));
 assert.equal(await attempt.result,'unknown-page');assert.deepEqual(attempt.events,['hilton-recovery-final-account','hilton-account-native-session-missing','unknown-page']);
 const invalid=run(fixture(t),double({recover:()=>({status:'unknown-page',phase:'PRIVATE_EXCEPTION'} as unknown as HiltonRecoveryResult)}));
 assert.equal(await invalid.result,'failed');assert.deepEqual(invalid.events,[]);
});

// Pre-submission release: only a validated pre-submission phase with a no-effect
// status, no verification, a clean close, no abort and unchanged state releases
// this attempt's own marker; the original failure result is kept.
const markerFile=(f:ReturnType<typeof fixture>)=>path.join(f.bridge,'recovery-suppression.json');
test('a proven pre-submission failure releases only its own marker, keeps its result and lets the next attempt proceed',async t=>{
 const mapped:Record<string,string>={'unknown-page':'unknown-page','site-changed':'unknown-page','access-denied':'failed','budget-insufficient':'network-error','timeout':'network-error','network-error':'network-error','browser-required':'failed','permission-required':'failed'};
 for(const phase of ['initialization','initial-account','login-document','form'] as const)for(const status of Object.keys(mapped)){
  const f=fixture(t),attempt=run(f,double({recover:()=>({status,phase} as HiltonRecoveryResult)}));
  assert.equal(await attempt.result,mapped[status],phase+'/'+status);assert.equal(suppressed(f),false,phase+'/'+status);
  assert.equal(attempt.events.at(-1),'hilton-recovery-pre-submit-no-effect');assert.equal(attempt.events.filter(event=>event==='hilton-recovery-pre-submit-no-effect').length,1);
  assert.equal(attempt.events.some(event=>event==='account-verified'||event==='session-authenticated'),false,'never a success');
  assert.ok(attempt.events.includes(`hilton-recovery-${phase}`));assert.equal(attempt.credential.password,'');
 }
 const f=fixture(t);await run(f,double({recover:()=>({status:'unknown-page',phase:'initial-account'})})).result;
 const next=double(),second=run(f,next);assert.equal(await second.result,'authenticated');assert.ok(next.calls.includes('recover'),'not suppressed after a no-effect release');
});
test('an incomplete-document initial check keeps its stage and pre-submission evidence for unknown-page and timeout',async t=>{
 for(const [status,result] of [['unknown-page','unknown-page'],['timeout','network-error']] as const){
  const f=fixture(t),attempt=run(f,double({recover:()=>({status,phase:'initial-account',stage:'sdk-false-document-incomplete'} as HiltonRecoveryResult)}));
  assert.equal(await attempt.result,result,status);assert.equal(suppressed(f),false,status);
  for(const event of ['hilton-recovery-initial-account','hilton-account-sdk-false-document-incomplete','hilton-recovery-pre-submit-no-effect'])assert.ok(attempt.events.includes(event as never),status+': '+event);
  assert.equal(attempt.credential.password,'');
 }
});
test('any contradiction to pre-submission evidence keeps the marker and emits no release',async t=>{
 const kept=async(label:string,f:ReturnType<typeof fixture>,attempt:ReturnType<typeof run>)=>{
  await attempt.result;assert.equal(attempt.events.includes('hilton-recovery-pre-submit-no-effect'),false,label);
  assert.equal(fs.existsSync(markerFile(f)),true,label);
 };
 // Phases from submission onward, or no phase at all.
 for(const phase of ['submission','response','fresh-document','final-account','verification','cleanup',undefined]){
  const f=fixture(t);await kept('phase '+phase,f,run(f,double({recover:()=>({status:'unknown-page',...(phase?{phase}:{})} as HiltonRecoveryResult)})));
 }
 // Statuses outside the no-effect list, including the conservative identity mismatch.
 for(const status of ['identity-mismatch','cancelled','challenge','credential-rejected','cleanup-failed','password-effect-unknown','password-submit-not-reached']){
  const f=fixture(t);await kept('status '+status,f,run(f,double({recover:()=>({status,phase:'initial-account'} as HiltonRecoveryResult)})));
 }
 const pre={status:'unknown-page',phase:'initial-account'} as const;
 // Human verification fired during the attempt.
 const human=fixture(t);await kept('verification',human,run(human,double({recover:(_request,_signal,progress)=>{progress();return pre;}}),{progress:()=>{}}));
 // Unclean host close.
 const close=fixture(t);await kept('close',close,run(close,double({recover:()=>pre,close:()=>{throw Error('PRIVATE_EXCEPTION');}})));
 // Aborted while the extension was working.
 const aborted=fixture(t),controller=new AbortController();await kept('abort',aborted,run(aborted,double({recover:()=>{controller.abort();return pre;}}),{signal:controller.signal}));
 // Binding or connection changed during the attempt.
 for(const [name,mutate] of [['account.json',(value:any)=>{value.establishedAt=2;}],['connection.json',(value:any)=>{value.port=32126;}]] as const){
  const f=fixture(t);await kept(name,f,run(f,double({recover:()=>{const file=path.join(f.bridge,name),value=JSON.parse(fs.readFileSync(file,'utf8'));mutate(value);fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});return pre;}})));
 }
 // The marker replaced by another attempt during this one is left in place.
 const replaced=fixture(t);let replacement:unknown;
 await kept('replaced',replaced,run(replaced,double({recover:()=>{const binding=readBoundHotelConnection(replaced.directory,'hilton','synthetic').binding;replacement=suppressHiltonRecovery(replaced.directory,binding);return pre;}})));
 assert.deepEqual(JSON.parse(fs.readFileSync(markerFile(replaced),'utf8')),replacement);
 // No structured result: host exception or an invalid result.
 const thrown=fixture(t);await kept('host error',thrown,run(thrown,double({recover:async()=>{throw new HotelHostError('timeout');}})));
 const invalid=fixture(t);await kept('invalid',invalid,run(invalid,double({recover:()=>({status:'unknown-page',phase:'PRIVATE'} as unknown as HiltonRecoveryResult)})));
});

test('missing or changed account binding never creates a host or managed-browser fallback',async t=>{
 const f=fixture(t);fs.rmSync(path.join(f.bridge,'account.json'));
 const host=double(),attempt=run(f,host);assert.equal(await attempt.result,'failed');assert.deepEqual(host.calls,[]);assert.equal(attempt.credential.password,'');
});

test('a genuine challenge clears credentials before one progress and receives only a bounded human window',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const f=fixture(t);let signals:AbortSignal[]=[];let progressCount=0;
 const host=double({recover:async(request,signal,progress)=>{
  signals.push(signal);progress();assert.equal(request.credential.password,'');
  t.mock.timers.tick(72000);assert.equal(signal.aborted,false);
  t.mock.timers.tick(recoveryHumanTimeoutMs-72000);assert.equal(signal.aborted,true);
  return {status:'cancelled'};
 }});
 const attempt=run(f,host,{progress:()=>{progressCount++;assert.equal(host.requests.length,1);}});
 assert.equal(await attempt.result,'failed');assert.equal(progressCount,1);assert.equal(attempt.events.filter(e=>e==='verification-ready').length,1);assert.equal(signals.length,1);assert.equal(attempt.credential.password,'');assert.equal(host.calls.at(-1),'close');
});

test('ordinary automatic expiry cancels at 80 seconds without human progress',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const f=fixture(t),host=double({recover:async(_request,signal)=>{t.mock.timers.tick(80000);assert.equal(signal.aborted,true);return {status:'cancelled'};}}),attempt=run(f,host);
 assert.equal(await attempt.result,'failed');assert.equal(attempt.events.includes('verification-ready'),false);assert.equal(host.calls.at(-1),'close');assert.equal(attempt.credential.password,'');
});

test('external cancellation and duplicate progress cannot produce recovery success',async t=>{
 const f=fixture(t),controller=new AbortController();controller.abort();const host=double(),attempt=run(f,host,{signal:controller.signal});
 assert.equal(await attempt.result,'failed');assert.deepEqual(host.calls,[]);assert.equal(attempt.credential.password,'');
 const duplicate=run(f,double({recover:(_request,_signal,progress)=>{progress();progress();return {status:'authenticated',proof,passwordSubmission:false,human:'completed'};}}),{progress:()=>{}});
 assert.equal(await duplicate.result,'failed');assert.equal(duplicate.events.filter(event=>event==='verification-ready').length,1);assert.equal(duplicate.credential.password,'');
});

const successEvents=(events:RecoveryEvent[])=>events.filter(event=>event.startsWith('hilton-success-'));
test('a fully proven Hilton recovery ends with exactly one success category from its evidence',async t=>{
 for(const [passwordSubmission,human,category] of [[false,'none','session-reused'],[true,'none','password-accepted'],['unknown','none','unclassified'],[false,'completed','human-completed'],[true,'completed','human-completed'],['unknown','completed','human-completed']] as const){
  const f=fixture(t),attempt=run(f,double({recover:(request,_signal,progress)=>{if(human==='completed')progress();return {status:'authenticated',proof:{...request.expected},passwordSubmission,human};}}),{progress:()=>{}});
  assert.equal(await attempt.result,'authenticated',category);assert.equal(suppressed(f),false);
  assert.deepEqual(successEvents(attempt.events),[`hilton-success-${category}`]);assert.equal(attempt.events.at(-1),`hilton-success-${category}`,'only after the proof, close, continuity and clear');
  assert.equal(validOutcome({version:1,helperPid:1,startedAt:1,result:'authenticated',events:['worker-started',...attempt.events]}),true);
  assert.equal(hotelRecoveryStep('hilton',attempt.events),undefined,'a success category is never a failure step');
 }
});

test('a human marker that contradicts the worker verification callback is never success and keeps the marker',async t=>{
 // The extension claims human completion without any progress, or progress without the claim.
 const claimed=fixture(t),a=run(claimed,double({recover:request=>({status:'authenticated',proof:{...request.expected},passwordSubmission:false,human:'completed'})}));
 assert.equal(await a.result,'failed');assert.deepEqual(successEvents(a.events),[]);assert.equal(a.events.includes('session-authenticated'),false);assert.equal(suppressed(claimed),true);
 const hidden=fixture(t),b=run(hidden,double({recover:(request,_signal,progress)=>{progress();return {status:'authenticated',proof:{...request.expected},passwordSubmission:true,human:'none'};}}),{progress:()=>{}});
 assert.equal(await b.result,'failed');assert.deepEqual(successEvents(b.events),[]);assert.equal(suppressed(hidden),true);
});

test('no Hilton failure emits a success category',async t=>{
 for(const recover of [()=>({status:'password-effect-unknown',phase:'final-account'}),()=>({status:'credential-rejected',phase:'response'}),()=>({status:'identity-mismatch',phase:'final-account'})] as (()=>HiltonRecoveryResult)[]){
  const f=fixture(t),attempt=run(f,double({recover}));
  assert.notEqual(await attempt.result,'authenticated');assert.deepEqual(successEvents(attempt.events),[]);
 }
 const unclean=fixture(t),closed=run(unclean,double({close:()=>{throw Error('PRIVATE_EXCEPTION');}}));
 assert.equal(await closed.result,'failed');assert.deepEqual(successEvents(closed.events),[]);assert.equal(suppressed(unclean),true);
});
