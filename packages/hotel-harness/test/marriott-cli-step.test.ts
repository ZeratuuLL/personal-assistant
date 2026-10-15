import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// The real CLI error path with only the search engine replaced: it throws the
// Marriott HotelError whose step the environment supplies.
test('Marriott account error output prints only a step matching the closed grammar',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'marriott-cli-step-'));
 try{
  const outfile=path.join(root,'cli.mjs'),src=path.resolve('packages/hotel-harness/src');
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'personal-assistant',type:'module'}));
  fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'));
  await build({entryPoints:[path.join(src,'cli.ts')],outfile,bundle:true,platform:'node',format:'esm',external:['playwright-core','ws'],logLevel:'silent',plugins:[{name:'synthetic-search',setup(b){
   b.onResolve({filter:/\/search\.js$/},args=>path.resolve(args.resolveDir,args.path)===path.join(src,'search.js')?{path:'search',namespace:'fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`import {HotelError} from ${JSON.stringify(path.join(src,'errors.ts'))};
    export async function searchHotels(){throw new HotelError(process.env.SYNTHETIC_CODE,process.env.SYNTHETIC_STEP);}
    export function hotelJSON(){} export function renderHotels(){} export function renderScanCoverage(){return '';} export function hotelQuoteCapture(){return '';}`,loader:'js',resolveDir:path.resolve('.')}));
  },},{name:'synthetic-auth',setup(b){
   // The real labelling function runs on the real auth dispatch; only the account connection is replaced.
   b.onResolve({filter:/\/providers\/index\.js$/},args=>path.resolve(args.resolveDir,args.path)===path.join(src,'providers/index.js')?{path:'providers',namespace:'auth-fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'auth-fixture'},()=>({contents:`import {HotelError} from ${JSON.stringify(path.join(src,'errors.ts'))};
    import {MarriottAccountTrace,labelMarriottAccountError} from ${JSON.stringify(path.join(src,'providers/marriott/errors.ts'))};
    export function hotelProvider(){return {capabilities:{payments:[]},account:{async connect(){
     const trace=new MarriottAccountTrace();
     if(process.env.SYNTHETIC_TRACE){trace.beginProof();trace.enter(process.env.SYNTHETIC_TRACE);if(process.env.SYNTHETIC_MEMBER)trace.fetched(200,'success',process.env.SYNTHETIC_MEMBER);}
     throw labelMarriottAccountError(new HotelError(process.env.SYNTHETIC_CODE,process.env.SYNTHETIC_STEP||undefined),trace);}}};}`,loader:'js',resolveDir:path.resolve('.')}));
  }}]});
  let diagnostic='';
  const run=(code:string,step:string,auth?:{trace?:string;member?:string})=>{
   const home=fs.mkdtempSync(path.join(root,'home-'));
   const child=spawnSync(process.execPath,auth?[outfile,'auth','check','--source','marriott','--profile','synthetic']:[outfile,'search','--source','marriott','--profile','synthetic','--destination','Tampa, FL','--check-in','2099-11-04','--check-out','2099-11-06','--adults','2'],{encoding:'utf8',timeout:10000,env:{...process.env,HOME:home,TMPDIR:home,SYNTHETIC_CODE:code,SYNTHETIC_STEP:step,SYNTHETIC_TRACE:auth?.trace??'',SYNTHETIC_MEMBER:auth?.member??''}});
   assert.equal(child.status,1,child.stderr);
   // The whole stderr: one error line, then only the diagnostic path line.
   const lines=child.stderr.split('\n');
   assert.equal(lines.length,3,child.stderr);
   assert.match(lines[1]!,/^Diagnostic: \S+diagnostic\.json$/);
   assert.equal(lines[2],'');
   diagnostic=fs.readFileSync(lines[1]!.slice('Diagnostic: '.length),'utf8');
   return lines[0]!;
  };
  assert.match(run('LOGIN_TIMEOUT','marriott-account-home-ready-code-timeout'),/^Marriott LOGIN_TIMEOUT: .* Stage: home-ready\. Error: timeout\.$/);
  assert.match(run('LOGIN_TIMEOUT','marriott-account-human-wait-code-timeout-http-2xx-identity-other-member-absent'),/ Stage: human-wait\. Error: timeout\. HTTP: 2xx\. Identity status: other\. Member class: absent\.$/);
  assert.match(run('ACCESS_DENIED','marriott-account-reproof-identity-2-at-fetch-read-http-4xx'),/ Stage: reproof-identity-2\. Method: fetch\.read\. HTTP: 4xx\.$/);
  const tampered=['marriott-account-identity-1-code-secret','marriott-account-identity-1-member-123456789','marriott-account-identity-1-code-timeout-Tampa','marriott-account-identity-1-code-https://x',
   'marriott-account-identity-1-identity-success@example.test','https://example.invalid/PrivateHotel?destination=CanaryCity&id=8675309','marriott-account-identity-1\nInjected: CanaryCity',
   'marriott-account-identity-1-http-https://example.invalid/PrivateHotel?id=8675309','marriott-account\nInjected: CanaryCity','marriott-account secret-canary','marriott-accountsecret'];
  // Even the code that appends a raw step elsewhere never prints a Marriott account step.
  // (Marriott search destination ambiguity prints its own raw step; that existing behaviour is search-owned.)
  for(const code of ['SITE_CHANGED','LOGIN_TIMEOUT','DESTINATION_AMBIGUOUS'])for(const step of tampered.filter(value=>code!=='DESTINATION_AMBIGUOUS'||value.startsWith('marriott-account')))
   assert.doesNotMatch(run(code,step),/Stage:|Method:|Error:|HTTP:|Identity|Member|secret|Tampa|https:|example|PrivateHotel|CanaryCity|8675309|Injected|123456789/,code+' '+step);
  assert.doesNotMatch(run('DESTINATION_AMBIGUOUS','marriott-account-identity-1-http-2xx'),/marriott-account/);
 // The diagnostic file is a sink too: a malformed Marriott account step is never retained there.
  const canaries=['canary@example.invalid','\\n','\\u2028','https:','8675309','secret','123456789'];
  const valid='marriott-account-identity-1-at-fetch-read-code-network-error-http-none';
  assert.equal(JSON.parse((run('SESSION_UNKNOWN',valid),diagnostic)).step,valid);
  for(const step of ['marriott-account-identity-1\n-canary@example.invalid','marriott-account-identity-1\u2028secret','marriott-account-identity-1-code-https://x/8675309','marriott-account-human-wait-member-123456789','marriott-account-'+'x'.repeat(5000),'marriott-account\n-canary@example.invalid','marriott-account secret'])
   for(const auth of [undefined,{}]){
    const line=run('LOGIN_TIMEOUT',step,auth);
    assert.equal(JSON.parse(diagnostic).step,undefined,step);
    for(const canary of canaries)assert.ok(!diagnostic.includes(canary)&&!line.includes(canary),canary);
   }
  // Auth: a clean label is kept; a tampered trace collapses to no step; no value reaches stderr or the diagnostic.
  const labelled=run('LOGIN_TIMEOUT','',{trace:'identity-1'});
  assert.match(labelled,/ Stage: identity-1\. Error: timeout\.$/);
  assert.equal(JSON.parse(diagnostic).step,'marriott-account-identity-1-code-timeout');
  const member=run('LOGIN_TIMEOUT','',{trace:'identity-1',member:'123456789'});
  assert.doesNotMatch(member,/Member|123456789/);
  assert.equal(JSON.parse(diagnostic).step,'marriott-account-identity-1-code-timeout-http-2xx-identity-success');
  const forged=run('LOGIN_TIMEOUT','',{trace:'canary@example.invalid'});
  assert.doesNotMatch(forged,/Stage:|canary/);
  assert.equal(JSON.parse(diagnostic).step,undefined);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
