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
 for(const text of ['MileagePlus number:AB999999','MileagePlus\u00ae #AB999999','(AB999999)','\u2022 AB999999*'])assert.equal(judge(text),'other-account',text);
 for(const text of ['MileagePlus number:AB123456','MileagePlus\u00ae #AB123456','(AB123456) Robin'])assert.equal(judge(text),'saved',text);
 // "MileagePlus" is as long as a number, and what a mask leaves visible may look like one.
 for(const text of ['MileagePlus','*****456','XXXXX456','***12345678','\u2022\u2022\u2022\u2022 9876','(*****456)','robin@example.com'])assert.equal(judge('MileagePlus number',text),'unreadable',text);
});

test('United: the remembered page with a masked number gets the password, another account\'s page does not',async()=>{
 // The display's own direct text, then its innermost parts, as the two reads give them.
 const seen=(own:string,texts:string[],bound:boolean)=>new UnitedAccountPage({query:async()=>[{count:own||texts.length?1:0,rows:own||texts.length?[{visible:true,text:[own,...texts].join(' ').trim()}]:[]},
  {count:texts.length,rows:texts.map(text=>({tag:'p',visible:true,text}))}]} as unknown as ConstructorParameters<typeof UnitedAccountPage>[0]).shownAccount(bound?proof:undefined);
 for(const [own,texts,bound,answer,enters] of [
  ['',['MileagePlus number','*****456'],true,'unreadable',true],['',['MileagePlus number','AB123456'],true,'saved',true],['',[],true,'none',true],
  ['',['MileagePlus number','AB999999'],true,'other-account',false],['',['MileagePlus number','*****456'],false,'account-unbound',false],
  // The number directly in the display, beside its button.
  ['AB999999',['Switch accounts'],true,'other-account',false],['\u2022\u2022\u2022\u2022 9876',['Switch accounts'],true,'unreadable',true],
 ] as const){
  const shown=await seen(own,[...texts],bound);
  assert.equal(shown,answer);assert.equal(passwordMayEnter(shown),enters);
 }
});

test('a read made only for the evidence never fails the sign-in',async()=>{
 assert.equal(await evidenceRead(async()=>'texts'),'texts');
 assert.equal(await evidenceRead(async()=>{throw new Error('limit');}),undefined);
 assert.equal(await evidenceRead(()=>new Promise(()=>{})),undefined);
});
