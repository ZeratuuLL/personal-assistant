import {ihgOrdinaryAccountName} from '../../hotel-state/src/ihg.js';
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {recoverIhgExtensionAccount} from '../src/ihg-extension-recovery.js';
import {hotelConnectionRoot,writeHotelBrowserSettings} from '../../hotel-harness/src/browser-connection.js';
import {install} from '../../browser-extension/src/install.js';
import {setupIhgOrdinaryRoute} from '../../hotel-harness/src/providers/ihg/account.js';
import {Sessions} from '../../hotel-harness/src/session.js';
import {HotelHostError,type HotelHost,type createHotelHost} from '../../browser-extension/src/hotel/host.js';
import type {HotelAccountRequest} from '../../browser-extension/src/hotel/protocol.js';
import type {IhgRecoveryRequest} from '../../browser-extension/src/hotel/recovery-protocol.js';
import {recoveryEvents,type RecoveryEvent} from '../src/outcome.js';

const profile='fixture',installationId='a'.repeat(64),salt='b'.repeat(64),identityDigest='c'.repeat(64);
const write=(file:string,value:unknown)=>fs.writeFileSync(file,JSON.stringify(value)+'\n',{mode:0o600});
async function fixture(t:TestContext){
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ihg-worker-home-'))),prior=process.env.HOME;process.env.HOME=home;
 t.after(()=>{if(prior===undefined)delete process.env.HOME;else process.env.HOME=prior;fs.rmSync(home,{recursive:true,force:true});});
 const sessions=new Sessions(path.join(home,'Library','Application Support','Personal Assistant','browser-profiles'));
 const bundle=path.join(home,'bundle');fs.mkdirSync(bundle,{mode:0o700});
 // C1b-1 lease (Ruling 7 item 5; disposition C1b-1-5): synthetic bundle gains only the new inventory name hotel-injections.js.
 // S-N9-pairing-b: synthetic bundle gains only the installation inventory names install.html and install.js.
 for(const [name,text] of Object.entries({'manifest.json':JSON.stringify({manifest_version:3,name:'Hotel fixture',version:'0.0.1'}),'worker.js':'// fixture','staging.html':'fixture','connect.html':'fixture','connect.js':'fixture','sites.html':'fixture','sites.js':'fixture','bridge-wakeup.html':'fixture','bridge-wakeup.js':'// fixture','bridge-wakeup-worker.js':'// fixture','reload.html':'fixture','reload.js':'// fixture','hotel-injections.js':'// fixture','install.html':'fixture','install.js':'// fixture'}))fs.writeFileSync(path.join(bundle,name),text,{mode:0o600});
 await install(hotelConnectionRoot(sessions.ensure('hilton',profile)),undefined,undefined,bundle,new Map(fs.readdirSync(bundle).filter(name=>name!=='worker.js'&&name!=='manifest.json').map(name=>[name,fs.readFileSync(path.join(bundle,name),'utf8')] as const)),{renderInstructions:()=>''});writeHotelBrowserSettings(sessions.directory('hilton',profile),{version:2,source:'hilton',profile});await setupIhgOrdinaryRoute(profile,'hilton',profile,sessions);
 const directory=sessions.directory('ihg',profile),route=JSON.parse(fs.readFileSync(path.join(directory,'.ihg-ordinary-route.json'),'utf8'));
 write(path.join(directory,ihgOrdinaryAccountName),{version:1,source:'ihg',profile,connectionDigest:route.connectionDigest,installationId,establishedAt:1,salt,identityDigest});
 return {directory,suppression:path.join(directory,'.ihg-recovery-suppression.json')};
}
type CheckOutcome='authenticated'|'signed-out'|'mismatch'|'site-changed';
// `evidence` is the extension's authenticated evidence (default: an acknowledged password, no human).
function hostDouble(options:{check?:CheckOutcome;checks?:CheckOutcome[];independentCheck?:CheckOutcome;recoveryResult?:'pre-timeout'|'submission-timeout'|'invalid'|'legacy-authenticated';evidence?:{passwordSubmission:boolean|'unknown';human:'none'|'completed'};waitError?:HotelHostError;closeError?:boolean;verification?:boolean;duringCheck?:()=>void;
 clock?:{at:number};checkMs?:number;independentWaitMs?:number;independentError?:Error;prepareError?:HotelHostError;onPrepare?:()=>void;withoutPrepare?:boolean}={}){
 const order:string[]=[],automaticTimeouts:number[]=[],checkTimeouts:(number|undefined)[]=[],independentTimeouts:(number|undefined)[]=[];let factories=0,sameHostChecks=0,prepares=0;
 const makeHost=(independent:boolean)=>({
  wait:async()=>{order.push('wait');if(options.waitError)throw options.waitError;if(independent&&options.clock)options.clock.at+=options.independentWaitMs??0;},
  // v12: the credential-free IHG account probe (not recorded in `order`).
  ...(options.withoutPrepare?{}:{prepareIhgAccount:async()=>{prepares++;options.onPrepare?.();if(options.prepareError)throw options.prepareError;}}),
  recover:async(request:IhgRecoveryRequest,_signal:AbortSignal,onVerification?:()=>void)=>{order.push('recover');automaticTimeouts.push(request.automaticTimeoutMs);if(options.verification)onVerification?.();if(options.recoveryResult==='pre-timeout')return {status:'timeout' as const,phase:'initial-account' as const,stage:'ihg-document-parsing' as const};if(options.recoveryResult==='submission-timeout')return {status:'timeout' as const,phase:'submission' as const};if(options.recoveryResult==='invalid')return {status:'timeout' as const,phase:'PRIVATE_INVALID' as any};if(options.recoveryResult==='legacy-authenticated')return {status:'authenticated' as const,proof:request.expected};return {status:'authenticated' as const,proof:request.expected,...(options.evidence??{passwordSubmission:true,human:'none' as const})};},
  run:async(request:HotelAccountRequest,_signal:AbortSignal,timeout?:number)=>{order.push(independent?'independent-check':'check');assert.equal(request.action,'check');(independent?independentTimeouts:checkTimeouts).push(timeout);options.duringCheck?.();
   if(options.clock)options.clock.at+=options.checkMs??0;if(independent&&options.independentError)throw options.independentError;
   const outcome=independent?(options.independentCheck??'authenticated'):options.checks?options.checks[Math.min(sameHostChecks++,options.checks.length-1)]!:(options.check??'authenticated');
   return outcome==='signed-out'?{status:'signed-out' as const}:outcome==='site-changed'?{status:'site-changed' as const}:outcome==='mismatch'?{status:'authenticated' as const,proof:{salt:'d'.repeat(64),identityDigest:'e'.repeat(64)},confirmation:null}:{status:'authenticated' as const,proof:request.expected,confirmation:null};},
  close:async()=>{order.push('close');if(options.closeError)throw new HotelHostError('cleanup-failed');},
 } as unknown as HotelHost);
 const hostFactory:typeof createHotelHost=async(_connection,config)=>{const independent=factories++>0;assert.equal(config?.expectedInstallationId,installationId);return makeHost(independent);};
 return {hostFactory,order,automaticTimeouts,checkTimeouts,independentTimeouts,factories:()=>factories,prepares:()=>prepares};
}
// Default pause is instant so settling retries never cost real time in tests.
async function run(directory:string,host:ReturnType<typeof hostDouble>,events:RecoveryEvent[]=[],onVerificationReady:()=>void=()=>assert.fail('unexpected verification'),timing:{startedAt?:number;now?:()=>number;pause?:(ms:number,signal:AbortSignal)=>Promise<void>}={}){
 return recoverIhgExtensionAccount(directory,profile,{username:'member',password:'secret'},{signal:new AbortController().signal,startedAt:Date.now(),pause:async()=>{},...timing,hostFactory:host.hostFactory,onEvent:event=>{events.push(event);host.order.push('event:'+event);},onVerificationReady});
}

