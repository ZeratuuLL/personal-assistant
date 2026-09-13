import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright-core';
import {install,repositoryRoot} from '../src/install.js';
import {commonConfigFixture,flightConfigFixture} from './session-fixtures.js';

test('packaged extension serves resource and authorization commands without reload or provider navigation',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:240000},async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'extension-browser-test-'));
  const repo=repositoryRoot();const state=path.join(root,'state');
  const prepared=await install(state);
  let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
  let child:ReturnType<typeof spawn>|undefined;
  try{
   const executable=process.env.FLIGHT_TEST_CHROME??chromium.executablePath();
   assert.ok(fs.existsSync(executable),'Install the matching Playwright Chromium or set FLIGHT_TEST_CHROME to Chrome for Testing.');
   context=await chromium.launchPersistentContext(path.join(root,'chrome'),{
    executablePath:executable,headless:true,
    ignoreDefaultArgs:['--disable-extensions'],args:[`--disable-extensions-except=${prepared.extension}`,`--load-extension=${prepared.extension}`],
   });
   let requests=0,authorizations=0;const unexpected:string[]=[];
   await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin==='https://signin.delta.com' && url.pathname==='/as/authorization.oauth2'){
     requests++;authorizations++;
     if(route.request().method()!=='GET'||url.searchParams.get('v')!=='4L'||url.searchParams.has('prompt')||url.searchParams.has('redirect_uri'))unexpected.push('invalid authorization request');
     await route.fulfill({contentType:'application/json',body:JSON.stringify(authorizations===1?
       {status:'DEVICE_PROFILE_REQUIRED',id:'SECRET_SENTINEL'}:{status:'COMPLETED',authorizeResponse:{code:'SECRET_SENTINEL'}})});return;
    }
    if(url.origin!=='https://www.delta.com'){unexpected.push(url.origin+url.pathname);await route.abort();return;}
    if(url.pathname==='/skymiles/login'){requests++;await route.fulfill({contentType:'text/html',body:'<input id="userId-input"><input id="password-input">'});}
    else if(url.pathname==='/content/dam/delta-applications/idp/idp-config.json'){requests++;await route.fulfill({contentType:'application/json',body:'{"fixture":true}'});}
    else if(url.pathname==='/content/dam/delta-applications/login/auth-config.json'){requests++;await route.fulfill({contentType:'application/json',body:JSON.stringify(commonConfigFixture)});}
    else if(url.pathname==='/content/www/en_US/config/sfaf-config-v4.commonconfig.json'){requests++;await route.fulfill({contentType:'application/json',body:JSON.stringify(flightConfigFixture)});}
    else {unexpected.push(url.origin+url.pathname);await route.abort();}
   });
   const pageCount=context.pages().length;
   for(const [kind,profile] of [['check','account_a'],['check','account_b'],['probe-session','account_a'],['probe-session','account_b']] as const){
    const result=await new Promise<{code:number|null;output:string}>((resolve,reject)=>{
     let output='';child=spawn(process.execPath,['--import','tsx','packages/browser-extension/src/cli.ts',kind,'--source','delta','--profile',profile!,'--state-dir',state],{cwd:repo,stdio:['ignore','pipe','pipe']});
     const timer=setTimeout(()=>{child?.kill('SIGTERM');reject(Error('CLI did not finish'));},125000);
     const collect=(chunk:Buffer)=>{output+=chunk.toString();if(output.length>10000){child?.kill('SIGTERM');reject(Error('Unexpected output size'));}};
     child.stdout!.on('data',collect);child.stderr!.on('data',collect);
     child.once('error',error=>{clearTimeout(timer);reject(error);});
     child.once('close',code=>{clearTimeout(timer);child=undefined;resolve({code,output});});
    });
    assert.equal(result.code,0,result.output);
    assert.match(result.output,new RegExp(profile!));assert.match(result.output,/Authentication unverified/);assert.ok(!result.output.includes('SECRET_SENTINEL'));
    if(kind==='check'){assert.match(result.output,/static form markers present/);assert.match(result.output,/1 top-level key/);}
    else assert.match(result.output,authorizations===1?/DEVICE_PROFILE_REQUIRED/:/issued and discarded/);
    assert.equal(context.pages().length,pageCount);
   }
   assert.equal(requests,10);assert.equal(authorizations,2);assert.deepEqual(unexpected,[]);
  }finally{child?.kill('SIGTERM');await context?.close();fs.rmSync(root,{recursive:true,force:true});}
 });
