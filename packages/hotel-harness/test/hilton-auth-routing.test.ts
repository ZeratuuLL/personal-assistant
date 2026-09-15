import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {build} from 'esbuild';

test('Hilton CLI setup/check/login always use ordinary connection; credential status/enrollment need no browser',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hilton-auth-routing-'));
 try{
  const outfile=path.join(root,'cli.mjs');
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'personal-assistant',type:'module'}));
  fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'));
  await build({entryPoints:[path.resolve('packages/hotel-harness/src/cli.ts')],outfile,bundle:true,platform:'node',format:'esm',external:['playwright-core','ws'],logLevel:'silent',plugins:[{name:'synthetic-auth-routing',setup(b){
   b.onResolve({filter:/\/(?:browser-connection|credentials|session)\.js$/},args=>{
    const resolved=path.resolve(args.resolveDir,args.path);
    if(resolved.startsWith(path.resolve('packages/hotel-harness/src')+'/'))return {path:path.basename(resolved),namespace:'fixture'};
   });
   b.onLoad({filter:/.*/,namespace:'fixture'},args=>{
    const errorImport=`import {HotelError} from ${JSON.stringify(path.resolve('packages/hotel-harness/src/errors.ts'))};`;
    if(args.path==='browser-connection.js')return {contents:errorImport+`
     export function hasHotelConnection(){return false;}
     export function connectHotelBrowser(source,profile,action){throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED','ordinary-'+action);}
     export function setupHotelBrowser(){throw Error('Unexpected browser setup');}
     export function openHotelBrowser(){throw Error('Unexpected browser open');}
     export function readBoundHotelConnection(){throw Error('Unexpected connection read');}
     export function hotelBrowserError(error){return error;}
    `,loader:'js',resolveDir:path.resolve('.')};
    if(args.path==='credentials.js')return {contents:`export async function hotelCredentials(operation,source,profile){return 'synthetic-'+operation;}`,loader:'js',resolveDir:path.resolve('.')};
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
  for(const command of ['status','enroll','authorize']){
   const child=spawnSync(process.execPath,[outfile,'auth',command,'--source','hilton','--profile','synthetic'],{encoding:'utf8',timeout:10000});
   assert.equal(child.error,undefined);assert.equal(child.status,0);assert.equal(child.stdout,'synthetic-'+command+'\n');assert.equal(child.stderr,'');
  }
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
     `export class Sessions {ensure(){return ${JSON.stringify(root)};}}`:
     `export class CredentialClientError extends Error {} export async function callCredentialHelper(operation){console.log('SYNTHETIC_HELPER_CALLED');return operation==='recover'?'authenticated':'enrolled';}`,
     loader:'js'}));
   }}]});
  const invoke=(operation:string,source='hilton')=>{
   const child=spawnSync(process.execPath,[outfile,operation,source],{encoding:'utf8',timeout:10000});assert.equal(child.error,undefined);assert.equal(child.stderr,'');return child;
  };
  const old=invoke('recover');assert.equal(old.status,1);assert.equal(old.stdout,'CREDENTIAL_WORKER_UPDATE_REQUIRED\n');
  for(const operation of ['status','enroll','authorize']){const child=invoke(operation);assert.equal(child.status,0);assert.equal(child.stdout,'SYNTHETIC_HELPER_CALLED\n'.repeat(operation==='authorize'?2:1)+'enrolled\n');}
  assert.equal(invoke('recover','ihg').stdout,'SYNTHETIC_HELPER_CALLED\nauthenticated\n');
  fs.writeFileSync(manifest,JSON.stringify({recovery:['ihg','hilton'],hotelHiltonRecovery:'ordinary-extension-v1'}));
  const updated=invoke('recover');assert.equal(updated.status,0);assert.equal(updated.stdout,'SYNTHETIC_HELPER_CALLED\nauthenticated\n');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