test('IHG recovery is provisional until the first host closes and a new host proves the account',async t=>{
 const f=await fixture(t),events:RecoveryEvent[]=[],host=hostDouble();
 assert.equal(await run(f.directory,host,events),'authenticated');assert.equal(fs.existsSync(f.suppression),false);
 assert.deepEqual(host.order.slice(0,9),['wait','recover','event:ihg-proof-recovered','check','close','wait','independent-check','close','event:account-verified']);
 assert.equal(host.factories(),2);
 assert.ok(host.order.indexOf('event:account-verified')>host.order.indexOf('close'));
 assert.ok(host.order.indexOf('event:session-authenticated')>host.order.indexOf('close'));
 assert.ok(host.automaticTimeouts[0]!<=70000&&host.automaticTimeouts[0]!>=60000);
});

// v12: an extension that does not speak this worker's IHG account protocol is
// refused by a credential-free probe before suppression or any dispatch.
test('the IHG account probe runs once before suppression is armed',async t=>{
 const f=await fixture(t),host=hostDouble({onPrepare:()=>assert.equal(fs.existsSync(f.suppression),false,'probe precedes suppression')});
 assert.equal(await run(f.directory,host),'authenticated');assert.equal(host.prepares(),1);
});
for(const [name,options] of [['a stale extension',{prepareError:new HotelHostError('update-required')}],['an old host without the probe',{withoutPrepare:true}]] as const)
 test(`${name} is refused before any credential dispatch and arms no suppression`,async t=>{
  const f=await fixture(t),events:RecoveryEvent[]=[],host=hostDouble(options);
  assert.equal(await run(f.directory,host,events),'failed');
  assert.equal(host.order.includes('recover'),false,'no credential dispatch');assert.equal(fs.existsSync(f.suppression),false,'no suppression armed');
  assert.ok(events.includes('extension-reload-required'),JSON.stringify(events));
 });

