import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Sessions} from '../src/session.js';

const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
const clientModule=new URL('../../credential-client/src/client.ts',import.meta.url).href;
const hotelModule=new URL('../src/credentials.ts',import.meta.url).href;
const profile='synthetic-hotel-authorization';
type Invocation={pid:number;argv:string[];previousExited:boolean};
type Reply={output:string;exit:number;delayCloseMs?:number};
const enrolled:Reply={output:'enrolled\n',exit:0};

// The actual CLI/client spawn a synthetic executable in an isolated HOME. No
// installed native helper, Keychain credential, worker or browser is invoked.
function fixture(t:TestContext,replies:Reply[]){
 const home=path.resolve('.dev',`hotel-authorization-${randomUUID()}`);
 fs.mkdirSync(home,{recursive:true,mode:0o700});
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const support=path.join(home,'Library','Application Support','Personal Assistant');
 const executable=path.join(support,'PersonalAssistantKeychainAccessor.app','Contents','MacOS','PersonalAssistantKeychainAccessor');
 const script=path.join(home,'synthetic-helper.cjs'),log=path.join(home,'helper-calls.jsonl');
 fs.mkdirSync(path.dirname(executable),{recursive:true});
 fs.writeFileSync(path.join(support,'PersonalAssistantKeychainAccessor.app','Contents','Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.personal-assistant.keychain-accessor</string><key>PAAccessorProtocolVersion</key><integer>4</integer></dict></plist>`);
 fs.writeFileSync(script,`const fs=require('node:fs');
const log=${JSON.stringify(log)},home=${JSON.stringify(home)},replies=${JSON.stringify(replies)};
const index=fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\\n').length:0;
fs.appendFileSync(log,JSON.stringify({pid:process.pid,argv:process.argv.slice(2),previousExited:index===0||fs.existsSync(home+'/exited-'+(index-1))})+'\\n');
process.on('exit',()=>fs.writeFileSync(home+'/exited-'+index,''));
const reply=replies[index]||{output:'invalid-input\\n',exit:1};
process.stdout.end(reply.output,()=>{
 setTimeout(()=>{process.exitCode=reply.exit;},reply.delayCloseMs||0);
});
`);
 const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
 fs.writeFileSync(executable,`#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`,{mode:0o700});
 return {
  sessions:new Sessions(path.join(support,'browser-profiles')),
  calls:():Invocation[]=>fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line) as Invocation):[],
  run:(args:string[])=>new Promise<{stdout:string;stderr:string;exit:number|null}>((resolve,reject)=>{
   const child=spawn(process.execPath,['--import','tsx',...args],{
    cwd:path.resolve('.'),env:{...process.env,HOME:home,TMPDIR:home},stdio:['ignore','pipe','pipe'],timeout:20_000,killSignal:'SIGKILL',
   });
   let stdout='',stderr='';
   child.stdout.on('data',chunk=>{stdout+=String(chunk);});child.stderr.on('data',chunk=>{stderr+=String(chunk);});
   child.once('error',reject);child.once('close',exit=>resolve({stdout,stderr,exit}));
  }),
 };
}
const migrate=(source='hilton')=>[cli,'auth','migrate','--source',source,'--profile',profile];
const expectedCalls=(source='hilton')=>[['migrate',source,profile]];
const invokeScript=(body:string)=>['--input-type=module','-e',`import {callCredentialAccessor} from ${JSON.stringify(clientModule)};
import os from 'node:os';import path from 'node:path';
const directory=source=>path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles',source,${JSON.stringify(profile)});
${body}`];

test('canonical inventory and profile add preserve the original profile; auth passes only its stored key to native',async t=>{
 const fake=fixture(t,[enrolled]),directory=fake.sessions.ensure('ihg',profile);
 await fake.sessions.renameAlias('ihg',profile,'public.name');
 const marker=path.join(directory,'.harness-profile.json'),before=fs.readFileSync(marker);
 const inventory=await fake.run([cli,'profiles','--source','ihg']);
 assert.equal(inventory.exit,0,inventory.stderr);assert.deepEqual(JSON.parse(inventory.stdout),['public.name']);
 const added=await fake.run([cli,'profile','add','--source','ihg','--profile','public.name']);
 assert.equal(added.exit,0,added.stderr);assert.match(added.stdout,/profile public.name/);
 assert.deepEqual(fake.calls(),[]);assert.deepEqual(fs.readFileSync(marker),before);
 const status=await fake.run([cli,'auth','status','--source','ihg','--profile','public.name']);
 assert.equal(status.exit,0,status.stderr);assert.deepEqual(fake.calls().map(call=>call.argv),[['status','ihg',profile]]);
 assert.equal(fs.existsSync(fake.sessions.directory('ihg','public.name')),false);
});

test('native migration reports incomplete fresh-process authorization without retrying',async t=>{
 const fake=fixture(t,[{output:'authorization-incomplete\n',exit:21}]);
 const result=await fake.run(migrate());
 assert.equal(result.exit,1,result.stderr);assert.equal(result.stdout,'');
 assert.match(result.stderr,/CREDENTIAL_AUTHORIZATION_NOT_PERSISTED/);
 assert.match(result.stderr,/Background Keychain authorization remains incomplete/);
 assert.doesNotMatch(result.stderr,/hotel auth login/);assert.match(result.stderr,/Do not repeat auth migrate/);
 assert.deepEqual(fake.calls().map(call=>call.argv),expectedCalls());
 assert.equal(new Set(fake.calls().map(call=>call.pid)).size,1);
});

