import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// The real CLI with only the provider reads replaced: they throw the Marriott HotelError whose step
// the environment supplies, labelled from a synthetic account trace when one is given.
test('Marriott account error output prints only a step matching the closed grammar',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'marriott-cli-step-'));
 try{
  const outfile=path.join(root,'cli.mjs'),src=path.resolve('packages/hotel-harness/src');
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'personal-assistant',type:'module'}));
  fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'));
  await build({entryPoints:[path.join(src,'cli.ts')],outfile,bundle:true,platform:'node',format:'esm',external:['playwright-core','ws'],logLevel:'silent',plugins:[{name:'synthetic-provider',setup(b){
   // The real labelling function runs on the real dispatch; only the reads are replaced.
   b.onResolve({filter:/\/providers\/index\.js$/},args=>path.resolve(args.resolveDir,args.path)===path.join(src,'providers/index.js')?{path:'providers',namespace:'fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`import {HotelError} from ${JSON.stringify(path.join(src,'errors.ts'))};
    import {MarriottAccountTrace,labelMarriottAccountError} from ${JSON.stringify(path.join(src,'providers/marriott/errors.ts'))};
    export function hotelProvider(){return {layers:{async search(){
     if(!process.env.SYNTHETIC_TRACE)throw new HotelError(process.env.SYNTHETIC_CODE,process.env.SYNTHETIC_STEP);
     const trace=new MarriottAccountTrace();
     trace.beginProof();trace.enter(process.env.SYNTHETIC_TRACE);if(process.env.SYNTHETIC_MEMBER)trace.fetched(200,'success',process.env.SYNTHETIC_MEMBER);
     throw labelMarriottAccountError(new HotelError(process.env.SYNTHETIC_CODE,process.env.SYNTHETIC_STEP||undefined),trace);}}};}`,loader:'js',resolveDir:path.resolve('.')}));
  }}]});
  const spawn=(args:string[],env:Record<string,string>)=>{
   const home=fs.mkdtempSync(path.join(root,'home-'));
   return spawnSync(process.execPath,[outfile,...args],{encoding:'utf8',timeout:10000,env:{...process.env,HOME:home,TMPDIR:home,SYNTHETIC_TRACE:'',SYNTHETIC_MEMBER:'',...env}});
  };
  /** A failed search: its section in the output (text, or JSON's failure step); nothing on stderr. */
  const search=(code:string,step:string,json=false,trace='',member='')=>{
   const child=spawn(['search','--source','marriott','--profile','synthetic','--destination','Tampa, FL','--check-in','2099-11-04','--check-out','2099-11-06','--adults','2',...json?['--json']:[]],{SYNTHETIC_CODE:code,SYNTHETIC_STEP:step,SYNTHETIC_TRACE:trace,SYNTHETIC_MEMBER:member});
   assert.equal(child.status,1,child.stderr);assert.equal(child.stderr,'');
   return json?JSON.parse(child.stdout).sections[0].failure.step:child.stdout;
  };
  assert.match(search('HOTEL_SEARCH_TIMEOUT','marriott-account-home-ready-code-timeout'),/HOTEL_SEARCH_TIMEOUT: .*\nStage: home-ready\nError: timeout\n/);
  assert.match(search('HOTEL_SEARCH_TIMEOUT','marriott-account-human-wait-code-timeout-http-2xx-identity-other-member-absent'),/Stage: human-wait\nError: timeout\nHTTP: 2xx\nIdentity status: other\nMember class: absent\n/);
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
  // A label from the account trace: a clean one is kept; a tampered trace collapses to no step; no value reaches the output.
  assert.match(search('HOTEL_SEARCH_TIMEOUT','',false,'identity-1'),/Stage: identity-1\nError: timeout\n/);
  assert.equal(search('HOTEL_SEARCH_TIMEOUT','',true,'identity-1'),'marriott-account-identity-1-code-timeout');
  assert.doesNotMatch(search('HOTEL_SEARCH_TIMEOUT','',false,'identity-1','123456789'),/Member|123456789/);
  assert.equal(search('HOTEL_SEARCH_TIMEOUT','',true,'identity-1','123456789'),'marriott-account-identity-1-code-timeout-http-2xx-identity-success');
  assert.doesNotMatch(search('HOTEL_SEARCH_TIMEOUT','',false,'canary@example.invalid'),/Stage:|canary/);
  assert.equal(search('HOTEL_SEARCH_TIMEOUT','',true,'canary@example.invalid'),undefined);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
