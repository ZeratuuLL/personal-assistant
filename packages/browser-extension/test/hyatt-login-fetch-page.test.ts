import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {validHyattLoginFetchPair,type HyattLoginFetchPair} from '../src/hotel/hyatt-bootstrap-protocol.js';
import {hyattTraditionalLoginUrl} from '../src/hotel/hyatt-recovery-protocol.js';

// v18 paired fetch summary, serialized under jsdom with a stubbed fetch. No
// browser, provider, cookie or account state is involved.
const built=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hyatt-login-fetch-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'pair',logLevel:'silent'}),context=vm.createContext({});
vm.runInContext(built.outputFiles[0]!.text,context);const serialized=vm.runInContext('pair.hyattLoginFetchPair.toString()',context) as string;assert.doesNotMatch(serialized,/__name|pair\./);

type Reply={status?:number;type?:string;contentType?:string|null;chunks?:Uint8Array[];readError?:boolean;reject?:boolean;hang?:boolean;moveTo?:string};
const html=(text:string)=>new TextEncoder().encode('<!doctype html><html><body>'+text+'</body></html>');
function page(replies:Reply[],options:{fastTimers?:boolean}={}){
 const dom=new JSDOM('<body></body>',{url:hyattTraditionalLoginUrl,runScripts:'outside-only'}),w=dom.window,calls:{url:string;init:any}[]=[];let cancels=0;
 for(const [name,value] of [['TextEncoder',TextEncoder],['TextDecoder',TextDecoder]] as const)Object.defineProperty(w,name,{value,configurable:true});
 for(const key of ['localStorage','sessionStorage'])Object.defineProperty(w,key,{get(){throw Error('storage forbidden');}});
 Object.defineProperty(w.document,'cookie',{get(){throw Error('cookie forbidden');},set(){throw Error('cookie forbidden');},configurable:true});
 // The 5 s deadline fires at once, so a hanging request times out quickly.
 if(options.fastTimers){Object.defineProperty(w,'setTimeout',{value:(fn:()=>void)=>setTimeout(fn,0),configurable:true});Object.defineProperty(w,'clearTimeout',{value:(handle:ReturnType<typeof setTimeout>)=>clearTimeout(handle),configurable:true});}
 Object.defineProperty(w,'fetch',{configurable:true,value:(url:string,init:any)=>{
  const reply=replies[calls.length]??{};calls.push({url,init});
  if(reply.moveTo)w.history.replaceState(null,'',reply.moveTo);
  if(reply.reject)return Promise.reject(Error('PRIVATE network failure'));
  if(reply.hang)return new Promise((_resolve,reject)=>init.signal.addEventListener('abort',()=>reject(Error('PRIVATE aborted'))));
  const chunks=[...(reply.chunks??[])];
  return Promise.resolve({type:reply.type??'basic',status:reply.status??200,
   headers:{get:(name:string)=>name.toLowerCase()==='content-type'?(reply.contentType===undefined?'text/html; charset=utf-8':reply.contentType):'PRIVATE-header-value'},
   body:{getReader:()=>({read:async()=>{if(reply.readError)throw Error('PRIVATE read failure');const value=chunks.shift();return value?{done:false,value}:{done:true,value:undefined};},cancel:async()=>{cancels++;}}),cancel:async()=>{cancels++;}}});
 }});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {calls,cancels:()=>cancels,run:async(href=hyattTraditionalLoginUrl)=>JSON.parse(JSON.stringify(await fn(href))) as HyattLoginFetchPair|null,close:()=>w.close()};
}

test('the pair sends exactly two identical fixed GETs, cookie-free first, and returns only finite classes',async()=>{
 const f=page([{chunks:[html('<h1>Sign in PRIVATE</h1>'+'x'.repeat(20000))]},{contentType:null,chunks:[]}]);
 try{
  const result=await f.run();assert.ok(result&&validHyattLoginFetchPair(result),JSON.stringify(result));
  assert.deepEqual(result,{version:1,omit:{status:200,mime:'html',body:'16384-plus',truncated:false,notice:'none'},include:{status:200,mime:'none',body:'zero',truncated:false,notice:'not-html'}});
  assert.deepEqual(f.calls.map(call=>[call.url,call.init.credentials]),[[hyattTraditionalLoginUrl,'omit'],[hyattTraditionalLoginUrl,'include']]);
  for(const call of f.calls){assert.equal(call.init.method,'GET');assert.equal(call.init.cache,'no-store');assert.equal(call.init.redirect,'manual');assert.ok(call.init.signal);assert.equal(call.init.body,undefined);assert.equal(call.init.headers,undefined);}
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|hyatt\.com|Sign in/);
 }finally{f.close();}
});

