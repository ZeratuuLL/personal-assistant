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
import {Sessions} from '../src/session.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';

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
function double(options:{wait?:(signal:AbortSignal,timeout:number)=>Promise<void>|void;recover?:(request:HiltonRecoveryRequest,signal:AbortSignal,progress:()=>void)=>Promise<HiltonRecoveryResult>|HiltonRecoveryResult;close?:()=>void|Promise<void>}={}){
 const calls:string[]=[],requests:HiltonRecoveryRequest[]=[],connections:unknown[]=[],hostOptions:unknown[]=[];
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},marriottNativeSearch:async()=>{throw Error("Must not submit Marriott native search");},marriottDestination:async()=>{throw Error("Must not mutate Marriott destination");},cacheAssets:async()=>{throw Error("Must not read static cache");},
  async wait(signal,timeout){calls.push('wait');await options.wait?.(signal,timeout!);},
  async recover(request,signal,progress){
   calls.push('recover');requests.push(structuredClone(request));
   const result=options.recover?options.recover(request,signal,()=>progress?.('verification-ready')):{status:'authenticated',proof:{...request.expected}} as const;
   clearRecoveryCredential(request);return result;
  },
  async close(){calls.push('close');await options.close?.();},
  async run(){assert.fail('Worker must use fixed recovery only');},async search(){assert.fail('Worker must not price');},
  async observe(){assert.fail('Worker must not observe searches');},async discover(){assert.fail('Worker must not discover');},
 };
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
 assert.deepEqual(host.calls,['host','wait','recover','close']);assert.deepEqual(host.requests[0],{action:'recover',source:'hilton',profile:'synthetic',expected:proof,credential:{username:'synthetic@example.test',password:'SYNTHETIC_SECRET'},automaticTimeoutMs:72000});
 assert.deepEqual(attempt.credential,{username:'',password:''});assert.deepEqual(attempt.events,['account-verified','session-authenticated']);
 assert.equal(JSON.stringify(attempt.events).includes('SYNTHETIC_SECRET'),false);
});

test('remaining automatic time counts helper entry and reconnect while preserving eight seconds cleanup',async t=>{
 const f=fixture(t);let now=16000;
 const host=double({wait:(_signal,timeout)=>{assert.equal(timeout,20000);now+=20000;}}),attempt=run(f,host,{now:()=>now});
 assert.equal(await attempt.result,'authenticated');assert.equal(host.requests[0]?.automaticTimeoutMs,37000);
 const exhausted=double({wait:()=>{now=72501;}}),empty=run(f,exhausted,{now:()=>now});
 assert.equal(await empty.result,'network-error');assert.deepEqual(exhausted.calls,['host','wait','close']);assert.ok(empty.events.includes('hotel-budget-insufficient'));assert.equal(empty.credential.password,'');
 const noTime=double(),late=run(f,noTime,{now:()=>81000});assert.equal(await late.result,'network-error');assert.deepEqual(noTime.calls,[]);assert.equal(late.credential.password,'');
});

test('worker preserves bounded failure categories and rejects mismatched or malformed success',async t=>{
 const f=fixture(t);
 for(const [status,result,event] of [
  ['credential-rejected','credential-rejected','credential-rejected'],['identity-mismatch','failed','account-mismatch'],
  ['access-denied','failed','hotel-access-denied'],['unknown-page','unknown-page','unknown-page'],['network-error','network-error','extension-network-error'],
  ['budget-insufficient','network-error','hotel-budget-insufficient'],['permission-required','failed','extension-permission-required'],
 ] as const){
  const host=double({recover:()=>({status})}),attempt=run(f,host);
  assert.equal(await attempt.result,result);assert.ok(attempt.events.includes(event));assert.equal(host.requests.length,1);assert.equal(attempt.credential.password,'');
 }
 for(const recovered of [{status:'authenticated',proof:{...proof,identityDigest:'f'.repeat(64)}},{status:'authenticated',proof,extra:'RAW_RESPONSE'}]){
  const attempt=run(f,double({recover:()=>recovered as HiltonRecoveryResult}));assert.equal(await attempt.result,'failed');assert.deepEqual(attempt.events,[]);assert.equal(attempt.credential.password,'');
 }
});

test('cleanup failure overrides authenticated results and host errors stay finite',async t=>{
 const f=fixture(t),failed=run(f,double({close:()=>{throw Error('PRIVATE_EXCEPTION');}}));
 assert.equal(await failed.result,'failed');assert.ok(failed.events.includes('hotel-cleanup-failed'));
 for(const [reason,event] of [['update-required','extension-reload-required'],['busy','extension-busy'],['connection-required','extension-connection-required']] as const){
  const host=double({wait:()=>{throw new HotelHostError(reason);}}),attempt=run(f,host);
  assert.equal(await attempt.result,'failed');assert.deepEqual(host.calls,['host','wait','close']);assert.ok(attempt.events.includes(event));assert.equal(attempt.credential.password,'');
 }
});

test('finite recovery phase and account stage reach outcome evidence without raw response data',async t=>{
 const f=fixture(t),attempt=run(f,double({recover:()=>({status:'site-changed',phase:'final-account',stage:'native-session-missing'})}));
 assert.equal(await attempt.result,'unknown-page');assert.deepEqual(attempt.events,['hilton-recovery-final-account','hilton-account-native-session-missing','unknown-page']);
 const invalid=run(f,double({recover:()=>({status:'unknown-page',phase:'PRIVATE_EXCEPTION'} as unknown as HiltonRecoveryResult)}));
 assert.equal(await invalid.result,'failed');assert.deepEqual(invalid.events,[]);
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

test('ordinary automatic expiry cancels at 72 seconds without human progress',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const f=fixture(t),host=double({recover:async(_request,signal)=>{t.mock.timers.tick(72000);assert.equal(signal.aborted,true);return {status:'cancelled'};}}),attempt=run(f,host);
 assert.equal(await attempt.result,'failed');assert.equal(attempt.events.includes('verification-ready'),false);assert.equal(host.calls.at(-1),'close');assert.equal(attempt.credential.password,'');
});

test('external cancellation and duplicate progress cannot produce recovery success',async t=>{
 const f=fixture(t),controller=new AbortController();controller.abort();const host=double(),attempt=run(f,host,{signal:controller.signal});
 assert.equal(await attempt.result,'failed');assert.deepEqual(host.calls,[]);assert.equal(attempt.credential.password,'');
 const duplicate=run(f,double({recover:(_request,_signal,progress)=>{progress();progress();return {status:'authenticated',proof};}}),{progress:()=>{}});
 assert.equal(await duplicate.result,'failed');assert.equal(duplicate.events.filter(event=>event==='verification-ready').length,1);assert.equal(duplicate.credential.password,'');
});
