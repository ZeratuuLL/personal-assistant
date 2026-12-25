// Small sign-in decisions the airline flows use, from what live runs showed (Dec 20-23 2026).
import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {evidenceRead,worthKeepingAfterPassword} from '../src/account/evidence.js';
import {deltaAlertClass} from '../src/providers/delta/account.js';
import {accountSwitchMs,afterSwitch} from '../src/extension-runtime/account-flow.js';
import {UnitedAccountPage,displayTextKind,emptyInput,pressSwitch,provenNumber,switchRefusal} from '../src/providers/united/account.js';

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

test('United: the switch is the only control pressed, after the password is proven empty in the same step',()=>{
 const steps=pressSwitch('button','form'),press=steps.findIndex(step=>step.op==='act'),empty=steps.findIndex(step=>step.op==='expect'&&step.label==='password-not-proven-empty');
 assert.equal(steps.filter(step=>step.op==='act').length,1);
 assert.equal(press,steps.length-1);
 assert.ok(empty>=0&&empty<press);
 assert.ok(emptyInput('input').split(',input').every(css=>css.includes(':autofill')));
});

test('after the account switch only the ordinary form goes on',()=>{
 for(const state of ['identifier','credentials'] as const)assert.equal(afterSwitch(state,0),'form');
 for(const state of ['password','unknown'] as const){assert.equal(afterSwitch(state,1000),'wait');assert.equal(afterSwitch(state,accountSwitchMs),'stop');}
 for(const state of ['signed-in','login-entry','site-error','credential-rejected','verification-required'] as const)assert.equal(afterSwitch(state,0),'stop');
});

test('United: the account display is proven by one part of it, and by nothing else that could be a number',()=>{
 const salt='c'.repeat(64),proof={salt,identityDigest:createHash('sha256').update(`${salt}\0AB123456`).digest('hex')} as Parameters<typeof provenNumber>[1];
 /** One leaf per entry; `own`: direct text of the display itself. */
 type Part=string|{hidden:string};
 const judge=(texts:Part[],own='')=>{
  const inner=texts.map((t,i)=>({node:`n${i}`,visible:typeof t==='string',text:typeof t==='string'?t:t.hidden}));
  return provenNumber({display:{node:'d',visible:true,text:[own,...inner.map(r=>r.text)].join(' ')},inner,leaves:new Set(inner.map(r=>r.node))},proof);
 };
 assert.deepEqual(judge(['MileagePlus','MileagePlus number','AB123456','Not you?','Switch accounts']),{node:'n2'});
 for(const text of ['AB123456789','•••• 9876','XXXXX 9999','AB999999','****','9876','١٢٣٤','AB123456 Robin','Member since 2012']){
  assert.deepEqual(judge(['AB123456',text]),{refused:'number-beside'},text);
  assert.deepEqual(judge(['AB123456'],text),{refused:'number-beside'},`${text} as direct text of the display`);
 }
 assert.deepEqual(judge(['AB123456'],'MileagePlus #'),{node:'n0'});
 assert.deepEqual(judge(['AB123456',{hidden:'AB999999'}]),{node:'n0'});
 assert.deepEqual(judge(['AB123456','AB123456']),{refused:'number-repeated'});
 assert.deepEqual(judge(['AB999999']),{refused:'number-differs'});
 assert.deepEqual(judge(['•••• 3456']),{refused:'number-unreadable'});
 // A display that is one element, before and after its number changed on that same element.
 const alone=(text:string)=>provenNumber({display:{node:'mp',visible:true,text},inner:[],leaves:new Set()},proof);
 assert.deepEqual(alone('AB123456'),{node:'mp'});
 assert.deepEqual(alone('AB999999'),{refused:'number-differs'});
});

test('United: a number that changes on its element during the check proves nothing',async()=>{
 // What the page answers: one read is one batch, and the element keeps its handle when its text changes.
 const check=async(numbers:string[])=>{
  const salt='c'.repeat(64),proof={salt,identityDigest:createHash('sha256').update(`${salt}\0AB123456`).digest('hex')} as Parameters<typeof provenNumber>[1];
  let reads=0;
  const page=new UnitedAccountPage({query:async()=>{
   const text=numbers[reads++]!,mp={node:'mp',tag:'p',visible:true,text};
   return [{count:1,rows:[{node:'d',tag:'div',visible:true,text}]},{count:1,rows:[mp]},{count:1,rows:[{node:'mp'}]}];
  }} as unknown as ConstructorParameters<typeof UnitedAccountPage>[0]);
  (page as unknown as {remembered:()=>Promise<unknown>}).remembered=async()=>({section:'s',display:'d',password:'p',submit:'b'});
  return {result:await page.rememberedTargets(proof),reads};
 };
 assert.deepEqual(await check(['AB123456','AB123456']),{result:{password:'p',submit:'b'},reads:2});
 assert.deepEqual(await check(['AB123456','AB999999']),{result:{refused:'not-recognized'},reads:2});
 assert.deepEqual(await check(['AB999999','AB123456']),{result:{refused:'no-match'},reads:1});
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
