import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {connectHyattAccount} from '../src/hyatt-account-connect.js';
import {hotelCredentials,credentialStoreUnavailable} from '../src/credentials.js';
import {establishHyattAccountBinding,readHyattAccountBinding,hasHyattRecoverySuppression,hyattAccountBindingName} from '../src/hyatt-account-state.js';
import {hyattFixture} from './fixtures/hyatt-public.js';
import {hotelProtocolVersion} from '../../browser-extension/src/hotel/protocol-version.js';
import {hyattWorkerExtensionMarker} from '../../browser-extension/src/hotel/hyatt-worker-marker.js';
import {HotelError} from '../src/errors.js';
import {HotelHostError} from '../../browser-extension/src/hotel/host.js';
async function fixture(bound:boolean,scenario:string,reason:string,action:'setup'|'check'){
 const home=process.env.HYATT_SYNTHETIC_HOME!;assert.ok(home.startsWith(fs.realpathSync(os.tmpdir())+path.sep));assert.equal(os.homedir(),home);
 const info=os.userInfo();os.userInfo=(()=>({...info,homedir:home})) as typeof os.userInfo;
 const support=path.join(home,'Library','Application Support','Personal Assistant'),helper=path.join(support,'PersonalAssistantKeychainAccessor.app','Contents','MacOS','PersonalAssistantKeychainAccessor'),manifest=path.join(support,'PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
 fs.mkdirSync(path.dirname(helper),{recursive:true});fs.mkdirSync(path.dirname(manifest),{recursive:true});
 fs.writeFileSync(path.join(support,'PersonalAssistantKeychainAccessor.app','Contents','Info.plist'),'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.personal-assistant.keychain-accessor</string><key>PAAccessorProtocolVersion</key><integer>3</integer><key>PAHyattBootstrapRecoveryVersion</key><integer>1</integer></dict></plist>');
 fs.writeFileSync(manifest,JSON.stringify({recovery:['hyatt'],hotelProtocol:hotelProtocolVersion,hotelHyattRecovery:'ordinary-extension-v3',hotelHyattExtension:hyattWorkerExtensionMarker}));
 // The synthetic helper records the exact argv the real credential client sent.
 const log=path.join(home,'helper.log'),runner=path.join(home,'helper.cjs');fs.writeFileSync(runner,`require('node:fs').appendFileSync(${JSON.stringify(log)},['call',...process.argv.slice(2)].join(' ')+'\\n');process.stdout.end(${JSON.stringify(reason+'\n')});process.exitCode=5;`);
 const quote=(v:string)=>"'"+v.replaceAll("'","'\\''")+"'";fs.writeFileSync(helper,`#!/bin/sh\nexec ${quote(process.execPath)} ${quote(runner)} "$@"\n`,{mode:0o700});
 const cleanups:(()=>void)[]=[],f=hyattFixture({after:(fn:()=>void)=>cleanups.push(fn)} as unknown as TestContext);
 fs.writeFileSync(path.join(f.bridge,'hotel.json'),JSON.stringify({version:2,source:'hilton',profile:'transport'}),{mode:0o600});await f.route();
 try{
 const profile='personal',proof={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)},controller=new AbortController();if(bound)establishHyattAccountBinding(profile,proof,f.sessions);
 const bindingFile=path.join(f.sessions.directory('hyatt',profile),hyattAccountBindingName),before=bound?fs.readFileSync(bindingFile,'utf8'):undefined;
 let recoveries=0,manuals=0,ordinary=0,closes=0;const messages:string[]=[],payloads:unknown[]=[];
 f.host.close=async()=>{closes++;if(manuals&&scenario==='cleanup')throw new HotelHostError('cleanup-failed');};
 f.host.checkHyatt=async(request,_signal,_timeout,progress)=>{
  payloads.push(structuredClone(request));
  if(request.action==='attach'||request.action==='check'){ordinary++;return {status:'signed-out'};}
  manuals++;assert.equal(recoveries,scenario==='status'?0:1);assert.equal(request.action,bound?'manual-check':'manual-attach');
  assert.deepEqual(Object.keys(request).sort(),['action',bound?'expected':'salt','profile','source'].sort());
  const salt=request.action==='manual-attach'?request.salt:request.expected.salt;if(bound)assert.deepEqual(request.action==='manual-check'&&request.expected,proof);
  await assert.rejects(f.sessions.locked('hyatt',profile,async()=>{}),{code:'PROFILE_BUSY'});await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
  progress?.('login-required');progress?.('login-required');if(scenario==='cancel')controller.abort();
  if(scenario==='timeout')return {status:'timeout'};if(scenario==='signed-out')return {status:'signed-out'};
  if(scenario==='connection'){const file=path.join(f.bridge,'connection.json'),value=JSON.parse(fs.readFileSync(file,'utf8'));value.token='e'.repeat(64);fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});}
  return {status:'authenticated',proof:{salt,identityDigest:scenario==='mismatch'?'e'.repeat(64):proof.identityDigest}};
 };
 let error:unknown;try{await connectHyattAccount(profile,action,{sessions:f.sessions,hostFactory:f.accountHostFactory,signal:controller.signal,credentials:async operation=>{assert.equal(operation,'status');assert.equal(closes,1);if(scenario==='status')return hotelCredentials('status','hyatt',profile);return 'enrolled';},recover:async account=>{
  // Only the signed-out unbound preflight selects explicit bootstrap.
  recoveries++;assert.equal(closes,1);assert.equal(account,bound?'bound':'bootstrap');await f.sessions.locked('hyatt',profile,async()=>{});await f.sessions.locked('hilton','transport',async()=>{});
  try{await hotelCredentials('recover','hyatt',profile,undefined,undefined,account==='bootstrap'?{hyattAccount:'bootstrap'}:undefined);}catch(error){assert.equal(credentialStoreUnavailable(error),reason);throw error;}
 },onHumanLogin:message=>messages.push(message)});}catch(e){error=e;}
 const codes:Record<string,string>={timeout:'LOGIN_TIMEOUT',cancel:'LOGIN_CANCELLED','signed-out':'SIGNED_OUT',mismatch:'IDENTITY_MISMATCH',cleanup:'HOTEL_CLEANUP_FAILED',connection:'PROFILE_MISMATCH'};
 if(codes[scenario]){assert.ok(error instanceof HotelError);assert.equal(error.code,codes[scenario]);}else{assert.equal(error,undefined);assert.equal(readHyattAccountBinding(profile,f.sessions).binding.identityDigest,proof.identityDigest);}
 assert.equal(recoveries,scenario==='status'?0:1);assert.equal(manuals,1);assert.equal(ordinary,1);assert.equal(messages.length,1);assert.equal(closes,2);assert.equal(hasHyattRecoverySuppression(profile,f.sessions),false);
 assert.equal(fs.readFileSync(log,'utf8'),scenario==='status'?'call status hyatt personal\n':`call recover hyatt personal${bound?'':' --hyatt-account bootstrap'}\n`);assert.doesNotMatch(JSON.stringify(payloads),/credential|username|password|lastName/);
 if(bound)assert.equal(fs.readFileSync(bindingFile,'utf8'),before);else assert.equal(fs.existsSync(bindingFile),(scenario==='success'||scenario==='status'));
 for(const secret of [proof.salt,proof.identityDigest,'a'.repeat(64)])assert.equal(JSON.stringify({error,messages}).includes(secret),false);
 }finally{for(const cleanup of cleanups)cleanup();}process.stdout.write('PASS\n');
}
if(process.env.HYATT_SYNTHETIC_HOME)await fixture(process.argv[2]==='bound',process.argv[3]!,process.argv[4]!,process.argv[5] as 'setup'|'check');
else{
 const cases:{bound:boolean;scenario:string;reason:string;action:'setup'|'check'}[]=[];
 for(const bound of [false,true])for(const action of ['setup','check'] as const)for(const reason of ['not-enrolled','access-denied','vault-locked'])cases.push({bound,action,reason,scenario:'success'});
 for(const bound of [false,true])for(const action of ['setup','check'] as const)for(const reason of ['access-denied','vault-locked'])cases.push({bound,action,reason,scenario:'status'});
 for(const bound of [false,true])for(const scenario of ['timeout','cancel','signed-out','cleanup','connection',...(bound?['mismatch']:[])])cases.push({bound,action:'check',reason:'access-denied',scenario});
 for(const {bound,action,reason,scenario} of cases)test(`Hyatt trusted unavailable ${action} ${bound?'bound':'bootstrap'} ${scenario}/${reason}`,{timeout:30000},async t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hyatt-human-fixture-')));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const preload=path.join(home,'synthetic-home.cjs');fs.writeFileSync(preload,`const os=require('node:os');const info=os.userInfo();os.homedir=()=>${JSON.stringify(home)};os.userInfo=()=>({...info,homedir:${JSON.stringify(home)}});require('node:module').syncBuiltinESMExports();`);
  const result=await new Promise<{code:number|null;stdout:string;stderr:string}>((resolve,reject)=>{const child=spawn(process.execPath,['--require',preload,'--import','tsx',fileURLToPath(import.meta.url),bound?'bound':'bootstrap',scenario,reason,action],{env:{...process.env,HYATT_SYNTHETIC_HOME:home},stdio:['ignore','pipe','pipe'],timeout:25000});let stdout='',stderr='';child.stdout.on('data',v=>stdout+=String(v));child.stderr.on('data',v=>stderr+=String(v));child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));});assert.equal(result.code,0,result.stderr);assert.equal(result.stdout,'PASS\n');assert.equal(result.stderr,'');
 });
}
