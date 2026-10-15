import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// B1: the real CLI error, comparison and diagnostic paths with only the search engine and the
// account connection replaced. A Hilton or Marriott account step leaves the process (stderr,
// comparison text and JSON, diagnostic file) only as a complete step of its closed grammar.
const canaries=['canary@example.invalid','\\n','\\u2028','https:','8675309','876543219876','secret','Tampa','Injected','PrivateHotel'];
const tampered=['hilton-account-initial-expired\nInjected: canary@example.invalid','hilton-account-initial-expired secret','hilton-account-initial-expired-code-https://www.hilton.com/x?id=8675309',
 'hilton-account-initial-expired-stage-876543219876','hilton-account-initial-expired-polls-8675309','hilton-account-initial-expired-code-timeout-Tampa','hilton-account-sdk-missing','hilton-account',
 'hilton-account-'+'x'.repeat(5000),'hilton-account\nInjected: canary@example.invalid','hilton-account secret-canary','hilton-accountsecret','hilton-account\u2028Injected','hilton-account-initial-expired-at-secret-method','hilton-account-initial-expired-document-PrivateHotel'];
const valid='hilton-account-initial-expired-stage-sdk-missing-document-complete-polls-3';
const validLines=' Stage: initial-expired. Account stage: sdk-missing. Document: complete. Polls: 3.';

