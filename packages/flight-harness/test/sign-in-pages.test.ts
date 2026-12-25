// Small sign-in decisions the airline flows use, from what live runs showed (Dec 20-23 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import {worthKeepingAfterPassword} from '../src/account/evidence.js';
import {deltaAlertClass} from '../src/providers/delta/account.js';
import {displayTextKind,shownNumbers,switchRefusal} from '../src/providers/united/account.js';

test('Delta: an alert that matches no known kind is named as such, not as no alert',()=>{
 assert.equal(deltaAlertClass(''),'none');
 assert.equal(deltaAlertClass('The password you entered is incorrect.'),'rejected');
 assert.equal(deltaAlertClass("We weren't able to log you in. Please check your login details and try again."),'rejected');
 assert.equal(deltaAlertClass('We weren\u2019t able to log you in.'),'rejected');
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
