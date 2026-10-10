import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash,generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { HotelHostError,type HotelHost,type createHotelHost } from '../../browser-extension/src/hotel/host.js';
import { emptyIhgPriceResult,fallbackIhgPriceRewards,ihgPriceResultMatchesRequest,type IhgPriceRequest,type IhgPriceResult } from '../../browser-extension/src/hotel/providers/ihg/protocol.js';
import { ihgWorkerExtensionMarker } from '../../browser-extension/src/hotel/ihg-worker-marker.js';
import { hotelProtocolVersion } from '../../browser-extension/src/hotel/protocol-version.js';
import { extensionId,type Connection } from '../../browser-extension/src/install.js';
import { hotelConnectionRoot } from '../src/browser-connection.js';
import { credentialStoreUnavailable } from '../src/credentials.js';
import { HotelError } from '../src/errors.js';
import { connectIhgOrdinaryBrowser} from '../src/providers/ihg/account.js';
import {hasIhgRecoverySuppression,ihgOrdinaryAccountName,ihgOrdinaryRouteName,readBoundIhgOrdinaryConnection,suppressIhgRecovery } from '../src/providers/ihg/state.js';
import { searchIhgOrdinary } from '../src/providers/ihg/search.js';
import { recoverHotel} from '../src/recovery.js';
import {withIhgRecovery} from '../src/providers/ihg/account.js';

import { Sessions } from '../src/session.js';
import type { HotelQuery } from '../src/types.js';

