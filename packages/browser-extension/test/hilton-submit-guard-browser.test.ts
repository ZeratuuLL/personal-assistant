import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';
import {chromium,type Browser,type Page} from 'playwright-core';

// Opt-in real-browser fixture (HOTEL_BROWSER_TEST=1). It launches a fresh,
// temporary Chrome profile and serves a synthetic login page for the fixed
// Hilton URL through request interception: no network, provider, credential,
// extension or personal browser state is used. Field values are synthetic.
// Proves only real-DOM invariants of the v12 scoped submit guard; it cannot
// prove React's or Hilton's handler behavior.
const enabled=process.env.HOTEL_BROWSER_TEST==='1';
const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const loginUrl='https://www.hilton.com/en/hilton-honors/login/';
const loginApi='https://www.hilton.com/en/auth2/api/guest/login/synthetic/';
const html=`<!doctype html><html><head><title>Hilton Honors Login</title></head><body>
<form><input type="text" name="username"><input type="password" name="password"><button type="submit">Sign In</button></form></body></html>`;

function serialized(){
 const {code}=transformSync(fs.readFileSync(new URL('../src/hotel/providers/hilton/recovery-page.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120',keepNames:false});
 const context=vm.createContext({module:{exports:{}},exports:{}});vm.runInContext(code,context);
 return vm.runInContext('module.exports.hiltonRecoverySubmit.toString()',context) as string;
}
type Scenario='none'|'prevent-and-request'|'stop'|'stop-immediate'|'throw'|'earlier-capture-residual';
async function scenario(browser:Browser,kind:Scenario){
 const context=await browser.newContext(),page:Page=await context.newPage();
 const counts={native:0,login:0};
 await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(request.isNavigationRequest()&&url.origin+url.pathname===loginUrl&&!url.search&&request.method()==='GET')return route.fulfill({status:200,contentType:'text/html',body:html});
  // Any other navigation to the form action is a native submission. Count only; never read values.
  if(request.isNavigationRequest()){counts.native++;return route.fulfill({status:204,body:''});}
  if(request.url()===loginApi&&request.method()==='POST'){counts.login++;return route.fulfill({status:200,contentType:'application/json',body:'{}'});}
  return route.abort();
 });
 await page.goto(loginUrl);
 await page.fill('input[name="username"]','synthetic-user');await page.fill('input[name="password"]','synthetic-pass');
 await page.evaluate(({kind,loginApi})=>{
  const form=document.querySelector('form')!;
  // The React-like handler presence that readiness requires.
  Object.defineProperty(form,'__reactProps$synthetic',{value:{onSubmit(){}},enumerable:true});
  (window as unknown as {formdata:number}).formdata=0;form.addEventListener('formdata',()=>{(window as unknown as {formdata:number}).formdata++;});
  if(kind==='earlier-capture-residual')window.addEventListener('submit',event=>event.stopImmediatePropagation(),true);
  form.addEventListener('submit',event=>{
   if(kind==='prevent-and-request'){event.preventDefault();void fetch(loginApi,{method:'POST',body:'{}'});}
   if(kind==='stop')event.stopPropagation();
   if(kind==='stop-immediate')event.stopImmediatePropagation();
   if(kind==='throw')throw new Error('synthetic handler failure');
  });
 },{kind,loginApi});
 const ready=await page.evaluate(`(${serialized()})('check')`);
 const result=await page.evaluate(`(${serialized()})('submit')`);
 await page.waitForTimeout(500);
 const formdata=await page.evaluate(()=>(window as unknown as {formdata:number}).formdata);
 const url=page.url();await context.close();
 return {ready,result,formdata,url,...counts};
}

test('v12 scoped guard in real Chrome: handlers run, native submission is cancelled, residual is documented',{skip:!enabled,timeout:120000},async()=>{
 const browser=await chromium.launch({executablePath:chrome,headless:true});
 try{
  for(const kind of ['none','prevent-and-request','stop','stop-immediate'] as const){
   const r=await scenario(browser,kind);
   assert.equal(r.ready,'ready',kind);assert.equal(r.result,'submit-dispatched',kind);
   assert.equal(r.native,0,kind);assert.equal(r.formdata,0,kind);assert.equal(r.url,loginUrl,kind);
   assert.equal(r.login,kind==='prevent-and-request'?1:0,kind);
  }
  // A real listener exception is reported to window `error` during the click.
  const thrown=await scenario(browser,'throw');assert.equal(thrown.result,'submit-dispatched-error');assert.equal(thrown.native,0);
  // Residual, asserted rather than hidden: an earlier window-capture listener
  // that stops immediate propagation prevents the guard from seeing the event.
  const residual=await scenario(browser,'earlier-capture-residual');assert.equal(residual.result,'submit-not-reached');assert.equal(residual.native,1);
 }finally{await browser.close();}
});
