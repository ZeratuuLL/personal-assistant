import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {originalProviderCases,type FixtureDriver} from './fixtures/hotel-provider-replay.js';
import {primitiveFixture} from './fixtures/hotel-primitives.js';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {marriottLoginShapeFields} from '../src/hotel/connector/security-registry.js';
import {bounds} from '../src/hotel/connector/contract.js';

const href='https://www.marriott.com/sign-in.mi',html='<form><input type="text"><input type="password"><button type="submit">Sign In</button></form>';
const facts=marriottLoginShapeFields.map(field=>`marriott.login-shape.${field}` as const);
const source=serializeHotelPage(new URL('../src/hotel/connector/primitives/document-page.ts',import.meta.url),'hotelDocumentPrimitive');
const file=new URL('./marriott-recovery-page.test.ts',import.meta.url);
const names=['Marriott form shape names the first failing check without touching the page','shape retains its distinct submit, target and action policies without delaying its read'];
const property=(name:string)=>name.replace(/-([a-z])/g,(_m,c:string)=>c.toUpperCase());
function shape(observation:any){assert.equal(observation.complete,true);assert.equal(observation.facts.length,13);return Object.fromEntries(observation.facts.map((v:any)=>[property(v.id.slice('marriott.login-shape.'.length)),v.value==='true'?true:v.value==='false'?false:v.value]));}

test('N3b all 19 original Marriott read-only shape variants preserve counts first failure and synchronous capture',async t=>{
 assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),'b87ff6175546e8ce3b26dd6894152c9212a376226dd2624e04f6e5e846bd384a');
 let reads=0,refused=0;
 const driver:FixtureDriver={names:['marriottRecoveryPage'],dispatch(_name,args,context,_dom,original){
  if(args[1]!=='shape'){assert.equal(args[1],'inspect');return original();}
  reads++;const f=primitiveFixture({href:context.location.href,html:''});try{
   // Translate the original minimal synthetic Element fixture into native DOM.
   // Copy structural inputs only, never the source result or credential values.
   const copy=(input:any):Element=>{const el=f.win.document.createElement(input.tag);for(const [key,value]of Object.entries(input.attrs))el.setAttribute(key,String(value));if(input.hidden)el.setAttribute('hidden','');if(input.disabled)el.setAttribute('disabled','');if(input.readOnly)el.setAttribute('readonly','');if(input.textContent)el.appendChild(f.win.document.createTextNode(input.textContent));for(const child of input.children)el.appendChild(copy(child));return el;};
   for(const child of context.document.children)f.win.document.body.appendChild(copy(child));
   for(const input of f.win.document.querySelectorAll('input:not([type="submit"])'))Object.defineProperty(input,'value',{get(){assert.fail('shape cannot read credentials')},set(){assert.fail('shape cannot write credentials')}});
   for(const event of ['input','change','click','submit'])f.win.document.addEventListener(event,()=>assert.fail('shape has no effects'));
   const kernel=f.win.eval('('+source+')') as (...args:any[])=>any,base={owner:'shape-fixture',document:{kind:'document',id:'6'.repeat(32)},href:args[0],origin:'https://www.marriott.com',deadline:Date.now()+30000,maxNodes:bounds.domDefaultNodes,maxRows:bounds.documentRows,maxBytes:bounds.domExportBytes};
   const pin=kernel({...base,operation:'pin',params:{}});
   if(!pin.ok){assert.equal(pin.code,'document-changed');refused++;return {reason:'untrusted'};}
   const r=kernel({...base,operation:'document.probe',params:{facts}});assert.equal(r.ok,true);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|other.example/);return shape(r.result);
  }finally{f.close();}
 }};
 const legacy=(await originalProviderCases(file)).filter(c=>names.includes(c.name)),actual=(await originalProviderCases(file,undefined,driver)).filter(c=>names.includes(c.name));assert.deepEqual(legacy.map(c=>c.name),names);assert.deepEqual(actual.map(c=>c.name),names);
 for(let i=0;i<2;i++)await t.test(names[i]!,async child=>{await child.test('original assertions',async ctx=>{await legacy[i]!.run(ctx)});await child.test('source-shaped primitive capture',async ctx=>{await actual[i]!.run(ctx)});});assert.equal(reads,19);assert.equal(refused,1);
});

test('R2 Marriott shape is a fixed read-only recipe with exact route guards and explicit bounds',async()=>{
 for(const [provider,url]of [['marriott',href+'?private=1'],['marriott','https://www.marriott.com/'],['hilton','https://www.hilton.com/en/hilton-honors/login/']] as const){const f=primitiveFixture({provider,href:url,html});try{await assert.rejects(async()=>f.execute('document.probe',{document:await f.pin(),facts}),(e:any)=>e.code==='unauthorized-origin');}finally{f.close();}}
 const f=primitiveFixture({href,html});try{
  let clicks=0;f.win.document.addEventListener('click',()=>clicks++);const r=shape(await f.execute('document.probe',{document:await f.pin(),facts}));assert.equal(r.reason,'ready');assert.equal(clicks,0);
 }finally{f.close();}
 for(const markup of ['<section>'.repeat(66)+html+'</section>'.repeat(66),'<span></span>'.repeat(12001)+html]){const f=primitiveFixture({href,html:markup});try{const r=await f.execute('document.probe',{document:await f.pin(),facts});assert.equal(r.complete,false);assert.equal(r.limit,'nodes');assert.deepEqual(r.facts,[]);}finally{f.close();}}
});

test('R2 Marriott shape retains independent diagnostic policies without exporting private exception or label text',async()=>{
 for(const scenario of ['many','count-precedence','detached','input-submit','exception']){
  const f=primitiveFixture({href,html});try{
   const form=f.win.document.querySelector('form')!,username=f.win.document.querySelector('input')!,button=f.win.document.querySelector('button')!;
   if(scenario==='many')form.insertAdjacentHTML('afterend',html);
   if(scenario==='count-precedence'){username.setAttribute('type','email');button.setAttribute('disabled','');form.setAttribute('action','https://other.example/PRIVATE');}
   if(scenario==='detached')username.setAttribute('form','missing');
   if(scenario==='input-submit')button.outerHTML='<input type="submit" value=" Sign   In ">';
   if(scenario==='exception')Object.defineProperty(username,'readOnly',{get(){throw Error('PRIVATE_EXCEPTION')}});
   const r=await f.execute('document.probe',{document:await f.pin(),facts});const result=shape(r);assert.equal(result.reason,({many:'forms-many','count-precedence':'username-count',detached:'detached','input-submit':'ready',exception:'read-failed'} as any)[scenario]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|other.example/);
  }finally{f.close();}
 }
});

test('R2 Marriott shape reports the exact submit-label byte boundary without inventing node exhaustion',async()=>{
 for(const size of [8192,8193])for(const kind of ['button','input']){
  const f=primitiveFixture({href,html});try{
   const button=f.win.document.querySelector('button')!;
   if(kind==='button')button.textContent='x'.repeat(size);
   else button.outerHTML='<input type="submit" value="'+'x'.repeat(size)+'">';
   const r=await f.execute('document.probe',{document:await f.pin(),facts});
   if(size===8192){assert.equal(shape(r).reason,'submit-count');assert.equal(r.limit,null);}
   else{assert.equal(r.complete,false);assert.equal(r.limit,'bytes');assert.deepEqual(r.facts,[]);assert.ok(r.visitedNodes>0&&r.visitedNodes<20);}
  }finally{f.close();}
 }
});