test('the credentialed request is skipped after an explicit 403, 429 or refusal notice, and nothing is retried',async()=>{
 const cases:[Reply,Partial<HyattLoginFetchPair['omit']>][]=[
  [{status:403,chunks:[html('<p>PRIVATE</p>')]},{status:403,notice:'none'}],[{status:429,contentType:'application/json',chunks:[new TextEncoder().encode('{}')]},{status:429,mime:'json',notice:'not-html'}],
  [{chunks:[html('<h1>Access Denied</h1>')]},{notice:'denied'}],[{chunks:[html('<h2>Verify you are human</h2>')]},{notice:'challenge'}],[{chunks:[html('<div role="alert">Too many requests</div>')]},{notice:'rate-limited'}],
 ];
 for(const [reply,expected] of cases){
  const f=page([reply,{}]);
  try{const result=await f.run();assert.ok(result&&validHyattLoginFetchPair(result),JSON.stringify(result));assert.equal(result.include,'skipped');assert.equal(f.calls.length,1,'no credentialed request');
   for(const [key,value] of Object.entries(expected))assert.equal((result.omit as unknown as Record<string,unknown>)[key],value,key);}finally{f.close();}
 }
});

test('each read is capped at 64 KiB with cancellation; failures, timeouts and redirects are finite',async()=>{
 const big=page([{chunks:[html(''),new Uint8Array(40000),new Uint8Array(40000),new Uint8Array(40000)]},{chunks:[html('ok')]}]);
 try{const result=await big.run();assert.ok(result);assert.deepEqual(result.omit,{status:200,mime:'html',body:'16384-plus',truncated:true,notice:'none'});assert.ok(big.cancels()>=1);assert.notEqual(result.include,'skipped');}finally{big.close();}
 const failures=page([{reject:true},{type:'opaqueredirect',status:0}]);
 try{const result=await failures.run();assert.ok(result&&validHyattLoginFetchPair(result));assert.equal(result.omit.status,'network-error');assert.deepEqual(result.include,{status:'opaque-redirect',mime:'none',body:'unavailable',truncated:false,notice:'unavailable'});assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);}finally{failures.close();}
 const slow=page([{hang:true},{readError:true}],{fastTimers:true});
 try{const result=await slow.run();assert.ok(result&&validHyattLoginFetchPair(result));assert.equal(result.omit.status,'timeout');assert.deepEqual(result.include,{status:200,mime:'html',body:'unavailable',truncated:false,notice:'unavailable'});}finally{slow.close();}
});

test('a lost pin returns nothing and stops before the credentialed request',async()=>{
 const wrong=page([{}]);try{assert.equal(await wrong.run(hyattTraditionalLoginUrl+'&moved=1'),null);assert.equal(wrong.calls.length,0);}finally{wrong.close();}
 const moved=page([{moveTo:'/en-US/home',chunks:[html('')]},{}]);try{assert.equal(await moved.run(),null);assert.equal(moved.calls.length,1);}finally{moved.close();}
});

test('heading patterns stay identical to the account profile reader and the public-page reader',async()=>{
 const fs=await import('node:fs');const read=(file:string)=>fs.readFileSync(new URL('../src/hotel/'+file,import.meta.url),'utf8');
 const own=read('hyatt-login-fetch-page.ts'),account=read('hyatt-account-page.ts'),initial=read('hyatt-initial-data-page.ts');
 for(const pattern of ['/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i','/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i'])
  assert.ok(own.includes(pattern)&&account.includes(pattern),pattern);
 const rate='/^(?:too many requests|rate limit)[.!:]?$/i';assert.ok(own.includes(rate)&&initial.includes(rate));
});
