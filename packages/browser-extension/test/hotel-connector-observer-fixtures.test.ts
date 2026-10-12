import test from 'node:test';import {readFileSync} from 'node:fs';import {createHash} from 'node:crypto';import assert from 'node:assert/strict';import vm from 'node:vm';

import {originalProviderCases} from './fixtures/hotel-provider-replay.js';
import {bundledPrimitiveRecords,bundledPrimitiveInjections} from './fixtures/hotel-primitives.js';
import {HotelPrimitives,primitiveCapabilities} from '../src/hotel/connector/primitives/executor.js';
import {opaqueHandle} from '../src/hotel/connector/primitives/common.js';
const b:any={};const callbacks=await originalProviderCases(new URL('./hotel-recovery-page.test.ts',import.meta.url),{names:['observerFixture','endpoint','key'],into:b});
const sources=new Map();for(const[file,name]of[['document-page','hotelDocumentPrimitive'],['network-page','hotelNetworkObservation']])sources.set(name!,bundledPrimitiveRecords.find(r=>r.kind===(file==='document-page'?'document':'network'))!.text);
async function fixture(body:any={},status=200,mutate?:(n:any)=>void){
 const n=b.observerFixture(body,status);n.context.fetch=n.original;mutate?.(n);const w=n.context;Object.assign(w,{TextEncoder});
 // Original observerFixture is a synthetic DOM model. Add only the missing
 // native tree traversal surface, preserving its actual mutable objects and
 // native prototype getters. There is no recreated result or copied body.
 const typed=new WeakSet();const assign=(node:any,name:string)=>{if(!typed.has(node)){Object.assign(node,{nodeType:1,tagName:'INPUT',name,autocomplete:''});typed.add(node)}return node};
 const nodes=()=>{const forms=n.document.querySelectorAll('form'),users=forms.flatMap((f:any)=>f.querySelectorAll('input[name="username"]')).map((v:any)=>assign(v,'username')),passes=forms.flatMap((f:any)=>f.querySelectorAll('input[name="password"]')).map((v:any)=>assign(v,'password'));const all=n.document.querySelectorAll('input[type="password"]').map((v:any)=>assign(v,passes.includes(v)?'password':'other'));return [...new Set([...users,...passes,...all])].filter((v:any)=>v.isConnected)};
 n.document.createTreeWalker=()=>{const list=nodes();let i=0;return{nextNode:()=>list[i++]??null}};n.document.readyState='complete';
 const impls=new Map([...sources].map(([name,s])=>[name,vm.runInContext('('+s+')',w)]));
 const owner={clientId:'1'.repeat(32),operationId:'2'.repeat(32),epoch:'3'.repeat(32)},tab=opaqueHandle('tab'),controller=new AbortController();let latestKey='';const injected:any[]=[];
 const context:any={owner,provider:'hilton',deadline:Date.now()+60000,signal:controller.signal,bindHandle(){},capture(){},retainPrivateBytes(){},report429:async()=>{}};
 const api:any={tabs:{get:async()=>({id:5,url:w.location.href})},scripting:{executeScript:async(s:any)=>{const fn=impls.get(s.func.name)??vm.runInContext('('+s.func.toString()+')',w);if(s.func.name==='hotelNetworkObservation'){latestKey=s.args[0].key;injected.push(s.args[0].action)}const args=vm.runInContext('JSON',w).parse(JSON.stringify(s.args));const result=await fn(...args);return[{documentId:'one',result:structuredClone(result)}]}}};
 const primitive=new HotelPrimitives(api,{resolve:async()=>5},primitiveCapabilities,bundledPrimitiveInjections),document=await primitive.documentForTab(tab,context);
 const execute=async(method:string,params:any)=>primitive.execute({protocol:1,owner,requestId:opaqueHandle('node').id,method,params,deadline:context.deadline}as any,context);
 const observe=async(durationMs=5000)=>execute('network.observe',{document,endpoint:'hilton.login-observer',durationMs});
 const atSiteContinuation=()=>{const result=impls.get('hotelNetworkObservation')({action:'read',key:latestKey,href:w.location.href,expiresAt:Date.now()+2000});return structuredClone(result)};
 return{n,w,document,execute,observe,atSiteContinuation,injected};
}
const records:any[]=[];const facts=(r:any)=>Object.fromEntries(r.facts.map((v:any)=>[v.id,v.value]));
async function run(name:string,body:any,status:number,work:(f:any,o:any)=>Promise<any>,mutate?:(n:any)=>void){const f=await fixture(body,status,mutate);let o:any;try{o=await f.observe();const value=await work(f,o);records.push({name,value,fetches:f.n.count(),injected:f.injected});}finally{if(o)try{await f.execute('network.stop',{observer:o.observer})}catch{}}}
test('all original Hilton observer source shapes preserve finite evidence and page-continuation ordering',async()=>{
 assert.equal(createHash('sha256').update(readFileSync(new URL('./hotel-recovery-page.test.ts',import.meta.url))).digest('hex'),'db7e9b73d080bc996f8c21fd76bc9ea61d934251f5f9af530654386c3242b10a');
 assert.equal(callbacks.length,22);
await run('12-fixed-post-and-restore',{status:'CONTINUE',data:{userInfo:{hhonorsNumber:'123456789',privateValue:'synthetic-secret'}}},200,async(f,o)=>{for(const[url,method]of[[b.endpoint,'GET'],[b.endpoint+'?unexpected=1','POST'],[b.endpoint.replace('www.hilton.com','other.example'),'POST']])await f.n.fetch(url,method);const before=await f.execute('network.read',{observer:o.observer});const response=await f.n.fetch();assert.equal((await response.json()).status,'CONTINUE');const immediate=await f.execute('network.read',{observer:o.observer});await new Promise(r=>setTimeout(r,10));const settled=await f.execute('network.read',{observer:o.observer});const stop=await f.execute('network.stop',{observer:o.observer});assert.equal(vm.runInContext('fetch',f.w),f.n.original);assert.equal(facts(before)['login.request-count'],0);assert.equal(facts(immediate)['login.observation'],'accepted');assert.equal(facts(settled)['login.request-count'],1);assert.deepEqual(stop,{acknowledged:true});return{before:facts(before),immediate:facts(immediate),settled:facts(settled),stop}});
await run('13-classification-before-site-continuation',{status:'CONTINUE',data:{userInfo:{hhonorsNumber:'123456789'}}},200,async(f,o)=>{let atContinuation:any;await f.n.fetch().then((r:any)=>{atContinuation=f.atSiteContinuation();return r});await new Promise(r=>setTimeout(r,10));assert.equal(facts(atContinuation.result)['login.observation'],'accepted');return{atContinuation,settled:await f.execute('network.read',{observer:o.observer})}});
const classes:any[]=[[{status:'CHALLENGE'},200,'challenge'],[{status:'SOL'},200,'challenge'],[{error:{status:'invalid_password'}},401,'credential-rejected'],...[200,400,401].map(s=>[{error:{status:'invalid_grant'}},s,'credential-rejected']),...['invalid_entry','account_locked','account_admin_locked','unauthorized_client','invalid_callback','unknown_error','unexpected_error','sol'].map(v=>[{error:{status:v}},401,'request-observed']),[{error:{status:'system_error'}},500,'request-observed'],[{},403,'denied'],[{errors:[{extensions:{code:429}}]},200,'denied'],[{status:'CONTINUE',data:{userInfo:{hhonorsNumber:'***1234'}}},200,'request-observed'],[{status:'CONTINUE',data:{userInfo:{hhonorsNumber:'123456789'}},padding:'x'.repeat(66000)},200,'oversized']];
for(const[body,status,expected]of classes)await run('14-response-'+expected+'-'+status+'-'+(body.error?.status??body.status??''),body,status,async(f,o)=>{await f.n.fetch();await new Promise(r=>setTimeout(r,10));const r=await f.execute('network.read',{observer:o.observer});assert.doesNotMatch(JSON.stringify(r),/synthetic|123456789/);assert.equal(facts(r)['login.request-count'],1);assert.equal(r.complete,expected!=='oversized');if(expected==='oversized')assert.equal(r.limit,'bytes');else assert.equal(facts(r)['login.observation'],expected);return{expected,result:r}});
await run('14-duplicate',{status:'CHALLENGE'},200,async(f,o)=>{await f.n.fetch();await f.n.fetch();await new Promise(r=>setTimeout(r,10));return await f.execute('network.read',{observer:o.observer})});
await run('15-xhr',{},200,async(f,o)=>{const xhr=new f.n.XHR();xhr.open('POST',b.endpoint);xhr.send();xhr.responseText=JSON.stringify({error:{status:'invalid_credentials'},privateValue:'synthetic-secret'});xhr.status=401;xhr.dispatchEvent(new Event('loadend'));return f.execute('network.read',{observer:o.observer})});
await run('16-invalid-grant-private',{error:{status:'invalid_grant'},privateValue:'synthetic-secret'},401,async(f,o)=>{await f.n.fetch();await new Promise(r=>setTimeout(r,10));return f.execute('network.read',{observer:o.observer})});
await run('17-no-request',{},200,async(f,o)=>({read:await f.execute('network.read',{observer:o.observer}),stop:await f.execute('network.stop',{observer:o.observer})}));
await run('17-pending',{},200,async(f,o)=>{void f.n.fetch();await Promise.resolve();const read=await f.execute('network.read',{observer:o.observer});return{read,stop:await f.execute('network.stop',{observer:o.observer})}},n=>vm.runInContext('fetch=()=>new Promise(()=>{})',n.context));
await run('18-akamai',{},200,async(f,o)=>{f.n.document.dispatchEvent(new Event('akamai-challenge-noreload'));return {read:await f.execute('network.read',{observer:o.observer}),stop:await f.execute('network.stop',{observer:o.observer})}});
for(const kind of ['invalid','reset','retained','detached','ambiguous','replaced'])await run('19-21-'+kind,{},200,async(f,o)=>{f.n.diagnostic(kind);return{read:await f.execute('network.read',{observer:o.observer}),stop:await f.execute('network.stop',{observer:o.observer})}});

 assert.equal(records.length,33);
 for(const record of records){
  assert.doesNotMatch(JSON.stringify(record.value),/123456789|synthetic-secret/);
  const r=record.value.read??record.value;
  if(record.name==='14-duplicate'){assert.equal(facts(r)['login.request-count'],2);assert.equal(facts(r)['login.observation'],'challenge');}
  if(record.name==='15-xhr'||record.name==='16-invalid-grant-private')assert.equal(facts(r)['login.observation'],'credential-rejected');
  if(record.name==='17-no-request')assert.equal(facts(r)['login.request-count'],0);
  if(record.name==='17-pending')assert.equal(facts(r)['login.observation'],'response-unfinished');
  if(record.name==='18-akamai')assert.equal(facts(r)['login.observation'],'akamai-replay');
  if(record.name.startsWith('19-21-')){const kind=record.name.slice(6);assert.equal(facts(r)['login.form-reset'],['detached','ambiguous'].includes(kind)?'absent':['reset','replaced'].includes(kind)?'true':'false');assert.equal(facts(r)['login.form-invalid'],['detached','ambiguous'].includes(kind)?'absent':kind==='invalid'?'true':'false');}
 }
});

