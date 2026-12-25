// Small sign-in decisions the airline flows use, from what live runs showed (Dec 20-23 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import {evidenceRead,worthKeepingAfterPassword} from '../src/account/evidence.js';
import {deltaAlertClass} from '../src/providers/delta/account.js';
import {accountSwitchMs,afterSwitch} from '../src/extension-runtime/account-flow.js';
import {UnitedAccountPage,numberEmptySteps,passwordNotSendable,pressSwitch,shownNumber,switchRefusal} from '../src/providers/united/account.js';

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

test('United: the account switch is pressed only as itself and where it is known',()=>{
 const button={text:'Switch accounts',type:'button',disabled:false,inSignInForm:false,inAnyForm:false,besideSignInForm:true};
 assert.equal(switchRefusal(button),null);
 assert.equal(switchRefusal({...button,text:'Switch Accounts',type:'submit'}),null);
 assert.equal(switchRefusal({...button,inSignInForm:true,inAnyForm:true,besideSignInForm:false}),null);
 assert.equal(switchRefusal({...button,type:'submit',inSignInForm:true,inAnyForm:true}),null);
 assert.equal(switchRefusal({...button,type:'submit',inAnyForm:true}),'switch-placement');
 assert.equal(switchRefusal({...button,disabled:true}),'switch-disabled');
 assert.equal(switchRefusal({...button,text:'Sign out'}),'switch-label');
 assert.equal(switchRefusal({...button,besideSignInForm:false}),'switch-placement');
});

test('United: the switch is the only control pressed, after no password can be sent in the same step',()=>{
 const steps=pressSwitch('button','form'),press=steps.findIndex(step=>step.op==='act'),safe=steps.findIndex(step=>step.op==='expect'&&step.label==='password-could-be-sent');
 assert.equal(steps.filter(step=>step.op==='act').length,1);
 assert.equal(press,steps.length-1);
 assert.ok(safe>=0&&safe<press);
 // An invalid field alone proves nothing: the form and the switch must both keep the browser's own check on.
 const [placeholder,refused]=passwordNotSendable.split(/,(?=form)/);
 assert.match(placeholder!,/:placeholder-shown:not\(:is\(:autofill/);
 assert.match(refused!,/^form:not\(\[novalidate\]\).*:not\(:has\([^)]*\[formnovalidate\]\)\) .*\[required\]:invalid:not\(:is\(:autofill/);
});

test('United: the number field is empty only by its value, never by being invalid',()=>{
 const steps=numberEmptySteps('input','form');
 assert.ok(steps.some(step=>step.op==='expect'&&step.prop?.name==='value'&&step.prop.equals===''));
 assert.ok(!steps.some(step=>step.op==='act'||step.op==='read'));
 assert.ok(!JSON.stringify(steps).includes('invalid'));
});

// Computed as the page's own digests are (Web Crypto), not as the code under test does it.
const salt='c'.repeat(64),identityDigest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`${salt}\0AB123456`))).toString('hex'),proof={salt,identityDigest} as Parameters<typeof shownNumber>[1];
test('United: the account display is the saved one only by its full number, and by nothing else that could be a number',()=>{
 /** One leaf per entry; `own`: direct text of the display itself. */
 const judge=(texts:string[],own='')=>{
  const inner=texts.map((text,i)=>({node:`n${i}`,visible:true,text}));
  return shownNumber({display:{node:'d',visible:true,text:[own,...texts].join(' ')},inner,leaves:new Set(inner.map(r=>r.node))},proof);
 };
 assert.equal(judge(['MileagePlus number','AB123456','Switch accounts']),'saved');
 for(const text of ['•••• 9876','XXXXX 9999','AB999999','9876','AB123456 Robin']){
  assert.equal(judge(['AB123456',text]),'number-beside',text);
  assert.equal(judge(['AB123456'],text),'number-beside',`${text} as direct text of the display`);
 }
 assert.equal(judge(['AB123456','AB123456']),'number-repeated');
 assert.equal(judge(['AB999999']),'number-differs');
 for(const text of ['•••• 3456','*****456','robin@example.com'])assert.equal(judge(['MileagePlus number',text]),'number-unreadable',text);
});

test('United: a password step that shows an account is a password target only for the saved account',async()=>{
 const seen=(number:string|null,switches=0,bound=true)=>{
  const display={node:'d',tag:'div',visible:true,text:number??''},inner={node:'n',tag:'p',visible:true,text:number??''},rows=number===null?[]:[display];
  let reads=0;
  return new UnitedAccountPage({query:async()=>reads++?[{count:1,rows},{count:1,rows:[inner]},{count:1,rows:[{node:'n'}]}]:
   [{count:rows.length,rows},{count:switches,rows:Array.from({length:switches},()=>({visible:true}))}]} as unknown as ConstructorParameters<typeof UnitedAccountPage>[0]).shownAccount(bound?proof:undefined);
 };
 assert.equal(await seen('AB123456',1),'saved');
 // The remembered page back after the number was entered.
 assert.equal(await seen('*****456',1),'number-unreadable');
 assert.equal(await seen('AB999999',1),'number-differs');
 assert.equal(await seen('AB123456',1,false),'account-unbound');
 assert.equal(await seen(null,1),'switch-without-display');
 assert.equal(await seen(null),'none');
});

test('after the account switch only the ordinary form goes on',()=>{
 for(const state of ['identifier','credentials'] as const)assert.equal(afterSwitch(state,0),'form');
 for(const state of ['password','unknown'] as const){assert.equal(afterSwitch(state,1000),'wait');assert.equal(afterSwitch(state,accountSwitchMs),'stop');}
 for(const state of ['signed-in','login-entry','site-error','credential-rejected','verification-required'] as const)assert.equal(afterSwitch(state,0),'stop');
});

test('a read made only for the evidence never fails the sign-in',async()=>{
 assert.equal(await evidenceRead(async()=>'texts'),'texts');
 assert.equal(await evidenceRead(async()=>{throw new Error('limit');}),undefined);
 assert.equal(await evidenceRead(()=>new Promise(()=>{})),undefined);
});
