import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hotelProtocolVersion } from '../../browser-extension/src/hotel/protocol-version.js';

test('Hilton CLI setup/check/login always use ordinary connection; credential status/enrollment need no browser',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hilton-auth-routing-'));
 try{
  const outfile=path.join(root,'cli.mjs');
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'personal-assistant',type:'module'}));
  fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'));
  await build({entryPoints:[path.resolve('packages/hotel-harness/src/cli.ts')],outfile,bundle:true,platform:'node',format:'esm',external:['playwright-core','ws'],logLevel:'silent',plugins:[{name:'synthetic-auth-routing',setup(b){
   b.onResolve({filter:/\/(?:index|browser-connection|credentials|session)\.js$/},args=>{
    const resolved=path.resolve(args.resolveDir,args.path),root=path.resolve('packages/hotel-harness/src');
    if(resolved===path.join(root,'providers/index.js'))return {path:'providers',namespace:'fixture'};
    if(['browser-connection.js','credentials.js','session.js'].some(name=>resolved===path.join(root,name)))return {path:path.basename(resolved),namespace:'fixture'};
   });
   b.onLoad({filter:/.*/,namespace:'fixture'},args=>{
    const errorImport=`import {HotelError} from ${JSON.stringify(path.resolve('packages/hotel-harness/src/errors.ts'))};`;
    if(args.path==='providers')return {contents:errorImport+`
     export function hotelProvider(source){return {source,label:source,capabilities:{payments:['cash','points'],currency:'USD'},account:{
      async connect(profile,action){throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED','ordinary-'+(source==='hilton'?'':source+'-')+action);},
      async setupConnection(profile,options){if(options.browserDirectory!==undefined)throw new HotelError('INVALID_INPUT');throw Error('Unexpected setup');},
      async reauthorize(){throw Error('Unexpected reauthorization');}
     } };}
    `,loader:'js',resolveDir:path.resolve('.')};
    if(args.path==='browser-connection.js')return {contents:errorImport+`
     export function readHotelConnection(){throw Error('Unexpected connection read');}
     export function hasHotelConnection(){return false;}
     export function connectHotelBrowser(source,profile,action){throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED','ordinary-'+action);}
     export function setupHotelBrowser(){throw Error('Unexpected browser setup');}
     export function openHotelBrowser(source){if(source==='marriott')throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED','ordinary-marriott-manual');throw Error('Unexpected browser open');}
     export function reauthorizeHotelRecovery(){throw Error('Unexpected recovery reauthorization');}
     export function readBoundHotelConnection(){throw Error('Unexpected connection read');}
     export function hotelBrowserError(error){return error;}
    `,loader:'js',resolveDir:path.resolve('.')};
    if(args.path==='credentials.js')return {contents:`export function credentialStoreUnavailable(){return undefined;} export async function hotelCredentials(operation,source,profile,onVerification,onEvidence,options){return options?.verifyAccess?'synthetic-verified':'synthetic-'+operation;}`,loader:'js',resolveDir:path.resolve('.')};
    return {contents:errorImport+`
     export {HotelError};export class Sessions {ensure(){throw Error('Unexpected profile write');}}
     export function validate(){}export function connect(){throw Error('Unexpected managed browser');}
     export const launchBrowser=connect,closeBrowser=connect,requireCleanSession=connect,withWorkingPage=connect,waitForHotelSession=connect;
    `,loader:'js',resolveDir:path.resolve('.')};
   });
  }}]});
  for(const [command,action] of [['setup','check'],['check','check'],['login','manual']] as const){
   const child=spawnSync(process.execPath,[outfile,'auth',command,'--source','hilton','--profile','synthetic'],{encoding:'utf8',timeout:10000});
   assert.equal(child.error,undefined);assert.equal(child.status,1);assert.match(child.stderr,/HOTEL_BROWSER_SETUP_REQUIRED/);assert.doesNotMatch(child.stderr,/BROWSER_ERROR/);
   const diagnostic=child.stderr.match(/Diagnostic: (.+)/)?.[1];assert.ok(diagnostic);
   assert.equal(JSON.parse(fs.readFileSync(diagnostic,'utf8')).step,'ordinary-'+(command==='setup'?'setup':action));
   fs.rmSync(path.dirname(diagnostic),{recursive:true,force:true});
  }
  for(const [command,step] of [['setup','setup'],['check','check'],['login','manual'],['attach','attach']] as const){
   const child=spawnSync(process.execPath,[outfile,'auth',command,'--source','marriott','--profile','synthetic'],{encoding:'utf8',timeout:10000});
   assert.equal(child.status,1);assert.match(child.stderr,/HOTEL_BROWSER_SETUP_REQUIRED/);assert.doesNotMatch(child.stderr,/BROWSER_ERROR|LOGIN_INPUT_UNAVAILABLE/);
   const diagnostic=child.stderr.match(/Diagnostic: (.+)/)?.[1];assert.ok(diagnostic);assert.equal(JSON.parse(fs.readFileSync(diagnostic,'utf8')).step,'ordinary-marriott-'+step);fs.rmSync(path.dirname(diagnostic),{recursive:true,force:true});
  }
  const prepare=spawnSync(process.execPath,[outfile,'auth','prepare','--source','marriott','--profile','synthetic'],{encoding:'utf8',timeout:10000});assert.equal(prepare.status,1);assert.match(prepare.stderr,/INVALID_INPUT/);assert.doesNotMatch(prepare.stderr,/BROWSER_ERROR|LOGIN_INPUT_UNAVAILABLE/);const prepareDiagnostic=prepare.stderr.match(/Diagnostic: (.+)/)?.[1];if(prepareDiagnostic)fs.rmSync(path.dirname(prepareDiagnostic),{recursive:true,force:true});
  for(const command of ['setup','check','login','attach']){
   const child=spawnSync(process.execPath,[outfile,'auth',command,'--source','ihg','--profile','synthetic'],{encoding:'utf8',timeout:10000});
   assert.equal(child.status,1);assert.match(child.stderr,/HOTEL_BROWSER_SETUP_REQUIRED/);assert.doesNotMatch(child.stderr,/BROWSER_ERROR|LOGIN_INPUT_UNAVAILABLE/);
   const diagnostic=child.stderr.match(/Diagnostic: (.+)/)?.[1];assert.ok(diagnostic);
   assert.equal(JSON.parse(fs.readFileSync(diagnostic,'utf8')).step,'ordinary-ihg-'+(command==='login'?'manual':command));fs.rmSync(path.dirname(diagnostic),{recursive:true,force:true});
  }
  for(const source of ['ihg','marriott','hyatt']){
   const child=spawnSync(process.execPath,[outfile,'browser','setup','--source',source,'--profile','synthetic','--browser-directory',''],{encoding:'utf8',timeout:10000});
   assert.equal(child.status,1);assert.match(child.stderr,/INVALID_INPUT/);assert.doesNotMatch(child.stderr,/BROWSER_ERROR/);
   const diagnostic=child.stderr.match(/Diagnostic: (.+)/)?.[1];if(diagnostic)fs.rmSync(path.dirname(diagnostic),{recursive:true,force:true});
  }
  for(const command of ['status','enroll','migrate']){
   const child=spawnSync(process.execPath,[outfile,'auth',command,'--source','hilton','--profile','synthetic'],{encoding:'utf8',timeout:10000});
   assert.equal(child.error,undefined);assert.equal(child.status,0);assert.equal(child.stdout,'synthetic-'+command+'\n');assert.equal(child.stderr,'');
  }
  const verified=spawnSync(process.execPath,[outfile,'auth','status','--source','hilton','--profile','synthetic','--verify-access'],{encoding:'utf8',timeout:10000});
  assert.equal(verified.error,undefined);assert.equal(verified.status,0);assert.equal(verified.stdout,'synthetic-verified\n');assert.equal(verified.stderr,'');
  const invalid=spawnSync(process.execPath,[outfile,'auth','enroll','--source','hilton','--profile','synthetic','--verify-access'],{encoding:'utf8',timeout:10000});
  assert.equal(invalid.status,1);assert.match(invalid.stderr,/INVALID_INPUT/);assert.doesNotMatch(invalid.stderr,/BROWSER_ERROR/);
  const invalidDiagnostic=invalid.stderr.match(/Diagnostic: (.+)/)?.[1];if(invalidDiagnostic)fs.rmSync(path.dirname(invalidDiagnostic),{recursive:true,force:true});
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('old Hilton worker capability blocks the actual credential client before helper invocation',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hilton-capability-routing-'));
 try{
  const outfile=path.join(root,'credentials.mjs'),entry=path.resolve('packages/hotel-harness/src/credentials.ts');
  const manifest=path.join(root,'Library','Application Support','Personal Assistant','PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
  fs.mkdirSync(path.dirname(manifest),{recursive:true});fs.writeFileSync(manifest,JSON.stringify({recovery:['ihg','hilton']}));
  await build({stdin:{contents:`import {hotelCredentials} from ${JSON.stringify(entry)};
   try{console.log(await hotelCredentials(process.argv[2],process.argv[3],'synthetic'));}catch(error){console.log(error.code);process.exitCode=1;}`,
   resolveDir:path.resolve('.'),loader:'ts'},outfile,bundle:true,platform:'node',format:'esm',logLevel:'silent',plugins:[{name:'synthetic-helper',setup(b){
    b.onLoad({filter:/hotel-harness\/src\/credentials\.ts$/},()=>({contents:fs.readFileSync(entry,'utf8').replace('os.userInfo().homedir',JSON.stringify(root)),resolveDir:path.dirname(entry),loader:'ts'}));
    b.onResolve({filter:/(?:\/session|credential-client\/src\/client)\.js$/},args=>({path:args.path,namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path.endsWith('/session.js')?
     `export function validate(){} export class Sessions {ensure(){return ${JSON.stringify(root)};}}`:
     `export class CredentialClientError extends Error {} export async function callCredentialAccessor(operation){console.log('SYNTHETIC_HELPER_CALLED');return operation==='recover'?'authenticated':'enrolled';}`,
     loader:'js'}));
   }}]});
  const invoke=(operation:string,source='hilton')=>{
   const child=spawnSync(process.execPath,[outfile,operation,source],{encoding:'utf8',timeout:10000});assert.equal(child.error,undefined);assert.equal(child.stderr,'');return child;
  };
  const old=invoke('recover');assert.equal(old.status,1);assert.equal(old.stdout,'CREDENTIAL_WORKER_UPDATE_REQUIRED\n');
  for(const operation of ['status','enroll','migrate']){const child=invoke(operation);assert.equal(child.status,0);assert.equal(child.stdout,'SYNTHETIC_HELPER_CALLED\nenrolled\n');}
  assert.equal(invoke('recover','ihg').stdout,'CREDENTIAL_RECOVERY_UNAVAILABLE\n');
  assert.equal(invoke('recover','marriott').stdout,'CREDENTIAL_RECOVERY_UNAVAILABLE\n');
  fs.writeFileSync(manifest,JSON.stringify({recovery:['hilton'],hotelProtocol:hotelProtocolVersion,hotelHiltonRecovery:'ordinary-extension-v1'}));
  assert.equal(invoke('recover').stdout,'CREDENTIAL_WORKER_UPDATE_REQUIRED\n');
  fs.writeFileSync(manifest,JSON.stringify({recovery:['ihg','hilton'],hotelProtocol:hotelProtocolVersion-1,hotelHiltonRecovery:'ordinary-extension-v14'}));
  assert.equal(invoke('recover').stdout,'CREDENTIAL_WORKER_UPDATE_REQUIRED\n');
  // v13 predates the required Hilton success evidence.
  fs.writeFileSync(manifest,JSON.stringify({recovery:['ihg','hilton'],hotelProtocol:hotelProtocolVersion,hotelHiltonRecovery:'ordinary-extension-v13'}));
  assert.equal(invoke('recover').stdout,'CREDENTIAL_WORKER_UPDATE_REQUIRED\n');
  fs.writeFileSync(manifest,JSON.stringify({recovery:['ihg','hilton'],hotelProtocol:hotelProtocolVersion,hotelHiltonRecovery:'ordinary-extension-v14'}));
  const updated=invoke('recover');assert.equal(updated.status,0);assert.equal(updated.stdout,'SYNTHETIC_HELPER_CALLED\nauthenticated\n');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('shared credential client rejects stale Hilton capability before reading or spawning the helper',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hilton-direct-client-'));
 try{
  const outfile=path.join(root,'client.mjs'),entry=path.resolve('packages/credential-client/src/client.ts');
  const manifest=path.join(root,'Library','Application Support','Personal Assistant','PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
  fs.mkdirSync(path.dirname(manifest),{recursive:true});
  const directory=path.join(root,'Library','Application Support','Personal Assistant','browser-profiles','hilton','synthetic');
  await build({stdin:{contents:`import {callCredentialAccessor} from ${JSON.stringify(entry)};try{console.log(await callCredentialAccessor('recover','hilton','synthetic',${JSON.stringify(directory)}));}catch(error){console.log(error.code);process.exitCode=1;}`,resolveDir:path.resolve('.'),loader:'ts'},outfile,bundle:true,platform:'node',format:'esm',logLevel:'silent',plugins:[{name:'synthetic-home',setup(b){
   b.onLoad({filter:/credential-client\/src\/client\.ts$/},()=>({contents:fs.readFileSync(entry,'utf8').replaceAll('os.homedir()',JSON.stringify(root)),resolveDir:path.dirname(entry),loader:'ts'}));
  }}]});
  for(const marker of [undefined,'ordinary-extension-v6','ordinary-extension-v7','ordinary-extension-v8','ordinary-extension-v9','ordinary-extension-v10','ordinary-extension-v11','ordinary-extension-v12','ordinary-extension-v13','ordinary-extension-v14']){
   fs.writeFileSync(manifest,JSON.stringify({recovery:['hilton'],hotelProtocol:hotelProtocolVersion,hotelHiltonRecovery:marker}));
   const child=spawnSync(process.execPath,[outfile],{encoding:'utf8',timeout:10000});assert.equal(child.error,undefined);assert.equal(child.status,1);assert.equal(child.stderr,'');
   // No accessor exists: compatible settings pass the worker gate, then fail install validation.
   assert.equal(child.stdout,marker==='ordinary-extension-v14'?'KEYCHAIN_ACCESSOR_UPDATE_REQUIRED\n':'KEYCHAIN_WORKER_UPDATE_REQUIRED\n');
  }
  fs.writeFileSync(manifest,JSON.stringify({recovery:['hilton'],hotelProtocol:hotelProtocolVersion-1,hotelHiltonRecovery:'ordinary-extension-v14'}));
  const staleProtocol=spawnSync(process.execPath,[outfile],{encoding:'utf8',timeout:10000});assert.equal(staleProtocol.error,undefined);assert.equal(staleProtocol.status,1);assert.equal(staleProtocol.stdout,'KEYCHAIN_WORKER_UPDATE_REQUIRED\n');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