import {primitiveFixture} from './fixtures/hotel-primitives.js';
const loginHref='https://www.hilton.com/en/hilton-honors/login/';
const loginEndpoint='https://www.hilton.com/en/auth2/api/guest/login/example/';
const loginForm='<form><input type="text" name="username" value="PRIVATE_USER"><input type="password" name="password" value="PRIVATE_PASS"></form>';
test('observer classification preserves response identity and excludes unrelated requests without parsing',async()=>{
 const f=primitiveFixture({provider:'hilton',href:loginHref,html:loginForm});let clones=0;
 const response={url:loginEndpoint,redirected:false,type:'basic',status:200,headers:new Headers({'content-type':'application/json'}),body:{},clone(){clones++;return new Response('{"status":"CHALLENGE"}',{headers:{'content-type':'application/json'}})}};
 const original=Promise.resolve(response);f.win.fetch=(()=>original)as any;
 try{const o=await f.execute('network.observe',{document:await f.pin(),endpoint:'hilton.login-observer',durationMs:5000});
  for(const [url,method]of [[loginEndpoint,'GET'],[loginEndpoint+'?private=x','POST'],[loginEndpoint.replace('www.hilton.com','other.example'),'POST']]){assert.equal(f.win.fetch(url!,{method}),original);assert.equal(clones,0)}
  assert.equal(await f.win.fetch(loginEndpoint,{method:'POST'}),response);assert.equal(clones,1);assert.equal(facts(await f.execute('network.read',{observer:o.observer}))['login.observation'],'challenge');await f.execute('network.stop',{observer:o.observer});
 }finally{f.close()}
});
test('observer clone parsing stops at its existing three-second cap, expiry or explicit stop',async()=>{
 for(const mode of ['cap','expiry','stop']){
  const f=primitiveFixture({provider:'hilton',href:loginHref,html:loginForm});let cancels=0,reads=0,late:((v:any)=>void)|undefined;
  const response={url:loginEndpoint,redirected:false,type:'basic',status:200,headers:new Headers({'content-type':'application/json'}),body:{},clone(){return{body:{getReader(){return{read(){reads++;return new Promise(resolve=>{late=resolve})},cancel(){cancels++;return Promise.resolve()}}}}}}};f.win.fetch=(async()=>response)as any;
  try{const o=await f.execute('network.observe',{document:await f.pin(),endpoint:'hilton.login-observer',durationMs:mode==='expiry'?100:5000});const start=Date.now(),pending=f.win.fetch(loginEndpoint,{method:'POST'});while(!reads)await new Promise(r=>setTimeout(r,1));if(mode==='stop')await f.execute('network.stop',{observer:o.observer});assert.equal(await pending,response);assert.ok(cancels>=1);assert.ok(Date.now()-start<(mode==='cap'?4500:1500));if(mode==='cap')assert.ok(Date.now()-start>=2800);
   late!({done:false,value:new TextEncoder().encode('{"status":"CHALLENGE"}')});await Promise.resolve();
   if(mode!=='stop'){const r=await f.execute('network.read',{observer:o.observer});assert.equal(facts(r)['login.observation'],'response-unfinished');await f.execute('network.stop',{observer:o.observer});}
  }finally{f.close()}
 }
});
test('all password controls participate in ambiguity before any native value getter',async()=>{
 for(const extra of ['<input type="password">','<input type="password" name="other">','<input type="password" name="password">'])for(const altered of ['retained','reset','invalid']){
  const f=primitiveFixture({provider:'hilton',href:loginHref,html:loginForm});
  try{const o=await f.execute('network.observe',{document:await f.pin(),endpoint:'hilton.login-observer',durationMs:5000});const pass=f.win.document.querySelector('input[type=password]')as HTMLInputElement;if(altered==='reset')pass.value='';if(altered==='invalid')pass.setAttribute('aria-invalid','true');f.win.document.body.insertAdjacentHTML('beforeend',extra);
   let values=0;const descriptor=Object.getOwnPropertyDescriptor(f.win.HTMLInputElement.prototype,'value')!;Object.defineProperty(f.win.HTMLInputElement.prototype,'value',{...descriptor,get(){values++;throw Error('PRIVATE')}});
   const r=await f.execute('network.read',{observer:o.observer});assert.equal(facts(r)['login.form-reset'],'absent');assert.equal(facts(r)['login.form-invalid'],'absent');assert.equal(values,0);assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);await f.execute('network.stop',{observer:o.observer});assert.equal(values,0);
  }finally{f.close()}
 }
});
