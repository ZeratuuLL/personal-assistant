import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash,generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHotelHost,HotelHostError,type HotelHost } from '../../browser-extension/src/hotel/host.js';
import { priceResultMatchesRequest,type HiltonPriceRequest,type HiltonPriceResult } from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { hotelProtocolVersion } from '../../browser-extension/src/hotel/protocol-version.js';
import type { HotelAccountRequest } from '../../browser-extension/src/hotel/protocol.js';
import { extensionId,type Connection } from '../../browser-extension/src/install.js';
import { hotelConnectionRoot,type HotelBrowserBinding } from '../src/browser-connection.js';
import { credentialStoreUnavailable } from '../src/credentials.js';
import { HotelError } from '../src/errors.js';
import { connectHotelBrowser } from '../src/providers/hilton/account.js';
import { searchHiltonOrdinary } from '../src/providers/hilton/search.js';
import { recoverHotel } from '../src/recovery.js';
import { Sessions } from '../src/session.js';
import type { HotelQuery } from '../src/types.js';

// Each case runs in a temporary HOME established before importing production
// modules. The native-helper executable is synthetic. No real Keychain, worker,
// browser, listener or provider is used; the actual credential client is exercised.
async function fixtureCase(entry:string,scenario:string,reason:string){
 const home=process.env.HOTEL_SYNTHETIC_HOME!;
 assert.ok(home.startsWith(fs.realpathSync(os.tmpdir())+path.sep));assert.equal(os.homedir(),home);
 const info=os.userInfo();os.userInfo=(()=>({...info,homedir:home})) as typeof os.userInfo;
 const profile='synthetic',sessions=new Sessions(),directory=sessions.ensure('hilton',profile),bridge=hotelConnectionRoot(directory);
 const support=path.join(home,'Library','Application Support','Personal Assistant');
 const helper=path.join(support,'PersonalAssistantKeychainAccessor.app','Contents','MacOS','PersonalAssistantKeychainAccessor');
 const manifest=path.join(support,'PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
 const log=path.join(home,'helper.log'),exited=path.join(home,'helper-exited');
 const statuses:Record<string,string>={'accessor-invalid':'accessor-invalid','rejected':'credential-rejected','network':'network-error','helper-cancel':'cancelled','malformed':'access-denied\nextra'};
 fs.mkdirSync(path.dirname(helper),{recursive:true});fs.mkdirSync(path.dirname(manifest),{recursive:true});
 fs.writeFileSync(path.join(support,'PersonalAssistantKeychainAccessor.app','Contents','Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.personal-assistant.keychain-accessor</string><key>PAAccessorProtocolVersion</key><integer>3</integer></dict></plist>`);
 fs.writeFileSync(manifest,JSON.stringify({recovery:['hilton'],hotelProtocol:hotelProtocolVersion,hotelHiltonRecovery:scenario==='stale'?'ordinary-extension-v13':'ordinary-extension-v14'}));
 const runner=path.join(home,'helper.cjs');
 fs.writeFileSync(runner,`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(process.argv.slice(2))+'\\n');process.stdout.end(${JSON.stringify((statuses[scenario]??reason)+'\n')},()=>setTimeout(()=>{fs.writeFileSync(${JSON.stringify(exited)},'done');process.exitCode=5;},25));`);
 const quote=(v:string)=>"'"+v.replaceAll("'","'\\''")+"'";
 fs.writeFileSync(helper,`#!/bin/sh\nexec ${quote(process.execPath)} ${quote(runner)} "$@"\n`,{mode:0o700});
 if(scenario==='trust'){fs.renameSync(helper,helper+'.real');fs.symlinkSync(helper+'.real',helper);}
 const keys=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'},privateKeyEncoding:{type:'pkcs8',format:'der'}});
 const publicKey=keys.publicKey.toString('base64');keys.privateKey.fill(0);
 const connection:Connection={version:2,token:'a'.repeat(64),port:32123,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 const binding:HotelBrowserBinding={version:1,source:'hilton',profile,extensionId:connection.extensionId,establishedAt:1,salt:'b'.repeat(64),identityDigest:'c'.repeat(64)};
 fs.mkdirSync(bridge,{mode:0o700});fs.mkdirSync(path.join(bridge,'extension'),{mode:0o700});
 const write=(name:string,value:unknown)=>fs.writeFileSync(path.join(bridge,name),JSON.stringify(value),{mode:0o600});
 write('connection.json',connection);write('hotel.json',{version:2,source:'hilton',profile});write('account.json',binding);
 const before=fs.readFileSync(path.join(bridge,'account.json'),'utf8');
 const query:HotelQuery={source:'hilton',profile,destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
 const controller=new AbortController(),criteria={signal:controller.signal,name:'Synthetic',maxDistanceKm:48.28032};
 const calls:string[]=[],requests:HiltonPriceRequest[]=[],account:HotelAccountRequest[]=[],messages:string[]=[],markers:(string|undefined)[]=[];
 let humanDone=false,helperAttempts=0,created=0,releaseBusy:()=>void=()=>{},busy:Promise<unknown>|undefined;
 const change=()=>write('account.json',{...binding,establishedAt:2});
 const price=(request:HiltonPriceRequest,complete:boolean):HiltonPriceResult=>{
  const value:HiltonPriceResult={kind:'hotel-prices-v2',status:complete?'complete':'signed-out',phase:complete?'completed':'initial-account',proof:{...request.expected},query:structuredClone(request.query),observedAt:Date.now(),resolvedDestination:complete?'Synthetic City':null,hotels:[],scan:{catalog:{hotels:0,matching:0,withinDistance:0,distanceUnknown:0,extent:'provider-defined',stopReason:'completed'},attempts:{attempted:0,noVerifiedPrice:0,failed:0,stopReason:'completed'},maxDistanceKm:request.maxDistanceKm},requestCount:0,bounded:true,nativeFailure:null,accountStage:null};
  assert.equal(priceResultMatchesRequest(value,request),true);return value;
 };
 const hostFactory:typeof createHotelHost=async received=>{
  assert.deepEqual(received,connection);const number=++created;calls.push('host');
  if(number===2){assert.equal(fs.existsSync(exited),true,'helper must exit before manual host');assert.equal(calls.filter(v=>v==='close').length,1);}
  const unexpected=async()=>{throw Error('Unexpected provider operation');};
  const host:HotelHost={marriottPublicPrices:unexpected,recover:unexpected,
   async wait(signal){assert.equal(signal,controller.signal);calls.push('wait');if(number===2&&scenario==='wait')throw new HotelHostError('timeout');},
   async search(request,signal){assert.equal(signal,controller.signal);calls.push('search');requests.push(structuredClone(request));return price(request,humanDone&&scenario!=='missing-again');},
  async run(request,signal,_timeout,onProgress){
    assert.equal(signal,controller.signal);account.push(structuredClone(request));calls.push(request.action);
    assert.notEqual(request.action,'attach','fallback must never bind an account');
    if(request.action==='attach')throw Error('unreachable');
    assert.deepEqual(request.expected,{salt:binding.salt,identityDigest:binding.identityDigest});
    const observed=<T extends object>(value:T)=>({...value,loginObservation:{version:1 as const,rows:[],truncated:false}});
    if(request.action==='check')return observed({status:'signed-out'});
    assert.equal(helperAttempts,1);await assert.rejects(sessions.locked('hilton',profile,async()=>{}),{code:'PROFILE_BUSY'});
    if(scenario!=='silent'){onProgress?.('login-required');onProgress?.('login-required');}
    if(scenario==='during')change();if(scenario==='cancel-during')controller.abort();
    if(scenario==='identity')return observed({status:'identity-mismatch'});
    if(scenario==='proof')return observed({status:'authenticated',proof:{salt:binding.salt,identityDigest:'d'.repeat(64)},confirmation:null});
    if(scenario==='host-timeout'||scenario==='host-timeout-close')throw new HotelHostError('timeout');
    if(scenario==='timeout'||scenario==='timeout-close')return observed({status:'timeout'});
    if(scenario==='cleanup')return observed({status:'cleanup-failed'});
    humanDone=true;return observed({status:'authenticated',proof:{...request.expected},confirmation:null});
   },
   async close(){
    calls.push('close');
    if(number===2){
     if(scenario==='close-context'||scenario==='close-context-error')change();if(scenario==='cancel-close')controller.abort();
     if(scenario==='close'||scenario==='timeout-close'||scenario==='host-timeout-close'||scenario==='close-context-error')throw new HotelHostError('cleanup-failed');
     if(entry==='search'&&humanDone&&requests[0]){
      const req=requests[0],key=createHash('sha256').update(JSON.stringify([5,JSON.stringify(binding),req])).digest('hex');
      const dir=path.join(directory,'.hotel-cache','hilton-native');fs.mkdirSync(dir,{recursive:true,mode:0o700});
      fs.writeFileSync(path.join(dir,key+'.json'),JSON.stringify(price(req,true)),{mode:0o600});
     }
    }
   },
  };return host;
 };
 const recover=async()=>{
  helperAttempts++;assert.equal(calls.at(-1),'close');await sessions.locked('hilton',profile,async()=>{});
  try{
   if(scenario==='generic')throw new HotelError('CREDENTIAL_ACCESS_DENIED');
   await recoverHotel('hilton',profile);assert.fail('synthetic helper never authenticates');
  }catch(error){
   markers.push(credentialStoreUnavailable(error));
   if(scenario==='before')change();
   if(scenario==='connection')write('connection.json',{...connection,token:'e'.repeat(64)});
   if(scenario==='deleted')fs.unlinkSync(path.join(bridge,'account.json'));
   if(scenario==='cancel-before')controller.abort();
   if(scenario==='busy'){
    let acquired:()=>void=()=>{};const ready=new Promise<void>(resolve=>{acquired=resolve;}),hold=new Promise<void>(resolve=>{releaseBusy=resolve;});
    busy=sessions.locked('hilton',profile,async()=>{acquired();await hold;});await ready;
   }
   query.destination='Caller changed destination';criteria.name='Changed';
   throw error;
  }
 };
 let output:unknown,error:unknown;
 try{
  output=entry==='search'?await searchHiltonOrdinary(query,criteria,{sessions,hostFactory,recover,onHumanLogin:message=>messages.push(message)}):await connectHotelBrowser('hilton',profile,entry as 'setup'|'check',{sessions,hostFactory,recover,signal:controller.signal,onHumanLogin:message=>messages.push(message)});
 }catch(e){error=e;}finally{releaseBusy();await busy;}
 const errors:Record<string,HotelError['code']>={before:'HOTEL_HUMAN_CONTEXT_CHANGED',connection:'HOTEL_HUMAN_CONTEXT_CHANGED',deleted:'HOTEL_HUMAN_CONTEXT_CHANGED',during:'HOTEL_HUMAN_CONTEXT_CHANGED','close-context':'HOTEL_HUMAN_CONTEXT_CHANGED','cancel-before':'LOGIN_CANCELLED','cancel-during':'LOGIN_CANCELLED','cancel-close':'LOGIN_CANCELLED',busy:'PROFILE_BUSY',identity:'IDENTITY_MISMATCH',proof:'UNEXPECTED_RESPONSE',timeout:'HOTEL_HUMAN_LOGIN_TIMEOUT','host-timeout':'HOTEL_HUMAN_LOGIN_TIMEOUT','host-timeout-close':'HOTEL_CLEANUP_FAILED',cleanup:'HOTEL_CLEANUP_FAILED',close:'HOTEL_CLEANUP_FAILED','timeout-close':'HOTEL_CLEANUP_FAILED','missing-again':'RECOVERY_FAILED',generic:'CREDENTIAL_ACCESS_DENIED',trust:'CREDENTIAL_ACCESS_DENIED',stale:'CREDENTIAL_WORKER_UPDATE_REQUIRED','accessor-invalid':'CREDENTIAL_SETUP_REQUIRED',rejected:'CREDENTIAL_REJECTED',network:'NETWORK_ERROR','helper-cancel':'LOGIN_CANCELLED',malformed:'UNEXPECTED_RESPONSE'};
 errors.wait='LOGIN_TIMEOUT';errors['close-context-error']='HOTEL_CLEANUP_FAILED';
 const expected=errors[scenario];
 if(expected){assert.ok(error instanceof HotelError);assert.equal(error.code,expected);if(expected==='HOTEL_HUMAN_CONTEXT_CHANGED')assert.match(error.message,/No saved password was submitted/);if(expected==='HOTEL_CLEANUP_FAILED')assert.doesNotMatch(error.message,/tab was closed/);}
 else{assert.equal(error,undefined);if(entry==='search'){assert.equal((output as {cached:boolean}).cached,false);assert.deepEqual(requests[0],requests[1]);}}
 assert.equal(helperAttempts,1);
 const untyped=['generic','trust','stale','accessor-invalid','rejected','network','helper-cancel','malformed'].includes(scenario);
 assert.deepEqual(markers,[untyped?undefined:reason]);
 const noManual=untyped||['before','connection','deleted','cancel-before','busy','wait'].includes(scenario);
 assert.equal(account.filter(v=>v.action==='manual').length,noManual?0:1);
 assert.equal(messages.length,noManual||scenario==='silent'?0:1);
 if(messages.length)assert.match(messages[0]!,reason==='not-enrolled'?/No saved Hilton credentials/:reason==='vault-locked'?/store is locked/:/store denied access/);
 if(entry==='search')assert.equal(requests.length,(!expected||scenario==='missing-again')?2:1);
 else assert.deepEqual(account.map(v=>v.action),noManual?['check','check']:['check','check','manual']);
 const helperCalls=fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').map(v=>JSON.parse(v)):[];
 assert.deepEqual(helperCalls,['generic','trust','stale'].includes(scenario)?[]:[['recover','hilton',profile]]);
 if(scenario==='wait')assert.deepEqual(calls.slice(-3),['host','wait','close']);
 if(!['before','during','close-context','close-context-error','deleted'].includes(scenario))assert.equal(fs.readFileSync(path.join(bridge,'account.json'),'utf8'),before);
 for(const value of [binding.salt,binding.identityDigest,connection.token])assert.equal(JSON.stringify({output,error,messages}).includes(value),false);
 process.stdout.write('PASS\n');
}
if(process.env.HOTEL_SYNTHETIC_HOME){
 await fixtureCase(process.argv[2]!,process.argv[3]!,process.argv[4]!);
}else{
 const cases:[string,string,string][]=[];
 for(const entry of ['search','setup','check']){
  for(const reason of entry==='search'?['not-enrolled','vault-locked','access-denied']:['access-denied'])cases.push([entry,'success',reason]);
  for(const scenario of entry==='check'?['close-context-error','wait']:['before','during','close-context','close-context-error','cancel-before','wait','timeout','timeout-close','host-timeout','host-timeout-close','proof','generic','trust','stale'])cases.push([entry,scenario,'access-denied']);
 }
 for(const scenario of ['silent','connection','deleted','cancel-during','cancel-close','busy','identity','cleanup','close','missing-again','accessor-invalid','rejected','network','helper-cancel','malformed'])cases.push(['search',scenario,'vault-locked']);
 for(const [entry,scenario,reason] of cases)test(`${entry}: ${scenario} / ${reason}`,{timeout:30000},async t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hilton-human-fixture-')));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const result=await new Promise<{stdout:string;stderr:string;code:number|null}>((resolve,reject)=>{
   const child=spawn(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),entry,scenario,reason],{cwd:path.resolve('.'),env:{...process.env,HOME:home,HOTEL_SYNTHETIC_HOME:home},stdio:['ignore','pipe','pipe'],timeout:25000});
   let stdout='',stderr='';child.stdout.on('data',v=>{stdout+=String(v);});child.stderr.on('data',v=>{stderr+=String(v);});child.once('error',reject);child.once('close',code=>resolve({stdout,stderr,code}));
  });
  assert.equal(result.code,0,result.stderr);assert.equal(result.stdout,'PASS\n');assert.equal(result.stderr,'');
 });
}
