import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {validMarriottNativeSearchPageResult} from '../src/hotel/providers/marriott/destination-contract.js';
const bundle=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/providers/marriott/destination-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',keepNames:false,globalName:'pageExports',logLevel:'silent'});
const compiled=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,compiled);
const serialized=vm.runInContext('pageExports.marriottDestinationPage.toString()',compiled) as string;
assert.doesNotMatch(serialized,/__name|module\.exports|pageExports/);
const label='MiamiFL USA';
const input='<input name="input-text-Destination" aria-controls="places">';
const option=(id='fresh-choice',text=label)=>`<li role="option" id="${id}">${text}</li>`;
const catalog=(body=option())=>`<ul id="places" role="listbox">${body}</ul>`;
function fixture(body=input+catalog()+'<button type="button">Find Hotels</button>'){
 const dom=new JSDOM(body,{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 let now=1000;const hooks={wait:(time:number)=>{}};const calls={click:0,input:0,set:0,read:0};
 Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});
 Object.defineProperty(w.Date,'now',{value:()=>now});
 Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;hooks.wait(now);setImmediate(fn);return 0;}});
 Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 const value=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;
 Object.defineProperty(w.HTMLInputElement.prototype,'value',{...value,get:function(){calls.read++;return value.get!.call(this);},set:function(v:string){calls.set++;value.set!.call(this,v);}});
 w.document.addEventListener('click',()=>calls.click++);w.document.addEventListener('input',()=>calls.input++);
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,calls,hooks,elapsed:()=>now-1000,elapse:(ms:number)=>{now+=ms;},nativeSet:(field:Element,text:string)=>value.set!.call(field,text),run:async(mode:'select'|'submit'='select',destination='MiamiFL, USA',selected=label,deadline=45000)=>{
  const raw=JSON.parse(JSON.stringify(await fn(destination,w.location.href,deadline,mode==='select'?'public-select':'submit',selected)));const {optionLabel,choices,...result}=raw;assert.ok(validMarriottNativeSearchPageResult(result,mode));return result;
 },close:()=>dom.window.close()};
}
test('serialized exact fresh choice is clicked once and own-filled field comparison exports no value or IDs',async()=>{
 const f=fixture();try{
  const field=f.w.document.querySelector('input')!;Object.defineProperty(field,'value',{get(){throw Error('Never read custom/preexisting value');}});
  field.addEventListener('input',()=>{assert.equal(f.calls.read,0);});
  f.w.document.querySelector('li')!.addEventListener('click',()=>{f.nativeSet(field,'Miami FL USA');});
  const result=await f.run();assert.deepEqual(result,{outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null});assert.deepEqual(f.calls,{click:1,input:1,set:1,read:1});assert.doesNotMatch(JSON.stringify(result),/fresh-choice|Miami/);
 }finally{f.close();}
});
test('ambiguous labels, unknown exact label, stale duplicate ID and disabled option do not click',async()=>{
 for(const body of [catalog(option()+option('second')),catalog(option('same')+option('same')),catalog('<li role="option" id="choice" aria-disabled="true">'+label+'</li>'),catalog(option('choice','Miami BeachFL, USA'))]){
  const f=fixture(input+body);try{assert.equal((await f.run()).outcome,'selection-unverified');assert.equal(f.calls.click,0);}finally{f.close();}
 }
});
test('one click with unchanged own-filled value is unverified and never repeated',async()=>{
 const f=fixture();try{assert.equal((await f.run()).outcome,'selection-unverified');assert.equal(f.calls.click,1);assert.equal(f.calls.input,1);}finally{f.close();}
});
test('a visible remounted declared catalog cannot prove dismissal when pre-click input already matches label',async()=>{
 const f=fixture();try{
  f.w.document.querySelector('li')!.addEventListener('click',()=>{f.w.document.querySelector('ul')!.outerHTML=catalog();});
  assert.equal((await f.run('select',label)).outcome,'selection-unverified');assert.equal(f.calls.click,1);
 }finally{f.close();}
 const dismissed=fixture();try{dismissed.w.document.querySelector('li')!.addEventListener('click',()=>dismissed.w.document.querySelector('ul')!.remove());assert.equal((await dismissed.run('select',label)).outcome,'selection-verified');}finally{dismissed.close();}
});
test('public form rerender reacquires the field for verification without a second fill',async()=>{
 const f=fixture();try{f.w.document.querySelector('li')!.addEventListener('click',()=>{f.w.document.body.innerHTML=input;f.nativeSet(f.w.document.querySelector('input')!,label);});assert.equal((await f.run()).outcome,'selection-verified');assert.equal(f.calls.set,1);assert.equal(f.calls.click,1);}finally{f.close();}
});
test('submit rechecks selected field, uses one native click, and does not fill or export values',async()=>{
 const f=fixture();try{f.nativeSet(f.w.document.querySelector('input')!,label);assert.deepEqual(await f.run('submit'),{outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null});assert.equal(f.calls.click,1);assert.equal(f.calls.set,0);assert.equal(f.calls.input,0);}finally{f.close();}
 const changed=fixture();try{changed.nativeSet(changed.w.document.querySelector('input')!,'Orlando');assert.equal((await changed.run('submit')).outcome,'site-changed');assert.equal(changed.calls.click,0);}finally{changed.close();}
});
test('readonly and aria-disabled destination inputs remain terminal diagnostics in select and submit modes',async()=>{
 for(const [attribute,reason] of [['readonly','input-readonly'],['aria-disabled="true"','input-aria-disabled']] as const)for(const mode of ['select','submit'] as const){
  const f=fixture(`<input name="input-text-Destination" ${attribute} aria-controls="places"><input name="input-text-Destination ">`+catalog()+'<button type="button">Find Hotels</button>');try{
   f.nativeSet(f.w.document.querySelector('input')!,label);const result=await f.run(mode);
   assert.deepEqual(result.diagnostic,{stage:mode==='select'?'input-readiness':'catalog-read',reason});assert.equal(f.calls.click,0);assert.equal(f.calls.input,0);assert.equal(f.calls.set,0);assert.equal(f.calls.read,0);
  }finally{f.close();}
 }
});
test('submit rejects private, ambiguous, disabled and foreign/native form actions without clicking',async()=>{
 for(const body of [
  '<form action="/reservation">'+input+'<button>Find Hotels</button></form>',
  '<form action="https://foreign.example/search">'+input+'<button>Find Hotels</button></form>',
  '<form action="javascript:alert(1)">'+input+'<button>Find Hotels</button></form>',
  '<form action="https://user:pass@www.marriott.com/search">'+input+'<button>Find Hotels</button></form>',
  '<form action="/%61ccount">'+input+'<button>Find Hotels</button></form>',
  '<form action="/search">'+input+'<button formaction="https://foreign.example/">Find Hotels</button></form>',
  '<form>'+input+'<input type="password"><button>Find Hotels</button></form>',
  input+'<button disabled>Find Hotels</button>',input+'<button>Find Hotels</button><button>Find Hotels</button>',
 ]){const f=fixture(body);try{f.nativeSet(f.w.document.querySelector('input')!,label);assert.equal((await f.run('submit')).outcome,'site-changed');assert.equal(f.calls.click,0);}finally{f.close();}}
});
test('refusal precedes actions and sensitive catalog scope never exports or selects',async()=>{
 for(const mode of ['select','submit'] as const){const f=fixture('<h1>Access denied</h1>'+input+catalog()+'<button>Find Hotels</button>');try{assert.equal((await f.run(mode)).outcome,'access-denied');assert.equal(f.calls.click,0);assert.equal(f.calls.set,0);}finally{f.close();}}
 const f=fixture(input+catalog(option()+'<input type="password">'));try{assert.equal((await f.run()).outcome,'selection-unverified');assert.equal(f.calls.click,0);}finally{f.close();}
});


