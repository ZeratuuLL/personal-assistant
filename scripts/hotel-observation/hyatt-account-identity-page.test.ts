import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {TextEncoder as NodeTextEncoder} from 'node:util';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
const origin='https://www.hyatt.com',href=origin+'/loyalty/en-US',salt='a'.repeat(64);
const built=buildSync({entryPoints:[fileURLToPath(new URL('./hyatt-account-identity-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'}),context=vm.createContext({});vm.runInContext(built.outputFiles[0]!.text,context);const serialized=vm.runInContext('probe.hyattAccountIdentityPage.toString()',context) as string;assert.doesNotMatch(serialized,/__name|probe\./);
function fixture(bodyHtml:string){
 const dom=new JSDOM('<body>'+bodyHtml+'</body>',{url:href,runScripts:'outside-only'}),w=dom.window,d=w.document;
 Object.defineProperty(w,'crypto',{value:webcrypto,configurable:true,writable:true});
 Object.defineProperty(w,'TextEncoder',{value:NodeTextEncoder,configurable:true,writable:true});
 // jsdom performs no layout: simulate visibility via a marker attribute instead.
 Object.defineProperty(w.Element.prototype,'getClientRects',{value(this:Element){return this.hasAttribute('data-hidden')?[]:[{}];},configurable:true});
 for(const key of ['localStorage','sessionStorage','fetch','XMLHttpRequest','cookie']){try{Object.defineProperty(w,key,{get(){throw Error('No private state, global state or network');}});}catch{}}
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,d,run:async(expectedHref=href,expectedSalt=salt):Promise<{state:string;candidates:string[]}>=>{const result=JSON.parse(JSON.stringify(await fn(expectedHref,expectedSalt)));return result;},close:()=>{w.close();}};
}
test('signed-out page with a sign-in control and no member fields is reported without any candidate',async()=>{
 const f=fixture('<a href="/en-US/member/sign-in/traditional">Sign In</a>');
 try{const result=await f.run();assert.equal(result.state,'signed-out');assert.deepEqual(result.candidates,[]);}finally{f.close();}
});
test('a signed-in page with exactly one labeled member field returns one salted digest and never the raw value',async()=>{
 const f=fixture('<a href="/en-US/account">My Account</a><label for="m">Member ID</label><input id="m" value="PRIVATE12345">');
 try{
  const result=await f.run();assert.equal(result.state,'ready');assert.equal(result.candidates.length,1);
  assert.match(result.candidates[0]!,/^[a-f0-9]{64}$/);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  const expected=Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\0PRIVATE12345'))).toString('hex');
  assert.equal(result.candidates[0],expected);
 }finally{f.close();}
});
test('two distinct labeled member fields produce two distinct digests, and repeated reads of the same field are stable',async()=>{
 const f=fixture('<a href="/en-US/account">My Account</a><label for="m">Member ID</label><input id="m" value="PRIVATE1"><label for="w">World of Hyatt Number</label><input id="w" value="PRIVATE2">');
 try{
  const first=await f.run(),second=await f.run();
  assert.equal(first.candidates.length,2);assert.notEqual(first.candidates[0],first.candidates[1]);assert.deepEqual(first.candidates,second.candidates);
 }finally{f.close();}
});
test('a challenge indicator and an access-denied notice are reported before any field is inspected',async()=>{
 for(const [html,state] of [['<input autocomplete="one-time-code">',"challenge"],['<h1>Access Denied</h1>',"access-denied"]] as const){
  const f=fixture(html+'<label for="m">Member ID</label><input id="m" value="PRIVATE">');
  try{const result=await f.run();assert.equal(result.state,state);assert.deepEqual(result.candidates,[]);}finally{f.close();}
 }
});
test('a signed-in page with no matching member field is reported ready with zero candidates, never a guess',async()=>{
 const f=fixture('<a href="/en-US/account">My Account</a><span>Welcome back, Private Traveler</span>');
 try{const result=await f.run();assert.equal(result.state,'ready');assert.deepEqual(result.candidates,[]);assert.doesNotMatch(JSON.stringify(result),/Private Traveler/);}finally{f.close();}
});
test('a mismatched pinned href or an invalid salt refuse to read the page',async()=>{
 const f=fixture('<a href="/en-US/account">My Account</a><label for="m">Member ID</label><input id="m" value="PRIVATE">');
 try{
  assert.equal((await f.run(href+'/other')).state,'context-changed');
  assert.equal((await f.run(href,'not-hex')).state,'context-changed');
 }finally{f.close();}
});
