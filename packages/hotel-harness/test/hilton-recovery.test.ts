import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {recoverHiltonOnPage,hiltonLoginForm} from '../../credential-worker/src/hilton-recovery.js';
import {readHiltonIdentity,hiltonSessionState,hiltonLoginURL} from '../src/hilton-session.js';

test('Hilton recovery confirms a fresh SDK after one accepted password; MFA, mismatches and unsafe forms fail safely',
 {skip:process.env.HOTEL_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
 try{
  const context=await browser.newContext();let submissions=0,loaded=0,mode='accepted',signedIn=false;
  await context.route('https://www.hilton.com/**',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname==='/en/auth2/api/guest/login/honors/'){
    submissions++;if(mode==='denied'){await route.fulfill({status:403,body:'Access Denied'});return;}if(mode==='accepted'||mode==='mismatch')signedIn=true;
    await route.fulfill({contentType:'application/json',body:JSON.stringify(mode==='challenge'?{status:'CHALLENGE'}:{status:'CONTINUE',data:{userInfo:{hhonorsNumber:'123456789'}}})});return;
   }
   loaded++;
   await route.fulfill({contentType:'text/html',body:`
    <form><label>Username <input name="username" type="text"></label><input name="password" type="password"><button type="submit">Sign In</button></form>
    <script>
    // The pre-submission guest promise deliberately remains stale until reload.
    const known=${signedIn?JSON.stringify(mode==='mismatch'?'987654321':'123456789'):'null'};
    window.authClient={getIsLoggedIn:()=>!!known,getGuestInfo:()=>Promise.resolve(known?{guest:{hhonors:{hhonorsNumber:known}}}:null)};
    document.querySelector('form').onsubmit=async e=>{e.preventDefault();await fetch('/en/auth2/api/guest/login/honors/',{method:'POST'});};
    </script>`});
  });
  const page=await context.newPage();await page.goto(hiltonLoginURL);
  assert.equal(await readHiltonIdentity(page),null);
  const events:string[]=[];
  assert.equal((await recoverHiltonOnPage(page,{username:'fixture-user',password:'fixture-password'},e=>events.push(e),6000)).result,'authenticated');
  assert.equal(events.includes('hotel-login-accepted'),true);
  assert.equal(submissions,1);assert.equal(loaded,2);assert.equal(events.filter(e=>e==='password-form-action').length,1);
  assert.equal(await readHiltonIdentity(page),'123456789');

  mode='mismatch';signedIn=false;submissions=0;loaded=0;await page.goto(hiltonLoginURL);
  assert.equal((await recoverHiltonOnPage(page,{username:'fixture-user',password:'fixture-password'},()=>{},1600)).result,'unknown-page');
  assert.equal(submissions,1);assert.equal(loaded,2);

  mode='challenge';signedIn=false;submissions=0;await page.goto(hiltonLoginURL);
  assert.equal((await recoverHiltonOnPage(page,{username:'fixture-user',password:'fixture-password'},()=>{},4000)).result,'verification-required');
  assert.equal(submissions,1);

  mode='denied';signedIn=false;submissions=0;await page.goto(hiltonLoginURL);
  const deniedEvents:string[]=[];
  assert.equal((await recoverHiltonOnPage(page,{username:'fixture-user',password:'fixture-password'},e=>deniedEvents.push(e),4000)).result,'network-error');
  assert.equal(submissions,1);assert.equal(deniedEvents.includes('hotel-access-denied'),true);assert.equal(deniedEvents.includes('credential-rejected'),false);

  mode='accepted';signedIn=false;submissions=0;await page.goto(hiltonLoginURL);
  await page.locator('form').evaluate(e=>e.setAttribute('action','https://unrelated.test/'));
  assert.equal(await hiltonLoginForm(page),null);
  assert.equal((await recoverHiltonOnPage(page,{username:'fixture-user',password:'fixture-password'},()=>{},500)).result,'unknown-page');
  assert.equal(await page.locator('input[type=password]').inputValue(),'');assert.equal(submissions,0);
  await page.goto(hiltonLoginURL);await page.locator('button').evaluate(e=>e.setAttribute('formaction','https://unrelated.test/'));
  assert.equal(await hiltonLoginForm(page),null);
  assert.equal((await recoverHiltonOnPage(page,{username:'fixture-user',password:'fixture-password'},()=>{},500)).result,'unknown-page');
  assert.equal(await page.locator('input[type=password]').inputValue(),'');assert.equal(submissions,0);
  await page.setContent('<h1>Access Denied</h1>');
  await assert.rejects(hiltonSessionState(page),{code:'ACCESS_DENIED'});
  await context.close();
 }finally{await browser.close();}
});
