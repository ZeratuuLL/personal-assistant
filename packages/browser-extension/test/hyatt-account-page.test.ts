import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {webcrypto,createHash} from 'node:crypto';
import {TextEncoder as NodeTextEncoder,TextDecoder as NodeTextDecoder} from 'node:util';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {validHyattAccountPageResult,hyattAccountReasonStage,hyattAccountPageReasons} from '../src/hotel/hyatt-account-page.js';
import {hyattAccountUrl,hyattAccountSignInUrl,hyattAccountProfileUrl} from '../src/hotel/hyatt-account-protocol.js';

// Serialized v8 member-profile reader under jsdom with a scripted profile
// endpoint. No browser, provider, cookie or storage is reached.
const salt='a'.repeat(64),encoder=new NodeTextEncoder();
const digestOf=(value:string)=>createHash('sha256').update(salt+'\0'+value).digest('hex');
const built=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hyatt-account-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'}),context=vm.createContext({});
vm.runInContext(built.outputFiles[0]!.text,context);const serialized=vm.runInContext('probe.hyattAccountPage.toString()',context) as string;assert.doesNotMatch(serialized,/__name|probe\./);
// MAIN world (account v11): no extension API, and only the existing Accept header.
assert.doesNotMatch(serialized,/\bchrome\.|\bbrowser\./);assert.deepEqual(serialized.match(/headers\s*:\s*\{[^}]*\}/g)?.map(value=>value.replace(/\s/g,'')),['headers:{Accept:"application/json"}']);

// `late` moves the page clock past the 5 s deadline at the named step while the
// promise itself still resolves promptly (an overdue timer that has not fired).
interface Reply {status?:number;url?:string;redirected?:boolean;type?:string|null;chunks?:Uint8Array[];reject?:boolean;hang?:'fetch'|'read';onFetch?:(w:any)=>void;late?:'fetch'|'read'|'hash';noBody?:boolean}
const json=(value:unknown)=>[encoder.encode(JSON.stringify(value))];
const account='PRIVATE12345',full={accountNumber:account,userName:'PRIVATEUSER',firstName:'PRIVATEFIRST'};
function fixture(html:string,reply:Reply={},url=hyattAccountUrl){
 const dom=new JSDOM('<body>'+html+'</body>',{url,runScripts:'outside-only'}),w=dom.window as any,calls:Record<string,unknown>[]=[],effects={cancelled:0,aborted:false};
 // A controllable page clock (the reader only uses Date.now()).
 const clock={value:1_000_000};Object.defineProperty(w,'Date',{value:{now:()=>clock.value}});
 Object.defineProperty(w,'crypto',{value:{subtle:{digest:async(name:string,data:Uint8Array)=>{if(reply.late==='hash')clock.value+=6000;return webcrypto.subtle.digest(name,data);}}}});
 Object.defineProperty(w,'TextEncoder',{value:NodeTextEncoder});Object.defineProperty(w,'TextDecoder',{value:NodeTextDecoder});
 // Page timers go through the outer realm so tests can use mock timers.
 Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>globalThis.setTimeout(fn,ms)});Object.defineProperty(w,'clearTimeout',{value:(id:any)=>globalThis.clearTimeout(id)});
 Object.defineProperty(w.Element.prototype,'getClientRects',{value(this:Element){return this.hasAttribute('data-hidden')?[]:[{}];}});
 for(const key of ['localStorage','sessionStorage','XMLHttpRequest'])try{Object.defineProperty(w,key,{get(){throw Error('private state forbidden');}});}catch{}
 Object.defineProperty(w.document,'cookie',{get(){throw Error('cookie forbidden');},configurable:true});
 Object.defineProperty(w,'fetch',{value:(input:unknown,init:any)=>{
  // Captured into the test realm (the page's objects belong to the jsdom realm).
  calls.push(JSON.parse(JSON.stringify({input,method:init.method,headers:init.headers,credentials:init.credentials,cache:init.cache,redirect:init.redirect})));
  init.signal.addEventListener('abort',()=>{effects.aborted=true;});reply.onFetch?.(w);if(reply.late==='fetch')clock.value+=6000;
  if(reply.reject)return Promise.reject(new TypeError('PRIVATE network detail'));
  if(reply.hang==='fetch')return new Promise(()=>{});
  const queue=[...(reply.chunks??json({profile:{full}}))];
  return Promise.resolve({status:reply.status??200,url:reply.url??hyattAccountProfileUrl,redirected:reply.redirected??false,
   headers:{get:(name:string)=>name.toLowerCase()==='content-type'?(reply.type===undefined?'application/json;charset=UTF-8':reply.type):null},
   body:reply.noBody?null:{getReader:()=>({read:()=>{
    if(queue.length){if(reply.late==='read')clock.value+=6000;return Promise.resolve({done:false,value:queue.shift()});}
    return reply.hang==='read'?new Promise(()=>{}):Promise.resolve({done:true,value:undefined});
   },cancel:()=>{effects.cancelled++;return Promise.resolve();}})}});
 }});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {calls,effects,run:async(route:string=url===hyattAccountSignInUrl?'sign-in':'account',href=url,expectedSalt=salt)=>JSON.parse(JSON.stringify(await fn(href,expectedSalt,route))),close:()=>w.close()};
}
async function read(reply:Reply,html='',url=hyattAccountUrl,route?:string){const f=fixture(html,reply,url);try{return {answer:await f.run(route),f};}finally{f.close();}}
const reason=(value:string)=>({state:'context-changed',candidates:[],reason:value});

