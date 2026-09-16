import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {validMarriottNativeSearchPageResult} from '../src/hotel/marriott-native-search-protocol.js';
const bundle=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/marriott-destination-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',keepNames:false,globalName:'pageExports',logLevel:'silent'});
const compiled=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,compiled);
const serialized=vm.runInContext('pageExports.marriottDestinationPage.toString()',compiled) as string;
assert.doesNotMatch(serialized,/__name|module\.exports|pageExports/);
const label='MiamiFL, USA';
const input='<input name="input-text-Destination" aria-controls="places">';
const option=(id='fresh-choice',text=label)=>`<li role="option" id="${id}">${text}</li>`;
const catalog=(body=option())=>`<ul id="places" role="listbox">${body}</ul>`;
function fixture(body=input+catalog()+'<button type="button">Find Hotels</button>'){
 const dom=new JSDOM(body,{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 let now=1000;const calls={click:0,input:0,set:0,read:0};
 Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});
 Object.defineProperty(w.Date,'now',{value:()=>now});
 Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;setImmediate(fn);return 0;}});
 Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 const value=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;
 Object.defineProperty(w.HTMLInputElement.prototype,'value',{...value,get:function(){calls.read++;return value.get!.call(this);},set:function(v:string){calls.set++;value.set!.call(this,v);}});
 w.document.addEventListener('click',()=>calls.click++);w.document.addEventListener('input',()=>calls.input++);
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,calls,nativeSet:(field:Element,text:string)=>value.set!.call(field,text),run:async(mode:'select'|'submit'='select',destination='Miami',selected=label)=>{
  const result=JSON.parse(JSON.stringify(await fn(destination,w.location.href,45000,mode,selected)));assert.ok(validMarriottNativeSearchPageResult(result,mode));return result;
 },close:()=>dom.window.close()};
}
test('serialized exact fresh choice is clicked once and own-filled field comparison exports no value or IDs',async()=>{
 const f=fixture();try{
  const field=f.w.document.querySelector('input')!;Object.defineProperty(field,'value',{get(){throw Error('Never read custom/preexisting value');}});
  field.addEventListener('input',()=>{assert.equal(f.calls.read,0);});
  f.w.document.querySelector('li')!.addEventListener('click',()=>{f.nativeSet(field,'Miami FL USA');});
  const result=await f.run();assert.deepEqual(result,{outcome:'selection-verified',diagnostic:null});assert.deepEqual(f.calls,{click:1,input:1,set:1,read:1});assert.doesNotMatch(JSON.stringify(result),/fresh-choice|Miami/);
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
 const f=fixture();try{f.nativeSet(f.w.document.querySelector('input')!,label);assert.deepEqual(await f.run('submit'),{outcome:'submission-acknowledged',diagnostic:null});assert.equal(f.calls.click,1);assert.equal(f.calls.set,0);assert.equal(f.calls.input,0);}finally{f.close();}
 const changed=fixture();try{changed.nativeSet(changed.w.document.querySelector('input')!,'Orlando');assert.equal((await changed.run('submit')).outcome,'site-changed');assert.equal(changed.calls.click,0);}finally{changed.close();}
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
