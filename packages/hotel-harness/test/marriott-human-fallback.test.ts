import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {connectMarriottAccount} from '../src/marriott-account-connect.js';
import {hotelCredentials} from '../src/credentials.js';
import {establishMarriottAccountBinding,readMarriottAccountBinding,hasMarriottRecoverySuppression} from '../src/marriott-account-state.js';
import {marriottWorkerStateAccess} from '../../credential-worker/src/marriott-state.js';
import {marriottFixture} from './fixtures/marriott-public.js';
import {emptyMarriottAccountProof} from '../../browser-extension/src/hotel/marriott-account-protocol.js';
import {hotelProtocolVersion} from '../../browser-extension/src/hotel/protocol-version.js';
import {HotelError} from '../src/errors.js';
import type {HotelHost} from '../../browser-extension/src/hotel/host.js';
async function fixture(bound:boolean,scenario:string,reason:string,action:'check'|'setup'='check'){
 const statusPhase=scenario.startsWith('status-');if(statusPhase)scenario=scenario.slice(7);
 const home=process.env.MARRIOTT_SYNTHETIC_HOME!;assert.ok(home.startsWith(fs.realpathSync(os.tmpdir())+path.sep));assert.equal(os.homedir(),home);
 const info=os.userInfo();os.userInfo=(()=>({...info,homedir:home})) as typeof os.userInfo;
 const support=path.join(home,'Library','Application Support','Personal Assistant'),helper=path.join(support,'PersonalAssistantKeychainAccessor.app','Contents','MacOS','PersonalAssistantKeychainAccessor'),manifest=path.join(support,'PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
 fs.mkdirSync(path.dirname(helper),{recursive:true});fs.mkdirSync(path.dirname(manifest),{recursive:true});
 fs.writeFileSync(path.join(support,'PersonalAssistantKeychainAccessor.app','Contents','Info.plist'),'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.personal-assistant.keychain-accessor</string><key>PAAccessorProtocolVersion</key><integer>3</integer></dict></plist>');
 fs.writeFileSync(manifest,JSON.stringify({recovery:['marriott'],hotelProtocol:hotelProtocolVersion,hotelMarriottRecovery:'ordinary-extension-v6'}));
 const runner=path.join(home,'helper.cjs');fs.writeFileSync(runner,`process.stdout.end(${JSON.stringify(reason+'\n')});process.exitCode=process.argv[2]==='status'&&${JSON.stringify(reason)}==='not-enrolled'?0:5;`);
 const quote=(v:string)=>"'"+v.replaceAll("'","'\\''")+"'";fs.writeFileSync(helper,`#!/bin/sh\nexec ${quote(process.execPath)} ${quote(runner)} "$@"\n`,{mode:0o700});
 const cleanups:(()=>void)[]=[],f=marriottFixture({after:(fn:()=>void)=>cleanups.push(fn)} as unknown as TestContext);await f.route();
 try{
 const profile='personal',proof={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)},controller=new AbortController();if(bound)establishMarriottAccountBinding(profile,proof,f.sessions);
 let manual=false,proofs=0,recoveries=0,manuals=0,messages=0,closes=0;const forbidden=async()=>{assert.fail('Unrelated operation');};
 const host:HotelHost={marriottPublicPrices:forbidden,marriottNativeSearch:forbidden,marriottDestination:forbidden,cacheAssets:forbidden,run:forbidden,observe:forbidden,discover:forbidden,search:forbidden,recover:forbidden,wait:async()=>{},close:async()=>{closes++;},
 marriottAccountProof:async request=>{proofs++;if(!manual||scenario==='still-signed-out')return emptyMarriottAccountProof(request,'signed-out');return {...emptyMarriottAccountProof(request,'signed-out'),outcome:'authenticated',stage:'complete',settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:scenario==='mismatch'?'e'.repeat(64):proof.identityDigest}};},
 recoverMarriott:async(request,_signal,progress)=>{manuals++;manual=true;assert.equal(request.action,'manual');assert.equal(Object.hasOwn(request,'credential'),false);if(bound)assert.equal(request.salt,proof.salt);
 await assert.rejects(f.sessions.locked('marriott',profile,async()=>{}),{code:'PROFILE_BUSY'});await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
 progress?.('verification-ready');progress?.('verification-ready');if(scenario==='cancel')controller.abort();
 if(scenario==='timeout')return {status:'timeout'};if(scenario==='rejected')return {status:'credential-rejected'};return {status:'password-effect-unknown'};
 }};
 let error:unknown;try{await connectMarriottAccount(profile,action,{sessions:f.sessions,hostFactory:async()=>host,signal:controller.signal,credentials:async operation=>{assert.equal(operation,'status');if(!statusPhase)return 'enrolled';const result=await hotelCredentials(operation,'marriott',profile);return result;},recover:async()=>{recoveries++;await hotelCredentials('recover','marriott',profile);},onHumanLogin:()=>{messages++;}});}catch(e){error=e;}
 const codes:Record<string,string>={timeout:'HOTEL_HUMAN_LOGIN_TIMEOUT',rejected:'CREDENTIAL_REJECTED',cancel:'LOGIN_CANCELLED','still-signed-out':'SIGNED_OUT',mismatch:'IDENTITY_MISMATCH'};
 if(codes[scenario]){assert.ok(error instanceof HotelError);assert.equal(error.code,codes[scenario]);}else{assert.equal(error,undefined);assert.equal(readMarriottAccountBinding(profile,f.sessions).binding.identityDigest,proof.identityDigest);}
 assert.equal(recoveries,statusPhase?0:1);assert.equal(manuals,1);assert.equal(messages,1);assert.equal(closes,2);assert.equal(proofs,['timeout','rejected'].includes(scenario)?1:2);assert.equal(hasMarriottRecoverySuppression(profile,f.sessions),false);
 const directory=f.sessions.directory('marriott',profile);assert.equal(marriottWorkerStateAccess.suppressed(directory,marriottWorkerStateAccess.read(directory,profile)),false);
 }finally{for(const cleanup of cleanups)cleanup();}process.stdout.write('PASS\n');
}
if(process.env.MARRIOTT_SYNTHETIC_HOME)await fixture(process.argv[2]==='bound',process.argv[3]!,process.argv[4]!,process.argv[5] as 'check'|'setup');
else for(const bound of [false,true])for(const [scenario,reason,action='check'] of [...['not-enrolled','access-denied','vault-locked'].map(reason=>['success',reason]),...['timeout','rejected','cancel','still-signed-out',...(bound?['mismatch']:[])].map(scenario=>[scenario,'access-denied']),...['check','setup'].flatMap(action=>['access-denied','vault-locked'].map(reason=>['status-success',reason,action])),...['success','cancel','timeout','still-signed-out',...(bound?['mismatch']:[])].map(scenario=>['status-'+scenario,'not-enrolled','check'])])test(`Marriott trusted unavailable ${bound?'bound':'bootstrap'} ${scenario}/${reason}/${action}`,{timeout:30000},async t=>{
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'marriott-human-fixture-')));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const preload=path.join(home,'synthetic-home.cjs');fs.writeFileSync(preload,`const os=require('node:os');const info=os.userInfo();os.homedir=()=>${JSON.stringify(home)};os.userInfo=()=>({...info,homedir:${JSON.stringify(home)}});require('node:module').syncBuiltinESMExports();`);
 const result=await new Promise<{code:number|null;stdout:string;stderr:string}>((resolve,reject)=>{const child=spawn(process.execPath,['--require',preload,'--import','tsx',fileURLToPath(import.meta.url),bound?'bound':'bootstrap',scenario!,reason!,action],{env:{...process.env,MARRIOTT_SYNTHETIC_HOME:home},stdio:['ignore','pipe','pipe'],timeout:25000});let stdout='',stderr='';child.stdout.on('data',v=>stdout+=String(v));child.stderr.on('data',v=>stderr+=String(v));child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));});assert.equal(result.code,0,result.stderr);assert.equal(result.stdout,'PASS\n');assert.equal(result.stderr,'');
});
