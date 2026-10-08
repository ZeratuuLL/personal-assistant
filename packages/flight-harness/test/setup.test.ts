import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {parseArgs} from '../src/args.js';
// @ts-expect-error Setup is standalone JavaScript and runs without npm dependencies.
import {setupCredentials, installRepository, assessConnectionPreparation} from '../../../scripts/setup.mjs';

test('setup gates installation on valid identity and real Keychain acceptance',async()=>{
  const identity={version:1,name:'Personal Assistant Local Code Signing',fingerprint:'A'.repeat(40)};
  let calls:string[]=[];
  const run=async(label:string,file:string,args:string[])=>{calls.push(label);if(label.includes('Verify Keychain'))throw Error('Fixture acceptance failed');};
  await assert.rejects(setupCredentials({root:'/fixture',node:'/fixture/node',run,readIdentity:()=>identity}));
  assert.equal(calls.some(x=>x.startsWith('Install credential')),false);
  calls=[];
  await assert.rejects(setupCredentials({root:'/fixture',node:'/fixture/node',run,readIdentity:()=>({...identity,fingerprint:'bad'})}));
  assert.equal(calls.length,1);
  const argsByStep:string[][]=[];
  await setupCredentials({root:'/fixture',node:'/fixture/node',run:async(label:string,file:string,args:string[])=>{argsByStep.push(args);},readIdentity:()=>identity});
  const install=argsByStep.at(-1)!;
  assert.ok(install.includes('--install'));
  assert.equal(install.includes('--upgrade-accessor'),false,'Routine setup must never upgrade the native accessor silently');
  assert.equal(install.some(x=>x.includes('password')),false);
});

test('native authorization is explicit maintenance with source/profile and no password flags',()=>{
  assert.equal(parseArgs(['auth','migrate','--source','alaska','--profile','fixture']).kind,'auth-migrate');
  assert.throws(()=>parseArgs(['auth','migrate','--profile','fixture']));
  assert.throws(()=>parseArgs(['auth','migrate','--source','alaska','--profile','fixture','--password','fixture']));
});

test('all independent installation steps finish before connection preparation',async()=>{
  const calls:string[]=[];
  await installRepository({root:'/fixture',node:'/fixture/node',credentials:true,
    run:async(label:string)=>{calls.push(label);},
    readIdentity:()=>({version:1,name:'Personal Assistant Local Code Signing',fingerprint:'A'.repeat(40)}),
  });
  assert.deepEqual(calls,[
    'Install JavaScript dependencies','Install Python environment with uv','Build browser extension',
    'Configure local signing identity','Build credential worker','Verify Keychain access across worker updates',
    'Install Keychain Accessor and credential worker',
  ]);
});

function setupFixture(t:TestContext,{status=0,stdout=JSON.stringify({status:'complete'}),stderr='UNTRUSTED_CHILD_STDERR',buildStatus=0}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'setup-interface-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const folder of ['scripts','bin','fake-bin','packages/browser-extension'])fs.mkdirSync(path.join(root,folder),{recursive:true});
  fs.copyFileSync(new URL('../../../scripts/setup.mjs',import.meta.url),path.join(root,'scripts/setup.mjs'));
  const log=path.join(root,'calls.jsonl');
  const record=`import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(log)},JSON.stringify([process.argv[1].split('/').at(-1),...process.argv.slice(2)])+'\\n');\n`;
  const executable=(file:string,body:string)=>fs.writeFileSync(path.join(root,file),'#!/usr/bin/env node\n'+record+body,{mode:0o700});
  // This fixture is isolated from real package managers, saved state and providers.
  executable('fake-bin/npm','process.exitCode=0;');
  executable('fake-bin/uv','process.exitCode=0;');
  executable('packages/browser-extension/build.mjs',`process.exitCode=${buildStatus};`);
  executable('bin/device-state',`process.stderr.write(${JSON.stringify(stderr)});process.stdout.write(${JSON.stringify(stdout)});process.exitCode=${status};`);
  return {
    run:()=>spawnSync(process.execPath,[path.join(root,'scripts/setup.mjs')],{encoding:'utf8',env:{...process.env,PATH:path.join(root,'fake-bin')+path.delimiter+process.env.PATH,TMPDIR:root}}),
    calls:()=>fs.readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line)),
  };
}

