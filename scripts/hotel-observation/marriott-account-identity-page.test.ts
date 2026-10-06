import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {TextEncoder as NodeTextEncoder,TextDecoder as NodeTextDecoder} from 'node:util';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';

const origin='https://www.marriott.com',href=origin+'/',salt='a'.repeat(64);
const built=buildSync({entryPoints:[fileURLToPath(new URL('./marriott-account-identity-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'}),context=vm.createContext({});
vm.runInContext(built.outputFiles[0]!.text,context);const serialized=vm.runInContext('probe.marriottAccountIdentityPage.toString()',context) as string;assert.doesNotMatch(serialized,/__name|probe\./);

type Reply={status:number;body:unknown;contentType?:string;url?:string;declaredLength?:string};
function fixture(replies:Reply[]){
 const dom=new JSDOM('<body></body>',{url:href,runScripts:'outside-only'}),w=dom.window,calls:{path:string;options:Record<string,unknown>}[]=[];
 Object.defineProperty(w,'crypto',{value:webcrypto,configurable:true});Object.defineProperty(w,'TextEncoder',{value:NodeTextEncoder,configurable:true});Object.defineProperty(w,'TextDecoder',{value:NodeTextDecoder,configurable:true});
 Object.defineProperty(w,'fetch',{value:async(path:string,options:Record<string,unknown>)=>{
  calls.push({path,options});const reply=replies.shift();if(!reply)throw Error('unexpected fetch');
  const bytes=new NodeTextEncoder().encode(typeof reply.body==='string'?reply.body:JSON.stringify(reply.body));
  return {status:reply.status,url:reply.url??origin+path,headers:{get:(name:string)=>name==='content-type'?(reply.contentType??'application/json'):name==='content-length'?(reply.declaredLength??String(bytes.byteLength)):null},arrayBuffer:async()=>bytes.buffer};
 },configurable:true});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {calls,run:async(expectedHref=href,expectedSalt=salt)=>JSON.parse(JSON.stringify(await fn(expectedHref,expectedSalt))) as {state:string;candidate:string|null},close:()=>w.close()};
}
const authenticated={authenticated:true},signedOut={authenticated:false},member={memberNumber:'PRIVATE12345'};

test('two authenticated session reads around userDetails return only a salted digest',async()=>{
 const f=fixture([{status:200,body:authenticated},{status:200,body:member},{status:200,body:authenticated}]);
 try{
  const result=await f.run();assert.equal(result.state,'ready');assert.match(result.candidate!,/^[a-f0-9]{64}$/);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  const expected=Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\0PRIVATE12345'))).toString('hex');assert.equal(result.candidate,expected);
  assert.deepEqual(f.calls.map(call=>call.path),['/mi/phoenix-gateway/session','/mi/phoenix-account-auth/v2/userDetails','/mi/phoenix-gateway/session']);
  for(const call of f.calls){assert.equal(call.options.credentials,'include');assert.equal(call.options.redirect,'error');assert.equal(call.options.cache,'no-store');assert.ok(call.options.signal);}
 }finally{f.close();}
});

test('remembered member data never proves identity without authenticated session before and after it',async()=>{
 for(const replies of [[{status:200,body:signedOut}],[{status:200,body:authenticated},{status:200,body:member},{status:200,body:signedOut}]] as Reply[][]){
  const f=fixture(replies);try{const result=await f.run();assert.equal(result.state,'signed-out');assert.equal(result.candidate,null);}finally{f.close();}
 }
});

test('access denial, malformed bodies, redirects and oversized responses fail closed without a candidate',async()=>{
 const cases:Reply[][]=[
  [{status:403,body:'denied',contentType:'text/html'}],
  [{status:200,body:'not-json'}],
  [{status:200,body:authenticated,url:'https://example.invalid/session'}],
  [{status:200,body:authenticated,declaredLength:'65537'}],
  [{status:200,body:authenticated},{status:200,body:{memberNumber:''}}],
 ];
 for(const replies of cases){const f=fixture(replies);try{const result=await f.run();assert.ok(['access-denied','unavailable'].includes(result.state));assert.equal(result.candidate,null);}finally{f.close();}}
});

test('wrong pinned href and invalid salt refuse before any endpoint request',async()=>{
 const f=fixture([]);try{assert.equal((await f.run(href+'other')).state,'context-changed');assert.equal((await f.run(href,'bad')).state,'context-changed');assert.equal(f.calls.length,0);}finally{f.close();}
});

test('same-document URL drift fails closed before reading an endpoint',async()=>{
 const dom=new JSDOM('<body></body>',{url:href,runScripts:'outside-only'}),w=dom.window;
 Object.defineProperty(w,'crypto',{value:webcrypto,configurable:true});Object.defineProperty(w,'TextEncoder',{value:NodeTextEncoder,configurable:true});Object.defineProperty(w,'TextDecoder',{value:NodeTextDecoder,configurable:true});
 let fetches=0;Object.defineProperty(w,'fetch',{value:async()=>{fetches++;throw Error('must not fetch');},configurable:true});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());w.history.replaceState({},'',href+'changed');
 try{const result=JSON.parse(JSON.stringify(await fn(href,salt)));assert.equal(result.state,'context-changed');assert.equal(result.candidate,null);assert.equal(fetches,0);}finally{w.close();}
});
