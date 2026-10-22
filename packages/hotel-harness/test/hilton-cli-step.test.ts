import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// B1: the real CLI, dispatch and output paths with only the provider reads replaced. A Hilton or
// Marriott account step leaves the process (command text and JSON) only as a complete step of its
// closed grammar.
const canaries=['canary@example.invalid','\\n','\\u2028','https:','8675309','876543219876','secret','Tampa','Injected','PrivateHotel'];
const tampered=['hilton-account-initial-expired\nInjected: canary@example.invalid','hilton-account-initial-expired secret','hilton-account-initial-expired-code-https://www.hilton.com/x?id=8675309',
 'hilton-account-initial-expired-stage-876543219876','hilton-account-initial-expired-polls-8675309','hilton-account-initial-expired-code-timeout-Tampa','hilton-account-sdk-missing','hilton-account',
 'hilton-account-'+'x'.repeat(5000),'hilton-account\nInjected: canary@example.invalid','hilton-account secret-canary','hilton-accountsecret','hilton-account Injected','hilton-account-initial-expired-at-secret-method','hilton-account-initial-expired-document-PrivateHotel'];
const valid='hilton-account-initial-expired-stage-sdk-missing-document-complete-polls-3';
const validLines='Stage: initial-expired\nAccount stage: sdk-missing\nDocument: complete\nPolls: 3';

