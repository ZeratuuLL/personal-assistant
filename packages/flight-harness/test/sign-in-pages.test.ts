// Small sign-in decisions the airline flows use, from what live runs showed (Dec 20-23 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import {evidenceRead,worthKeepingAfterPassword} from '../src/account/evidence.js';
import {deltaAlertClass} from '../src/providers/delta/account.js';
import {displayTextKind,provenNumber,switchRefusal} from '../src/providers/united/account.js';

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

test('United: the account display is proven by one node of its own, and by nothing else that could be a number',()=>{
 const saved='a'.repeat(64),other='b'.repeat(64);
 type Rows=Parameters<typeof provenNumber>[0];
 /** One element per entry; `direct` false: it only holds other elements. */
 type Part=[text:string,options?:{direct?:false;visible?:false}];
 const judge=(parts:Part[])=>{
  const whole=parts.map(([text])=>text).join(' '),shape=(text:string)=>/^[A-Za-z0-9]{8,11}$/.test(text)?'valid' as const:'invalid' as const;
  const own=parts.map(([text,o={}],i)=>({node:`n${i}`,visible:o.visible!==false,...o.direct===false?{shape:'absent' as const,digest:null}:{shape:shape(text),digest:shape(text)==='valid'?text==='AB123456'?saved:other:null}})) as Rows;
  return provenNumber(own,[],parts.map(([text,o={}],i)=>({node:`n${i}`,text:o.direct===false?whole:text})) as Rows,saved);
 };
 const box:Part=['',{direct:false}],number:Part=['AB123456'];
 assert.deepEqual(judge([box,['MileagePlus'],['MileagePlus number'],number,['Not you?'],['Switch accounts']]),{node:'n3'});
 for(const text of ['AB123456789','•••• 9876','XXXXX 9999','AB999999','****','9876','١٢٣٤','AB123456 Robin','Member since 2012'])
  assert.deepEqual(judge([box,number,[text]]),{refused:'number-beside'},text);
 assert.deepEqual(judge([box,number,['AB999999',{visible:false}]]),{node:'n1'});
 assert.deepEqual(judge([['•••• 9876'],number]),{refused:'number-beside'},'direct text of the display itself');
 assert.deepEqual(judge([box,number,number]),{refused:'number-repeated'});
 assert.deepEqual(judge([box,['AB999999']]),{refused:'number-differs'});
 assert.deepEqual(judge([box,['•••• 3456']]),{refused:'number-unreadable'});
 assert.deepEqual(provenNumber([{node:'a',visible:true,shape:'absent'}],[],[{node:'b',text:''}],saved),{refused:'unstable'});
 assert.deepEqual(provenNumber([{node:'a',visible:true,shape:'conflict'}],[{node:'a',visible:true,shape:'valid',digest:saved}],[{node:'a',text:'AB123456'}],saved),{node:'a'});
});

test('United: a part of the account display is recorded as a kind of text only',()=>{
 assert.equal(displayTextKind(''),'empty');
 assert.equal(displayTextKind('AB123456'),'number');
 assert.equal(displayTextKind('*****456'),'masked');
 assert.equal(displayTextKind('XXXXX456'),'masked');
 assert.equal(displayTextKind('MileagePlus'),'words');
 assert.equal(displayTextKind('MileagePlus # AB123456'),'words-and-number');
});

test('a read made only for the evidence never fails the sign-in',async()=>{
 assert.equal(await evidenceRead(async()=>'texts'),'texts');
 assert.equal(await evidenceRead(async()=>{throw new Error('limit');}),undefined);
 assert.equal(await evidenceRead(()=>new Promise(()=>{})),undefined);
});