test('a session that disappears across host recreation retains suppression',async t=>{
 const f=await fixture(t),events:RecoveryEvent[]=[],host=hostDouble({independentCheck:'signed-out'});
 assert.equal(await run(f.directory,host,events),'unknown-page');assert.equal(fs.existsSync(f.suppression),true);
 assert.equal(events.includes('session-authenticated'),false);assert.equal(host.factories(),2);
});

test('a contradictory fresh check retains suppression and blocks another credential dispatch',async t=>{
 const f=await fixture(t),events:RecoveryEvent[]=[],host=hostDouble({check:'signed-out'});
 assert.equal(await run(f.directory,host,events),'unknown-page');assert.equal(fs.existsSync(f.suppression),true);
 assert.equal(events.includes('session-authenticated'),false);assert.equal(host.factories(),1);
 const second=hostDouble();assert.equal(await run(f.directory,second),'unknown-page');assert.equal(second.factories(),0);
});

test('a fresh authenticated response with another proof cannot clear suppression',async t=>{
 const f=await fixture(t),events:RecoveryEvent[]=[],host=hostDouble({check:'mismatch'});
 assert.equal(await run(f.directory,host,events),'unknown-page');assert.equal(fs.existsSync(f.suppression),true);
 assert.equal(events.includes('session-authenticated'),false);
});

test('human verification is single-shot and still reserves the independent fresh check',async t=>{
 const f=await fixture(t),events:RecoveryEvent[]=[],host=hostDouble({verification:true});let ready=0;
 assert.equal(await run(f.directory,host,events,()=>{ready++;}),'authenticated');assert.equal(ready,1);
 assert.equal(host.order.filter(value=>value==='event:verification-ready').length,1);assert.ok(host.order.includes('check'));
});