// Real native-helper parsing in an isolated HOME, with a synthetic executable
// and host. No real credential, browser, provider, socket or installed worker.
async function fixture(entry:string,scenario:string,reason:string){
 const home=process.env.IHG_SYNTHETIC_HOME!;
 assert.ok(home.startsWith(fs.realpathSync(os.tmpdir())+path.sep));assert.equal(os.homedir(),home);
 const info=os.userInfo();os.userInfo=(()=>({...info,homedir:home})) as typeof os.userInfo;
 const profile='synthetic',sessions=new Sessions(),directory=sessions.ensure('ihg',profile),transport=sessions.ensure('hilton','transport'),bridge=hotelConnectionRoot(transport);
 const support=path.join(home,'Library','Application Support','Personal Assistant'),helper=path.join(support,'PersonalAssistantKeychainAccessor.app','Contents','MacOS','PersonalAssistantKeychainAccessor'),manifest=path.join(support,'PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json'),log=path.join(home,'helper.log');
 fs.mkdirSync(path.dirname(helper),{recursive:true});fs.mkdirSync(path.dirname(manifest),{recursive:true});
 fs.writeFileSync(path.join(support,'PersonalAssistantKeychainAccessor.app','Contents','Info.plist'),`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.personal-assistant.keychain-accessor</string><key>PAAccessorProtocolVersion</key><integer>3</integer></dict></plist>`);
 fs.writeFileSync(manifest,JSON.stringify({recovery:['ihg'],hotelProtocol:hotelProtocolVersion,hotelIhgRecovery:'ordinary-extension-v2',hotelIhgAccount:ihgWorkerExtensionMarker}));
 const statuses:Record<string,string>={rejected:'credential-rejected',unknown:'unknown-page',network:'network-error',malformed:'access-denied\nextra'};
 const runner=path.join(home,'helper.cjs');fs.writeFileSync(runner,`require('node:fs').appendFileSync(${JSON.stringify(log)},'call\\n');process.stdout.end(${JSON.stringify((statuses[scenario]??reason)+'\n')});process.exitCode=5;`);
 const quote=(v:string)=>"'"+v.replaceAll("'","'\\''")+"'";
 fs.writeFileSync(helper,`#!/bin/sh\nexec ${quote(process.execPath)} ${quote(runner)} "$@"\n`,{mode:0o700});
 const keys=generateKeyPairSync('rsa',{modulusLength:2048}),publicKey=keys.publicKey.export({type:'spki',format:'der'}).toString('base64');
 const connection:Connection={version:2,token:'a'.repeat(64),port:32123,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 const digest=createHash('sha256').update(JSON.stringify([connection.extensionId,connection.port,connection.token])).digest('hex');
 const expected={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)},installation='d'.repeat(64);
 const route={version:1,source:'ihg',profile,transport:{source:'hilton',profile:'transport'},connectionDigest:digest},binding={version:1,source:'ihg',profile,connectionDigest:digest,installationId:installation,establishedAt:1,...expected};
 fs.mkdirSync(path.join(bridge,'extension'),{recursive:true,mode:0o700});
 const write=(file:string,value:unknown)=>fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
 const accountFile=path.join(directory,ihgOrdinaryAccountName),routeFile=path.join(directory,ihgOrdinaryRouteName),connectionFile=path.join(bridge,'connection.json');
 write(connectionFile,connection);write(path.join(bridge,'hotel.json'),{version:2,source:'hilton',profile:'transport'});write(accountFile,binding);write(routeFile,route);
 const before=fs.readFileSync(accountFile,'utf8'),controller=new AbortController(),calls:string[]=[],messages:string[]=[],requests:IhgPriceRequest[]=[];
 let humanDone=scenario==='reuse',attempts=0;
 const change=()=>write(accountFile,{...binding,establishedAt:2});
 const query:HotelQuery={source:'ihg',profile,destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
 const unavailable=async()=>{assert.fail('Unexpected operation');};
 const hostFactory:typeof createHotelHost=async received=>{
  assert.deepEqual(received,connection);calls.push('host');let manual=false;
  const host:HotelHost={marriottPublicPrices:unavailable,recover:unavailable,search:unavailable,
   async wait(){calls.push('wait');},async installation(){return manual&&scenario==='installation'? 'e'.repeat(64):installation;},
   async run(request,_signal,_timeout,onProgress){
    calls.push(request.action);assert.notEqual(request.action,'attach');if(request.action==='attach')throw Error('unexpected');assert.deepEqual(request.expected,expected);
    if(request.action!=='manual')return {status:humanDone&&!['missing-again','recovered-missing'].includes(scenario)?'authenticated':'signed-out',...(humanDone&&!['missing-again','recovered-missing'].includes(scenario)?{proof:expected,confirmation:null}:{})} as Awaited<ReturnType<HotelHost['run']>>;
    manual=true;assert.equal(attempts,1);
    await assert.rejects(sessions.locked('ihg',profile,async()=>{}),{code:'PROFILE_BUSY'});await assert.rejects(sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
    onProgress?.('login-required');onProgress?.('login-required');
    if(scenario==='during')change();if(scenario==='cancel-during')controller.abort();
    if(scenario==='timeout')return {status:'timeout'};if(scenario==='identity')return {status:'identity-mismatch'};
    if(scenario==='proof')return {status:'authenticated',proof:{...expected,identityDigest:'f'.repeat(64)},confirmation:null};
    humanDone=true;return {status:'authenticated',proof:expected,confirmation:null};
   },
   async ihgPrices(request){
    calls.push('price');requests.push(structuredClone(request));
    if(humanDone&&['mismatch-again','recovered-mismatch'].includes(scenario))return emptyIhgPriceResult(request,'identity-mismatch','initial-account');
    if(!humanDone||['missing-again','recovered-missing'].includes(scenario))return emptyIhgPriceResult(request,'signed-out','initial-account');
    const rewards=fallbackIhgPriceRewards(request),result:IhgPriceResult={kind:'hotel-ihg-prices-v1',status:'complete',phase:'completed',proof:expected,query:request.query,observedAt:Date.now(),resolvedDestination:'Synthetic City',maxDistanceKm:request.maxDistanceKm,scanCoverage:{catalogHotels:1,matchingHotels:1,withinDistanceHotels:1,distanceUnknownHotels:0,selectedHotels:1,truncated:false,maxDistanceKm:request.maxDistanceKm,basis:'provider-straight-line-from-resolved-destination',extent:'requested-radius',scannedHotels:1,pricedHotels:1,failedHotels:0,scanUnattemptedHotels:0,stopReason:'completed',failures:[]},hotels:[{code:'TEST1',name:'Synthetic Hotel',address:'1 Test Street',brand:'Holiday Inn',availability:'OPEN',distanceKm:1,rating:null,roomLink:'https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=TEST1',quotes:[{roomCode:'KING',roomName:'King',description:'Room only',rateCode:'FLEX',rateName:'Flexible',refundable:true,memberRate:false,cancellation:null,cancellationDeadline:null,averageNightlyBase:100,averageNightlyWithFees:100,averageNightlyWithTaxes:110,stayTotalWithTaxes:330,charges:[]}],rewards}],paymentCoverage:{cash:{status:'available',detail:null},points:{status:'not-requested',detail:null},cash_points:{status:'not-requested',detail:null}},accountStage:null};
    assert.equal(ihgPriceResultMatchesRequest(result,request),true);return result;
   },
   async close(){calls.push('close');if(manual&&scenario==='cleanup')throw new HotelHostError('cleanup-failed');if(manual&&scenario==='close-context')change();if(manual&&scenario==='cancel-close')controller.abort();},
  };return host;
 };
 const recover=async()=>{
  attempts++;assert.equal(calls.at(-1),'close');await sessions.locked('ihg',profile,async()=>{});await sessions.locked('hilton','transport',async()=>{});
  if(['recovered','recovered-missing','recovered-mismatch'].includes(scenario)){humanDone=true;return;}
  if(scenario==='generic')throw new HotelError('CREDENTIAL_ACCESS_DENIED');
  if(scenario==='suppressed')suppressIhgRecovery(directory,readBoundIhgOrdinaryConnection(profile,sessions).binding);
  try{await recoverHotel('ihg',profile);}catch(error){
   if(scenario==='before')change();if(scenario==='connection')write(connectionFile,{...connection,token:'e'.repeat(64)});if(scenario==='route')write(routeFile,{...route,transport:{source:'hilton',profile:'other'}});if(scenario==='cancel-before')controller.abort();
   if(['success','before','during','close-context','connection','route','cancel-before','cancel-during','cancel-close','timeout','identity','proof','installation','cleanup','missing-again','mismatch-again'].includes(scenario))assert.equal(credentialStoreUnavailable(error),reason);
   throw error;
  }
 };
 let result:unknown,error:unknown;
 const options={sessions,signal:controller.signal,recover,hostFactory,onHumanLogin:(message:string)=>messages.push(message)};
 try{result=entry==='search'
  ?await withIhgRecovery(profile,(expectedContext,signal)=>searchIhgOrdinary(query,{signal},{sessions,hostFactory,expectedContext}),options)
  :await withIhgRecovery(profile,(expectedContext,signal)=>connectIhgOrdinaryBrowser(profile,entry as 'setup'|'check',{sessions,hostFactory,expectedContext,signal}),{...options,completeAfterManual:true});
 }catch(e){error=e;}
 const codes:Record<string,string>={before:'PROFILE_MISMATCH',during:'PROFILE_MISMATCH','close-context':'PROFILE_MISMATCH',connection:'PROFILE_MISMATCH',route:'PROFILE_MISMATCH','cancel-before':'LOGIN_CANCELLED','cancel-during':'LOGIN_CANCELLED','cancel-close':'LOGIN_CANCELLED',timeout:'LOGIN_TIMEOUT',identity:'IDENTITY_MISMATCH',proof:'UNEXPECTED_RESPONSE',installation:'PROFILE_MISMATCH',cleanup:'HOTEL_CLEANUP_FAILED','missing-again':'RECOVERY_FAILED','mismatch-again':'IDENTITY_MISMATCH','recovered-missing':'CREDENTIAL_RECOVERY_SUPPRESSED','recovered-mismatch':'CREDENTIAL_RECOVERY_SUPPRESSED',generic:'CREDENTIAL_ACCESS_DENIED',suppressed:'CREDENTIAL_RECOVERY_SUPPRESSED',rejected:'CREDENTIAL_REJECTED',unknown:'LOGIN_UNCONFIRMED',network:'NETWORK_ERROR',malformed:'UNEXPECTED_RESPONSE'};
 if(entry!=='search'&&scenario==='missing-again')delete codes[scenario];
 if(codes[scenario]){assert.ok(error instanceof HotelError);assert.equal(error.code,codes[scenario]);}else{assert.equal(error,undefined);if(entry==='search')assert.equal((result as {hotels:{code:string}[]}).hotels[0]?.code,'TEST1');}
 assert.equal(attempts,scenario==='reuse'?0:1);
 const noManual=['reuse','recovered','recovered-missing','recovered-mismatch','before','connection','route','cancel-before','generic','suppressed','rejected','unknown','network','malformed'].includes(scenario);
 assert.equal(calls.filter(v=>v==='manual').length,noManual?0:1);assert.equal(messages.length,noManual?0:1);
 assert.equal(calls.filter(v=>v===(entry==='search'?'price':'check')).length,(entry==='search'&&['success','missing-again','mismatch-again'].includes(scenario)||['recovered','recovered-missing','recovered-mismatch'].includes(scenario))?2:1);
 if(entry==='search'&&requests.length===2)assert.deepEqual(requests[0],requests[1]);
 assert.equal(fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').length:0,['reuse','recovered','recovered-missing','recovered-mismatch','generic','suppressed'].includes(scenario)?0:1);
 assert.equal(hasIhgRecoverySuppression(directory),['suppressed','recovered-missing','recovered-mismatch'].includes(scenario));
 if(!['before','during','close-context'].includes(scenario))assert.equal(fs.readFileSync(accountFile,'utf8'),before);
 for(const secret of [expected.salt,expected.identityDigest,connection.token])assert.equal(JSON.stringify({result,error,messages}).includes(secret),false);
 process.stdout.write('PASS\n');
}
if(process.env.IHG_SYNTHETIC_HOME)await fixture(process.argv[2]!,process.argv[3]!,process.argv[4]!);
else{
 const cases:[string,string,string][]=[];
 for(const entry of ['search','setup','check'])for(const reason of entry==='search'?['not-enrolled','vault-locked','access-denied']:['access-denied'])cases.push([entry,'success',reason]);
 for(const scenario of ['reuse','recovered','recovered-missing','recovered-mismatch','before','during','close-context','connection','route','cancel-before','cancel-during','cancel-close','timeout','identity','proof','installation','cleanup','missing-again','mismatch-again','generic','suppressed','rejected','unknown','network','malformed'])cases.push(['search',scenario,'access-denied']);
 for(const scenario of ['missing-again','cancel-before','cancel-during','cancel-close'])cases.push(['setup',scenario,'access-denied']);
 for(const [entry,scenario,reason] of cases)test(`IHG ${entry}: ${scenario} / ${reason}`,{timeout:30000},async t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ihg-human-fixture-')));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const result=await new Promise<{stdout:string;stderr:string;code:number|null}>((resolve,reject)=>{
   const child=spawn(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),entry,scenario,reason],{cwd:path.resolve('.'),env:{...process.env,HOME:home,IHG_SYNTHETIC_HOME:home},stdio:['ignore','pipe','pipe'],timeout:25000});let stdout='',stderr='';
   child.stdout.on('data',v=>{stdout+=String(v);});child.stderr.on('data',v=>{stderr+=String(v);});child.once('error',reject);child.once('close',code=>resolve({stdout,stderr,code}));
  });assert.equal(result.code,0,result.stderr);assert.equal(result.stdout,'PASS\n');assert.equal(result.stderr,'');
 });
}