test('Hilton account steps reach stderr, comparison output and the diagnostic only through the closed grammar',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hilton-cli-step-'));
 try{
  const outfile=path.join(root,'cli.mjs'),src=path.resolve('packages/hotel-harness/src');
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'personal-assistant',type:'module'}));
  fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'));
  await build({entryPoints:[path.join(src,'cli.ts')],outfile,bundle:true,platform:'node',format:'esm',external:['playwright-core','ws'],logLevel:'silent',plugins:[{name:'synthetic-search',setup(b){
   b.onResolve({filter:/\/search\.js$/},args=>path.resolve(args.resolveDir,args.path)===path.join(src,'search.js')?{path:'search',namespace:'fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`import {HotelError} from ${JSON.stringify(path.join(src,'errors.ts'))};
    export async function searchHotels(query){throw new HotelError(process.env.SYNTHETIC_CODE,process.env['SYNTHETIC_STEP_'+query.source]??process.env.SYNTHETIC_STEP);}
    export function hotelJSON(){} export function renderHotels(){} export function renderScanCoverage(){return '';} export function hotelQuoteCapture(){return '';}`,loader:'js',resolveDir:path.resolve('.')}));
  },},{name:'synthetic-auth',setup(b){
   // The real labelling function runs on the real auth dispatch; only the account connection is replaced.
   b.onResolve({filter:/\/providers\/index\.js$/},args=>path.resolve(args.resolveDir,args.path)===path.join(src,'providers/index.js')?{path:'providers',namespace:'auth-fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'auth-fixture'},()=>({contents:`import {HotelError} from ${JSON.stringify(path.join(src,'errors.ts'))};
    import {HiltonAccountTrace,labelHiltonAccountError} from ${JSON.stringify(path.join(src,'providers/hilton/account-errors.ts'))};
    export function hotelProvider(source){return {source,capabilities:{payments:['cash','points'],currency:'requested'},account:{async connect(){
     const trace=new HiltonAccountTrace();
     if(process.env.SYNTHETIC_TRACE){trace.beginProof();trace.enter(process.env.SYNTHETIC_TRACE);if(process.env.SYNTHETIC_STAGE)trace.inspected(process.env.SYNTHETIC_STAGE);}
     throw labelHiltonAccountError(new HotelError(process.env.SYNTHETIC_CODE,process.env.SYNTHETIC_STEP||undefined),trace);}}};}`,loader:'js',resolveDir:path.resolve('.')}));
  }}]});
  let diagnostic='';
  const spawn=(args:string[],env:Record<string,string>)=>{
   const home=fs.mkdtempSync(path.join(root,'home-'));
   return spawnSync(process.execPath,[outfile,...args],{encoding:'utf8',timeout:10000,env:{...process.env,HOME:home,TMPDIR:home,SYNTHETIC_CODE:'SESSION_UNKNOWN',SYNTHETIC_STEP:'',SYNTHETIC_TRACE:'',SYNTHETIC_STAGE:'',...env}});
  };
  const stay=['--destination','Miami, FL','--check-in','2099-11-04','--check-out','2099-11-06','--adults','2'];
  const run=(code:string,step:string,auth?:{trace?:string;stage?:string})=>{
   const child=spawn(auth?['auth','check','--source','hilton','--profile','synthetic']:['search','--source','hilton','--profile','synthetic',...stay],{SYNTHETIC_CODE:code,SYNTHETIC_STEP:step,SYNTHETIC_TRACE:auth?.trace??'',SYNTHETIC_STAGE:auth?.stage??''});
   assert.equal(child.status,1,child.stderr);
   // The whole stderr: one error line, then only the diagnostic path line.
   const lines=child.stderr.split('\n');
   assert.equal(lines.length,3,child.stderr);
   assert.match(lines[1]!,/^Diagnostic: \S+diagnostic\.json$/);
   diagnostic=fs.readFileSync(lines[1]!.slice('Diagnostic: '.length),'utf8');
   return lines[0]!;
  };
  assert.equal(run('SESSION_UNKNOWN',valid),'Hilton SESSION_UNKNOWN: '+JSON.parse(diagnostic).explanation+validLines);
  assert.equal(JSON.parse(diagnostic).step,valid);
  assert.match(run('LOGIN_TIMEOUT','hilton-account-final-tab-ready-at-tab-wait-code-timeout-document-loading'),/ Stage: final-tab-ready\. Method: tab\.wait\. Error: timeout\. Document: loading\.$/);
  for(const code of ['SESSION_UNKNOWN','SITE_CHANGED','DESTINATION_AMBIGUOUS'])for(const step of tampered){
   const line=run(code,step);
   assert.doesNotMatch(line,/Stage:|Method:|Account stage|Document:|Polls:|hilton-account/,code+' '+step);
   assert.equal(JSON.parse(diagnostic).step,undefined,step);
   for(const canary of canaries)assert.ok(!diagnostic.includes(canary)&&!line.includes(canary),canary+' '+step);
  }
  // A foreign Hilton step is unchanged: not printed, kept in the diagnostic as before.
  const pricing='hilton-pricing-hotel-1-reads-3-at-fetch-rooms-code-network-error';
  assert.doesNotMatch(run('SITE_CHANGED',pricing),/Stage:|hilton-pricing/);
  assert.equal(JSON.parse(diagnostic).step,pricing);
  // B2-C: a stopped search keeps its stop class and rooms step; it is never printed as an account stage.
  for(const [code,stop] of [['LOGIN_CANCELLED','cancelled'],['HOTEL_SEARCH_TIMEOUT','timeout']] as const){
   const step=`hilton-pricing-hotel-1-reads-3-at-rooms-configuration-code-${stop}`,line=run(code,step);
   assert.ok(line.startsWith(`Hilton ${code}: `),line);
   assert.doesNotMatch(line,/Stage:|Method:|hilton-account|hilton-pricing/);
   assert.equal(JSON.parse(diagnostic).code,code); assert.equal(JSON.parse(diagnostic).step,step);
  }
  for(const step of ['hilton-pricing-hotel-1-reads-3-at-rooms-configuration-code-cancelled\nInjected: canary@example.invalid','hilton-pricing-hotel-1-reads-3-at-https://www.hilton.com/x?id=8675309','hilton-pricing-hotel-1-reads-3-at-rooms-configuration-code-cancelled-Tampa']){
   const line=run('LOGIN_CANCELLED',step);
   assert.doesNotMatch(line,/Stage:|Step:|hilton-pricing/,step);
   for(const canary of canaries)assert.ok(!line.includes(canary),canary+' '+step);
  }
  // Auth: a clean trace labels the failure; a forged trace or stage collapses to no step.
  assert.match(run('SESSION_UNKNOWN','',{trace:'expired',stage:'sdk-pending'}),/ Stage: initial-expired\. Account stage: sdk-pending\.$/);
  assert.equal(JSON.parse(diagnostic).step,'hilton-account-initial-expired-stage-sdk-pending');
  const forged=run('SESSION_UNKNOWN','',{trace:'canary@example.invalid'});
  assert.doesNotMatch(forged,/Stage:|canary/); assert.equal(JSON.parse(diagnostic).step,undefined);
  const member=run('SESSION_UNKNOWN','',{trace:'expired',stage:'876543219876'});
  assert.doesNotMatch(member,/Account stage|876543219876/); assert.equal(JSON.parse(diagnostic).step,'hilton-account-initial-expired');

  // Comparison: JSON keeps only grammar steps (foreign steps unchanged); text prints only their lines.
  const compare=(json:boolean,hilton:string,marriott:string)=>{
   const child=spawn(['compare','--source','hilton','--source','marriott','--profile','synthetic',...stay,'--payments','cash',...json?['--json']:[]],{SYNTHETIC_STEP_hilton:hilton,SYNTHETIC_STEP_marriott:marriott});
   assert.equal(child.status,1,child.stderr);
   assert.equal(child.stderr,'');
   return child.stdout;
  };
  const marriottValid='marriott-account-reproof-identity-1-at-fetch-read-code-network-error-http-none';
  const out=JSON.parse(compare(true,valid,marriottValid));
  assert.deepEqual(out.outcomes.map((outcome:any)=>outcome.error.step),[valid,marriottValid]);
  const text=compare(false,valid,marriottValid);
  assert.ok(text.includes('Stage: initial-expired\nAccount stage: sdk-missing\nDocument: complete\nPolls: 3'),text);
  assert.ok(text.includes('Stage: reproof-identity-1\nMethod: fetch.read\nError: network-error\nHTTP: none'),text);
  assert.deepEqual(JSON.parse(compare(true,pricing,'marriott-public-site-changed:stage=price-read')).outcomes.map((outcome:any)=>outcome.error.step),[pricing,'marriott-public-site-changed:stage=price-read']);
  // B2-C: the comparison keeps the stop step in JSON and prints it only through the pricing grammar.
  const stopped='hilton-pricing-hotel-1-reads-3-at-rooms-configuration-code-cancelled';
  assert.deepEqual(JSON.parse(compare(true,stopped,marriottValid)).outcomes.map((outcome:any)=>outcome.error.step),[stopped,marriottValid]);
  const stoppedText=compare(false,stopped,marriottValid);
  assert.ok(stoppedText.includes('Stage: pricing\nStep: '+stopped),stoppedText);
  const malformed=compare(false,stopped+'-https://www.hilton.com/x?id=8675309',marriottValid);
  assert.ok(!malformed.includes('Step: ')&&!malformed.includes('8675309'),malformed);
  for(const step of tampered){
   const marriottStep='marriott-account'+step.slice('hilton-account'.length);
   const json=compare(true,step,marriottStep);
   assert.deepEqual(JSON.parse(json).outcomes.map((outcome:any)=>outcome.error.step),[undefined,undefined],step);
   const plain=compare(false,step,marriottStep);
   assert.doesNotMatch(plain,/Stage:|Account stage|hilton-account|marriott-account/,step);
   for(const canary of canaries)assert.ok(!json.includes(canary)&&!plain.includes(canary),canary+' '+step);
  }
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
