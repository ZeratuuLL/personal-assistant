import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {transform} from 'esbuild';
import {chromium} from 'playwright-core';
import {validSessionRequestDiagnostic} from '../src/account-protocol.js';

test('United session diagnostic never accepts arbitrary diagnostic data',()=>{
 const result={headerObserved:true,endpoint:'profile',transport:'ok',identityState:'authenticated',travelers:'one'};
 assert.equal(validSessionRequestDiagnostic(result),true);
 assert.equal(validSessionRequestDiagnostic({...result,header:'PRIVATE'}),false);
 assert.equal(validSessionRequestDiagnostic({...result,headerObserved:false}),false);
 assert.equal(validSessionRequestDiagnostic({...result,endpoint:'https://attacker.example'}),false);
});

test('bounded United session request keeps headers private, scopes captures and restores wrappers',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:40000},async()=>{
 const source=fs.readFileSync(new URL('../src/united-profile-diagnostic.ts',import.meta.url),'utf8').replace('export async function','async function');
 const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();let profileRequests=0,activeMode='';
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.pathname==='/xapi/myunited/User/profile'){
    profileRequests++;assert.equal(request.method(),'GET');assert.equal(request.headers()['x-authorization-api'],'bearer PRIVATE_TOKEN');
    if(activeMode==='http-error')return route.fulfill({status:403,body:'PRIVATE_BODY'});
    if(activeMode==='large')return route.fulfill({contentType:'application/json',body:JSON.stringify({extra:'PRIVATE'.repeat(25000)})});
    if(activeMode==='redirect')return route.fulfill({status:302,headers:{Location:'https://other.example/PRIVATE'},body:''});
    if(activeMode==='hang'){await new Promise(r=>setTimeout(r,4000));await route.fulfill({body:'{}'}).catch(()=>{});return;}
    return route.fulfill({contentType:'application/json',body:JSON.stringify({data:{profile:{Travelers:[{MileagePlusId:'PRIVATE_ACCOUNT'}]}},extra:'PRIVATE_BODY'})});
   }
   if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/public/'))return route.fulfill({contentType:'application/json',body:'{}',headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'}});
   return route.fulfill({contentType:'text/html',body:'<p>Fixture</p>'});
  });
  for(const mode of ['fetch','xhr','other-origin','wrong-path','invalid-header','none','http-error','large','redirect','hang']){
   await page.goto('https://www.united.com/en/us/');profileRequests=0;activeMode=mode;
   const value=await page.evaluate(async({code,mode})=>{
    const before=[window.fetch,XMLHttpRequest.prototype.open,XMLHttpRequest.prototype.send,XMLHttpRequest.prototype.setRequestHeader];
    const diagnostic=(0,eval)(code+';unitedProfileDiagnostic');
    const timer=setTimeout(()=>{
     if(mode==='none')return;
     const url=mode==='other-origin'?'https://other.example/api/auth/validate-token':mode==='wrong-path'?'/public/example':'/api/auth/validate-token';
     if(mode==='xhr'){const xhr=new XMLHttpRequest();xhr.open('GET',url);xhr.setRequestHeader('X-Authorization-api','bearer PRIVATE_TOKEN');xhr.send();}
     else void fetch(url,{headers:{'X-Authorization-api':mode==='invalid-header'?'not-a-bearer':'bearer PRIVATE_TOKEN'}}).catch(()=>{});
    },100);
    const result=await diagnostic();clearTimeout(timer);
    const after=[window.fetch,XMLHttpRequest.prototype.open,XMLHttpRequest.prototype.send,XMLHttpRequest.prototype.setRequestHeader];
    return {result,restored:before.every((fn,i)=>fn===after[i])};
   },{code,mode});
   assert.equal(value.restored,true);assert.equal(validSessionRequestDiagnostic(value.result),true);
   assert.equal(JSON.stringify(value).includes('PRIVATE'),false);
   assert.equal(profileRequests,['fetch','xhr','http-error','large','redirect','hang'].includes(mode)?1:0);
   if(mode==='http-error')assert.equal(value.result.transport,'http-error');
   if(mode==='large')assert.equal(value.result.transport,'parse-error');
   if(mode==='redirect'||mode==='hang')assert.equal(value.result.transport,'network-error');
   assert.equal(value.result.identityState,mode==='fetch'||mode==='xhr'?'authenticated':'unavailable');
  }
 }finally{await browser.close();}
});
