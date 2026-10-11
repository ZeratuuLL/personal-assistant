import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {build} from 'esbuild';
import {validOutcome} from '../../credential-worker/src/outcome.js';

test('submission-only hotel worker emits failed while unrelated worker routes preserve their statuses',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-worker-outcome-'));
 try{
  const entry=path.resolve('packages/credential-worker/src/entry.ts');
  // Run the real entry/finally/outcome pipeline, substituting only profile storage
  // and external provider operations. No browser or native Keychain is accessed.
  const contents=fs.readFileSync(entry,'utf8').replace('os.homedir()',JSON.stringify(root));
  const outfile=path.join(root,'entry.mjs');
  const exports:Record<string,string>={
   './hotel-credential-channel/native-recovery.js':'recoverSealedHotel',
   './routed-extension-recovery.js':'recoverRoutedExtensionAccount','./extension-recovery.js':'recoverExtensionAccount','./account-recovery.js':'recoverManagedAccount',
   '../../flight-harness/src/providers/alaska-identity.js':'readAlaskaIdentity',
  };
  await build({stdin:{contents,resolveDir:path.dirname(entry),sourcefile:entry,loader:'ts'},outfile,bundle:true,platform:'node',format:'esm',logLevel:'silent',plugins:[{name:'offline-provider-fixture',setup(b){
   b.onResolve({filter:/.*/},args=>{
    if(exports[args.path])return {path:args.path,namespace:'fixture'};
    if(args.path==='playwright-core')return {path:args.path,namespace:'fixture'};
   });
   b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='playwright-core'?'export const chromium={launchPersistentContext(){throw new Error("Unexpected browser");}};':`export async function ${exports[args.path]}(directory,source,profile,credential,...rest){
    const name=${JSON.stringify(exports[args.path])};
    if(name!==process.env.EXPECTED_DISPATCH)throw new Error('Unexpected recovery dispatch');
    if(credential.password!=='fixture-password-canary')throw new Error('Unexpected fixture');
    if(name==='recoverSealedHotel')return 'failed';
    const emit=name==='recoverManagedAccount'?rest[0].onEvent:name==='recoverRoutedExtensionAccount'?rest[2]:rest[1];
    emit('session-authenticated');
    if(name==='recoverRoutedExtensionAccount')return {result:'authenticated',evidence:{source,route:rest[1],passwordSubmission:false,cleanup:'confirmed',human:'none',disposition:'authenticated'}};
    return 'authenticated';
   }`,loader:'js'}));
  }}]});
  const cases:{source:string;profile:string;expected:string;route?:string[]}[]=[];
  for(const source of ['ihg','hilton','marriott'])for(const profile of ['submitted','uncertain'])cases.push({source,profile,expected:'recoverSealedHotel'});
  cases.push({source:'alaska',profile:'fixture',expected:'recoverManagedAccount'},
   {source:'delta',profile:'fixture',expected:'recoverExtensionAccount'}, {source:'united',profile:'fixture',expected:'recoverExtensionAccount'},
   {source:'delta',profile:'routed',expected:'recoverRoutedExtensionAccount',route:['--browser','firefox','--human-policy','allow']},
   {source:'united',profile:'routed',expected:'recoverRoutedExtensionAccount',route:['--browser','chrome','--human-policy','after-password']});
  for(const {source,profile,expected,route} of cases){
   const hotel=expected==='recoverSealedHotel';
   const directory=path.join(root,'Library','Application Support','Personal Assistant','browser-profiles',source,profile);
   fs.mkdirSync(directory,{recursive:true,mode:0o700});fs.writeFileSync(path.join(directory,'.harness-profile.json'),JSON.stringify({source,profile,version:1}));
   const child=spawnSync(process.execPath,[outfile,source,profile,...(route??[])],{input:JSON.stringify({username:'fixture-user',password:'fixture-password-canary'}),encoding:'utf8',timeout:10000,env:{...process.env,EXPECTED_DISPATCH:expected}});
   assert.equal(child.error,undefined);assert.equal(child.status,hotel?1:0,JSON.stringify({source,profile,stdout:child.stdout,stderr:child.stderr}));assert.equal(child.stderr,'');
   const outcome=JSON.parse(fs.readFileSync(path.join(directory,'.recovery-outcome.json'),'utf8'));
   assert.equal(validOutcome(outcome),true);assert.equal(outcome.version,route?2:1);
   // The legacy event file remains diagnostic only. N5's signed mechanical
   // receipt is separate and consumed through N4, never from accessor stdout.
   assert.deepEqual(outcome.events,hotel?['worker-started']:['worker-started','session-authenticated']);assert.equal(outcome.result,child.stdout.trim());
   assert.equal(child.stdout,hotel?'failed\n':'authenticated\n');
   assert.ok(!JSON.stringify(outcome).includes('fixture-password-canary'));
  }
  // The Hyatt mode on any other source is rejected before credentials or dispatch.
  const directory=path.join(root,'Library','Application Support','Personal Assistant','browser-profiles','ihg','mode');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});fs.writeFileSync(path.join(directory,'.harness-profile.json'),JSON.stringify({source:'ihg',profile:'mode',version:1}));
  const refused=spawnSync(process.execPath,[outfile,'ihg','mode','--hyatt-account','bootstrap'],{input:JSON.stringify({username:'fixture-user',password:'fixture-password-canary'}),encoding:'utf8',timeout:10000,env:{...process.env,EXPECTED_DISPATCH:'none'}});
  assert.equal(refused.error,undefined);assert.equal(refused.status,1);assert.equal(refused.stdout,'failed\n');assert.equal(refused.stderr,'');
  assert.equal(fs.existsSync(path.join(directory,'.recovery-outcome.json')),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
