import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import type {marriottDestinationPage} from '../src/hotel/marriott-destination-page.js';
import {validMarriottDestinationEvidence,validMarriottDestinationPageResult,type MarriottDestinationPageResult} from '../src/hotel/marriott-destination-protocol.js';

// Match the production browser bundle settings, then extract and serialize only
// the page function as Chrome executeScript does. No tsx lexical helper is given
// to the isolated DOM fixture.
const bundle=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/marriott-destination-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',keepNames:false,globalName:'pageExports',logLevel:'silent'});
const compiled=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,compiled);
const serialized=vm.runInContext('pageExports.marriottDestinationPage.toString()',compiled) as string;
assert.doesNotMatch(serialized,/__name|module\.exports|pageExports/);

const input='<input type="text" name="input-text-Destination" aria-controls="locations">';
const option='<li role="option" id="miami">Miami, Florida, USA</li>';
const catalog=(body=option,id='locations')=>`<ul role="listbox" id="${id}">${body}</ul>`;
function fixture(html=input+catalog()){
 const dom=new JSDOM(html,{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,events={input:0,change:0,focus:0,set:0,click:0,submit:0};
 const setTargets:HTMLInputElement[]=[],dispatches:{target:HTMLInputElement;type:string;connected:boolean}[]=[];
 let now=1000,scheduled=false,closed=false;
 const timers:{at:number;callback:()=>void}[]=[];
 Object.defineProperty(w.Date,'now',{value:()=>now});
 Object.defineProperty(w.Element.prototype,'getClientRects',{value:function(this:Element){
  // jsdom has no layout. Supply only geometry, keeping actual DOM, visibility,
  // native form semantics, event listeners, attributes and selectors intact.
  return this.closest('datalist')?[]:[{width:100,height:20}];
 }});
 Object.defineProperty(w,'setTimeout',{value:(callback:()=>void,delay:number)=>{
  timers.push({at:now+delay,callback});
  if(!scheduled){scheduled=true;setImmediate(function run(){
   const timer=timers.sort((a,b)=>a.at-b.at).shift();if(!timer||closed){scheduled=false;return;}
   now=timer.at;timer.callback();setImmediate(run);
  });}return timers.length;
 }});
 Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 const value=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;
 Object.defineProperty(w.HTMLInputElement.prototype,'value',{...value,set:function(this:HTMLInputElement,v:string){assert.equal(this.isConnected,true,'The sole setter must target a connected input');events.set++;setTargets.push(this);value.set!.call(this,v);}});
 const dispatch=w.EventTarget.prototype.dispatchEvent;
 w.EventTarget.prototype.dispatchEvent=function(event){
  if(this instanceof w.HTMLInputElement&&['input','change'].includes(event.type))dispatches.push({target:this,type:event.type,connected:this.isConnected});
  return dispatch.call(this,event);
 };
 const focus=w.HTMLElement.prototype.focus;
 w.HTMLElement.prototype.focus=function(options){events.focus++;return focus.call(this,options);};
 for(const event of ['input','change','click','submit'] as const)w.document.addEventListener(event,()=>{events[event]++;});
 const context=dom.getInternalVMContext();
 const fn=vm.runInContext('('+serialized+')',context) as typeof marriottDestinationPage;
 return {w,events,setTargets,dispatches,elapsed:()=>now-1000,nativeValue:(element:Element)=>value.get!.call(element),
  run:async(destination='Miami',operationDeadline=45000,maxClicks=0)=>{
   try{
    const result=JSON.parse(JSON.stringify(await fn(destination,w.location.href,operationDeadline))) as MarriottDestinationPageResult;
    assert.ok(validMarriottDestinationPageResult(result));
    assert.ok(events.click<=maxClicks);assert.equal(events.submit,0);assert.ok(events.set<=1);assert.ok(events.focus<=2);assert.ok(events.input<=1);assert.equal(events.change,0);
    assert.ok(dispatches.filter(event=>event.type==='input').length<=1);assert.equal(dispatches.filter(event=>event.type==='change').length,0);
    if(result.evidence)assert.ok(validMarriottDestinationEvidence(result.evidence));return result;
   }finally{closed=true;dom.window.close();}
  }};
}

test('serialized native setter invokes one input event and no change event without a preexisting value read',async()=>{
 const f=fixture(input+catalog(''));const field=f.w.document.querySelector('input')!;
 Object.defineProperty(field,'value',{get(){throw Error('Preexisting input value must not be read');},set(){throw Error('Custom setter must not be invoked');}});
 field.addEventListener('input',()=>{assert.equal(f.nativeValue(field),'Miami');});
 field.addEventListener('input',()=>{f.w.setTimeout(()=>{f.w.document.querySelector('ul')!.innerHTML=option;},500);});
 const result=await f.run();assert.equal(result.outcome,'catalog');
 assert.deepEqual(result.evidence?.relationships,[{owner:'input',attribute:'aria-controls',status:'resolved',ids:['locations']}]);assert.deepEqual(result.evidence?.options,[{id:'miami',label:'Miami, Florida, USA'}]);
 assert.deepEqual(f.events,{input:1,change:0,focus:1,set:1,click:0,submit:0});
});
test('delayed input hydration precedes one fill and async relationship/catalog population remains eligible',async()=>{
 const f=fixture('<main></main>');
 f.w.setTimeout(()=>{
  f.w.document.querySelector('main')!.innerHTML=input+catalog('');
  f.w.document.querySelector('input')!.addEventListener('input',()=>f.w.setTimeout(()=>{f.w.document.querySelector('ul')!.innerHTML=option;},750));
 },1000);
 assert.equal((await f.run()).outcome,'catalog');assert.equal(f.events.set,1);
 const late=fixture('<input name="input-text-Destination">');
 late.w.document.querySelector('input')!.addEventListener('input',()=>late.w.setTimeout(()=>{
  late.w.document.querySelector('input')!.setAttribute('aria-controls','locations');late.w.document.body.insertAdjacentHTML('beforeend',catalog());
 },500));
 assert.equal((await late.run()).outcome,'catalog');
});
test('public input and nearest ordinary combobox relationship variants resolve the same catalog',async()=>{
 for(const attribute of ['aria-controls','aria-owns','aria-activedescendant']){
  const ref=attribute==='aria-activedescendant'?'miami':'locations';
  for(const parent of [false,true]){
   const field=parent?`<div role="combobox" ${attribute}="${ref}"><input name="input-text-Destination"></div>`:`<input name="input-text-Destination" ${attribute}="${ref}">`;
   const result=await fixture(field+catalog()).run();assert.equal(result.outcome,'catalog');assert.equal(result.evidence?.relationships[0]?.owner,parent?'combobox':'input');
  }
 }
 const combined=await fixture(`<div role="combobox" aria-owns="locations">${input}</div>`+catalog()).run();assert.equal(combined.evidence?.relationships.length,2);
});
test('missing, duplicate, ambiguous and unsupported relationships cannot export nearby options',async()=>{
 const cases=[
  '<input name="input-text-Destination">'+catalog(),
  input+catalog()+catalog('', 'locations'),
  input.replace('locations','missing')+catalog(),
  input.replace('locations','locations elsewhere')+catalog()+catalog('<li role="option" id="other">Orlando</li>','elsewhere'),
  input+catalog().replace('role="listbox"','role="menu"'),
  input.replace('locations','https://www.marriott.com/locations')+catalog(),
  input.replace('locations','locations locations')+catalog(),
  '<div role="combobox" aria-controls="locations">'+('<div>'.repeat(8))+'<input name="input-text-Destination">'+('</div>'.repeat(8))+'</div>'+catalog(),
  '<custom-widget role="combobox" aria-controls="locations"><input name="input-text-Destination"></custom-widget>'+catalog(),
  '<input name="input-text-Destination" aria-activedescendant="miami">'+option,
 ];
 for(const html of cases){const f=fixture(html),result=await f.run();assert.equal(result.outcome,'structure',html);assert.deepEqual(result.evidence?.options,[]);assert.equal(f.events.set,1);}
});
test('private, footer, history, recent and saved containers/options export no protected text or IDs',async()=>{
 for(const wrapper of ['<footer>','<section id="account-panel">','<section aria-label="Recent searches">','<section class="saved-destinations">','<form><input type="password">']){
  const end=wrapper.startsWith('<form>')?'</form>':wrapper.startsWith('<footer>')?'</footer>':'</section>';
  const result=await fixture(input+wrapper+catalog()+end).run();assert.equal(result.outcome,'structure');assert.deepEqual(result.evidence?.relationships,[{owner:'input',attribute:'aria-controls',status:'excluded',ids:[]}]);assert.deepEqual(result.evidence?.options,[]);assert.deepEqual(result.evidence?.candidates,[]);
 }
 const result=await fixture(input+catalog('<li role="option" id="recent-place">Private recent destination</li><li role="option" id="saved-place">Private saved destination</li><li role="option" id="public"><span hidden>person@example.com</span>Miami</li>')).run();
 assert.deepEqual(result.evidence?.options,[{id:'public',label:'Miami'}]);
 for(const sensitive of ['<input type="password">','<input type="email">','<input autocomplete="cc-number">']){
  const privateCatalog=await fixture(input+catalog(sensitive+option)).run();assert.equal(privateCatalog.outcome,'structure');
  const combo=await fixture(`<div role="combobox" aria-controls="locations"><input name="input-text-Destination">${sensitive}</div>`+catalog()).run();assert.equal(combo.outcome,'structure');
 }
});
test('exactly one visible enabled public input is needed and private preexisting values stay untouched',async()=>{
 for(const html of [input+input+catalog(),'<footer>'+input+'</footer>'+catalog(),'<form>'+input+'<input type="password"></form>'+catalog(),input.replace('type="text"','type="email"')+catalog(),input.replace('type="text"','type="password"')+catalog(),input.replace('type="text"','type="hidden"')+catalog(),'<fieldset disabled>'+input+'</fieldset>'+catalog(),'<div hidden>'+input+'</div>'+catalog(),'<div style="display:none">'+input+'</div>'+catalog()]){
  const f=fixture(html);assert.equal((await f.run()).outcome,'site-changed');assert.equal(f.events.set,0);assert.equal(f.events.focus,0);
 }
});
test('catalogs with no safe visible options differ from missing relationships at the deadline',async()=>{
 for(const body of ['',option.replace('role="option"','hidden role="option"'),option.replace('Miami, Florida, USA','person@example.com'),option.replace('id="miami"','id="123456789"'),option.replace('id="miami"',''),option+option]){
  const result=await fixture(input+catalog(body)).run();assert.equal(result.outcome,'structure');assert.deepEqual(result.evidence?.options,[]);assert.equal(result.evidence?.relationships.length,1);
 }
 // Native datalist suggestions have no DOM rectangles. Resolve the public
 // relationship but do not claim browser-rendered popup options were inspected.
 const result=await fixture('<input name="input-text-Destination" list="locations"><datalist id="locations"><option id="miami" value="PRIVATE_VALUE">Miami</option></datalist>').run();
 assert.equal(result.outcome,'structure');assert.equal(result.evidence?.relationships[0]?.attribute,'list');
});
test('refusal detection takes precedence over form mutations and later public options',async()=>{
 for(const [marker,outcome] of [['Access Denied','access-denied'],['Verify you are human','challenge'],['Too many requests','rate-limited']]){
  const f=fixture(`<h1>${marker}</h1>`+input+catalog());assert.equal((await f.run()).outcome,outcome);assert.equal(f.events.set,0);
  const later=fixture(input+catalog(''));later.w.document.querySelector('input')!.addEventListener('input',()=>later.w.setTimeout(()=>{later.w.document.body.insertAdjacentHTML('beforeend',`<h1>${marker}</h1>`);later.w.document.querySelector('ul')!.innerHTML=option;},500));
  const result=await later.run();assert.equal(result.outcome,outcome);assert.equal(result.evidence,null);
 }
});
test('same-origin URL changes and document replacement discard evidence without refilling',async()=>{
 for(const change of [(w:JSDOM['window'])=>w.history.replaceState(null,'','/changed'),(w:JSDOM['window'])=>{w.document.documentElement.replaceWith(w.document.createElement('html'));}]){
  const f=fixture(input+catalog(''));f.w.document.querySelector('input')!.addEventListener('input',()=>f.w.setTimeout(()=>change(f.w),250));
  const result=await f.run();assert.equal(result.outcome,'site-changed');assert.equal(result.evidence,null);assert.equal(f.events.set,1);
 }
});
test('caps bound option labels, references, traversal and output without accepting ambiguous IDs',async()=>{
 const many=Array.from({length:20},(_,i)=>`<li role="option" id="place-${i}">Public place ${i}</li>`).join('');
 assert.equal((await fixture(input+catalog(many)).run()).evidence?.options.length,12);
 assert.equal((await fixture(input+catalog(option.replace('Miami, Florida, USA','x'.repeat(161)))).run()).outcome,'structure');
 assert.equal((await fixture(input.replace('locations','x'.repeat(129))+catalog()).run()).outcome,'structure');
 assert.equal((await fixture(input+catalog('<span></span>'.repeat(2050))).run()).outcome,'site-changed');
 for(const destination of ['','x'.repeat(121),'person@example.com','password=secret','sessionToken=secret','token=secret','api_key=private','secret=private','authorization=private','123456789','Miami\nFlorida']){const f=fixture();assert.equal((await f.run(destination)).outcome,'site-changed');assert.equal(f.events.set,0);}
});

test('numeric public ancestor IDs and brand-only metadata do not prevent one native fill',async()=>{
 const wrappers=['<main id="component-123456789">','<main class="marriott-bonvoy-home">','<main class="worldofhyatt-search">',
  ...['id','name','role','data-testid','aria-label','autocomplete'].flatMap(attribute=>['bonvoy','worldofhyatt'].map(brand=>`<main ${attribute}="${brand}-search">`)),
  '<marriott-bonvoy-search>','<worldofhyatt-search>','<main class="'+('style-hash '.repeat(220))+'">'];
 for(const start of wrappers){
  const end=start.startsWith('<marriott-')?'</marriott-bonvoy-search>':start.startsWith('<worldofhyatt-')?'</worldofhyatt-search>':'</main>';
  const f=fixture(start+input+catalog()+end),result=await f.run();assert.equal(result.outcome,'catalog',start);assert.equal(result.diagnostic,null);assert.equal(f.events.set,1);
 }
 for(const brand of ['bonvoy','worldofhyatt']){
  assert.equal((await fixture(`<form action="https://www.marriott.com/${brand}/search">${input}${catalog()}</form>`).run()).outcome,'catalog');
  assert.equal((await fixture(input+catalog(option.replace('id="miami"',`id="${brand}-miami"`))).run()).outcome,'structure');
  assert.equal((await fixture(input+catalog(option.replace('Miami, Florida, USA',brand+' Miami'))).run()).outcome,'structure');
 }
});
test('genuine account, form, history, footer and oversize metadata exclusions retain finite reasons',async()=>{
 const cases:[string,string][]=[
  ['<main id="bonvoy-account">','context-account'],['<main class="bonvoy-account-panel">','context-account'],
  ['<main id="worldofhyatt-profile">','context-account'],['<main aria-label="Recent destinations">','context-history'],
  ['<main class="saved-searches">','context-history'],['<footer>','context-footer'],
  ['<main data-testid="'+'x'.repeat(513)+'">','context-oversized'],
  ['<main id="account-panel" class="'+'x'.repeat(2050)+'">','context-account'],
  ['<form><input type="password">','context-auth-form'],['<form><input autocomplete="one-time-code">','context-auth-form'],
  ['<form class="'+'x'.repeat(2050)+'"><input type="email">','context-auth-form'],
 ];
 for(const [start,reason] of cases){
  const end=start.startsWith('<form')?'</form>':start.startsWith('<footer')?'</footer>':'</main>';
  const f=fixture(start+input+catalog()+end),result=await f.run();assert.equal(result.outcome,'site-changed');assert.deepEqual(result.diagnostic,{stage:'input-readiness',reason});assert.equal(f.events.set,0);
 }
});
test('readiness, focus, native setter and event failures expose finite stages without raw errors',async()=>{
 for(const [html,reason] of [['<main></main>','input-missing'],[input+input+catalog(),'input-ambiguous'],['<main hidden>'+input+'</main>'+catalog(),'input-hidden'],[input.replace('type="text"','disabled type="text"')+catalog(),'input-disabled'],[input.replace('type="text"','readonly type="text"')+catalog(),'input-readonly'],[input.replace('type="text"','aria-disabled="true" type="text"')+catalog(),'input-aria-disabled'],[input.replace('type="text"','disabled readonly aria-disabled="true" type="text"')+catalog(),'input-disabled']]){
  const f=fixture(html),result=await f.run('Miami',45000,reason==='input-readonly'?1:0);assert.deepEqual(result.diagnostic,{stage:reason==='input-readonly'?'opener-click':'input-readiness',reason});
  if(String(reason).startsWith('input-'))assert.deepEqual(f.events,{input:0,change:0,focus:0,set:0,click:reason==='input-readonly'?1:0,submit:0});
 }
 for(const stage of ['focus','fill','input-event'] as const){
  const f=fixture(),field=f.w.document.querySelector('input')!;
  const fail=()=>{throw Error('PRIVATE_EXCEPTION_VALUE');};
  if(stage==='focus')f.w.HTMLElement.prototype.focus=fail;
  else if(stage==='fill')Object.defineProperty(f.w.HTMLInputElement.prototype,'value',{set:fail});
  else {const dispatch=field.dispatchEvent;field.dispatchEvent=function(event){if(event.type==='input')return fail();return dispatch.call(this,event);};}
  const result=await f.run();assert.deepEqual(result.diagnostic,{stage,reason:'unexpected-exception'});assert.equal(result.evidence,null);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_EXCEPTION_VALUE/);
 }
 const missing=fixture();Object.defineProperty(missing.w.HTMLInputElement.prototype,'value',{get(){throw Error('No value reads');},set:undefined});
 assert.deepEqual((await missing.run()).diagnostic,{stage:'fill',reason:'setter-unavailable'});
});
test('observe mode clicks one unique public readonly destination opener before normal acquisition',async()=>{
 const f=fixture(input.replace('type="text"','readonly type="text"')+catalog()),opener=f.w.document.querySelector('input')!;
 opener.addEventListener('click',()=>{opener.outerHTML=input;});
 const result=await f.run('Miami',45000,1);assert.equal(result.outcome,'catalog');assert.deepEqual(f.events,{input:1,change:0,focus:1,set:1,click:1,submit:0});
});
test('observe mode acquires only the exact enabled chooser field exposed by the readonly opener',async()=>{
 const readonly=input.replace('type="text"','readonly type="text"'),chooser='<input id="Dropdown-downshift-0-input" type="text" name="input-text-Destination " aria-controls="locations">';
 const f=fixture(readonly+catalog()),opener=f.w.document.querySelector('input')!;
 opener.addEventListener('click',()=>f.w.document.body.insertAdjacentHTML('afterbegin',chooser));
 const result=await f.run('Miami',45000,1);assert.equal(result.outcome,'catalog');assert.equal(f.setTargets.length,1);assert.equal(f.setTargets[0]!.getAttribute('name'),'input-text-Destination ');assert.equal(f.nativeValue(opener),'');
 assert.deepEqual(f.events,{input:1,change:0,focus:1,set:1,click:1,submit:0});
});
test('an exact chooser focus remount is reacquired before the only fill',async()=>{
 const readonly=input.replace('type="text"','readonly type="text"'),chooser='<input type="text" name="input-text-Destination " aria-controls="locations">';
 const f=fixture(readonly+catalog()),opener=f.w.document.querySelector('input')!;let replacement:HTMLInputElement|undefined;
 opener.addEventListener('click',()=>{f.w.document.body.insertAdjacentHTML('afterbegin',chooser);const first=f.w.document.querySelector<HTMLInputElement>('input[name="input-text-Destination "]')!;first.addEventListener('focus',()=>{first.outerHTML=chooser;replacement=f.w.document.querySelector<HTMLInputElement>('input[name="input-text-Destination "]')!;});});
 const result=await f.run('Miami',45000,1);
 assert.equal(result.outcome,'catalog');assert.deepEqual(f.setTargets,[replacement]);assert.equal(f.nativeValue(opener),'');assert.deepEqual(f.events,{input:1,change:0,focus:2,set:1,click:1,submit:0});
});
test('chooser acquisition rejects readonly, private, ambiguous and near-name alternatives',async()=>{
 const readonly=input.replace('type="text"','readonly type="text"'),exact='<input type="text" name="input-text-Destination " aria-controls="locations">';
 for(const alternative of [exact.replace('type="text"','readonly type="text"'),'<section id="account-panel">'+exact+'</section>',exact+exact,exact.replace('Destination ','Destination  '),exact.replace('input-text-Destination ',' input-text-Destination ')]){
  const f=fixture(readonly+catalog()),opener=f.w.document.querySelector('input')!;opener.addEventListener('click',()=>f.w.document.body.insertAdjacentHTML('afterbegin',alternative));
  const result=await f.run('Miami',45000,1);assert.equal(result.outcome,'site-changed');assert.equal(f.events.click,1);assert.equal(f.events.set,0);assert.equal(f.events.input,0);
 }
});
test('one safe readonly opener is not masked by an ineligible duplicate in either DOM order',async()=>{
 const readonly=input.replace('type="text"','readonly type="text"');
 for(const duplicate of ['<main hidden>'+readonly+'</main>',readonly.replace('readonly','disabled readonly')])for(const order of ['before','after'] as const){
  const f=fixture((order==='before'?duplicate:'')+readonly+(order==='after'?duplicate:'')+catalog());
  const candidates=[...f.w.document.querySelectorAll('input')],opener=candidates.find(field=>!field.disabled&&!field.closest('[hidden]'))!;
  opener.addEventListener('click',()=>{for(const field of candidates)field.remove();f.w.document.body.insertAdjacentHTML('afterbegin',input);});
  const result=await f.run('Miami',45000,1);assert.equal(result.outcome,'catalog');assert.equal(f.events.click,1);assert.equal(f.events.set,1);assert.equal(f.events.input,1);
 }
});
test('readonly opener stays bounded by eligibility, one click and the original readiness deadline',async()=>{
 for(const html of [
  input.replace('type="text"','disabled readonly type="text"')+catalog(),
  input.replace('type="text"','readonly aria-disabled="true" type="text"')+catalog(),
  '<main hidden>'+input.replace('type="text"','readonly type="text"')+'</main>'+catalog(),
  '<main id="account-panel">'+input.replace('type="text"','readonly type="text"')+'</main>'+catalog(),
  input.replace('type="text"','readonly type="text"')+input.replace('type="text"','readonly type="text"')+catalog(),
 ]){const f=fixture(html),result=await f.run();assert.equal(result.outcome,'site-changed');assert.equal(f.events.click,0);assert.equal(f.events.focus,0);assert.equal(f.events.set,0);assert.equal(f.events.input,0);}
 const persistent=fixture(input.replace('type="text"','readonly type="text"')+catalog()),result=await persistent.run('Miami',45000,1);assert.deepEqual(result.diagnostic,{stage:'opener-click',reason:'input-readonly'});assert.equal(persistent.elapsed(),8000);assert.deepEqual(persistent.events,{input:0,change:0,focus:0,set:0,click:1,submit:0});
 const changed=fixture(input.replace('type="text"','readonly type="text"')+catalog());changed.w.document.querySelector('input')!.addEventListener('click',()=>changed.w.history.pushState({},'', '/default.mi'));
 assert.deepEqual((await changed.run('Miami',45000,1)).diagnostic,{stage:'opener-click',reason:'url-changed'});assert.equal(changed.events.click,1);assert.equal(changed.events.set,0);
 const late=fixture(input.replace('type="text"','readonly type="text"')+catalog()),lateInput=late.w.document.querySelector('input')!,get=lateInput.getAttribute.bind(lateInput);let crossed=false;
 lateInput.getAttribute=name=>{if(name==='name'&&!crossed){crossed=true;late.w.Date.now=()=>9000;}return get(name);};
 assert.deepEqual((await late.run()).diagnostic,{stage:'input-readiness',reason:'input-readonly'});assert.equal(late.events.click,0);assert.equal(late.events.set,0);
});
test('post-fill document changes, input mutations and catalog bounds report their specific causes',async()=>{
 const cases:[(f:ReturnType<typeof fixture>)=>void,string][]=[
  [f=>f.w.history.replaceState(null,'','/changed'),'url-changed'],
  [f=>f.w.document.documentElement.replaceWith(f.w.document.createElement('html')),'document-changed'],
  [f=>f.w.document.querySelector('input')!.setAttribute('name','other'),'input-changed'],
  [f=>f.w.document.querySelector('input')!.setAttribute('style','display:none'),'input-hidden'],
 ];
 for(const [mutate,reason] of cases){const f=fixture(input+catalog(''));f.w.document.querySelector('input')!.addEventListener('input',()=>mutate(f));const result=await f.run();assert.deepEqual(result.diagnostic,{stage:['document-changed','url-changed'].includes(reason)?'input-event':'catalog-read',reason});}
 assert.deepEqual((await fixture(input+catalog('<span></span>'.repeat(2050))).run()).diagnostic,{stage:'catalog-read',reason:'catalog-limit'});
 assert.deepEqual((await fixture(input+catalog()+'<h2></h2>'.repeat(81)).run()).diagnostic,{stage:'input-readiness',reason:'refusal-marker-limit'});
});

test('a synchronous focus remount uses fresh visibility and context before the only connected setter',async()=>{
 const f=fixture(input+'<section id="account-panel" hidden>'+input+'</section>'+catalog());
 const original=f.w.document.querySelector('input')!,container=f.w.document.querySelector('section')!,replacement=container.querySelector('input')!;
 original.addEventListener('focus',()=>{original.remove();container.removeAttribute('hidden');container.setAttribute('id','public-booking');});
 Object.defineProperty(replacement,'value',{get(){throw Error('Replacement value must not be read');},set(){throw Error('Custom setter must not run');}});
 const result=await f.run();assert.equal(result.outcome,'catalog');assert.deepEqual(f.setTargets,[replacement]);
 assert.deepEqual(f.dispatches.map(event=>[event.target,event.type,event.connected]),[[replacement,'input',true]]);
 assert.equal(f.events.focus,2);
});

test('pre-fill reacquisition waits for delayed, hidden and disabled replacements before one refocus',async()=>{
 for(const state of ['absent','hidden','disabled'] as const){
  const f=fixture(),original=f.w.document.querySelector('input')!;let replacement:HTMLInputElement|undefined;
  original.addEventListener('focus',()=>{
   original.remove();
   const mount=()=>{f.w.document.body.insertAdjacentHTML('afterbegin',input);replacement=f.w.document.querySelector('input')!;};
   if(state==='absent')f.w.setTimeout(mount,500);
   else{mount();if(state==='hidden')replacement!.style.display='none';else replacement!.disabled=true;
    f.w.setTimeout(()=>{replacement!.style.display='';replacement!.disabled=false;},500);}
  });
  assert.equal((await f.run()).outcome,'catalog',state);assert.deepEqual(f.setTargets,[replacement]);assert.equal(f.events.focus,2);assert.equal(f.elapsed(),500);
 }
});

test('pre-fill replacement never resets the original readiness deadline',async()=>{
 const f=fixture(catalog());
 f.w.setTimeout(()=>{
  f.w.document.body.insertAdjacentHTML('afterbegin',input);
  f.w.document.querySelector('input')!.addEventListener('focus',event=>(event.target as Element).remove());
 },7750);
 const result=await f.run();assert.deepEqual(result.diagnostic,{stage:'pre-fill-reacquisition',reason:'input-missing'});
 assert.equal(f.elapsed(),8000);assert.equal(f.events.focus,1);assert.equal(f.events.set,0);assert.deepEqual(f.dispatches,[]);
});

test('an input-event remount receives no second text entry or synthetic change',async()=>{
 const f=fixture(),original=f.w.document.querySelector('input')!;let replacement:HTMLInputElement|undefined,directChanges=0;
 original.addEventListener('change',()=>{directChanges++;});
 original.addEventListener('input',()=>{original.outerHTML=input;replacement=f.w.document.querySelector('input')!;});
 const result=await f.run();assert.equal(result.outcome,'catalog');assert.deepEqual(f.setTargets,[original]);
 assert.deepEqual(f.dispatches.map(event=>[event.target,event.type,event.connected]),[[original,'input',true]]);
 assert.equal(directChanges,0);assert.ok(replacement);assert.equal(f.nativeValue(replacement),'');assert.equal(f.events.focus,1);
});

test('read-only reacquisition can follow repeated delayed remounts and only exports current relationships',async()=>{
 const f=fixture(input+catalog('')),original=f.w.document.querySelector('input')!;
 original.addEventListener('input',()=>{
  original.remove();
  for(const [at,id,ready] of [[250,'first',false],[500,'second',false],[750,'third',true]] as const)f.w.setTimeout(()=>{
   f.w.document.querySelector('input')?.remove();
   f.w.document.body.insertAdjacentHTML('afterbegin',input.replace('locations',id)+catalog(ready?option:'',id));
  },at);
 });
 const result=await f.run();assert.equal(result.outcome,'catalog');assert.deepEqual(result.evidence?.relationships,[{owner:'input',attribute:'aria-controls',status:'resolved',ids:['third']}]);
 assert.deepEqual(f.setTargets,[original]);assert.deepEqual(f.dispatches.map(event=>event.target),[original]);assert.equal(f.elapsed(),750);
});

test('catalog replacement waits for current visibility and enabled state without reading or mutating its value',async()=>{
 for(const state of ['hidden','disabled'] as const){
  const f=fixture(input+catalog('')),original=f.w.document.querySelector('input')!;
  original.addEventListener('input',()=>{
   original.outerHTML=input;const replacement=f.w.document.querySelector('input')!;
   if(state==='hidden')replacement.style.display='none';else replacement.disabled=true;
   Object.defineProperty(replacement,'value',{get(){throw Error('Replacement value must not be read');},set(){throw Error('Replacement value must not be written');}});
   f.w.setTimeout(()=>{replacement.style.display='';replacement.disabled=false;f.w.document.querySelector('ul')!.innerHTML=option;},500);
  });
  assert.equal((await f.run()).outcome,'catalog',state);assert.equal(f.elapsed(),500);assert.deepEqual(f.setTargets,[original]);
 }
});

test('missing or ineligible replacement reports the current reason at the original catalog deadline',async()=>{
 for(const state of ['absent','hidden','disabled','readonly','aria-disabled'] as const){
  const f=fixture(input+catalog('')),original=f.w.document.querySelector('input')!;
  original.addEventListener('input',()=>f.w.setTimeout(()=>{
   original.remove();if(state==='absent')return;
   f.w.document.body.insertAdjacentHTML('afterbegin',input);const replacement=f.w.document.querySelector('input')!;
   if(state==='hidden')replacement.hidden=true;else if(state==='disabled')replacement.disabled=true;else if(state==='readonly')replacement.readOnly=true;else replacement.setAttribute('aria-disabled','true');
  },9500));
  const result=await f.run();assert.deepEqual(result.diagnostic,{stage:'input-reacquisition',reason:state==='absent'?'input-missing':state==='hidden'?'input-hidden':state==='disabled'?'input-disabled':state==='readonly'?'input-readonly':'input-aria-disabled'});
  assert.equal(result.evidence,null);assert.equal(f.elapsed(),10000);assert.deepEqual(f.setTargets,[original]);
 }
});

test('ambiguous, private and malformed replacements fail before any new mutation',async()=>{
 for(const remountEvent of ['focus','input'])for(const [replacement,reason] of [
  [input+input,'input-ambiguous'],['<section id="account-panel">'+input+'</section>','context-account'],
  ['<form>'+input+'<input type="password"></form>','context-auth-form'],[input.replace('type="text"','type="email"'),'input-changed'],
 ] as const){
  const f=fixture(),original=f.w.document.querySelector('input')!;
  original.addEventListener(remountEvent,()=>{original.outerHTML=replacement;});
  const result=await f.run();assert.deepEqual(result.diagnostic,{stage:remountEvent==='focus'?'pre-fill-reacquisition':'input-reacquisition',reason});
  assert.equal(result.evidence,null);assert.equal(f.elapsed(),0);assert.equal(f.events.focus,1);assert.equal(f.events.set,remountEvent==='focus'?0:1);
 }
 for(const remountEvent of ['focus','input']){
  const f=fixture('<section>'+input+'</section>'+catalog()),original=f.w.document.querySelector('input')!,container=original.parentElement!;
  original.addEventListener(remountEvent,()=>{container.setAttribute('id','account-panel');original.outerHTML=input;});
  const result=await f.run();assert.deepEqual(result.diagnostic,{stage:remountEvent==='focus'?'pre-fill-reacquisition':'input-reacquisition',reason:'context-account'});
  assert.equal(f.events.set,remountEvent==='focus'?0:1);
 }
});

test('refusals and full URL or document changes stop replacement waiting with no replay',async()=>{
 for(const remountEvent of ['focus','input'])for(const mutation of ['refusal','url','document'] as const){
  const f=fixture(input+catalog('')),original=f.w.document.querySelector('input')!;
  original.addEventListener(remountEvent,()=>{
   original.remove();f.w.setTimeout(()=>{
    if(mutation==='refusal')f.w.document.body.insertAdjacentHTML('afterbegin','<h1>Access Denied</h1>'+input+catalog());
    else if(mutation==='url')f.w.history.replaceState(null,'','/?changed=1');
    else f.w.document.documentElement.replaceWith(f.w.document.createElement('html'));
   },500);
  });
  const result=await f.run();assert.equal(result.outcome,mutation==='refusal'?'access-denied':'site-changed');assert.equal(result.evidence,null);
  assert.deepEqual(result.diagnostic,mutation==='refusal'?null:{stage:remountEvent==='focus'?'pre-fill-reacquisition':'input-reacquisition',reason:mutation==='url'?'url-changed':'document-changed'});
  assert.equal(f.elapsed(),500);assert.equal(f.events.set,remountEvent==='focus'?0:1);assert.equal(f.events.focus,1);
 }
});

test('only a first-focus remount permits one refocus and a second detach prevents all text entry',async()=>{
 const f=fixture(),original=f.w.document.querySelector('input')!;
 original.addEventListener('focus',()=>{
  original.outerHTML=input;const replacement=f.w.document.querySelector('input')!;
  replacement.addEventListener('focus',()=>{replacement.outerHTML=input;});
 });
 const result=await f.run();assert.deepEqual(result.diagnostic,{stage:'refocus',reason:'input-detached'});
 assert.equal(f.events.focus,2);assert.equal(f.events.set,0);assert.deepEqual(f.dispatches,[]);
 const normal=fixture();assert.equal((await normal.run()).outcome,'catalog');assert.equal(normal.events.focus,1);
});

test('each present relationship retains its own finite status without erasing a resolved catalog',async()=>{
 const html='<div role="combobox" aria-controls="https://invalid.example/"><input name="input-text-Destination" aria-controls="locations" aria-owns="missing" aria-activedescendant="plain" list="protected"></div>'+catalog()+'<div id="plain"></div><section id="account-panel"><datalist id="protected"></datalist></section>';
 const result=await fixture(html).run();assert.equal(result.outcome,'catalog');assert.equal(result.evidence?.catalogCount,1);
 assert.deepEqual(result.evidence?.relationships,[
  {owner:'input',attribute:'aria-controls',status:'resolved',ids:['locations']},
  {owner:'input',attribute:'aria-owns',status:'unresolved',ids:['missing']},
  {owner:'input',attribute:'aria-activedescendant',status:'mismatched',ids:['plain']},
  {owner:'input',attribute:'list',status:'excluded',ids:[]},
  {owner:'combobox',attribute:'aria-controls',status:'malformed',ids:[]},
 ]);
 assert.deepEqual(result.evidence?.options,[{id:'miami',label:'Miami, Florida, USA'}]);
});

test('all thirty-five declared catalogs are counted exactly while options remain ambiguous',async()=>{
 const ids=(start:number)=>Array.from({length:8},(_,i)=>`catalog-${start+i}`).join(' ');
 const html=`<div role="combobox" aria-controls="${ids(18)}" aria-owns="${ids(26)}" aria-activedescendant="active-last"><input name="input-text-Destination" aria-controls="${ids(0)}" aria-owns="${ids(8)}" aria-activedescendant="active-first" list="catalog-17"></div>`+
  Array.from({length:35},(_,i)=>i===17?'<datalist id="catalog-17"></datalist>':catalog(i===16?'<li role="option" id="active-first">First public place</li>':i===34?'<li role="option" id="active-last">Last public place</li>':'',`catalog-${i}`)).join('');
 const result=await fixture(html).run();assert.equal(result.outcome,'structure');assert.equal(result.evidence?.catalogCount,35);
 assert.equal(result.evidence?.relationships.length,7);assert.ok(result.evidence?.relationships.every(row=>row.status==='resolved'));
 assert.deepEqual(result.evidence?.options,[]);assert.equal(result.evidence?.candidates.length,2);assert.ok(result.evidence?.candidates.every(row=>row.relation==='aria-target'));
});

test('a bounded Find Hotels ancestor exports actual public controls and idless generic candidates',async()=>{
 const f=fixture('<section><input name="input-text-Destination" aria-label="Destination" role="textbox"><input aria-label="date-picker" role="textbox" name="input-text-1 night"><button type="button">Find Hotels</button><button id="default-destination-accordion_heading">Accordion</button><a href="/miami">Miami Hotels</a><div role="option">Miami</div></section>');
 f.w.document.querySelector('input')!.addEventListener('input',()=>f.w.setTimeout(()=>{
  f.w.document.querySelector('section')!.insertAdjacentHTML('beforeend','<div role="option" id="123456789">Miami, Florida</div>');
 },500));
 const result=await f.run();assert.equal(result.outcome,'structure');assert.equal(result.evidence?.scopeStatus,'captured');assert.equal(result.evidence?.catalogCount,0);
 assert.deepEqual(result.evidence?.formControls,[
  {kind:'destination',tag:'input',role:'textbox',id:null,label:'Destination'},
  {kind:'date-opener',tag:'input',role:'textbox',id:null,label:'date-picker'},
  {kind:'submit',tag:'button',role:null,id:null,label:'Find Hotels'},
 ]);
 const candidates=result.evidence!.candidates;assert.equal(candidates.length,4);assert.equal(candidates.some(row=>['Destination','date-picker','Find Hotels'].includes(row.label)),false);
 assert.deepEqual(candidates.find(row=>row.label==='Miami Hotels'),{tag:'a',role:null,id:null,label:'Miami Hotels',affordance:'link',relation:'scope-descendant',appeared:false});
 assert.deepEqual(candidates.find(row=>row.label==='Miami, Florida'),{tag:'div',role:'option',id:null,label:'Miami, Florida',affordance:'option',relation:'document-appeared',appeared:true});
 assert.equal(candidates.find(row=>row.label==='Accordion')?.affordance,'button');assert.equal(f.elapsed(),10000);assert.equal(f.events.click,0);
});

test('missing, oversized, private and ambiguous scopes do not discard independent ARIA evidence',async()=>{
 const cases:[string,string][]=[
  [input,'unresolved'],
  ['<section>'+input+'<button>Find Hotels</button>'+'<span></span>'.repeat(398)+'</section>','too-large'],
  ['<section>'+input+'<button>Find Hotels</button>'+'<button>Other</button>'.repeat(23)+'</section>','too-large'],
  ['<section>'+input+'<button>Find Hotels</button><form><input type="password"></form></section>','excluded'],
  ['<section>'+input+'<button>Find Hotels</button><button>Find Hotels</button></section>','ambiguous'],
  ['<form>'+input+'</form><button>Find Hotels</button>','unresolved'],
 ];
 for(const [context,status] of cases){
  const result=await fixture(context+catalog()).run();assert.equal(result.outcome,'catalog');assert.equal(result.evidence?.scopeStatus,status);
  assert.equal(result.evidence?.catalogCount,1);assert.equal(result.evidence?.options.length,1);assert.deepEqual(result.evidence?.formControls,[]);
  assert.ok(result.evidence?.candidates.every(candidate=>candidate.relation==='aria-target'));
 }
});

test('scope uses the nearest eligible ancestor, counts element bounds exactly and never chooses among date openers',async()=>{
 const context='<section><div><input name="input-text-Destination"><button>Find Hotels</button><input aria-label="date-picker"><input aria-label="date-picker"></div><button>Find Hotels</button></section>';
 const nearest=await fixture(context).run();assert.equal(nearest.evidence?.scopeStatus,'captured');assert.deepEqual(nearest.evidence?.formControls.map(row=>row.kind),['destination','submit']);
 const exact=await fixture('<section><input name="input-text-Destination"><button>Find Hotels</button>'+'<span></span>'.repeat(397)+'</section>').run();assert.equal(exact.evidence?.scopeStatus,'captured');
 const tooDeep=await fixture('<section>'+('<div>'.repeat(8))+'<input name="input-text-Destination">'+('</div>'.repeat(8))+'<button>Find Hotels</button></section>').run();assert.equal(tooDeep.evidence?.scopeStatus,'unresolved');
});

test('candidate export excludes hidden, private, history, unsafe labels and unsupported actual roles',async()=>{
 const html='<section><input name="input-text-Destination"><button>Find Hotels</button>'+[
  '<div hidden><button>Hidden destination</button></div>',
  '<div id="account-panel"><button>Protected destination</button></div>',
  '<div class="recent-searches"><a href="/place">Past destination</a></div>',
  '<footer><button>Footer destination</button></footer>',
  '<button>person@example.com</button>',
  '<div role="menu">Other destination</div>',
  '<custom-button role="button">Custom destination</custom-button>',
  '<button role="tab">Unsupported role</button>',
  '<div role="button" id="public-action">Public action</div>',
 ].join('')+'</section>';
 const result=await fixture(html).run();assert.equal(result.evidence?.scopeStatus,'captured');
 assert.deepEqual(result.evidence?.candidates.map(row=>row.label),['Public action']);
 assert.deepEqual(result.evidence?.candidates[0],{tag:'div',role:'button',id:'public-action',label:'Public action',affordance:'button',relation:'scope-descendant',appeared:false});
});

test('candidate appearance compares bounded descriptors and caps do not turn marketing links into options',async()=>{
 const links=Array.from({length:20},(_,i)=>`<a href="/place-${i}">Public destination ${i}</a>`).join('');
 const f=fixture('<section><input name="input-text-Destination"><button>Find Hotels</button>'+links+'</section>');
 f.w.document.querySelector('input')!.addEventListener('input',()=>{
  const link=f.w.document.querySelector('a')!;link.outerHTML='<a href="/different">Public destination 0</a>';
  f.w.document.querySelectorAll('a')[1]!.textContent='New public destination';
 });
 const result=await f.run();assert.equal(result.outcome,'structure');assert.deepEqual(result.evidence?.options,[]);assert.equal(result.evidence?.candidates.length,12);
 assert.equal(result.evidence?.candidates.find(row=>row.label==='Public destination 0')?.appeared,false);
 assert.equal(result.evidence?.candidates.find(row=>row.label==='New public destination')?.appeared,true);
});


test('document-appeared choices include a late public portal outside both form and mismatched ARIA scope',async()=>{
 const f=fixture('<section><input name="input-text-Destination" aria-controls="locations"><button>Find Hotels</button></section><div id="locations" role="menu"></div>');
 f.w.document.querySelector('input')!.addEventListener('input',()=>f.w.setTimeout(()=>{
  f.w.document.body.insertAdjacentHTML('beforeend','<aside><div role="option">Miami, Florida</div></aside>');
 },750));
 const result=await f.run();assert.equal(result.outcome,'structure');assert.equal(result.evidence?.scopeStatus,'captured');
 assert.deepEqual(result.evidence?.relationships,[{owner:'input',attribute:'aria-controls',status:'mismatched',ids:['locations']}]);
 assert.deepEqual(result.evidence?.options,[]);
 assert.deepEqual(result.evidence?.candidates,[{tag:'div',role:'option',id:null,label:'Miami, Florida',affordance:'option',relation:'document-appeared',appeared:true}]);
 assert.equal(f.elapsed(),10000);assert.deepEqual(f.events,{input:1,change:0,focus:1,set:1,click:0,submit:0});
});

test('late visibility and eligibility use fresh caches and a document baseline even with unresolved form scope',async()=>{
 const f=fixture('<input name="input-text-Destination"><aside hidden><div role="option">Miami</div></aside><button disabled>Choose Miami</button>');
 f.w.document.querySelector('input')!.addEventListener('input',()=>f.w.setTimeout(()=>{
  f.w.document.querySelector('aside')!.removeAttribute('hidden');f.w.document.querySelector('button')!.removeAttribute('disabled');
 },1000));
 const result=await f.run();assert.equal(result.evidence?.scopeStatus,'unresolved');assert.deepEqual(result.evidence?.formControls,[]);
 assert.deepEqual(result.evidence?.candidates.map(row=>[row.label,row.relation,row.appeared]),[['Miami','document-appeared',true],['Choose Miami','document-appeared',true]]);
});

test('baseline includes descriptors beyond twelve output rows and outside recognized containers',async()=>{
 const links=Array.from({length:30},(_,i)=>`<a href="/place">Public place ${i}</a>`).join('');
 const f=fixture('<input name="input-text-Destination"><aside>'+links+'</aside>');
 f.w.document.querySelector('input')!.addEventListener('input',()=>{
  // Only container membership and href change; neither is descriptor identity.
  const last=f.w.document.querySelectorAll('a')[29]!;
  last.setAttribute('href','/other');
  f.w.document.body.insertAdjacentHTML('beforeend','<section><button>Find Hotels</button></section>');
  const section=f.w.document.querySelector('section')!;section.prepend(f.w.document.querySelector('input')!);section.append(last);
 });
 const result=await f.run();assert.equal(result.evidence?.scopeStatus,'captured');
 assert.deepEqual(result.evidence?.candidates.map(row=>[row.label,row.relation,row.appeared]),[['Find Hotels','document-appeared',true],['Public place 29','scope-descendant',false]]);
});

test('moving a pre-fill scope descriptor into an ARIA catalog does not manufacture novelty',async()=>{
 const f=fixture('<section><input name="input-text-Destination"><button>Find Hotels</button><div role="option" id="public-place">Miami</div></section>'+catalog(''));
 f.w.document.querySelector('input')!.addEventListener('input',()=>{
  f.w.document.querySelector('ul')!.append(f.w.document.querySelector('[role="option"]')!);
  f.w.document.querySelector('input')!.setAttribute('aria-controls','locations');
 });
 const result=await f.run();assert.equal(result.outcome,'catalog');
 assert.deepEqual(result.evidence?.options,[{id:'public-place',label:'Miami'}]);
 assert.deepEqual(result.evidence?.candidates,[{tag:'div',role:'option',id:'public-place',label:'Miami',affordance:'option',relation:'aria-target',appeared:false}]);
});

test('document choices rank before existing ARIA and scope rows under one cap, preserving independent options',async()=>{
 const old=Array.from({length:15},(_,i)=>`<li role="option" id="old-${i}">Old public place ${i}</li>`).join('');
 const f=fixture('<section>'+input+'<button>Find Hotels</button><a href="/place">Scope public place</a></section>'+catalog(old));
 f.w.document.querySelector('input')!.addEventListener('input',()=>{
  f.w.document.body.insertAdjacentHTML('beforeend',Array.from({length:13},(_,i)=>`<div role="option">New public place ${i}</div>`).join(''));
 });
 const result=await f.run();assert.equal(result.outcome,'catalog');assert.equal(result.evidence?.options.length,12);assert.equal(result.evidence?.formControls.length,2);
 assert.deepEqual(result.evidence?.candidates.map(row=>row.label),Array.from({length:12},(_,i)=>`New public place ${i}`));
 assert.ok(result.evidence?.candidates.every(row=>row.relation==='document-appeared'&&row.appeared));
});

test('new and existing descriptors deduplicate across elements and relations while ARIA precedes scope',async()=>{
 const f=fixture('<section>'+input+'<button>Find Hotels</button><a href="/place">Scope public place</a><div role="option">Existing Miami</div></section>'+catalog('<div role="option">Existing Miami</div>'));
 f.w.document.querySelector('input')!.addEventListener('input',()=>{
  f.w.document.querySelector('ul')!.insertAdjacentHTML('beforeend','<div role="option">New Miami</div>');
  f.w.document.querySelector('section')!.insertAdjacentHTML('beforeend','<div role="option">New Miami</div>');
 });
 const result=await f.run();assert.deepEqual(result.evidence?.options,[]);
 assert.deepEqual(result.evidence?.candidates.map(row=>[row.label,row.relation,row.appeared]),[['New Miami','document-appeared',true],['Existing Miami','aria-target',false],['Scope public place','scope-descendant',false]]);
});

test('a 2048-key baseline is complete and overflow fails before focus or fill rather than truncating',async()=>{
 const links=(count:number)=>Array.from({length:count},(_,i)=>`<a href="/place">Public place ${i}</a>`).join('');
 const exact=fixture('<input name="input-text-Destination">'+links(2048));
 // A short operation deadline exercises one complete post-fill snapshot;
 // the baseline boundary does not need forty repeated equivalent scans.
 const result=await exact.run('Miami',1001);assert.equal(result.outcome,'structure');assert.deepEqual(result.evidence?.candidates,[]);assert.equal(exact.events.set,1);
 const overflow=fixture('<input name="input-text-Destination">'+links(2049));
 const failed=await overflow.run();assert.equal(failed.outcome,'site-changed');assert.equal(failed.evidence,null);assert.deepEqual(failed.diagnostic,{stage:'catalog-read',reason:'baseline-limit'});
 assert.deepEqual(overflow.events,{input:0,change:0,focus:0,set:0,click:0,submit:0});
 const duplicates=fixture('<input name="input-text-Destination">'+'<a href="/place">Same public place</a>'.repeat(2049));
 assert.equal((await duplicates.run('Miami',1001)).outcome,'structure');assert.equal(duplicates.events.set,1);
});

test('new document descriptors retain private/history/auth/footer exclusions and never export values or hrefs',async()=>{
 const f=fixture('<input name="input-text-Destination">');
 f.w.document.querySelector('input')!.addEventListener('input',()=>{
  f.w.document.body.insertAdjacentHTML('beforeend',[
   '<section id="account-panel"><button>Protected place</button></section>',
   '<section class="recent-searches"><div role="option">Past place</div></section>',
   '<section aria-label="Saved places"><a href="/private">Stored place</a></section>',
   '<form><input type="password" value="PRIVATE_PASSWORD"><button>Secret place</button></form>',
   '<footer><button>Footer place</button></footer>',
   '<button aria-label="person@example.com">Unsafe place</button>',
   '<button hidden>Hidden place</button>',
   '<a href="/private-path">Public Miami</a>',
   '<input type="button" aria-label="Choose Miami" value="PRIVATE_VALUE">',
  ].join(''));
 });
 const result=await f.run();assert.deepEqual(result.evidence?.candidates.map(row=>row.label),['Public Miami','Choose Miami']);
 assert.ok(result.evidence?.candidates.every(row=>row.relation==='document-appeared'&&row.appeared));
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-path|person@example|Protected place|Past place|Stored place|Secret place|Footer place|Unsafe place|Hidden place/);
});