test('binding drift during the fresh check retains suppression and cannot emit success',async t=>{
 const f=await fixture(t),events:RecoveryEvent[]=[],account=path.join(f.directory,ihgOrdinaryAccountName);
 const host=hostDouble({duringCheck:()=>{const value=JSON.parse(fs.readFileSync(account,'utf8'));value.establishedAt=2;write(account,value);}});
 assert.equal(await run(f.directory,host,events),'failed');assert.equal(fs.existsSync(f.suppression),true);assert.equal(events.includes('session-authenticated'),false);
});

test('pre-dispatch failure writes no suppression while close failure after proof retains it',async t=>{
 await t.test('wait failure',async st=>{const f=await fixture(st),host=hostDouble({waitError:new HotelHostError('connection-required')});assert.equal(await run(f.directory,host),'failed');assert.equal(fs.existsSync(f.suppression),false);});
 await t.test('close failure',async st=>{const f=await fixture(st),host=hostDouble({closeError:true});assert.equal(await run(f.directory,host),'failed');assert.equal(fs.existsSync(f.suppression),true);});
});

test('validated pre-submission timeout clears suppression only after clean host close',async t=>{
 const f=await fixture(t),events:RecoveryEvent[]=[],host=hostDouble({recoveryResult:'pre-timeout'});
 assert.equal(await run(f.directory,host,events),'network-error');assert.equal(fs.existsSync(f.suppression),false);
 assert.ok(host.order.indexOf('close')>=0);assert.equal(events.includes('ihg-recovery-initial-account'),true);
 const second=hostDouble();assert.equal(await run(f.directory,second),'authenticated');assert.ok(second.factories()>0);
});

// Delayed-clock timing. startedAt 0 → absolute deadline 80000 (88s - 8s cleanup);
// the same-host settling window ends at 70000, before the 10s independent reserve.
function finite(events:RecoveryEvent[]){
 assert.ok(new Set(events).size<=23);for(const event of events)assert.ok((recoveryEvents as readonly string[]).includes(event),event);
 assert.doesNotMatch(JSON.stringify(events),/member|secret/);
}
const clocked=(clock:{at:number},pause?:(ms:number)=>void)=>({startedAt:0,now:()=>clock.at,pause:async(ms:number)=>{if(pause)pause(ms);else clock.at+=ms;}});

test('IHG same-host signed-out settles with one read-only re-check inside its exact window',async t=>{
 const f=await fixture(t),clock={at:0},events:RecoveryEvent[]=[],host=hostDouble({clock,checkMs:1000,checks:['signed-out','authenticated']});
 assert.equal(await run(f.directory,host,events,undefined,clocked(clock)),'authenticated');assert.equal(fs.existsSync(f.suppression),false);
 // First check: remaining 80000. Re-check after 1000 + 3000 pause: 70000 - 4000.
 assert.deepEqual(host.checkTimeouts,[80000,66000]);assert.equal(host.automaticTimeouts.length,1);
 for(const event of ['ihg-proof-recovered','ihg-proof-settle-retry','session-authenticated'] as const)assert.ok(events.includes(event),event);
 assert.equal(events.includes('ihg-proof-same-host-signed-out'),false);finite(events);
});

test('IHG settling is skipped when the first check consumed the same-host window',async t=>{
 const f=await fixture(t),clock={at:0},events:RecoveryEvent[]=[],host=hostDouble({clock,checkMs:63000,checks:['signed-out','authenticated']});
 assert.equal(await run(f.directory,host,events,undefined,clocked(clock)),'unknown-page');assert.equal(fs.existsSync(f.suppression),true);
 assert.deepEqual(host.checkTimeouts,[80000]);assert.equal(host.automaticTimeouts.length,1);assert.equal(host.factories(),1);
 assert.deepEqual(events,['ihg-proof-recovered','ihg-proof-same-host-signed-out','password-effect-unknown']);finite(events);
});

