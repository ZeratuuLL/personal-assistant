// Small sign-in decisions the airline flows use, from what live runs showed (Dec 20-23 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {evidenceRead,worthKeepingAfterPassword} from '../src/account/evidence.js';
import {deltaAlertClass} from '../src/providers/delta/account.js';
import {anotherNumberShown,displayTextKind,mayShowNumber,shownNumbers,switchRefusal} from '../src/providers/united/account.js';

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

test('United: the account switch is pressed where it submits nothing',()=>{
 const button={text:'Switch accounts',type:'button',disabled:false,inSignInForm:false,inAnyForm:false,besideSignInForm:true};
 assert.equal(switchRefusal(button),null);
 assert.equal(switchRefusal({...button,text:'Switch Accounts',type:'submit'}),null);
 assert.equal(switchRefusal({...button,inSignInForm:true,inAnyForm:true,besideSignInForm:false}),null);
 assert.equal(switchRefusal({...button,type:'submit',inSignInForm:true,inAnyForm:true}),'switch-submits-form');
 assert.equal(switchRefusal({...button,disabled:true}),'switch-disabled');
 assert.equal(switchRefusal({...button,text:'Sign out'}),'switch-label');
 assert.equal(switchRefusal({...button,besideSignInForm:false}),'switch-placement');
});

test('United: the remembered account is the visible text whose digest is the saved one, wherever it stands',()=>{
 const saved='a'.repeat(64),other='b'.repeat(64);
 const rows=[{node:'label',visible:true,shape:'valid',digest:other},{node:'number',visible:true,shape:'valid',digest:saved},
  {node:'masked',visible:true,shape:'invalid',digest:null},{node:'hidden',visible:false,shape:'valid',digest:saved}] as Parameters<typeof shownNumbers>[0];
 assert.deepEqual(shownNumbers(rows,saved),{shaped:['label','number'],matched:['number']});
 assert.deepEqual(shownNumbers(rows,'c'.repeat(64)).matched,[]);
});

test('United: a part of the account display is recorded as a kind of text only',()=>{
 assert.equal(displayTextKind(''),'empty');
 assert.equal(displayTextKind('AB123456'),'number');
 assert.equal(displayTextKind('*****456'),'masked');
 assert.equal(displayTextKind('XXXXX456'),'masked');
 assert.equal(displayTextKind('MileagePlus'),'words');
 assert.equal(displayTextKind('MileagePlus # AB123456'),'words-and-number');
});

test('United: another account number beside the saved one refuses the match, a plain word does not',()=>{
 for(const text of ['AB999999','MileagePlus # AB 999 999','12345678901','*****999','XXXXX999'])assert.equal(mayShowNumber(text),true,text);
 for(const text of ['','MileagePlus','Not you?','Member since 2012','12,345 miles','Switch accounts'])assert.equal(mayShowNumber(text),false,text);
 const salt='a'.repeat(64),proof={salt,identityDigest:createHash('sha256').update(salt+'\0AB123456').digest('hex')} as Parameters<typeof anotherNumberShown>[2];
 const row=(node:string,text:string,visible=true)=>({node,text,visible});
 const display=[row('box','MileagePlus number AB123456 Not you?'),row('label','MileagePlus number'),row('number','AB123456'),row('link','Not you?')] as Parameters<typeof anotherNumberShown>[0];
 assert.equal(anotherNumberShown(display,'number',proof),false);
 assert.equal(anotherNumberShown([...display,row('other','AB999999')] as typeof display,'number',proof),true);
 assert.equal(anotherNumberShown([...display,row('other','AB999999',false)] as typeof display,'number',proof),false);
 assert.equal(anotherNumberShown(display,'label',proof),true);
});

test('a read made only for the evidence never fails the sign-in',async()=>{
 assert.equal(await evidenceRead(async()=>'texts'),'texts');
 assert.equal(await evidenceRead(async()=>{throw new Error('limit');}),undefined);
 assert.equal(await evidenceRead(()=>new Promise(()=>{})),undefined);
});
