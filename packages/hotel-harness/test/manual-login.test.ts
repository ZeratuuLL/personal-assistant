import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {chromium} from 'playwright-core';
import {terminalLoginConfirmation,navigateManualLogin,waitForManualIdentity} from '../src/manual-login.js';
import {ownPage} from '../src/browser.js';
import {HotelError} from '../src/errors.js';

function input(){const stream=Object.assign(new PassThrough(),{isTTY:true});return {stream,confirmation:terminalLoginConfirmation(stream)};}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('manual completion rejects unavailable input and EOF; buffered Enter is not a retry queue',async()=>{
 assert.throws(()=>terminalLoginConfirmation(new PassThrough()),{code:'LOGIN_INPUT_UNAVAILABLE'});
 const {stream,confirmation}=input();const signal=new AbortController().signal;
 try{
  const first=confirmation.wait(signal);stream.write('\n\n');await first;
  let resolved=false;const next=confirmation.wait(signal).then(()=>{resolved=true;});
  await tick();assert.equal(resolved,false);stream.write('\n');await next;
  const ended=assert.rejects(confirmation.wait(signal),{code:'LOGIN_INPUT_UNAVAILABLE'});
  stream.end();await ended;assert.equal(confirmation.closed,true);
 }finally{confirmation.close();}
});

test('manual completion cancellation releases its input listener',async()=>{
 const {stream,confirmation}=input();const cancel=new AbortController();
 try{
  const waiting=assert.rejects(confirmation.wait(cancel.signal),{code:'BROWSER_CLOSED'});
  cancel.abort(new HotelError('BROWSER_CLOSED'));await waiting;
  const next=confirmation.wait(new AbortController().signal);stream.write('\n');await next;
 }finally{confirmation.close();}
});

test('manual browser retains a denied page, makes no idle auth requests, and verifies a new owned popup',
 {skip:process.env.HOTEL_BROWSER_TEST!=='1'},async()=>{
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
 const {stream,confirmation}=input();const notes:string[]=[];
 try{
  const context=await browser.newContext();
  await context.route('https://example.test/**',route=>route.fulfill({status:route.request().url().endsWith('/login')?403:200,contentType:'text/html',body:'<p>Fixture</p>'}));
  const unrelated=await context.newPage();await unrelated.goto('https://example.test/account');
  const page=await context.newPage();const cleanup=ownPage(page);
  await navigateManualLogin(page,'https://example.test/login',message=>notes.push(message));
  assert.equal(page.isClosed(),false);assert.ok(notes.some(line=>line.includes('ACCESS_DENIED')));
  let calls=0;let stage='denied';
  const checkedPages:string[]=[];
  const waiting=waitForManualIdentity(context,cleanup.pages,async current=>{
    calls++;checkedPages.push(current.url());
    if(stage==='denied')throw new HotelError('ACCESS_DENIED');
    if(stage==='wrong')return 'wrong-account';
    return current.url().endsWith('/popup')?'expected-account':null;
  },confirmation,identity=>{if(identity!=='expected-account')throw new HotelError('IDENTITY_MISMATCH');},message=>notes.push(message));
  await page.waitForTimeout(100);assert.equal(calls,0);
  stream.write('\n\n');await page.waitForTimeout(100);
  assert.equal(calls,1);assert.equal(page.isClosed(),false);
  assert.ok(notes.some(line=>line.includes('ACCESS_DENIED: Sign-in')));
  stage='wrong';stream.write('\n');await page.waitForTimeout(100);
  assert.equal(calls,2);assert.ok(notes.some(line=>line.includes('IDENTITY_MISMATCH')));
  const popupPromise=page.waitForEvent('popup');await page.evaluate(()=>window.open('https://example.test/popup'));
  const popup=await popupPromise;await popup.waitForLoadState('domcontentloaded');
  await page.close();stage='success';stream.write('\n');
  assert.equal(await waiting,'expected-account');assert.equal(calls,3);
  assert.equal(checkedPages.at(-1),'https://example.test/popup');
  assert.ok(!checkedPages.includes(unrelated.url()));
  await cleanup();assert.equal(popup.isClosed(),true);assert.equal(unrelated.isClosed(),false);
 }finally{confirmation.close();await browser.close();}
});

test('manual browser wait ends on EOF or owned-tab closure with unrelated tabs preserved',
 {skip:process.env.HOTEL_BROWSER_TEST!=='1'},async()=>{
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
 try{
  for(const action of ['eof','close']){
   const context=await browser.newContext();const other=await context.newPage();const page=await context.newPage();const cleanup=ownPage(page);
   const {stream,confirmation}=input();
   const waiting=assert.rejects(waitForManualIdentity(context,cleanup.pages,async()=>{throw Error('Unexpected auth request');},confirmation,()=>{},()=>{}),{code:action==='eof'?'LOGIN_INPUT_UNAVAILABLE':'BROWSER_CLOSED'});
   if(action==='eof')stream.end();else await page.close();
   await waiting;confirmation.close();await cleanup();assert.equal(other.isClosed(),false);await context.close();
  }
 }finally{await browser.close();}
});