for(const [name,status,value,exit,message] of [
  ['complete',0,{status:'complete'},0,/Saved Slack state is prepared/],
  ['busy',2,{status:'busy',message:'Saved connections are busy. Retry after the other operation completes.'},0,/Slack connection checking is deferred/],
  ['conflict',1,{status:'error',message:'Conflicting Slack credentials. Existing files were preserved.'},1,/connection remains unresolved.*Conflicting Slack credentials/],
] as const){
  test(`setup ${name} result on ${status === 0 ? 'stdout' : 'stderr'} preserves finished installation and gives accurate connection status`,t=>{
    const f=setupFixture(t,{status,...(status===0 ? {stdout:JSON.stringify(value)} : {stdout:'UNTRUSTED_CHILD_STDOUT',stderr:JSON.stringify(value)})});
    const result=f.run();
    assert.equal(result.status,exit,result.stderr);
    assert.deepEqual(f.calls(),[['uv','--version'],['npm','ci'],['uv','sync','--frozen'],['build.mjs'],['device-state','migrate-slack']]);
    const output=result.stdout+result.stderr;
    assert.match(output,message);
    assert.doesNotMatch(output,/UNTRUSTED_CHILD_STDOUT|UNTRUSTED_CHILD_STDERR|connection is verified/);
    if(name==='busy'){
      assert.match(output,/Repository installation is complete/);
      assert.match(output,/Retry \.\/bin\/device-state migrate-slack/);
      assert.doesNotMatch(output,/Saved Slack state is prepared|ready|verified/);
    }
    if(name==='conflict')assert.match(output,/Installation finished/);
  });
}

test('setup keeps raw or mismatched helper output private and reports unresolved connection',t=>{
  for(const result of [
    {status:1,stderr:'UNTRUSTED_RAW_OUTPUT'},
    {status:0,stdout:JSON.stringify({status:'busy',message:'UNTRUSTED_RAW_OUTPUT'})},
    {status:2,stderr:JSON.stringify({status:'complete',message:'UNTRUSTED_RAW_OUTPUT'})},
    {status:1,stderr:JSON.stringify({status:'unknown',message:'UNTRUSTED_RAW_OUTPUT'})},
    {status:1,stderr:JSON.stringify({status:'error',message:'UNTRUSTED_RAW_OUTPUT\nMore output'})},
    {status:0,stderr:JSON.stringify({status:'complete',message:'UNTRUSTED_RAW_OUTPUT'})},
    {status:2,stdout:JSON.stringify({status:'busy',message:'UNTRUSTED_RAW_OUTPUT'})},
    {status:1,stdout:JSON.stringify({status:'error',message:'UNTRUSTED_RAW_OUTPUT'})},
  ]){
    const assessed=assessConnectionPreparation(result);
    assert.equal(assessed.status,'error');
    assert.doesNotMatch(assessed.message,/UNTRUSTED/);
  }
  const f=setupFixture(t,{status:1,stdout:'UNTRUSTED_RAW_OUTPUT'});
  const result=f.run();
  assert.equal(result.status,1);
  assert.match(result.stderr,/Installation finished.*connection remains unresolved/);
  assert.doesNotMatch(result.stdout+result.stderr,/UNTRUSTED/);
});

for(const stream of ['stdout','stderr'] as const){
  test(`setup does not parse or expose oversized helper ${stream}`,t=>{
    const status=stream==='stdout'?0:2;
    const value=stream==='stdout'?{status:'complete'}:{status:'busy',message:'Deferred.'};
    const f=setupFixture(t,{status,[stream]:' '.repeat(65_537)+JSON.stringify({...value,private:'UNTRUSTED_OVERSIZED_OUTPUT'})});
    const result=f.run();
    assert.equal(result.status,1);
    assert.match(result.stderr,/Installation finished.*connection remains unresolved/);
    assert.doesNotMatch(result.stdout+result.stderr,/UNTRUSTED|checking is deferred|Saved Slack state is prepared/);
  });
}

test('failed independent build does not start saved-connection preparation',t=>{
  const f=setupFixture(t,{buildStatus:1});
  const result=f.run();
  assert.equal(result.status,1);
  assert.deepEqual(f.calls(),[['uv','--version'],['npm','ci'],['uv','sync','--frozen'],['build.mjs']]);
  assert.match(result.stderr,/Setup did not complete/);
  assert.doesNotMatch(result.stdout+result.stderr,/installation is complete|Installation finished|connection remains unresolved/);
});