test('member profile yields only the salted digest of profile.full.accountNumber from one fixed no-cache GET',async()=>{
 const {answer,f}=await read({chunks:json({profile:{full,extended:{loyaltyAccountNumber:account}}})});
 assert.deepEqual(answer,{state:'ready',candidates:[digestOf(account)]});assert.ok(validHyattAccountPageResult(answer));
 assert.deepEqual(f.calls,[{input:hyattAccountProfileUrl,method:'GET',headers:{Accept:'application/json'},credentials:'same-origin',cache:'no-store',redirect:'error'}]);
 assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
 // A wrong salt yields a different digest (no proof reuse across bindings).
 const other=fixture('',{chunks:json({profile:{full}})});try{assert.notDeepEqual((await other.run('account',hyattAccountUrl,'b'.repeat(64))).candidates,[digestOf(account)]);}finally{other.close();}
});

test('explicit profile null is signed-out on both routes; a missing profile key or error envelope is shape-invalid',async()=>{
 assert.deepEqual((await read({chunks:json({profile:null})})).answer,{state:'signed-out',candidates:[]});
 assert.deepEqual((await read({chunks:json({profile:null})},'',hyattAccountSignInUrl)).answer,{state:'signed-out',candidates:[]});
 // An error envelope is refused before any classification, beside a null or a full profile.
 for(const body of [{profile:null,error:'PRIVATE'},{profile:null,errors:[{code:'PRIVATE'}]},{profile:{full},errors:[]},{profile:{full},error:null}])
  assert.deepEqual((await read({chunks:json(body)})).answer,reason('profile-shape-invalid'),JSON.stringify(body));
 for(const body of [{},{errors:[{code:'PRIVATE'}]},[],{data:{profile:null}},{profile:{}},{profile:{full:null}},{profile:'PRIVATE'},{profile:{full:{accountNumber:'A1'},extended:'PRIVATE'}},'PRIVATE',null])
  assert.deepEqual((await read({chunks:json(body)})).answer,reason('profile-shape-invalid'),JSON.stringify(body));
});

test('a profile without an account number, or an invalid one, is never proof',async()=>{
 for(const value of [{userName:'PRIVATEUSER'},{accountNumber:''},{accountNumber:null,userName:'PRIVATEUSER'}])
  assert.deepEqual((await read({chunks:json({profile:{full:value}})})).answer,reason('profile-identity-missing'),JSON.stringify(value));
 for(const value of [12345,'PRIVATE value!',['PRIVATE'],'-PRIVATE','A'.repeat(65)])
  assert.deepEqual((await read({chunks:json({profile:{full:{accountNumber:value}}})})).answer,reason('profile-identity-invalid'),String(value));
});