test('r7 default entries wait under the existing catalog deadline until the exact target, with one fill/event/click',async()=>{
 const f=fixture(input+catalog(option('default','Miami BeachFL, USA')));try{
  f.hooks.wait=time=>{if(time>=2000)f.w.document.querySelector('ul')!.innerHTML=option();};
  f.w.document.addEventListener('click',event=>{if((event.target as Element).id==='fresh-choice')f.nativeSet(f.w.document.querySelector('input')!,label);});
  assert.deepEqual(await f.run(),{outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null});
  assert.equal(f.elapsed(),1000);assert.deepEqual(f.calls,{click:1,input:1,set:1,read:1});
 }finally{f.close();}
});
test('r7 no exact target waits only the original ten-second or operation deadline, without clicking or reading field values',async()=>{
 for(const deadline of [45000,1500]){const f=fixture(input+catalog(option('default','Miami BeachFL, USA')));try{
  assert.deepEqual(await f.run('select','Miami',label,deadline),{outcome:'selection-unverified',diagnostic:null,selectionReason:'no-option',selectionEvidence:null});assert.equal(f.elapsed(),deadline===1500?500:10000);assert.deepEqual(f.calls,{click:0,input:1,set:1,read:0});
 }finally{f.close();}}
});
test('r7 persistent catalogs and duplicate exact matches are ambiguous; exact disabled option is unusable',async()=>{
 for(const [body,reason] of [
  [input+catalog(option()+option('second')),'ambiguous'],
  ['<input name="input-text-Destination" aria-controls="places second">'+catalog()+'<ul id="second" role="listbox">'+option('other','OrlandoFL, USA')+'</ul>','ambiguous'],
  [input+catalog('<li role="option" id="fresh-choice" aria-disabled="true">'+label+'</li>'),'option-unusable'],
 ] as const){const f=fixture(body);try{assert.equal((await f.run()).selectionReason,reason);assert.equal(f.elapsed(),body.includes('aria-controls="places second"')?10000:0);assert.deepEqual(f.calls,{click:0,input:1,set:1,read:0});}finally{f.close();}}
});
test('r7 post-click ambiguity and unchanged field report post-click with exactly one action',async()=>{
 for(const ambiguous of [false,true]){const f=fixture();try{
  if(ambiguous)f.w.document.querySelector('li')!.addEventListener('click',()=>{f.w.document.querySelector('input')!.setAttribute('aria-controls','places second');f.w.document.body.insertAdjacentHTML('beforeend','<ul id="second" role="listbox">'+option('second')+'</ul>');});
  assert.equal((await f.run()).selectionReason,'post-click');assert.equal(f.calls.click,1);assert.equal(f.calls.set,1);assert.equal(f.calls.input,1);assert.ok(f.calls.read>=1);
 }finally{f.close();}}
});
test('r7 pin/input/refusal changes during exact-label wait fail with null reason and no click',async()=>{
 for(const kind of ['pin','hidden','refusal'] as const){const f=fixture(input+catalog(option('default','Miami BeachFL, USA')));try{
  f.hooks.wait=()=>{if(kind==='pin')f.w.history.pushState({},'', '/default.mi');if(kind==='hidden')f.w.document.querySelector('input')!.setAttribute('hidden','');if(kind==='refusal')f.w.document.body.insertAdjacentHTML('afterbegin','<h1>Access denied</h1>');};
  const result=await f.run();assert.equal(result.outcome,kind==='refusal'?'access-denied':'site-changed');assert.equal(result.selectionReason,null);assert.equal(f.calls.click,0);assert.equal(f.calls.set,1);assert.equal(f.calls.input,1);assert.equal(f.calls.read,0);assert.equal(f.elapsed(),250);
 }finally{f.close();}}
});


