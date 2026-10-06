import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {withHotelRecovery,hasHiltonSuppressionEvidence} from '../src/recovery.js';
import {HotelError} from '../src/errors.js';
import {recoverIhgOnPage,ihgLoginForm} from '../../credential-worker/src/ihg-recovery.js';
import {readIhgIdentity} from '../src/identity.js';
import {cacheKey,type HotelQuery} from '../src/search.js';

test('legacy default-IHG recovery retries once after an authenticated recovery',async()=>{
 let work=0,recover=0;
 const result=await withHotelRecovery('fixture',async()=>{work++;if(work===1)throw new HotelError('SIGNED_OUT');return 'quotes';},async()=>{recover++;});
 assert.equal(result,'quotes');assert.equal(work,2);assert.equal(recover,1);
});
test('account provenance separates hotel caches',()=>{
 const query:HotelQuery={source:'ihg',profile:'fixture',destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']};
 assert.notEqual(cacheKey(query,'account-a'),cacheKey(query,'account-b'));
 assert.notEqual(cacheKey(query,''),cacheKey(query,'account-a'));
});
test('every value-free Hilton ambiguous submission category surfaces the suppression boundary',()=>{
 for(const event of ['password-effect-unknown','password-native-invalid','password-submit-not-reached','password-submit-unhandled','password-request-unobserved','password-akamai-replay','password-rhf-invalid','password-rhf-reset','password-submit-no-request','password-response-unfinished','password-response-unrecognized'] as const)assert.equal(hasHiltonSuppressionEvidence([event]),true);
 assert.equal(hasHiltonSuppressionEvidence(['worker-started','unknown-page']),false);
});
const html=`<a role="button" href="#" onclick="document.querySelector('form').hidden=false;document.querySelectorAll('a').forEach(e=>e.remove())">Sign in</a><a href="#">Sign in</a><form hidden id="gigya-login-form"><input name="username" type="text"><input name="password" type="password"><input type="submit" value="Sign In"><input type="submit" value="Join now"></form>
<script>window.submissions=0;window.gigya={accounts:{login(){},getAccountInfo(o){o.callback({errorCode:0,UID:'synthetic-member'});}}};
 document.querySelector('form').onsubmit=async e=>{e.preventDefault();window.submissions++;const r=await fetch('https://identity.ihg.com/accounts.login',{method:'POST'});await r.json();document.querySelector('form').remove();document.body.insertAdjacentHTML('beforeend','<button>Sign out</button>');};</script>`;
test('observed IHG form submits once; implicit SDK identity alone is not authentication; unsafe forms receive nothing',
 {skip:process.env.HOTEL_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
 try{
  const context=await browser.newContext();
  await context.route('https://www.ihg.com/**',route=>route.fulfill({contentType:'text/html',body:html}));
  await context.route('https://identity.ihg.com/accounts.login',route=>route.fulfill({contentType:'application/json',headers:{'access-control-allow-origin':'https://www.ihg.com'},body:JSON.stringify({errorCode:0})}));
  const page=await context.newPage();await page.goto('https://www.ihg.com/');
  assert.equal(await readIhgIdentity(page),null);
  const events:string[]=[];
  assert.equal(await recoverIhgOnPage(page,{username:'fixture@example.test',password:'fixture-secret'},e=>events.push(e),5000),'authenticated');
  assert.equal(await page.evaluate('window.submissions'),1);assert.equal(events.filter(e=>e==='password-form-action').length,1);
  assert.equal(await readIhgIdentity(page),'synthetic-member');
  await page.goto('https://www.ihg.com/');await page.getByRole('button',{name:'Sign in',exact:true}).click();await page.locator('form').evaluate(form=>form.setAttribute('action','https://other.test/'));
  assert.equal(await ihgLoginForm(page),null);
  assert.equal(await recoverIhgOnPage(page,{username:'fixture@example.test',password:'fixture-secret'},()=>{},600),'unknown-page');
  assert.equal(await page.locator('input[type=password]').inputValue(),'');assert.equal(await page.evaluate('window.submissions'),0);
  await context.close();
 }finally{await browser.close();}
});

test('first-use account candidates pass quiet preflight; previously used profiles still require proof',async()=>{
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
 const {requireCleanSession}=await import('../src/browser.js');
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ihg-fresh-account-'));
 try{assert.doesNotThrow(()=>requireCleanSession(directory));fs.mkdirSync(path.join(directory,'Default'));assert.throws(()=>requireCleanSession(directory),{code:'BACKGROUND_SETUP_REQUIRED'});}
 finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('saved-tab repair selects the bound account and refuses a malformed binding',async()=>{
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
 const {hotelPreparationBrowser}=await import('../src/account.js');
 const {newAccountCandidate,establishAccountBinding}=await import('../../flight-harness/src/account-binding.js');
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ihg-prepare-account-'));
 try{
  assert.equal(hotelPreparationBrowser(directory,'fixture'),path.join(directory,'browser'));
  const subdir=newAccountCandidate(directory);
  establishAccountBinding(directory,'ihg','fixture',subdir,'synthetic-member',{passwordSubmitted:true,browserClosed:true});
  assert.equal(hotelPreparationBrowser(directory,'fixture'),path.join(directory,subdir));
  fs.writeFileSync(path.join(directory,'.account-binding.json'),'{}',{mode:0o600});
  assert.throws(()=>hotelPreparationBrowser(directory,'fixture'),{code:'PROFILE_MISMATCH'});
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('ordinary macOS reads use background mode, honoring explicit display choices',async()=>{
 const {resolveBackground}=await import('../src/browser.js');
 assert.equal(resolveBackground(false,undefined,'darwin'),true);
 assert.equal(resolveBackground(true,undefined,'darwin'),false);
 assert.equal(resolveBackground(false,false,'darwin'),false);
 assert.equal(resolveBackground(false,undefined,'linux'),false);
});


test('generic Hilton signed-out errors cannot migrate credential recovery',async()=>{
 let recoveries=0;
 for(const code of ['SIGNED_OUT','HOTEL_SESSION_UNAVAILABLE','IDENTITY_UNVERIFIED'] as const){
  await assert.rejects(withHotelRecovery('hilton','fixture',async()=>{throw new HotelError(code);},async()=>{recoveries++;}),{code});
 }
 assert.equal(recoveries,0);
});