for(const source of ['hilton','ihg','marriott'])test(`${source} migration waits for the accessor to finish its internal verification`,async t=>{
 const fake=fixture(t,[{...enrolled,delayCloseMs:150}]);
 const result=await fake.run(migrate(source));
 assert.equal(result.exit,0,result.stderr);assert.equal(result.stderr,'');assert.equal(result.stdout,'enrolled\n');
 const calls=fake.calls();assert.deepEqual(calls.map(call=>call.argv),expectedCalls(source));
 assert.equal(new Set(calls.map(call=>call.pid)).size,1);
});

const failures=[
 ['access-denied','CREDENTIAL_ACCESS_DENIED'],['vault-locked','CREDENTIAL_LOCKED'],['cancelled','LOGIN_CANCELLED'],
 ['not-enrolled','CREDENTIAL_SETUP_REQUIRED'],['accessor-invalid','CREDENTIAL_SETUP_REQUIRED'],['invalid-input','PROFILE_MISMATCH'],
 ['unsupported','CREDENTIAL_RECOVERY_UNAVAILABLE'],['profile-busy','PROFILE_BUSY'],['credential-rejected','CREDENTIAL_REJECTED'],
 ['unknown-page','LOGIN_UNCONFIRMED'],['network-error','NETWORK_ERROR'],['failed','UNEXPECTED_RESPONSE'],
 ['verification-required','VERIFICATION_REQUIRED'],
] as const;
for(const [response,code] of failures){
 test(`migration preserves ${response} without retrying`,async t=>{
  const failure={output:response+'\n',exit:1};
  const fake=fixture(t,[failure]);
  const result=await fake.run(migrate());
  assert.equal(result.exit,1,result.stderr);assert.equal(result.stdout,'');assert.match(result.stderr,new RegExp(code+':'));
  if(code==='CREDENTIAL_ACCESS_DENIED')assert.match(result.stderr,/already selected Always Allow, do not repeat authorization/);
  assert.deepEqual(fake.calls().map(call=>call.argv),expectedCalls());
 });
}

test('migration rejects malformed or unsuccessful success output',async t=>{
 for(const invalid of [
  {output:'enrolled\n',exit:1,delayCloseMs:150},
  {output:'enrolled\nSYNTHETIC_PRIVATE_DETAIL\n',exit:0},
  {output:'authenticated\n',exit:0},
  {output:'enrolled',exit:0},
 ]){
  const fake=fixture(t,[invalid]);
  const result=await fake.run(migrate());
  assert.equal(result.exit,1,result.stderr);assert.equal(result.stdout,'');assert.match(result.stderr,/UNEXPECTED_RESPONSE/);
  assert.doesNotMatch(result.stderr,/SYNTHETIC_PRIVATE_DETAIL/);
  assert.deepEqual(fake.calls().map(call=>call.argv),expectedCalls());
 }
});

test('verifyAccess rejects non-status operations and non-boolean values before spawning',async t=>{
 const fake=fixture(t,[]);
 const result=await fake.run(invokeScript(`
const cases=[
 ...['migrate','enroll','recover'].flatMap(operation=>[true,false].map(verifyAccess=>({operation,verifyAccess}))),
 ...['true',1,null,[],{}].map(verifyAccess=>({operation:'status',verifyAccess})),
];
const results=[];
for(const {operation,verifyAccess} of cases){
 try{await callCredentialAccessor(operation,'hilton',${JSON.stringify(profile)},directory('hilton'),undefined,undefined,{verifyAccess});results.push('unexpected success');}
 catch(error){results.push(error.code);}
}
console.log(JSON.stringify(results));
`));
 assert.equal(result.exit,0,result.stderr);assert.equal(result.stderr,'');
 assert.deepEqual(JSON.parse(result.stdout),Array(11).fill('INVALID_INPUT'));assert.deepEqual(fake.calls(),[]);
});

test('explicit IHG migration delegates fresh-process verification to the accessor',async t=>{
 const fake=fixture(t,[enrolled]);
 const result=await fake.run(['--input-type=module','-e',`import {hotelCredentials} from ${JSON.stringify(hotelModule)};
console.log(await hotelCredentials('migrate','ihg',${JSON.stringify(profile)}));`]);
 assert.equal(result.exit,0,result.stderr);assert.equal(result.stderr,'');assert.equal(result.stdout,'enrolled\n');
 assert.deepEqual(fake.calls().map(call=>call.argv),expectedCalls('ihg'));
});

test('shared client preserves exact arguments for ordinary status, enrollment and recovery',async t=>{
 const invocations=[
  {operation:'status',options:{},result:'enrolled'},
  {operation:'status',options:{verifyAccess:false},result:'enrolled'},
  {operation:'enroll',options:{},result:'enrolled'},
  {operation:'recover',options:{},result:'authenticated'},
 ];
 const fake=fixture(t,invocations.map(({result})=>({output:result+'\n',exit:0})));
 const result=await fake.run(invokeScript(`
const results=[];
for(const {operation,options} of ${JSON.stringify(invocations)}){
 results.push(await callCredentialAccessor(operation,'hilton',${JSON.stringify(profile)},directory('hilton'),undefined,undefined,options));
}
console.log(JSON.stringify(results));
`));
 assert.equal(result.exit,0,result.stderr);assert.equal(result.stderr,'');
 assert.deepEqual(JSON.parse(result.stdout),invocations.map(({result})=>result));
 assert.deepEqual(fake.calls().map(call=>call.argv),invocations.map(({operation})=>[operation,'hilton',profile]));
});