test('extended and rendered member-card/header props must agree with the account number',async()=>{
 for(const extended of [{loyaltyAccountNumber:'PRIVATE99999'},{loyaltyAccountNumber:12345}])
  assert.deepEqual((await read({chunks:json({profile:{full,extended}})})).answer,reason('profile-identity-conflict'));
 assert.deepEqual((await read({chunks:json({profile:{full,extended:{}}})})).answer.state,'ready');
 const props=(id:string)=>`<script type="text/props">${JSON.stringify({auth:{profile:{goldpassportId:id}}})}</script>`;
 assert.deepEqual((await read({},`<div data-bookends="member-card">${props(account)}</div><div data-bookends="ecom-header">${props(account)}</div>`)).answer.state,'ready');
 assert.deepEqual((await read({},`<div data-bookends="member-card">${props(account)}</div><div data-bookends="ecom-header">${props('PRIVATE00000')}</div>`)).answer,reason('profile-identity-conflict'));
 // Every present props script must carry the same string id; anything else is a conflict.
 const script=(text:string)=>`<div data-bookends="member-card"><script type="text/props">${text}</script></div>`;
 for(const text of ['{PRIVATE not json',JSON.stringify({auth:{profile:{goldpassportId:12345}}}),JSON.stringify({auth:{profile:{}}}),JSON.stringify({auth:null}),'['+' '.repeat(70000)+']'])
  assert.deepEqual((await read({},script(text))).answer,reason('profile-identity-conflict'),text.slice(0,40));
 assert.deepEqual((await read({},Array.from({length:9},()=>script(JSON.stringify({auth:{profile:{goldpassportId:account}}}))).join(''))).answer,reason('profile-identity-conflict'),'more than 8 scripts');
 assert.deepEqual((await read({},Array.from({length:8},()=>script(JSON.stringify({auth:{profile:{goldpassportId:account}}}))).join(''))).answer.state,'ready');
});

test('a valid account on the sign-in route is a route conflict, never ready',async()=>{
 const {answer}=await read({},'',hyattAccountSignInUrl);assert.deepEqual(answer,reason('profile-route-conflict'));
 assert.deepEqual((await read({chunks:json({profile:{full:{userName:'PRIVATEUSER'}}})},'',hyattAccountSignInUrl)).answer,reason('profile-identity-missing'));
});

test('HTTP errors, redirects and non-JSON bodies are finite reasons, never signed-out or access-denied',async()=>{
 for(const [status,expected] of [[401,'profile-http-4xx'],[403,'profile-http-4xx'],[404,'profile-http-4xx'],[429,'profile-http-429'],[500,'profile-http-5xx'],[503,'profile-http-5xx'],[204,'profile-http-other'],[302,'profile-http-other']] as const)
  assert.deepEqual((await read({status,chunks:json({profile:null})})).answer,reason(expected),String(status));
 assert.deepEqual((await read({redirected:true})).answer,reason('profile-redirected'));
 assert.deepEqual((await read({url:'https://www.hyatt.com/en-US/member/sign-in?PRIVATE=1'})).answer,reason('profile-redirected'));
 // v9 response-shape reasons (formerly one `profile-not-json`).
 // Explicit non-JSON types are never accepted (v10 reads only untyped responses).
 for(const [type,expected] of [['application/jsonx','profile-mime-other'],['application/problem+json','profile-mime-other'],['text/plain','profile-mime-other'],
  ['text/html','profile-mime-html'],['text/html; x=application/json','profile-mime-html']] as const)assert.deepEqual((await read({type})).answer,reason(expected),String(type));
 // An explicit wrong type is not read at all.
 const unread=await read({type:'text/plain',chunks:[encoder.encode('PRIVATE')]});assert.equal(unread.f.effects.cancelled,0);
 assert.equal((await read({type:' Application/JSON ; charset=utf-8'})).answer.state,'ready','exact media type, any parameters');
 assert.deepEqual((await read({chunks:[encoder.encode('{PRIVATE')]})).answer,reason('profile-json-invalid'));
 assert.deepEqual((await read({chunks:[Uint8Array.from([0x7b,0xff,0x7d])]})).answer,reason('profile-utf8-invalid'));
 assert.deepEqual((await read({noBody:true})).answer,reason('profile-body-missing'));
 assert.deepEqual((await read({chunks:[]})).answer,reason('profile-body-empty'));
 const failed=await read({reject:true});assert.deepEqual(failed.answer,reason('profile-request-failed'));assert.doesNotMatch(JSON.stringify(failed.answer),/PRIVATE/);
});

