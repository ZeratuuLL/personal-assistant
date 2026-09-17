import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {validHyattNativePageResult,type HyattNativeSelection} from '../src/hotel/hyatt-native-search-protocol.js';
const bundle=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hyatt-native-search-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'exports',keepNames:false,logLevel:'silent'});
const compiled=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,compiled);const serialized=vm.runInContext('exports.hyattNativeSearchPage.toString()',compiled) as string;assert.doesNotMatch(serialized,/__name|exports\./);
const destination='Miami, FL, USA',input='<input type="text" id="search-term" name="search-term" role="combobox">',button='<button type="button">Find Hotels</button>';
const catalog=(text=destination)=>'<ul id="places" role="listbox"><li role="option">'+text+'</li></ul>';
const typed:HyattNativeSelection={provenance:'typed-text',selectedLabel:null};
function fixture(body=input+button,shadow=false){
 const dom=new JSDOM('<section id="public">'+(shadow?'<hotel-search></hotel-search>':body)+'</section><input type="password" id="unrelated">',{url:'https://www.hyatt.com/loyalty/en-US',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 const area=shadow?w.document.querySelector('hotel-search')!.attachShadow({mode:'open'}):w.document.querySelector('#public')!;if(shadow)area.innerHTML=body;
 let now=1000;const hooks={wait:()=>{},read:()=>{}};const calls={fill:0,ownReads:0,unrelatedReads:0,input:0,change:0,click:0};
 Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w.Date,'now',{value:()=>now});Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;hooks.wait();setImmediate(fn);return 0;}});
 const value=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;
 Object.defineProperty(w.HTMLInputElement.prototype,'value',{...value,get:function(){if(this.id==='search-term'){calls.ownReads++;hooks.read();}else{calls.unrelatedReads++;throw Error('unrelated field read');}return value.get!.call(this);},set:function(text:string){calls.fill++;value.set!.call(this,text);}});
 area.addEventListener('input',()=>calls.input++);area.addEventListener('change',()=>calls.change++);area.addEventListener('click',()=>calls.click++);
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,area,calls,hooks,elapsed:()=>now-1000,advance:(ms:number)=>{now+=ms;},set:(text=destination)=>value.set!.call(area.querySelector('input'),text),run:async(mode:'select'|'submit'='select',selection:HyattNativeSelection|null=null,deadline=45000)=>{const r=JSON.parse(JSON.stringify(await fn(destination,w.location.href,deadline,mode,selection)));assert.ok(validHyattNativePageResult(r,mode),JSON.stringify(r));assert.equal(calls.unrelatedReads,0);return r;},close:()=>w.close()};
}
test('serialized open-shadow empty catalog waits once, fills once and submits typed text once',async()=>{
 const f=fixture(input+button,true);try{
  Object.defineProperty(f.area.querySelector('input')!,'value',{get(){throw Error('custom getter');}});
  const selection=await f.run();assert.equal(selection.outcome,'selection-ready');assert.deepEqual(selection.selection,typed);assert.equal(f.elapsed(),10000);assert.equal(f.calls.ownReads,1);
  const ack=await f.run('submit',selection.selection);assert.equal(ack.outcome,'submission-acknowledged');assert.deepEqual(f.calls,{fill:1,ownReads:3,unrelatedReads:0,input:1,change:1,click:1});assert.equal(selection.selection.selectedLabel,null);
 }finally{f.close();}
});
test('one actual offered option needs click and accepted own-field proof, with no typed fallback after failure',async()=>{
 for(const verify of [true,false]){const f=fixture(input.replace('role="combobox"','role="combobox" aria-controls="places"')+catalog()+button,true);try{
  f.area.querySelector('li')!.addEventListener('click',()=>{if(verify){f.set();f.area.querySelector('ul')!.setAttribute('hidden','');}});
  const selected=await f.run();assert.equal(selected.outcome,verify?'selection-ready':'selection-unverified');assert.equal(f.calls.fill,1);assert.equal(f.calls.click,1);
  if(verify){assert.deepEqual(selected.selection,{provenance:'offered-option',selectedLabel:destination});assert.equal((await f.run('submit',selected.selection)).outcome,'submission-acknowledged');assert.equal(f.calls.click,2);}else{assert.equal(selected.selection,null);assert.equal(selected.reason,'accepted-value');}
 }finally{f.close();}}
});
test('offered nonmatching labels return choices and never click or submit',async()=>{
 const f=fixture(input+catalog('Miami Beach, FL, USA')+button);try{const r=await f.run();assert.equal(r.outcome,'selection-unverified');assert.deepEqual(r.choices,['Miami Beach, FL, USA']);assert.equal(f.calls.click,0);assert.equal(f.elapsed(),10000);}finally{f.close();}
});
test('malformed/pending/multiple catalogs and unsafe choices cannot become typed text',async()=>{
 for(const body of [input.replace('role="combobox"','role="combobox" aria-controls="missing"')+button,input.replace('role="combobox"','role="combobox" aria-expanded="true"')+button,input+catalog()+catalog('Orlando')+button,input+'<ul role="listbox"></ul>'+button,input+catalog('person@example.com')+button,input.replace('role="combobox"','role="combobox" aria-activedescendant="missing"')+button]){const f=fixture(body,true);try{const r=await f.run();assert.equal(r.outcome,'selection-unverified');assert.ok(['catalog-invalid','catalog-pending'].includes(r.reason!));assert.equal(r.selection,null);assert.equal(f.calls.click,0);}finally{f.close();}}
});
test('duplicate matches and disabled choices are finite and unclicked',async()=>{
 for(const [body,reason] of [[catalog().replace('</ul>','<li role="option">'+destination+'</li></ul>'),'choices-ambiguous'],[catalog().replace('role="option"','role="option" aria-disabled="true"'),'option-unusable']] as const){const f=fixture(input+body+button);try{const r=await f.run();assert.equal(r.reason,reason);assert.equal(f.calls.click,0);}finally{f.close();}}
});
test('submit catches newly pending catalog and changed own value without refilling',async()=>{
 for(const change of ['value','catalog'] as const){const f=fixture();try{const selected=await f.run();if(change==='value')f.set('Orlando');else f.area.querySelector('input')!.setAttribute('aria-expanded','true');const r=await f.run('submit',selected.selection);assert.equal(r.outcome,'site-changed');assert.equal(f.calls.fill,1);assert.equal(f.calls.click,0);}finally{f.close();}}
});
test('bounded composed association, private contexts, ambiguous buttons and unsafe form actions stop submission',async()=>{
 for(const body of [input+button+button,'<form action="/reservation">'+input+button+'</form>','<form action="https://foreign.example/">'+input+button+'</form>','<form>'+input+'<input type="password">'+button+'</form>','<div data-testid="account">'+input+button+'</div>']){const f=fixture(body,true);try{f.set();const r=await f.run('submit',typed);assert.equal(r.outcome,'site-changed');assert.equal(f.calls.click,0);}finally{f.close();}}
 const f=fixture();try{f.set();f.w.document.body.append(f.area.querySelector('button')!);assert.equal((await f.run('submit',typed)).reason,'submit-association');assert.equal(f.calls.click,0);}finally{f.close();}
 const deep=fixture('<div>'+('<div>'.repeat(13))+input+('</div>'.repeat(13))+button+'</div>');try{deep.set();assert.equal((await deep.run('submit',typed)).reason,'submit-association');assert.equal(deep.calls.click,0);}finally{deep.close();}
});
test('navigation, refusal, input ambiguity and deadline changes stop actions',async()=>{
 for(const kind of ['pin','refusal','ambiguous','late'] as const){const f=fixture();try{f.hooks.wait=()=>{if(kind==='pin')f.w.history.pushState({},'','/changed');if(kind==='refusal')f.area.innerHTML='<h1>Access denied</h1>'+f.area.innerHTML;if(kind==='ambiguous')f.area.innerHTML+=input;if(kind==='late')f.advance(45000);};const r=await f.run();assert.equal(r.outcome,kind==='refusal'?'access-denied':kind==='late'?'timeout':'site-changed');assert.equal(f.calls.fill,1);assert.equal(f.calls.click,0);}finally{f.close();}}
});

