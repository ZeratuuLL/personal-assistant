// Small sign-in decisions the airline flows use, from what live runs showed (Dec 20-23 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import {evidenceRead,worthKeepingAfterPassword} from '../src/account/evidence.js';
import {deltaAlertClass} from '../src/providers/delta/account.js';
import {passwordMayEnter} from '../src/account/sign-in.js';
import {UnitedAccountPage,shownNumber} from '../src/providers/united/account.js';

test('Delta: an alert that matches no known kind is named as such, not as no alert',()=>{
 assert.equal(deltaAlertClass(''),'none');
 assert.equal(deltaAlertClass('The password you entered is incorrect.'),'rejected');
 assert.equal(deltaAlertClass("We weren't able to log you in. Please check your login details and try again."),'rejected');
 assert.equal(deltaAlertClass('We weren\u2019t able to log you in. Please try again later.'),'site-error');
 assert.equal(deltaAlertClass('Something went wrong.'),'site-error');
 assert.equal(deltaAlertClass('Enter the verification code we sent.'),'verification');
 assert.equal(deltaAlertClass('Please review the details below.'),'other');
});

test('a page after the password is kept while it is a sign-in page or shows an alert',()=>{
 assert.equal(worthKeepingAfterPassword('credentials',undefined),true);
 assert.equal(worthKeepingAfterPassword('unknown',{alerts:['Please review the details below.']}),true);
 assert.equal(worthKeepingAfterPassword('unknown',{alerts:[]}),false);
 assert.equal(worthKeepingAfterPassword('signed-in',undefined),false);
});

// Computed as the page's own digests are (Web Crypto), not as the code under test does it.
const salt='c'.repeat(64),identityDigest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`${salt}\0AB123456`))).toString('hex'),proof={salt,identityDigest} as Parameters<typeof shownNumber>[1];
test('United: only another full account number says that the page is for another account',()=>{
 const judge=(...texts:string[])=>shownNumber(texts,proof);
 assert.equal(judge('MileagePlus number','AB123456','Switch accounts'),'saved');
 assert.equal(judge('MileagePlus number AB999999'),'other-account');
 assert.equal(judge('AB123456','AB999999'),'other-account');
 // "MileagePlus" is as long as a number, and a masked number may look like one.
 for(const text of ['MileagePlus','*****456','XXXXX456','\u2022\u2022\u2022\u2022 3456','robin@example.com'])assert.equal(judge('MileagePlus number',text),'unreadable',text);
});

test('United: the remembered page with a masked number gets the password, another account\'s page does not',async()=>{
 const seen=(texts:string[],bound=true)=>new UnitedAccountPage({query:async()=>[{count:texts.length,rows:texts.map(text=>({tag:'p',visible:true,text}))}]} as unknown as
  ConstructorParameters<typeof UnitedAccountPage>[0]).shownAccount(bound?proof:undefined);
 for(const [texts,bound,answer,enters] of [
  [['MileagePlus number','*****456'],true,'unreadable',true],[['MileagePlus number','AB123456'],true,'saved',true],[[],true,'none',true],
  [['MileagePlus number','AB999999'],true,'other-account',false],[['MileagePlus number','*****456'],false,'account-unbound',false],
 ] as const){
  const shown=await seen([...texts],bound);
  assert.equal(shown,answer);assert.equal(passwordMayEnter(shown),enters);
 }
});

test('a read made only for the evidence never fails the sign-in',async()=>{
 assert.equal(await evidenceRead(async()=>'texts'),'texts');
 assert.equal(await evidenceRead(async()=>{throw new Error('limit');}),undefined);
 assert.equal(await evidenceRead(()=>new Promise(()=>{})),undefined);
});