test('r7 a late timer callback or fresh option checks crossing the catalog deadline cannot click',async()=>{
 const late=fixture(input+catalog(option('default','Miami BeachFL, USA')));try{
  late.hooks.wait=()=>{late.elapse(10000);late.w.document.querySelector('ul')!.innerHTML=option();};
  assert.equal((await late.run()).selectionReason,'no-option');assert.equal(late.calls.click,0);assert.equal(late.calls.read,0);assert.equal(late.calls.set,1);assert.equal(late.calls.input,1);
 }finally{late.close();}
 const crossing=fixture();try{
  const target=crossing.w.document.querySelector('li')!,matches=target.matches.bind(target);
  target.matches=selector=>{if(selector===':disabled'&&crossing.calls.input===1)crossing.elapse(2500);return matches(selector);};
  assert.equal((await crossing.run()).selectionReason,'no-option');assert.ok(crossing.elapsed()>=10000);assert.equal(crossing.calls.click,0);assert.equal(crossing.calls.read,0);assert.equal(crossing.calls.set,1);assert.equal(crossing.calls.input,1);
 }finally{crossing.close();}
});


test('r7 transient initial multi-catalog readiness can resolve to one and select once, while persistent ambiguity waits to the same deadline',async()=>{
 const body='<input name="input-text-Destination" aria-controls="places second">'+catalog()+'<ul id="second" role="listbox">'+option('other','OrlandoFL, USA')+'</ul>';
 for(const transient of [true,false]){const f=fixture(body);try{
  if(transient)f.hooks.wait=()=>{f.w.document.querySelector('input')!.setAttribute('aria-controls','places');f.w.document.querySelector('#second')?.remove();};
  f.w.document.querySelector('#fresh-choice')!.addEventListener('click',()=>f.nativeSet(f.w.document.querySelector('input')!,label));
  const result=await f.run();assert.equal(result.outcome,transient?'selection-verified':'selection-unverified');assert.equal(result.selectionReason,transient?null:'ambiguous');assert.equal(f.elapsed(),transient?250:10000);assert.equal(f.calls.click,transient?1:0);assert.equal(f.calls.read,transient?1:0);assert.equal(f.calls.set,1);assert.equal(f.calls.input,1);
 }finally{f.close();}}
});


