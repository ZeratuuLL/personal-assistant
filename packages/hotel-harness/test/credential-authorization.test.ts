import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
const clientModule=new URL('../../credential-client/src/client.ts',import.meta.url).href;
const hotelModule=new URL('../src/credentials.ts',import.meta.url).href;
const profile='synthetic-hotel-authorization';
type Invocation={pid:number;argv:string[];previousExited:boolean};
type Reply={output:string;exit:number;delayCloseMs?:number};
const enrolled:Reply={output:'enrolled\n',exit:0};

// The actual CLI/client spawn a synthetic executable in a temporary HOME. No
// installed native helper, Keychain credential, worker or browser is invoked.
function fixture(t:TestContext,replies:Reply[]){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-authorization-'));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const support=path.join(home,'Library','Application Support','Personal Assistant');
 const executable=path.join(support,'PersonalAssistantHelper.app','Contents','MacOS','PersonalAssistantHelper');
 const script=path.join(home,'synthetic-helper.cjs'),log=path.join(home,'helper-calls.jsonl');
 fs.mkdirSync(path.dirname(executable),{recursive:true});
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
const authorize=(source='hilton')=>[cli,'auth','authorize','--source',source,'--profile',profile];
const expectedCalls=(source='hilton')=>[['authorize',source,profile],['status',source,profile,'--verify-access']];
const invokeScript=(body:string)=>['--input-type=module','-e',`import {callCredentialHelper} from ${JSON.stringify(clientModule)};
import os from 'node:os';import path from 'node:path';
const directory=source=>path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles',source,${JSON.stringify(profile)});
${body}`];

test('authorization followed by denied background access reports incomplete authorization without retrying',async t=>{
 const fake=fixture(t,[enrolled,{output:'access-denied\n',exit:1}]);
 const result=await fake.run(authorize());
 assert.equal(result.exit,1,result.stderr);assert.equal(result.stdout,'');
 assert.match(result.stderr,/CREDENTIAL_AUTHORIZATION_NOT_PERSISTED/);
 assert.match(result.stderr,/Background Keychain authorization remains incomplete/);
 assert.match(result.stderr,/hotel auth login/);assert.match(result.stderr,/do not repeat auth authorize/);
 assert.deepEqual(fake.calls().map(call=>call.argv),expectedCalls());
 assert.equal(new Set(fake.calls().map(call=>call.pid)).size,2);
});

for(const source of ['hilton','ihg','marriott'])test(`${source} authorization waits for helper close before verifying in a fresh process`,async t=>{
 // stdout closes before the helper exits. Reading "enrolled" alone must not
 // start verification while the first helper could still own the profile lock.
 const fake=fixture(t,[{...enrolled,delayCloseMs:150},enrolled]);
 const result=await fake.run(authorize(source));
 assert.equal(result.exit,0,result.stderr);assert.equal(result.stderr,'');assert.equal(result.stdout,'enrolled\n');
 const calls=fake.calls();assert.deepEqual(calls.map(call=>call.argv),expectedCalls(source));
 assert.equal(new Set(calls.map(call=>call.pid)).size,2);assert.equal(calls[1]!.previousExited,true);
});

const failures=[
 ['access-denied','CREDENTIAL_ACCESS_DENIED'],['vault-locked','CREDENTIAL_LOCKED'],['cancelled','LOGIN_CANCELLED'],
 ['not-enrolled','CREDENTIAL_SETUP_REQUIRED'],['helper-invalid','CREDENTIAL_SETUP_REQUIRED'],['invalid-input','PROFILE_MISMATCH'],
 ['unsupported','CREDENTIAL_RECOVERY_UNAVAILABLE'],['profile-busy','PROFILE_BUSY'],['credential-rejected','CREDENTIAL_REJECTED'],
 ['unknown-page','LOGIN_UNCONFIRMED'],['network-error','NETWORK_ERROR'],['failed','UNEXPECTED_RESPONSE'],
 ['verification-required','VERIFICATION_REQUIRED'],
] as const;
for(const phase of ['authorization','verification'])for(const [response,code] of failures){
 test(`${phase} preserves ${response} without retrying`,async t=>{
  const failure={output:response+'\n',exit:1};
  const fake=fixture(t,phase==='authorization'?[failure]:[enrolled,failure]);
  const result=await fake.run(authorize());
  const expectedCode=phase==='verification'&&response==='access-denied'?'CREDENTIAL_AUTHORIZATION_NOT_PERSISTED':code;
  assert.equal(result.exit,1,result.stderr);assert.equal(result.stdout,'');assert.match(result.stderr,new RegExp(expectedCode+':'));
  if(expectedCode==='CREDENTIAL_ACCESS_DENIED')assert.match(result.stderr,/already selected Always Allow, do not repeat authorization/);
  assert.deepEqual(fake.calls().map(call=>call.argv),expectedCalls().slice(0,phase==='authorization'?1:2));
 });
}

for(const phase of ['authorization','verification'])test(`${phase} rejects malformed or unsuccessful success output`,async t=>{
 for(const invalid of [
  {output:'enrolled\n',exit:1,delayCloseMs:150},
  {output:'enrolled\nSYNTHETIC_PRIVATE_DETAIL\n',exit:0},
  {output:'authenticated\n',exit:0},
  {output:'enrolled',exit:0},
 ]){
  const fake=fixture(t,phase==='authorization'?[invalid]:[enrolled,invalid]);
  const result=await fake.run(authorize());
  assert.equal(result.exit,1,result.stderr);assert.equal(result.stdout,'');assert.match(result.stderr,/UNEXPECTED_RESPONSE/);
  assert.doesNotMatch(result.stderr,/SYNTHETIC_PRIVATE_DETAIL/);
  assert.deepEqual(fake.calls().map(call=>call.argv),expectedCalls().slice(0,phase==='authorization'?1:2));
 }
});

test('verifyAccess rejects non-status operations and non-boolean values before spawning',async t=>{
 const fake=fixture(t,[]);
 const result=await fake.run(invokeScript(`
const cases=[
 ...['authorize','enroll','recover'].flatMap(operation=>[true,false].map(verifyAccess=>({operation,verifyAccess}))),
 ...['true',1,null,[],{}].map(verifyAccess=>({operation:'status',verifyAccess})),
];
const results=[];
for(const {operation,verifyAccess} of cases){
 try{await callCredentialHelper(operation,'hilton',${JSON.stringify(profile)},directory('hilton'),undefined,undefined,{verifyAccess});results.push('unexpected success');}
 catch(error){results.push(error.code);}
}
console.log(JSON.stringify(results));
`));
 assert.equal(result.exit,0,result.stderr);assert.equal(result.stderr,'');
 assert.deepEqual(JSON.parse(result.stdout),Array(11).fill('INVALID_INPUT'));assert.deepEqual(fake.calls(),[]);
});

test('plain hotel status remains an existence check, including missing credentials',async t=>{
 for(const reply of [enrolled,{output:'not-enrolled\n',exit:1}]){
  const fake=fixture(t,[reply]);
  const result=await fake.run([cli,'auth','status','--source','hilton','--profile',profile]);
  assert.equal(result.exit,0,result.stderr);assert.equal(result.stderr,'');assert.equal(result.stdout,reply.output);
  assert.deepEqual(fake.calls().map(call=>call.argv),[['status','hilton',profile]]);
 }
});

test('legacy IHG authorization overload also verifies fresh background access',async t=>{
 const fake=fixture(t,[enrolled,enrolled]);
 const result=await fake.run(['--input-type=module','-e',`import {hotelCredentials} from ${JSON.stringify(hotelModule)};
console.log(await hotelCredentials('authorize',${JSON.stringify(profile)},()=>{},()=>{}));`]);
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
 results.push(await callCredentialHelper(operation,'hilton',${JSON.stringify(profile)},directory('hilton'),undefined,undefined,options));
}
console.log(JSON.stringify(results));
`));
 assert.equal(result.exit,0,result.stderr);assert.equal(result.stderr,'');
 assert.deepEqual(JSON.parse(result.stdout),invocations.map(({result})=>result));
 assert.deepEqual(fake.calls().map(call=>call.argv),invocations.map(({operation})=>[operation,'hilton',profile]));
});