test('Hilton account steps reach the output, stderr and the diagnostic only through the closed grammar',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hilton-cli-step-'));
 try{
  const outfile=path.join(root,'cli.mjs'),src=path.resolve('packages/hotel-harness/src');
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'personal-assistant',type:'module'}));
  fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'));
  await build({entryPoints:[path.join(src,'cli.ts')],outfile,bundle:true,platform:'node',format:'esm',external:['playwright-core','ws'],logLevel:'silent',plugins:[{name:'synthetic-provider',setup(b){
   // The real labelling function runs on the real dispatch; only the reads are replaced.
   b.onResolve({filter:/\/providers\/index\.js$/},args=>path.resolve(args.resolveDir,args.path)===path.join(src,'providers/index.js')?{path:'providers',namespace:'fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`import {HotelError} from ${JSON.stringify(path.join(src,'errors.ts'))};
    import {HiltonAccountTrace,labelHiltonAccountError} from ${JSON.stringify(path.join(src,'providers/hilton/account-errors.ts'))};
    export function hotelProvider(source){return {layers:{async search(){
     if(!process.env.SYNTHETIC_TRACE)throw new HotelError(process.env.SYNTHETIC_CODE,process.env['SYNTHETIC_STEP_'+source]??process.env.SYNTHETIC_STEP);
     const trace=new HiltonAccountTrace();
     trace.beginProof();trace.enter(process.env.SYNTHETIC_TRACE);if(process.env.SYNTHETIC_STAGE)trace.inspected(process.env.SYNTHETIC_STAGE);
     throw labelHiltonAccountError(new HotelError(process.env.SYNTHETIC_CODE,process.env.SYNTHETIC_STEP||undefined),trace);}}};}`,loader:'js',resolveDir:path.resolve('.')}));
  }}]});
  const spawn=(args:string[],env:Record<string,string>)=>{
   const home=fs.mkdtempSync(path.join(root,'home-'));
   return spawnSync(process.execPath,[outfile,...args],{encoding:'utf8',timeout:10000,env:{...process.env,HOME:home,TMPDIR:home,SYNTHETIC_CODE:'SESSION_UNKNOWN',SYNTHETIC_STEP:'',SYNTHETIC_TRACE:'',SYNTHETIC_STAGE:'',...env}});
  };
  const stay=['--destination','Miami, FL','--check-in','2099-11-04','--check-out','2099-11-06','--adults','2','--payments','cash'];
  /** A search whose every provider fails: its output (text or JSON); nothing on stderr. */
  const search=(sources:string[],env:Record<string,string>,json=false)=>{
   const child=spawn(['search',...sources.flatMap(source=>['--source',source]),'--profile','synthetic',...stay,...json?['--json']:[]],env);
   assert.equal(child.status,1,child.stderr);
   assert.equal(child.stderr,'');
   return child.stdout;
  };
  const steps=(json:string)=>JSON.parse(json).sections.map((section:any)=>section.failure.step);

  assert.ok(search(['hilton'],{SYNTHETIC_STEP:valid}).includes('SESSION_UNKNOWN: ')&&search(['hilton'],{SYNTHETIC_STEP:valid}).includes(validLines));
  assert.deepEqual(steps(search(['hilton'],{SYNTHETIC_STEP:valid},true)),[valid]);
  assert.match(search(['hilton'],{SYNTHETIC_CODE:'HOTEL_SEARCH_TIMEOUT',SYNTHETIC_STEP:'hilton-account-final-tab-ready-at-tab-wait-code-timeout-document-loading'}),/Stage: final-tab-ready\nMethod: tab\.wait\nError: timeout\nDocument: loading/);
  for(const code of ['SESSION_UNKNOWN','SITE_CHANGED'])for(const step of tampered){
   const text=search(['hilton'],{SYNTHETIC_CODE:code,SYNTHETIC_STEP:step}),json=search(['hilton'],{SYNTHETIC_CODE:code,SYNTHETIC_STEP:step},true);
   assert.doesNotMatch(text,/Stage:|Method:|Account stage|Document:|Polls:|hilton-account/,code+' '+step);
   assert.deepEqual(steps(json),[undefined],step);
   for(const canary of canaries)assert.ok(!json.includes(canary)&&!text.includes(canary),canary+' '+step);
  }
  // A foreign Hilton step is not printed and is kept in JSON as it is.
  assert.doesNotMatch(search(['hilton'],{SYNTHETIC_CODE:'SITE_CHANGED',SYNTHETIC_STEP:'hilton-rooms-stay-unverified'}),/Stage:|hilton-rooms/);
  assert.deepEqual(steps(search(['hilton'],{SYNTHETIC_CODE:'SITE_CHANGED',SYNTHETIC_STEP:'hilton-rooms-stay-unverified'},true)),['hilton-rooms-stay-unverified']);

  // Two providers: each section prints only its own grammar's lines; JSON keeps only grammar steps.
  const marriottValid='marriott-account-reproof-identity-1-at-fetch-read-code-network-error-http-none';
  assert.deepEqual(steps(search(['hilton','marriott'],{SYNTHETIC_STEP_hilton:valid,SYNTHETIC_STEP_marriott:marriottValid},true)),[valid,marriottValid]);
  const both=search(['hilton','marriott'],{SYNTHETIC_STEP_hilton:valid,SYNTHETIC_STEP_marriott:marriottValid});
  assert.ok(both.includes(validLines)&&both.includes('Stage: reproof-identity-1\nMethod: fetch.read\nError: network-error\nHTTP: none'),both);
  for(const step of tampered){
   const env={SYNTHETIC_STEP_hilton:step,SYNTHETIC_STEP_marriott:'marriott-account'+step.slice('hilton-account'.length)};
   const json=search(['hilton','marriott'],env,true),text=search(['hilton','marriott'],env);
   assert.deepEqual(steps(json),[undefined,undefined],step);
   assert.doesNotMatch(text,/Stage:|Account stage|hilton-account|marriott-account/,step);
   for(const canary of canaries)assert.ok(!json.includes(canary)&&!text.includes(canary),canary+' '+step);
  }

  // A label from the account trace: a clean trace labels the failure, a forged trace or stage collapses to no step.
  const traced=(trace:string,stage='')=>({SYNTHETIC_STEP:'',SYNTHETIC_TRACE:trace,SYNTHETIC_STAGE:stage});
  assert.match(search(['hilton'],traced('expired','sdk-pending')),/Stage: initial-expired\nAccount stage: sdk-pending/);
  assert.deepEqual(steps(search(['hilton'],traced('expired','sdk-pending'),true)),['hilton-account-initial-expired-stage-sdk-pending']);
  assert.doesNotMatch(search(['hilton'],traced('canary@example.invalid')),/Stage:|canary/); assert.deepEqual(steps(search(['hilton'],traced('canary@example.invalid'),true)),[undefined]);
  assert.doesNotMatch(search(['hilton'],traced('expired','876543219876')),/Account stage|876543219876/); assert.deepEqual(steps(search(['hilton'],traced('expired','876543219876'),true)),['hilton-account-initial-expired']);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
