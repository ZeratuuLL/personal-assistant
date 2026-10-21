import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// B1: the real CLI, dispatch, output and diagnostic paths with only the provider reads and the
// account connection replaced. A Hilton or Marriott account step leaves the process (command text
// and JSON, stderr, diagnostic file) only as a complete step of its closed grammar.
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
   // The real labelling function runs on the real auth dispatch; only the account connection and the reads are replaced.
   b.onResolve({filter:/\/providers\/index\.js$/},args=>path.resolve(args.resolveDir,args.path)===path.join(src,'providers/index.js')?{path:'providers',namespace:'fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`import {HotelError} from ${JSON.stringify(path.join(src,'errors.ts'))};
    import {HiltonAccountTrace,labelHiltonAccountError} from ${JSON.stringify(path.join(src,'providers/hilton/account-errors.ts'))};
    export function hotelProvider(source){return {layers:{async search(){throw new HotelError(process.env.SYNTHETIC_CODE,process.env['SYNTHETIC_STEP_'+source]??process.env.SYNTHETIC_STEP);}},account:{async connect(){
     const trace=new HiltonAccountTrace();
     if(process.env.SYNTHETIC_TRACE){trace.beginProof();trace.enter(process.env.SYNTHETIC_TRACE);if(process.env.SYNTHETIC_STAGE)trace.inspected(process.env.SYNTHETIC_STAGE);}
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
  let diagnostic='';
  /** `auth check`: one error line on stderr, then only the diagnostic path line. */
  const auth=(code:string,step:string,trace?:string,stage?:string)=>{
   const child=spawn(['auth','check','--source','hilton','--profile','synthetic'],{SYNTHETIC_CODE:code,SYNTHETIC_STEP:step,SYNTHETIC_TRACE:trace??'',SYNTHETIC_STAGE:stage??''});
   assert.equal(child.status,1,child.stderr);
   const lines=child.stderr.split('\n');
   assert.equal(lines.length,3,child.stderr);
   assert.match(lines[1]!,/^Diagnostic: .+diagnostic\.json$/);
   diagnostic=fs.readFileSync(lines[1]!.slice('Diagnostic: '.length),'utf8');
   return lines[0]!;
  };

  assert.ok(search(['hilton'],{SYNTHETIC_STEP:valid}).includes('SESSION_UNKNOWN: ')&&search(['hilton'],{SYNTHETIC_STEP:valid}).includes(validLines));
  assert.deepEqual(steps(search(['hilton'],{SYNTHETIC_STEP:valid},true)),[valid]);
  assert.match(search(['hilton'],{SYNTHETIC_CODE:'LOGIN_TIMEOUT',SYNTHETIC_STEP:'hilton-account-final-tab-ready-at-tab-wait-code-timeout-document-loading'}),/Stage: final-tab-ready\nMethod: tab\.wait\nError: timeout\nDocument: loading/);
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

  // Auth: stderr and the diagnostic; a clean trace labels the failure, a forged trace or stage collapses to no step.
  assert.equal(auth('SESSION_UNKNOWN',valid),'Hilton SESSION_UNKNOWN: '+JSON.parse(diagnostic).explanation+' '+validLines.split('\n').join('. ')+'.');
  assert.equal(JSON.parse(diagnostic).step,valid);
  for(const step of tampered.slice(0,4)){
   const line=auth('SITE_CHANGED',step);
   assert.doesNotMatch(line,/Stage:|hilton-account/);assert.equal(JSON.parse(diagnostic).step,undefined);
   for(const canary of canaries)assert.ok(!diagnostic.includes(canary)&&!line.includes(canary),canary+' '+step);
  }
  assert.match(auth('SESSION_UNKNOWN','','expired','sdk-pending'),/ Stage: initial-expired\. Account stage: sdk-pending\.$/);
  assert.equal(JSON.parse(diagnostic).step,'hilton-account-initial-expired-stage-sdk-pending');
  assert.doesNotMatch(auth('SESSION_UNKNOWN','','canary@example.invalid'),/Stage:|canary/); assert.equal(JSON.parse(diagnostic).step,undefined);
  assert.doesNotMatch(auth('SESSION_UNKNOWN','','expired','876543219876'),/Account stage|876543219876/); assert.equal(JSON.parse(diagnostic).step,'hilton-account-initial-expired');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
