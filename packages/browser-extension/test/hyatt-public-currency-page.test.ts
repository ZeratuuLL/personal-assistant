import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {validHyattCurrencyOperation} from '../src/hotel/hyatt-public-price-protocol.js';
const href='https://www.hyatt.com/search/hotels/en-US/Miami?checkinDate=2026-11-23&checkoutDate=2026-11-26&rooms=1&adults=2';
const bundle=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hyatt-public-currency-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'exports',logLevel:'silent'});
const compiled=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,compiled);const serialized=vm.runInContext('exports.hyattPublicCurrencyPage.toString()',compiled);assert.doesNotMatch(serialized,/__name|exports\./);
function fixture(html='<button role="combobox" aria-label="Currency">Hotel Currency</button>'){
 const dom=new JSDOM('<main>'+html+'</main><form id="private-signin"><input type="password"><button role="combobox" aria-label="Currency">PRIVATE</button></form>',{url:href,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=10000,ticks=0;
 Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});
 Object.defineProperty(w.HTMLInputElement.prototype,'value',{get(){throw Error('No private input value read');}});
 for(const key of ['localStorage','sessionStorage','fetch','XMLHttpRequest'])Object.defineProperty(w,key,{get(){throw Error('No private state or network');}});
 w.Date.now=()=>now;const hooks={tick:()=>{}};
 w.setTimeout=((fn:()=>void,ms:number)=>{assert.equal(ms,100);now+=100;ticks++;hooks.tick();queueMicrotask(fn);return ticks;}) as any;
 const run=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,hooks,run:async(deadline=14000)=>{const result=JSON.parse(JSON.stringify(await run(href,deadline)));assert.ok(validHyattCurrencyOperation(result),JSON.stringify(result));return result;},ticks:()=>ticks,close:()=>w.close()};
}
function choices(f:ReturnType<typeof fixture>,labels=['United States Dollar','Hotel Currency'],options:{shadow?:boolean;preVisible?:boolean}={}){
 let opens=0,selects=0;const control=f.w.document.querySelector('main [role=combobox]')!;
 const host=f.w.document.createElement('div');f.w.document.body.append(host);const root=options.shadow?host.attachShadow({mode:'open'}):host;
 const list=f.w.document.createElement('ul');list.setAttribute('role','listbox');// JSDOM caches a removed hidden style within shadow roots; aria-hidden models the same supported disclosure without weakening the production visibility guard.
 list.hidden=options.shadow?false:!options.preVisible;if(options.shadow)list.setAttribute('aria-hidden',options.preVisible?'false':'true');root.appendChild(list);
 for(const label of labels){const option=f.w.document.createElement('li');option.setAttribute('role','option');option.textContent=label;option.addEventListener('click',()=>{selects++;control.textContent=label;list.hidden=true;});list.append(option);}
 control.addEventListener('click',()=>{opens++;list.hidden=false;list.setAttribute('aria-hidden','false');});
 return {control,list,opens:()=>opens,selects:()=>selects};
}
test('explicit USD variants already selected do not click or claim a preference change',async()=>{
 for(const usd of ['USD','US Dollar','US Dollars','U.S. Dollar','U.S. Dollars','United States Dollar']){const f=fixture('<button role="combobox" aria-label="Currency">'+usd+'</button>');let clicks=0;f.w.document.addEventListener('click',()=>clicks++);try{const r=await f.run();assert.equal(r.outcome,'already-usd');assert.equal(r.displayed,usd);assert.equal(clicks,0);assert.equal(r.preferenceMayPersist,false);}finally{f.close();}}
});
test('one newly visible portal list allows exactly one normal USD selection, including open shadows',async()=>{
 for(const shadow of [false,true]){const f=fixture(),c=choices(f,undefined,{shadow});try{const r=await f.run();assert.equal(r.outcome,'selected',JSON.stringify({shadow,r,opens:c.opens(),selects:c.selects()}));assert.equal(r.displayed,'United States Dollar');assert.equal(r.preferenceMayPersist,true);assert.equal(c.opens(),1);assert.equal(c.selects(),1);assert.equal(r.opened,true);assert.equal(r.selected,true);assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);}finally{f.close();}}
});
test('native select can prove an existing USD choice but unsupported changes never force a value',async()=>{
 for(const text of ['USD','Hotel Currency']){const f=fixture('<select aria-label="Currency"><option selected value="never-read">'+text+'</option></select>');let clicks=0;f.w.document.addEventListener('click',()=>clicks++);try{const r=await f.run();assert.equal(r.outcome,text==='USD'?'already-usd':'unverified');assert.equal(clicks,0);}finally{f.close();}}
});
test('async list and option hydration remain inside the fixed deadline with bounded clicks',async()=>{
 const f=fixture(),c=choices(f);c.control.addEventListener('click',()=>{c.list.hidden=true;});const saved=[...c.list.children];c.list.replaceChildren();f.hooks.tick=()=>{if(f.ticks()===2)c.list.hidden=false;if(f.ticks()===4)c.list.append(...saved);};
 try{const r=await f.run();assert.equal(r.outcome,'selected');assert.equal(c.opens(),1);assert.equal(c.selects(),1);assert.equal(f.ticks(),4);}finally{f.close();}
});
test('wrong or duplicate USD options and multiple newly disclosed lists cannot force a choice',async()=>{
 for(const labels of [['CAD','EUR'],['USD','US Dollars']]){const f=fixture(),c=choices(f,labels);try{const r=await f.run();assert.equal(r.outcome,'unverified');assert.equal(r.reason,labels[0]==='CAD'?'usd-missing':'usd-ambiguous');assert.equal(c.opens(),1);assert.equal(c.selects(),0);}finally{f.close();}}
 const f=fixture(),c=choices(f);c.control.addEventListener('click',()=>f.w.document.querySelector('main')!.insertAdjacentHTML('beforeend','<ul role="listbox"><li role="option">USD</li></ul>'));
 try{const r=await f.run();assert.equal(r.reason,'list-ambiguous');assert.equal(c.selects(),0);}finally{f.close();}
});
test('pre-existing or private lists are excluded; missing disclosure times out without selection',async()=>{
 for(const kind of ['prior','private']){const f=fixture(),c=choices(f,undefined,{preVisible:kind==='prior'});if(kind==='private')c.list.parentElement!.className='account-panel';try{const r=await f.run();assert.equal(r.outcome,'timeout');assert.equal(r.selected,false);assert.equal(c.opens(),1);assert.equal(c.selects(),0);assert.deepEqual(r.options,[]);assert.ok(f.ticks()<40);}finally{f.close();}}
});
test('control ambiguity, sensitive forms and inherited hidden context prohibit opener clicks',async()=>{
 for(const html of ['<button role="combobox" aria-label="Currency">Hotel Currency</button>'.repeat(2),'<form><input type="password"><button role="combobox" aria-label="Currency">Hotel Currency</button></form>','<div hidden><button role="combobox" aria-label="Currency">Hotel Currency</button></div>']){const f=fixture(html);let clicks=0;f.w.document.addEventListener('click',()=>clicks++);try{const r=await f.run();assert.equal(r.outcome,'unverified');assert.equal(clicks,0);}finally{f.close();}}
});
test('context changes before selection and refusal never select a currency',async()=>{
 for(const mode of ['url','refusal','private','duplicate']){const f=fixture(),c=choices(f);c.control.addEventListener('click',()=>{if(mode==='url')f.w.history.pushState({},'','?checkinDate=wrong');if(mode==='refusal')f.w.document.body.insertAdjacentHTML('beforeend','<h1>Access denied</h1>');if(mode==='private')c.list.parentElement!.className='account-panel';if(mode==='duplicate')c.control.insertAdjacentHTML('afterend',c.control.outerHTML);});try{const r=await f.run();assert.notEqual(r.outcome,'selected');assert.equal(c.selects(),0);assert.equal(r.preferenceMayPersist,false);}finally{f.close();}}
});
test('unconfirmed selection and changed document retain the truthful preference-change flag',async()=>{
 for(const mode of ['unconfirmed','wrong-query']){const f=fixture(),c=choices(f);c.list.children[0]!.addEventListener('click',()=>{if(mode==='unconfirmed')c.control.textContent='Hotel Currency';else f.w.history.pushState({},'','?checkinDate=wrong');});try{const r=await f.run();assert.equal(r.outcome,mode==='unconfirmed'?'timeout':'site-changed');assert.equal(c.selects(),1);assert.equal(r.selected,true);assert.equal(r.preferenceMayPersist,true);}finally{f.close();}}
});
test('only a successful intentional choice permits a query-preserving URL update',async()=>{
 const f=fixture(),c=choices(f);c.list.children[0]!.addEventListener('click',()=>f.w.history.pushState({},'',href+'&currency=USD'));
 try{const r=await f.run();assert.equal(r.outcome,'selected');assert.equal(c.selects(),1);}finally{f.close();}
 const early=fixture(),e=choices(early);e.control.addEventListener('click',()=>early.w.history.pushState({},'',href+'&currency=USD'));
 try{const r=await early.run();assert.equal(r.outcome,'site-changed');assert.equal(e.selects(),0);}finally{early.close();}
});
test('invalid or exhausted deadlines and excessive trees return without clicking',async()=>{
 for(const deadline of [10000,10400,14001,Infinity]){const f=fixture();let clicks=0;f.w.document.addEventListener('click',()=>clicks++);try{const r=await f.run(deadline);assert.ok(['timeout','site-changed'].includes(r.outcome));assert.equal(clicks,0);}finally{f.close();}}
 const f=fixture('<span></span>'.repeat(24001));try{assert.equal((await f.run()).outcome,'site-changed');}finally{f.close();}
});