test('new document choices preserve containing-catalog privacy without excluding unrelated public choices',async()=>{
 for(const sensitive of ['<input type="password" value="PRIVATE_VALUE">','<input type="email">','<input autocomplete="cc-number">']){
  const f=fixture('<main><input name="input-text-Destination"><input type="email"></main>');
  f.w.document.querySelector('input')!.addEventListener('input',()=>{
   f.w.document.querySelector('main')!.insertAdjacentHTML('beforeend','<div role="listbox">'+sensitive+'<div role="option">Protected Miami</div></div><div role="option">Public Miami</div>');
  });
  const result=await f.run();assert.deepEqual(result.evidence?.candidates.map(row=>row.label),['Public Miami']);
  assert.equal(result.evidence?.candidates[0]?.relation,'document-appeared');assert.doesNotMatch(JSON.stringify(result),/Protected Miami|PRIVATE_VALUE/);
 }
 // Give native datalist descendants rectangles to verify privacy independently
 // of the normal no-geometry datalist guard used by this fixture.
 const f=fixture('<input name="input-text-Destination">');
 Object.defineProperty(f.w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});
 f.w.document.querySelector('input')!.addEventListener('input',()=>{
  f.w.document.body.insertAdjacentHTML('beforeend','<datalist><input type="password"><option>Protected Miami</option></datalist><div role="option">Public Miami</div>');
 });
 const result=await f.run();assert.deepEqual(result.evidence?.candidates.map(row=>row.label),['Public Miami']);
});


test('r9 blank public metadata updates observed labels without changing legacy schema or exact option evidence',async()=>{
 for(const attribute of ['', ' '.repeat(128), 'Bonvoy', ' '.repeat(129)]){const f=fixture('<section>'+input+catalog()+'<input placeholder="date-picker"><button aria-label="'+attribute+'">Find Hotels</button></section>');const result=await f.run();assert.equal(result.outcome,'catalog');assert.deepEqual(result.evidence!.options,[{id:'miami',label:'Miami, Florida, USA'}]);assert.equal(result.evidence!.formControls.some(row=>row.kind==='submit'&&row.label==='Find Hotels'),attribute===''||attribute.length===128);assert.deepEqual(Object.keys(result).sort(),['diagnostic','evidence','outcome']);}
});