test('IHG settling never schedules a re-check after a delayed pause left too little window',async t=>{
 // Exactly 8000 left after the first check; the pause overruns by 1000.
 const f=await fixture(t),clock={at:0},events:RecoveryEvent[]=[],host=hostDouble({clock,checkMs:62000,checks:['signed-out','authenticated']});
 assert.equal(await run(f.directory,host,events,undefined,clocked(clock,ms=>{clock.at+=ms+1000;})),'unknown-page');
 assert.deepEqual(host.checkTimeouts,[80000]);assert.equal(fs.existsSync(f.suppression),true);
 assert.deepEqual(events,['ihg-proof-recovered','ihg-proof-settle-retry','ihg-proof-same-host-signed-out','password-effect-unknown']);finite(events);
});

test('IHG settling pause aborted by the deadline fails without another check or credential',async t=>{
 const f=await fixture(t),clock={at:0},events:RecoveryEvent[]=[],host=hostDouble({clock,checkMs:1000,checks:['signed-out','authenticated']});
 const timing={...clocked(clock),pause:async()=>{throw Error('aborted');}};
 assert.equal(await run(f.directory,host,events,undefined,timing),'failed');assert.deepEqual(host.checkTimeouts,[80000]);
 assert.equal(host.automaticTimeouts.length,1);assert.equal(fs.existsSync(f.suppression),true);finite(events);
});

test('IHG same-host non-signed-out failure is not retried and names its branch',async t=>{
 const f=await fixture(t),events:RecoveryEvent[]=[],host=hostDouble({check:'site-changed'});
 assert.equal(await run(f.directory,host,events),'unknown-page');assert.equal(host.order.filter(value=>value==='check').length,1);
 assert.deepEqual(events,['ihg-proof-recovered','ihg-proof-same-host-failed','unknown-page']);assert.equal(fs.existsSync(f.suppression),true);finite(events);
});

test('IHG independent check is never retried or extended past its fixed window',async t=>{
 await t.test('signed-out',async st=>{
  const f=await fixture(st),clock={at:0},events:RecoveryEvent[]=[],host=hostDouble({clock,checkMs:1000,independentWaitMs:6000,independentCheck:'signed-out'});
  assert.equal(await run(f.directory,host,events,undefined,clocked(clock)),'unknown-page');
  // Independent window starts at 1000 for 10000; the wait used 6000, leaving 4000.
  assert.deepEqual(host.independentTimeouts,[4000]);assert.equal(host.order.filter(value=>value==='independent-check').length,1);
  assert.ok(events.includes('ihg-proof-independent-signed-out')&&events.includes('password-effect-unknown'));assert.equal(events.includes('ihg-proof-settle-retry'),false);
  assert.equal(fs.existsSync(f.suppression),true);finite(events);
 });
 await t.test('wait consumed the whole window',async st=>{
  // Window 1000..11000; the wait ends exactly at 11000, so no check may start.
  const f=await fixture(st),clock={at:0},events:RecoveryEvent[]=[],host=hostDouble({clock,checkMs:1000,independentWaitMs:10000});
  assert.equal(await run(f.directory,host,events,undefined,clocked(clock)),'network-error');
  assert.deepEqual(host.independentTimeouts,[]);assert.equal(host.order.includes('independent-check'),false);
  assert.equal(host.order.filter(value=>value==='close').length,2,'both hosts closed');
  assert.ok(events.includes('hotel-budget-insufficient'));assert.equal(events.includes('session-authenticated'),false);
  assert.equal(fs.existsSync(f.suppression),true);finite(events);
 });
 await t.test('failed',async st=>{
  const f=await fixture(st),events:RecoveryEvent[]=[],host=hostDouble({independentCheck:'site-changed'});
  assert.equal(await run(f.directory,host,events),'unknown-page');assert.ok(events.includes('ihg-proof-independent-failed'));assert.equal(fs.existsSync(f.suppression),true);finite(events);
 });
 await t.test('error',async st=>{
  const f=await fixture(st),events:RecoveryEvent[]=[],host=hostDouble({independentError:Error('PRIVATE_DETAIL')});
  assert.equal(await run(f.directory,host,events),'unknown-page');assert.ok(events.includes('ihg-proof-independent-error')&&events.includes('password-effect-unknown'));
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE_DETAIL/);assert.equal(fs.existsSync(f.suppression),true);finite(events);
 });
});