// v10: an untyped response is read under the same strict checks.
test('an untyped profile response yields proof only from a strictly valid account body; its null is never signed-out',async()=>{
 for(const type of [null,'',' ; charset=utf-8']){
  // A valid account, with matching extended and rendered props, gives the exact digest.
  const props=`<div data-bookends="member-card"><script type="text/props">${JSON.stringify({auth:{profile:{goldpassportId:account}}})}</script></div>`;
  for(const [body,html] of [[{profile:{full}},''],[{profile:{full,extended:{loyaltyAccountNumber:account}}},props]] as const)
   assert.deepEqual((await read({type,chunks:json(body)},html)).answer,{state:'ready',candidates:[digestOf(account)]},String(type));
  // profile:null is an unconfirmed negative on both routes.
  assert.deepEqual((await read({type,chunks:json({profile:null})})).answer,reason('profile-mime-missing-null'));
  assert.deepEqual((await read({type,chunks:json({profile:null})},'',hyattAccountSignInUrl)).answer,reason('profile-mime-missing-null'));
  // Every other failure keeps its existing specific reason.
  for(const [chunks,expected] of [
   [json({profile:null,error:'PRIVATE'}),'profile-shape-invalid'],[json({profile:{full},errors:[]}),'profile-shape-invalid'],[json({}),'profile-shape-invalid'],
   [[encoder.encode('{PRIVATE')],'profile-json-invalid'],[[encoder.encode('<html><h1>Access Denied</h1>PRIVATE</html>')],'profile-json-invalid'],
   [[Uint8Array.from([0x7b,0xff,0x7d])],'profile-utf8-invalid'],[[],'profile-body-empty'],[json({profile:{full:{userName:'PRIVATEUSER'}}}),'profile-identity-missing'],
  ] as [Uint8Array[],string][]){const {answer}=await read({type,chunks});assert.deepEqual(answer,reason(expected),expected);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE|Denied/);}
  assert.deepEqual((await read({type,noBody:true})).answer,reason('profile-body-missing'));
  // The route rule and the limits are unchanged.
  assert.deepEqual((await read({type},'',hyattAccountSignInUrl)).answer,reason('profile-route-conflict'));
  const large=await read({type,chunks:[new Uint8Array(200*1024).fill(32),new Uint8Array(100*1024).fill(32)]});assert.deepEqual(large.answer,reason('profile-too-large'));assert.equal(large.f.effects.cancelled,1);
  assert.deepEqual((await read({type,late:'read'})).answer,reason('profile-timeout'));
 }
 // Explicit JSON is unchanged: null is still signed-out.
 assert.deepEqual((await read({chunks:json({profile:null})})).answer,{state:'signed-out',candidates:[]});
});

test('an HTML profile response names only a fixed response-heading class, never a state or text',async()=>{
 const html=(body:string)=>[encoder.encode('<!doctype html><html><head><title>PRIVATE title</title></head><body>'+body+'</body></html>')];
 for(const [body,expected] of [
  ['<h1>Access Denied</h1><p>PRIVATE reference 12345</p>','profile-html-denied'],
  ['<h2>Verify you are human</h2><p>PRIVATE</p>','profile-html-challenge'],
  // The parsed document is detached: a hidden heading is still matched (no layout).
  ['<div hidden><h1>Forbidden</h1></div>','profile-html-denied'],
  ['<h1>Welcome PRIVATE</h1><p>Sign in</p>','profile-mime-html'],
  ['<script>window.PRIVATE=1</script>','profile-mime-html'],
 ] as const){
  const {answer}=await read({type:'text/html; charset=utf-8',chunks:html(body)});
  assert.deepEqual(answer,reason(expected),body);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE|Denied|Forbidden|Verify|Welcome/);
 }
 // The same 256 KiB limit applies before any parsing.
 assert.deepEqual((await read({type:'text/html',chunks:[new Uint8Array(200*1024).fill(32),new Uint8Array(100*1024).fill(32)]})).answer,reason('profile-too-large'));
});

