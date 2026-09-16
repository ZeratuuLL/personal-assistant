import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {build} from 'esbuild';
import {validOutcome} from '../../credential-worker/src/outcome.js';

test('every hotel dispatch records the same result it returns after cleanup',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-worker-outcome-'));
 try{
  const entry=path.resolve('packages/credential-worker/src/entry.ts');
  // Run the real entry/finally/outcome pipeline, substituting only profile storage
  // and external provider operations. No browser or native Keychain is accessed.
  const contents=fs.readFileSync(entry,'utf8').replace('os.homedir()',JSON.stringify(root));
  const outfile=path.join(root,'entry.mjs');
  const exports:Record<string,string>={
   './marriott-recovery.js':'recoverMarriottAccount','./hilton-extension-recovery.js':'recoverHiltonExtensionAccount','./ihg-recovery.js':'recoverIhgAccount',
   './routed-extension-recovery.js':'recoverRoutedExtensionAccount','./extension-recovery.js':'recoverExtensionAccount','./account-recovery.js':'recoverManagedAccount',
   '../../flight-harness/src/providers/alaska-identity.js':'readAlaskaIdentity',
  };
  await build({stdin:{contents,resolveDir:path.dirname(entry),sourcefile:entry,loader:'ts'},outfile,bundle:true,platform:'node',format:'esm',logLevel:'silent',plugins:[{name:'offline-provider-fixture',setup(b){
   b.onResolve({filter:/.*/},args=>{
    if(exports[args.path])return {path:args.path,namespace:'fixture'};
    if(args.path==='playwright-core')return {path:args.path,namespace:'fixture'};
   });
   b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='playwright-core'?'export const chromium={launchPersistentContext(){throw new Error("Unexpected browser");}};':`export async function ${exports[args.path]}(directory,profile,credential,runtime){
    if(${JSON.stringify(exports[args.path])}!=={ihg:'recoverIhgAccount',hilton:'recoverHiltonExtensionAccount',marriott:'recoverMarriottAccount'}[process.argv[2]])throw new Error('Unexpected recovery dispatch');
    if(credential.password!=='fixture-password-canary')throw new Error('Unexpected fixture');
    runtime.onEvent(profile==='accepted'?'session-authenticated':'hotel-login-unconfirmed');
    return profile==='accepted'?'authenticated':'unknown-page';
   }`,loader:'js'}));
  }}]});
  for(const source of ['ihg','hilton','marriott'])for(const profile of ['accepted','unconfirmed']){
   const directory=path.join(root,'Library','Application Support','Personal Assistant','browser-profiles',source,profile);
   fs.mkdirSync(directory,{recursive:true,mode:0o700});fs.writeFileSync(path.join(directory,'.harness-profile.json'),JSON.stringify({source,profile,version:1}));
   const child=spawnSync(process.execPath,[outfile,source,profile],{input:JSON.stringify({username:'fixture-user',password:'fixture-password-canary'}),encoding:'utf8',timeout:10000});
   assert.equal(child.error,undefined);assert.equal(child.status,profile==='accepted'?0:1,JSON.stringify({source,profile,stdout:child.stdout,stderr:child.stderr}));assert.equal(child.stderr,'');
   const outcome=JSON.parse(fs.readFileSync(path.join(directory,'.recovery-outcome.json'),'utf8'));
   assert.equal(validOutcome(outcome),true);assert.equal(outcome.version,1,'hotel recovery keeps its legacy receipt');
   assert.deepEqual(outcome.events,['worker-started',profile==='accepted'?'session-authenticated':'hotel-login-unconfirmed']);assert.equal(outcome.result,child.stdout.trim());
   assert.equal(child.stdout,profile==='accepted'?'authenticated\n':'unknown-page\n');
   assert.ok(!JSON.stringify(outcome).includes('fixture-password-canary'));
  }
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