test('IHG suppression remains for ambiguous or unvalidated recovery outcomes',async t=>{
 await t.test('submission phase',async st=>{const f=await fixture(st),host=hostDouble({recoveryResult:'submission-timeout'});assert.equal(await run(f.directory,host),'network-error');assert.equal(fs.existsSync(f.suppression),true);});
 await t.test('pre-submission close failure',async st=>{const f=await fixture(st),host=hostDouble({recoveryResult:'pre-timeout',closeError:true});assert.equal(await run(f.directory,host),'failed');assert.equal(fs.existsSync(f.suppression),true);});
 await t.test('invalid phase',async st=>{const f=await fixture(st),host=hostDouble({recoveryResult:'invalid'});assert.equal(await run(f.directory,host),'failed');assert.equal(fs.existsSync(f.suppression),true);});
});

const successEvents=(events:RecoveryEvent[])=>events.filter(event=>event.startsWith('ihg-success-'));
test('a fully proven IHG recovery ends with exactly one success category from its evidence',async t=>{
 for(const [passwordSubmission,human,category] of [[false,'none','session-reused'],[true,'none','password-verified'],['unknown','none','unclassified'],[false,'completed','human-completed'],[true,'completed','human-completed'],['unknown','completed','human-completed']] as const)
  await t.test(category+' '+String(passwordSubmission)+' '+human,async st=>{
   const f=await fixture(st),events:RecoveryEvent[]=[],host=hostDouble({evidence:{passwordSubmission,human}});
   assert.equal(await run(f.directory,host,events),'authenticated');assert.equal(fs.existsSync(f.suppression),false);
   assert.deepEqual(successEvents(events),[`ihg-success-${category}`]);assert.equal(events.at(-1),`ihg-success-${category}`,'only after every proof, closure and the guard clear');
   assert.ok(host.order.indexOf(`event:ihg-success-${category}`)>host.order.lastIndexOf('close'));finite(events);
  });
});

test('no IHG failure emits a success category, and missing evidence is never success',async t=>{
 for(const [name,options] of [['same-host signed-out',{check:'signed-out'}],['same-host mismatch',{check:'mismatch'}],['independent signed-out',{independentCheck:'signed-out'}],['close failure',{closeError:true}],['legacy authenticated',{recoveryResult:'legacy-authenticated'}],['submission timeout',{recoveryResult:'submission-timeout'}]] as const)
  await t.test(name,async st=>{
   const f=await fixture(st),events:RecoveryEvent[]=[],host=hostDouble(options as Parameters<typeof hostDouble>[0]);
   assert.notEqual(await run(f.directory,host,events),'authenticated');assert.deepEqual(successEvents(events),[]);assert.equal(events.includes('session-authenticated'),false);
   assert.equal(fs.existsSync(f.suppression),true,'the guard stays armed');finite(events);
  });
});

test('a retained guard names that no new attempt was dispatched',async t=>{
 const f=await fixture(t),first=hostDouble({check:'signed-out'});assert.equal(await run(f.directory,first),'unknown-page');
 const events:RecoveryEvent[]=[],second=hostDouble();
 assert.equal(await run(f.directory,second,events),'unknown-page');assert.equal(second.factories(),0);
 assert.deepEqual(events,['ihg-proof-suppressed-before-dispatch','password-effect-unknown']);finite(events);
});
