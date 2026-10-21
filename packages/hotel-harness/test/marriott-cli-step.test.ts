import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// The real CLI with only the provider reads and the account connection replaced: they throw the
// Marriott HotelError whose step the environment supplies.
test('Marriott account error output prints only a step matching the closed grammar',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'marriott-cli-step-'));
 try{
  const outfile=path.join(root,'cli.mjs'),src=path.resolve('packages/hotel-harness/src');
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'personal-assistant',type:'module'}));
  fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'));
  await build({entryPoints:[path.join(src,'cli.ts')],outfile,bundle:true,platform:'node',format:'esm',external:['playwright-core','ws'],logLevel:'silent',plugins:[{name:'synthetic-provider',setup(b){
   // The real labelling function runs on the real auth dispatch; only the account connection and the reads are replaced.
   b.onResolve({filter:/\/providers\/index\.js$/},args=>path.resolve(args.resolveDir,args.path)===path.join(src,'providers/index.js')?{path:'providers',namespace:'fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`import {HotelError} from ${JSON.stringify(path.join(src,'errors.ts'))};
    import {MarriottAccountTrace,labelMarriottAccountError} from ${JSON.stringify(path.join(src,'providers/marriott/errors.ts'))};
    export function hotelProvider(){return {layers:{async search(){throw new HotelError(process.env.SYNTHETIC_CODE,process.env.SYNTHETIC_STEP);}},account:{async connect(){
     const trace=new MarriottAccountTrace();
     if(process.env.SYNTHETIC_TRACE){trace.beginProof();trace.enter(process.env.SYNTHETIC_TRACE);if(process.env.SYNTHETIC_MEMBER)trace.fetched(200,'success',process.env.SYNTHETIC_MEMBER);}
     throw labelMarriottAccountError(new HotelError(process.env.SYNTHETIC_CODE,process.env.SYNTHETIC_STEP||undefined),trace);}}};}`,loader:'js',resolveDir:path.resolve('.')}));
  }}]});
  let diagnostic='';
  const spawn=(args:string[],env:Record<string,string>)=>{
   const home=fs.mkdtempSync(path.join(root,'home-'));
   return spawnSync(process.execPath,[outfile,...args],{encoding:'utf8',timeout:10000,env:{...process.env,HOME:home,TMPDIR:home,SYNTHETIC_TRACE:'',SYNTHETIC_MEMBER:'',...env}});
  };
  /** A failed search: its section in the output (text, or JSON's failure step); nothing on stderr. */
  const search=(code:string,step:string,json=false)=>{
   const child=spawn(['search','--source','marriott','--profile','synthetic','--destination','Tampa, FL','--check-in','2099-11-04','--check-out','2099-11-06','--adults','2',...json?['--json']:[]],{SYNTHETIC_CODE:code,SYNTHETIC_STEP:step});
   assert.equal(child.status,1,child.stderr);assert.equal(child.stderr,'');
   return json?JSON.parse(child.stdout).sections[0].failure.step:child.stdout;
  };
  /** `auth check`: one error line on stderr, then only the diagnostic path line. */
  const auth=(code:string,step:string,trace='',member='')=>{
   const child=spawn(['auth','check','--source','marriott','--profile','synthetic'],{SYNTHETIC_CODE:code,SYNTHETIC_STEP:step,SYNTHETIC_TRACE:trace,SYNTHETIC_MEMBER:member});
   assert.equal(child.status,1,child.stderr);
   const lines=child.stderr.split('\n');
   assert.equal(lines.length,3,child.stderr);
   assert.match(lines[1]!,/^Diagnostic: .+diagnostic\.json$/);
   assert.equal(lines[2],'');
   diagnostic=fs.readFileSync(lines[1]!.slice('Diagnostic: '.length),'utf8');
   return lines[0]!;
  };
  assert.match(search('LOGIN_TIMEOUT','marriott-account-home-ready-code-timeout'),/LOGIN_TIMEOUT: .*\nStage: home-ready\nError: timeout\n/);
  assert.match(search('LOGIN_TIMEOUT','marriott-account-human-wait-code-timeout-http-2xx-identity-other-member-absent'),/Stage: human-wait\nError: timeout\nHTTP: 2xx\nIdentity status: other\nMember class: absent\n/);
  assert.match(search('ACCESS_DENIED','marriott-account-reproof-identity-2-at-fetch-read-http-4xx'),/Stage: reproof-identity-2\nMethod: fetch\.read\nHTTP: 4xx\n/);
  assert.match(search('SITE_CHANGED','marriott-public-site-changed:stage=direct-settle'),/SITE_CHANGED: .*\nStage: direct-settle\n/);
  const tampered=['marriott-account-identity-1-code-secret','marriott-account-identity-1-member-123456789','marriott-account-identity-1-code-timeout-Tampa','marriott-account-identity-1-code-https://x',
   'marriott-account-identity-1-identity-success@example.test','https://example.invalid/PrivateHotel?destination=CanaryCity&id=8675309','marriott-account-identity-1\nInjected: CanaryCity',
   'marriott-account-identity-1-http-https://example.invalid/PrivateHotel?id=8675309','marriott-account\nInjected: CanaryCity','marriott-account secret-canary','marriott-accountsecret','marriott-public-site-changed:stage=secret'];
  for(const step of tampered)
   assert.doesNotMatch(search('SITE_CHANGED',step),/Stage:|Method:|Error:|HTTP:|Identity|Member|secret|Tampa|https:|example|PrivateHotel|CanaryCity|8675309|Injected|123456789/,step);
  const valid='marriott-account-identity-1-at-fetch-read-code-network-error-http-none';
  assert.equal(search('SESSION_UNKNOWN',valid,true),valid);
  for(const step of tampered.filter(step=>step.startsWith('marriott-account')))assert.equal(search('SESSION_UNKNOWN',step,true),undefined,step);
  // The diagnostic file is a sink too: a malformed Marriott account step is never retained there.
  const canaries=['canary@example.invalid','\\n','\\u2028','https:','8675309','secret','123456789'];
  assert.match(auth('LOGIN_TIMEOUT','marriott-account-home-ready-code-timeout'),/^Marriott LOGIN_TIMEOUT: .* Stage: home-ready\. Error: timeout\.$/);
  for(const step of ['marriott-account-identity-1\n-canary@example.invalid','marriott-account-identity-1-code-https://x/8675309','marriott-account-human-wait-member-123456789','marriott-account-'+'x'.repeat(5000),'marriott-account secret']){
   const line=auth('LOGIN_TIMEOUT',step);
   assert.equal(JSON.parse(diagnostic).step,undefined,step);
   for(const canary of canaries)assert.ok(!diagnostic.includes(canary)&&!line.includes(canary),canary);
  }
  // Auth: a clean label is kept; a tampered trace collapses to no step; no value reaches stderr or the diagnostic.
  assert.match(auth('LOGIN_TIMEOUT','','identity-1'),/ Stage: identity-1\. Error: timeout\.$/);
  assert.equal(JSON.parse(diagnostic).step,'marriott-account-identity-1-code-timeout');
  assert.doesNotMatch(auth('LOGIN_TIMEOUT','','identity-1','123456789'),/Member|123456789/);
  assert.equal(JSON.parse(diagnostic).step,'marriott-account-identity-1-code-timeout-http-2xx-identity-success');
  assert.doesNotMatch(auth('LOGIN_TIMEOUT','','canary@example.invalid'),/Stage:|canary/);
  assert.equal(JSON.parse(diagnostic).step,undefined);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
