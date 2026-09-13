import test from 'node:test';
import assert from 'node:assert/strict';
import {parseArgs} from '../src/args.js';
// @ts-expect-error Setup is standalone JavaScript and runs without npm dependencies.
import {setupCredentials} from '../../../scripts/setup.mjs';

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
  assert.equal(install.includes('--upgrade-helper'),false,'Routine setup must never upgrade the native helper silently');
  assert.equal(install.some(x=>x.includes('password')),false);
});

test('native authorization is explicit maintenance with source/profile and no password flags',()=>{
  assert.equal(parseArgs(['auth','authorize','--source','alaska','--profile','fixture']).kind,'auth-authorize');
  assert.throws(()=>parseArgs(['auth','authorize','--profile','fixture']));
  assert.throws(()=>parseArgs(['auth','authorize','--source','alaska','--profile','fixture','--password','fixture']));
});