test('r8 a temporarily missing accepted input recovers within the original two-second post-click budget without refilling',async()=>{
 const f=fixture();try{
  f.w.document.querySelector('li')!.addEventListener('click',()=>f.w.document.querySelector('input')!.remove());
  f.hooks.wait=time=>{if(time>=1500&&!f.w.document.querySelector('input')){f.w.document.body.insertAdjacentHTML('afterbegin',input);f.nativeSet(f.w.document.querySelector('input')!,label);}};
  assert.deepEqual(await f.run(),{outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null});assert.equal(f.elapsed(),500);assert.deepEqual(f.calls,{click:1,input:1,set:1,read:1});
 }finally{f.close();}
});
test('r8 accepted input absence expires at the same budget; terminal private input stops without a value read',async()=>{
 for(const terminal of [false,true]){const f=fixture();try{
  f.w.document.querySelector('li')!.addEventListener('click',()=>{f.w.document.querySelector('input')!.remove();if(terminal)f.w.document.body.insertAdjacentHTML('afterbegin','<form><input type="password">'+input+'</form>');});
  const result=await f.run();assert.equal(result.selectionReason,'post-click');assert.deepEqual(result.selectionEvidence,{reason:'input-unavailable',acceptedDestination:null});assert.equal(f.elapsed(),terminal?0:2000);assert.deepEqual(f.calls,{click:1,input:1,set:1,read:0});
 }finally{f.close();}}
});
test('r8 malformed catalog is irrelevant for a changed matching value, but fails when required dismissal is invalid',async()=>{
 for(const requiresDismissal of [false,true]){const f=fixture();try{
  f.w.document.querySelector('li')!.addEventListener('click',()=>{f.nativeSet(f.w.document.querySelector('input')!,label);f.w.document.querySelector('input')!.setAttribute('aria-controls','bad ref ?');});
  const result=await f.run('select',requiresDismissal?label:'MiamiFL, USA');assert.equal(result.outcome,requiresDismissal?'selection-unverified':'selection-verified');assert.deepEqual(result.selectionEvidence,requiresDismissal?{reason:'catalog-invalid',acceptedDestination:null}:null);assert.equal(f.calls.click,1);assert.equal(f.calls.set,1);assert.equal(f.calls.input,1);assert.equal(f.calls.read,1);
 }finally{f.close();}}
});
test('r8 a matched own-filled value with an unchanged visible catalog reports catalog-not-dismissed',async()=>{
 const f=fixture();try{const result=await f.run('select',label);assert.deepEqual(result.selectionEvidence,{reason:'catalog-not-dismissed',acceptedDestination:null});assert.equal(f.calls.click,1);assert.equal(f.elapsed(),2000);}finally{f.close();}
});
// Native text inputs strip newlines before the getter; preserved control chars
// must still be redacted. These tests inspect only the already-read value.
test('r8 mismatch exports only the bounded safe existing own-filled getter value and redacts privacy/history/oversize text',async()=>{
 for(const value of ['Miami FL USA Area','x'.repeat(160),'person@example.com','Register here','Enroll now','Sign out','Log out','Checkout now','Recent places','Saved place','token=private','https://example.com/','line\nvalue','line\tvalue','x'.repeat(161),'']){const f=fixture();try{
  f.w.document.querySelector('li')!.addEventListener('click',()=>f.nativeSet(f.w.document.querySelector('input')!,value));const result=await f.run();assert.equal(result.selectionReason,'post-click');assert.ok(result.selectionEvidence);assert.equal(result.selectionEvidence.reason,'value-mismatch');assert.equal(result.selectionEvidence.acceptedDestination,value==='line\nvalue'?'linevalue':['Miami FL USA Area','x'.repeat(160)].includes(value)?value:null);assert.equal(f.calls.click,1);assert.equal(f.calls.set,1);assert.equal(f.calls.input,1);assert.equal(f.elapsed(),2000);
 }finally{f.close();}}
});