test('disabled USD option cannot claim a selection or persistent preference change',async()=>{
 const f=fixture(),c=choices(f);c.list.children[0]!.setAttribute('aria-disabled','true');try{const r=await f.run();assert.equal(r.outcome,'site-changed');assert.equal(r.opened,true);assert.equal(r.selected,false);assert.equal(r.preferenceMayPersist,false);assert.equal(c.selects(),0);}finally{f.close();}
});
test('safe USD-like diagnostic labels are retained ahead of unrelated options without fuzzy selection',async()=>{
 const f=fixture(),c=choices(f,[...Array.from({length:25},(_,index)=>'Currency '+index),'USD - United States Dollar']);try{const r=await f.run();assert.equal(r.reason,'usd-missing');assert.equal(r.selected,false);assert.equal(r.options.length,16);assert.equal(r.options[0],'USD - United States Dollar');assert.equal(c.selects(),0);}finally{f.close();}
});

test('currency modal may hide its original opener while its newly visible portal list is selected',async()=>{
 const f=fixture(),c=choices(f),main=f.w.document.querySelector('main')!;
 c.control.addEventListener('click',()=>main.setAttribute('aria-hidden','true'));
 c.list.children[0]!.addEventListener('click',()=>main.removeAttribute('aria-hidden'));
 try{const r=await f.run();assert.equal(r.outcome,'selected',JSON.stringify(r));assert.equal(r.displayed,'United States Dollar');assert.equal(c.opens(),1);assert.equal(c.selects(),1);assert.equal(r.preferenceMayPersist,true);}finally{f.close();}
});
test('hidden currency opener must remain connected, in public context, and never be replaced',async()=>{
 for(const mode of ['removed','replaced','competing','private']){const f=fixture(),c=choices(f),main=f.w.document.querySelector('main')!;
  c.control.addEventListener('click',()=>{main.setAttribute('aria-hidden','true');if(mode==='removed')c.control.remove();if(mode==='replaced'){const replacement=c.control.cloneNode(true);main.replaceChild(replacement,c.control);main.removeAttribute('aria-hidden');}if(mode==='competing')f.w.document.body.appendChild(c.control.cloneNode(true));if(mode==='private')main.className='account-panel';});
  try{const r=await f.run();assert.notEqual(r.outcome,'selected');assert.equal(c.opens(),1);assert.equal(c.selects(),0);assert.equal(r.selected,false);assert.equal(r.preferenceMayPersist,false);}finally{f.close();}
 }
});
test('post-selection USD confirmation requires the original visible opener and permits delayed modal dismissal',async()=>{
 for(const mode of ['delayed','never','replacement']){const f=fixture(),c=choices(f),main=f.w.document.querySelector('main')!;
  c.control.addEventListener('click',()=>main.setAttribute('aria-hidden','true'));
  c.list.children[0]!.addEventListener('click',()=>{if(mode==='replacement'){main.replaceChild(c.control.cloneNode(true),c.control);main.removeAttribute('aria-hidden');}});
  f.hooks.tick=()=>{if(mode==='delayed'&&f.ticks()===2)main.removeAttribute('aria-hidden');};
  try{const r=await f.run();assert.equal(c.opens(),1);assert.equal(c.selects(),1);assert.equal(r.preferenceMayPersist,true);if(mode==='delayed'){assert.equal(r.outcome,'selected');assert.equal(f.ticks(),2);}else {assert.notEqual(r.outcome,'selected');assert.equal(r.selected,true);}}finally{f.close();}
 }
});