test('transient post-option pending settles within the same two-second budget; persistent pending is finite with no reclick',async()=>{
 for(const transient of [true,false]){const f=fixture(input.replace('role="combobox"','role="combobox" aria-controls="places"')+catalog()+button,true);try{
  f.area.querySelector('li')!.addEventListener('click',()=>{f.set();f.area.querySelector('ul')!.setAttribute('hidden','');f.area.querySelector('input')!.setAttribute('aria-expanded','true');});
  if(transient)f.hooks.wait=()=>f.area.querySelector('input')!.setAttribute('aria-expanded','false');
  const r=await f.run();assert.equal(r.outcome,transient?'selection-ready':'selection-unverified');if(!transient)assert.equal(r.reason,'catalog-pending');assert.equal(f.elapsed(),transient?200:2000);assert.equal(f.calls.click,1);assert.equal(f.calls.fill,1);
 }finally{f.close();}}
});
test('matching option appearing at the expired readiness boundary reports deadline without any choice click',async()=>{
 const f=fixture();try{f.hooks.wait=()=>{if(f.elapsed()>=10000&&!f.area.querySelector('ul'))f.area.innerHTML+=catalog();};const r=await f.run();assert.equal(r.outcome,'timeout');assert.equal(r.reason,'deadline');assert.deepEqual(r.choices,[]);assert.equal(f.calls.click,0);assert.equal(f.calls.fill,1);}finally{f.close();}
});
test('typed-text last-moment malformed catalog is distinguished from pending',async()=>{
 const select=fixture();try{select.hooks.read=()=>select.area.querySelector('input')!.setAttribute('aria-controls','missing');const r=await select.run();assert.equal(r.outcome,'selection-unverified');assert.equal(r.reason,'catalog-invalid');assert.equal(select.calls.click,0);}finally{select.close();}
 const submit=fixture();try{submit.set();const target=submit.area.querySelector('button')!,get=target.getAttribute.bind(target);target.getAttribute=key=>{if(key==='aria-label')submit.area.querySelector('input')!.setAttribute('aria-controls','missing');return get(key);};const r=await submit.run('submit',typed);assert.equal(r.reason,'catalog-invalid');assert.equal(submit.calls.click,0);}finally{submit.close();}
});