test('r9 benign blank public metadata falls through and whitespace Find Hotels labels normalize for one submit',async()=>{
 for(const button of ['<button aria-label="" placeholder=" " title="  ">Find Hotels</button>','<button aria-label="   Find    Hotels   ">Other public text</button>','<button aria-label="'+(' '.repeat(128))+'">Find Hotels</button>']){const f=fixture(input+button);try{f.nativeSet(f.w.document.querySelector('input')!,label);assert.equal((await f.run('submit')).outcome,'submission-acknowledged');assert.equal(f.calls.click,1);assert.equal(f.calls.set,0);assert.equal(f.calls.input,0);assert.equal(f.elapsed(),0);}finally{f.close();}}
});
test('r9 nonempty unsafe or oversized blank metadata does not fall through to public button text',async()=>{
 for(const metadata of ['Bonvoy','person@example.com','token=private',' '.repeat(129),' '.repeat(161)]){const f=fixture(input+'<button aria-label="'+metadata+'">Find Hotels</button>');try{f.nativeSet(f.w.document.querySelector('input')!,label);assert.equal((await f.run('submit')).outcome,'site-changed');assert.equal(f.calls.click,0);assert.equal(f.elapsed(),2000);}finally{f.close();}}
});
test('r9 transient missing/hidden/disabled/empty input and missing/disabled button become ready within the same two-second budget',async()=>{
 for(const kind of ['missing-input','hidden-input','disabled-input','empty-input','missing-button','disabled-button'] as const){const f=fixture((kind==='missing-input'?'':input)+(kind==='missing-button'?'':'<button type="button"'+(kind==='disabled-button'?' disabled':'')+'>Find Hotels</button>'));try{
  const field=f.w.document.querySelector('input');if(field&&kind!=='empty-input')f.nativeSet(field,label);if(kind==='hidden-input')field!.setAttribute('hidden','');if(kind==='disabled-input')field!.setAttribute('disabled','');
  f.hooks.wait=time=>{if(time<1500)return;if(kind==='missing-input'&&!f.w.document.querySelector('input')){f.w.document.body.insertAdjacentHTML('afterbegin',input);f.nativeSet(f.w.document.querySelector('input')!,label);}if(kind==='hidden-input')field!.removeAttribute('hidden');if(kind==='disabled-input')field!.removeAttribute('disabled');if(kind==='empty-input')f.nativeSet(field!,label);if(kind==='missing-button'&&!f.w.document.querySelector('button'))f.w.document.body.insertAdjacentHTML('beforeend','<button type="button">Find Hotels</button>');if(kind==='disabled-button')f.w.document.querySelector('button')!.removeAttribute('disabled');};
  assert.equal((await f.run('submit')).outcome,'submission-acknowledged',kind);assert.equal(f.elapsed(),500,kind);assert.equal(f.calls.click,1);assert.equal(f.calls.set,0);assert.equal(f.calls.input,0);
 }finally{f.close();}}
});
test('r9 readiness/operation budget expires without a click, including late callback and synchronous public-label work',async()=>{
 for(const kind of ['missing','disabled','empty','operation','late','sync'] as const){const f=fixture(input+(kind==='sync'?'<button type="button" aria-label="Find Hotels">Find Hotels</button>':kind==='disabled'?'<button type="button" disabled>Find Hotels</button>':''));try{
  if(kind!=='empty')f.nativeSet(f.w.document.querySelector('input')!,label);
  if(kind==='late')f.hooks.wait=()=>{f.elapse(2000);if(!f.w.document.querySelector('button'))f.w.document.body.insertAdjacentHTML('beforeend','<button type="button">Find Hotels</button>');};
  if(kind==='sync'){const button=f.w.document.querySelector('button')!,get=button.getAttribute.bind(button);button.getAttribute=name=>{if(name==='aria-label')f.elapse(1000);return get(name);};}
  const result=await f.run('submit','Miami',label,kind==='operation'?1500:45000);assert.equal(result.outcome,['late','sync'].includes(kind)?'timeout':'site-changed',kind);if(['late','sync'].includes(kind))assert.equal(result.diagnostic,null);assert.equal(f.calls.click,0);assert.equal(f.calls.set,0);assert.equal(f.calls.input,0);assert.equal(result.selectionReason,null);assert.equal(result.selectionEvidence,null);assert.equal(f.elapsed(),kind==='operation'?500:kind==='late'?2250:2000,kind);
 }finally{f.close();}}
});
test('r9 terminal nonempty mismatch, visible disabled ambiguity and known form-action/privacy rejection never wait or click',async()=>{
 for(const kind of ['mismatch','disabled-mismatch','ambiguous-disabled','input-type','private-input','foreign-disabled','foreign-missing-input'] as const){const body=kind==='private-input'?'<div data-testid="account">'+input+'</div><button type="button">Find Hotels</button>':kind==='foreign-missing-input'?'<button type="button" formaction="https://foreign.example/">Find Hotels</button>':(kind==='input-type'?'<input type="number" name="input-text-Destination">':input)+'<button type="button"'+(['disabled-mismatch','foreign-disabled'].includes(kind)?' disabled':'')+(kind==='foreign-disabled'?' formaction="https://foreign.example/"':'')+'>Find Hotels</button>'+(kind==='ambiguous-disabled'?'<button type="button" disabled>Find Hotels</button>':'');const f=fixture(body);try{
  const field=f.w.document.querySelector('input');if(field)f.nativeSet(field,['mismatch','disabled-mismatch'].includes(kind)?'Orlando':label);const result=await f.run('submit');assert.equal(result.outcome,'site-changed',kind);assert.equal(f.calls.click,0);assert.equal(f.elapsed(),0,kind);if(['private-input','foreign-disabled','foreign-missing-input','ambiguous-disabled','input-type'].includes(kind))assert.equal(f.calls.read,0,kind);
 }finally{f.close();}}
});
test('r9 hidden responsive copy is ignored, while pin/refusal changes during wait stop before any click',async()=>{
 const ready=fixture(input+'<button type="button">Find Hotels</button><button type="button" hidden>Find Hotels</button>');try{ready.nativeSet(ready.w.document.querySelector('input')!,label);assert.equal((await ready.run('submit')).outcome,'submission-acknowledged');assert.equal(ready.calls.click,1);}finally{ready.close();}
 for(const kind of ['pin','refusal'] as const){const f=fixture(input);try{f.nativeSet(f.w.document.querySelector('input')!,label);f.hooks.wait=()=>{if(kind==='pin')f.w.history.pushState({},'', '/default.mi');else f.w.document.body.insertAdjacentHTML('afterbegin','<h1>Access denied</h1>');};assert.equal((await f.run('submit')).outcome,kind==='pin'?'site-changed':'access-denied');assert.equal(f.calls.click,0);assert.equal(f.elapsed(),250);}finally{f.close();}}
});