test('body over 256 KiB cancels the stream',async()=>{
 const {answer,f}=await read({chunks:[new Uint8Array(200*1024).fill(32),new Uint8Array(100*1024).fill(32)]});
 assert.deepEqual(answer,reason('profile-too-large'));assert.equal(f.effects.cancelled,1);assert.equal(f.effects.aborted,true);
});

test('one 5 s deadline covers the request and the stream; timeouts abort and cancel',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const flush=async()=>{for(let i=0;i<50;i++)await Promise.resolve();};
 const hung=fixture('',{hang:'fetch'});try{const pending=hung.run();await flush();t.mock.timers.tick(5000);assert.deepEqual(await pending,reason('profile-timeout'));assert.equal(hung.effects.aborted,true);}finally{hung.close();}
 const stalled=fixture('',{hang:'read',chunks:[encoder.encode('{"profile":')]});
 try{const pending=stalled.run();await flush();t.mock.timers.tick(5000);assert.deepEqual(await pending,reason('profile-timeout'));assert.equal(stalled.effects.cancelled,1);assert.equal(stalled.effects.aborted,true);}finally{stalled.close();}
});

test('a value resolved after the deadline is a timeout even before the overdue timer fires, including hash and signed-out',async()=>{
 const fetched=await read({late:'fetch'});assert.deepEqual(fetched.answer,reason('profile-timeout'));assert.equal(fetched.f.effects.aborted,true);
 const streamed=await read({late:'read',chunks:json({profile:null})});assert.deepEqual(streamed.answer,reason('profile-timeout'),'late null is never signed-out');assert.equal(streamed.f.effects.aborted,true);
 const hashed=await read({late:'hash'});assert.deepEqual(hashed.answer,reason('profile-timeout'),'late hash is never ready');assert.doesNotMatch(JSON.stringify(hashed.answer),/PRIVATE/);
});

test('challenge and denial are checked before any request; bad pins, salts and routes make no request',async()=>{
 for(const [html,state] of [['<input autocomplete="one-time-code">','challenge'],['<h1>Access Denied</h1>','access-denied'],['<h2>Verify you are human</h2>','challenge']] as const){
  const {answer,f}=await read({},html);assert.deepEqual(answer,{state,candidates:[]});assert.equal(f.calls.length,0);
 }
 for(const [href,expectedSalt,route] of [[hyattAccountUrl+'/other',salt,'account'],[hyattAccountUrl,'bad','account'],[hyattAccountUrl,salt,'loyalty']]){
  const f=fixture('',{});try{assert.deepEqual(await f.run(route,href,expectedSalt),reason('pin-invalid'));assert.equal(f.calls.length,0);}finally{f.close();}
 }
 // The reader refuses a route that does not match its exact href, even when pinned.
 for(const [url,route] of [[hyattAccountSignInUrl,'account'],[hyattAccountUrl,'sign-in']]){
  const f=fixture('',{},url);try{assert.deepEqual(await f.run(route,url),reason('pin-invalid'));assert.equal(f.calls.length,0);}finally{f.close();}
 }
 // The document moving during the request discards the answer.
 const moved=await read({onFetch:w=>w.history.replaceState(null,'','/profile/en-US/other')});assert.deepEqual(moved.answer,reason('pin-invalid'));
});

test('every profile reason maps to a fixed account stage',()=>{
 for(const value of hyattAccountPageReasons.filter(item=>item.startsWith('profile-')))assert.equal(hyattAccountReasonStage(value),'account-'+value);
 assert.equal(validHyattAccountPageResult(reason('profile-route-conflict')),true);assert.equal(validHyattAccountPageResult(reason('profile-PRIVATE')),false);
});
