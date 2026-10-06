import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {withHotelRecovery,hasHiltonSuppressionEvidence} from '../src/recovery.js';
import {HotelError} from '../src/errors.js';
import {type HotelQuery} from '../src/search.js';

test('legacy default-IHG recovery retries once after an authenticated recovery',async()=>{
 let work=0,recover=0;
 const result=await withHotelRecovery('fixture',async()=>{work++;if(work===1)throw new HotelError('SIGNED_OUT');return 'quotes';},async()=>{recover++;});
 assert.equal(result,'quotes');assert.equal(work,2);assert.equal(recover,1);
});

test('every value-free Hilton ambiguous submission category surfaces the suppression boundary',()=>{
 for(const event of ['password-effect-unknown','password-native-invalid','password-submit-not-reached','password-submit-unhandled','password-request-unobserved','password-akamai-replay','password-rhf-invalid','password-rhf-reset','password-submit-no-request','password-response-unfinished','password-response-unrecognized'] as const)assert.equal(hasHiltonSuppressionEvidence([event]),true);
 assert.equal(hasHiltonSuppressionEvidence(['worker-started','unknown-page']),false);
});
const html=`<a role="button" href="#" onclick="document.querySelector('form').hidden=false;document.querySelectorAll('a').forEach(e=>e.remove())">Sign in</a><a href="#">Sign in</a><form hidden id="gigya-login-form"><input name="username" type="text"><input name="password" type="password"><input type="submit" value="Sign In"><input type="submit" value="Join now"></form>
<script>window.submissions=0;window.gigya={accounts:{login(){},getAccountInfo(o){o.callback({errorCode:0,UID:'synthetic-member'});}}};
 document.querySelector('form').onsubmit=async e=>{e.preventDefault();window.submissions++;const r=await fetch('https://identity.ihg.com/accounts.login',{method:'POST'});await r.json();document.querySelector('form').remove();document.body.insertAdjacentHTML('beforeend','<button>Sign out</button>');};</script>`;

test('generic Hilton signed-out errors cannot migrate credential recovery',async()=>{
 let recoveries=0;
 for(const code of ['SIGNED_OUT','HOTEL_SESSION_UNAVAILABLE','IDENTITY_UNVERIFIED'] as const){
  await assert.rejects(withHotelRecovery('hilton','fixture',async()=>{throw new HotelError(code);},async()=>{recoveries++;}),{code});
 }
 assert.equal(recoveries,0);
});
