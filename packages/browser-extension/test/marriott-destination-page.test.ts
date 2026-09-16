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
  run:async(destination='Miami')=>{
   try{
    const result=JSON.parse(JSON.stringify(await fn(destination,w.location.href,45000))) as MarriottDestinationPageResult;
    assert.ok(validMarriottDestinationPageResult(result));
    assert.equal(events.click,0);assert.equal(events.submit,0);assert.ok(events.set<=1);assert.ok(events.focus<=1);assert.ok(events.input<=1);assert.ok(events.change<=1);
    assert.ok(dispatches.filter(event=>event.type==='input').length<=1);assert.ok(dispatches.filter(event=>event.type==='change').length<=1);
    if(result.evidence)assert.ok(validMarriottDestinationEvidence(result.evidence));return result;
   }finally{closed=true;dom.window.close();}
  }};
}

test('serialized native setter invokes actual input/change listeners once without a preexisting value read',async()=>{
 const f=fixture(input+catalog(''));const field=f.w.document.querySelector('input')!;
 Object.defineProperty(field,'value',{get(){throw Error('Preexisting input value must not be read');},set(){throw Error('Custom setter must not be invoked');}});
 field.addEventListener('input',()=>{assert.equal(f.nativeValue(field),'Miami');});
 field.addEventListener('change',()=>{f.w.setTimeout(()=>{f.w.document.querySelector('ul')!.innerHTML=option;},500);});
 const result=await f.run();assert.equal(result.outcome,'catalog');
 assert.deepEqual(result.evidence,{relationships:[{owner:'input',attribute:'aria-controls',ids:['locations']}],options:[{id:'miami',label:'Miami, Florida, USA'}]});
 assert.deepEqual(f.events,{input:1,change:1,focus:1,set:1,click:0,submit:0});
});
test('delayed input hydration precedes one fill and async relationship/catalog population remains eligible',async()=>{
 const f=fixture('<main></main>');
 f.w.setTimeout(()=>{
  f.w.document.querySelector('main')!.innerHTML=input+catalog('');
  f.w.document.querySelector('input')!.addEventListener('input',()=>f.w.setTimeout(()=>{f.w.document.querySelector('ul')!.innerHTML=option;},750));
 },1000);
 assert.equal((await f.run()).outcome,'catalog');assert.equal(f.events.set,1);
 const late=fixture('<input name="input-text-Destination">');
 late.w.document.querySelector('input')!.addEventListener('change',()=>late.w.setTimeout(()=>{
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
 for(const html of cases){const f=fixture(html),result=await f.run();assert.equal(result.outcome,'unsupported-relationship',html);assert.deepEqual(result.evidence?.options,[]);assert.equal(f.events.set,1);}
});
test('private, footer, history, recent and saved containers/options export no protected text or IDs',async()=>{
 for(const wrapper of ['<footer>','<section id="account-panel">','<section aria-label="Recent searches">','<section class="saved-destinations">','<form><input type="password">']){
  const end=wrapper.startsWith('<form>')?'</form>':wrapper.startsWith('<footer>')?'</footer>':'</section>';
  const result=await fixture(input+wrapper+catalog()+end).run();assert.equal(result.outcome,'unsupported-relationship');assert.deepEqual(result.evidence,{relationships:[],options:[]});
 }
 const result=await fixture(input+catalog('<li role="option" id="recent-place">Private recent destination</li><li role="option" id="saved-place">Private saved destination</li><li role="option" id="public"><span hidden>person@example.com</span>Miami</li>')).run();
 assert.deepEqual(result.evidence?.options,[{id:'public',label:'Miami'}]);
 for(const sensitive of ['<input type="password">','<input type="email">','<input autocomplete="cc-number">']){
  const privateCatalog=await fixture(input+catalog(sensitive+option)).run();assert.equal(privateCatalog.outcome,'unsupported-relationship');
  const combo=await fixture(`<div role="combobox" aria-controls="locations"><input name="input-text-Destination">${sensitive}</div>`+catalog()).run();assert.equal(combo.outcome,'unsupported-relationship');
 }
});
test('exactly one visible enabled public input is needed and private preexisting values stay untouched',async()=>{
 for(const html of [input+input+catalog(),'<footer>'+input+'</footer>'+catalog(),'<form>'+input+'<input type="password"></form>'+catalog(),input.replace('type="text"','type="email"')+catalog(),input.replace('type="text"','type="password"')+catalog(),input.replace('type="text"','type="hidden"')+catalog(),'<fieldset disabled>'+input+'</fieldset>'+catalog(),input.replace('type="text"','readonly type="text"')+catalog(),'<div hidden>'+input+'</div>'+catalog(),'<div style="display:none">'+input+'</div>'+catalog()]){
  const f=fixture(html);assert.equal((await f.run()).outcome,'site-changed');assert.equal(f.events.set,0);assert.equal(f.events.focus,0);
 }
});
test('catalogs with no safe visible options differ from missing relationships at the deadline',async()=>{
 for(const body of ['',option.replace('role="option"','hidden role="option"'),option.replace('Miami, Florida, USA','person@example.com'),option.replace('id="miami"','id="123456789"'),option.replace('id="miami"',''),option+option]){
  const result=await fixture(input+catalog(body)).run();assert.equal(result.outcome,'no-catalog');assert.deepEqual(result.evidence?.options,[]);assert.equal(result.evidence?.relationships.length,1);
 }
 // Native datalist suggestions have no DOM rectangles. Resolve the public
 // relationship but do not claim browser-rendered popup options were inspected.
 const result=await fixture('<input name="input-text-Destination" list="locations"><datalist id="locations"><option id="miami" value="PRIVATE_VALUE">Miami</option></datalist>').run();
 assert.equal(result.outcome,'no-catalog');assert.equal(result.evidence?.relationships[0]?.attribute,'list');
});
test('refusal detection takes precedence over form mutations and later public options',async()=>{
 for(const [marker,outcome] of [['Access Denied','access-denied'],['Verify you are human','challenge'],['Too many requests','rate-limited']]){
  const f=fixture(`<h1>${marker}</h1>`+input+catalog());assert.equal((await f.run()).outcome,outcome);assert.equal(f.events.set,0);
  const later=fixture(input+catalog(''));later.w.document.querySelector('input')!.addEventListener('change',()=>later.w.setTimeout(()=>{later.w.document.body.insertAdjacentHTML('beforeend',`<h1>${marker}</h1>`);later.w.document.querySelector('ul')!.innerHTML=option;},500));
  const result=await later.run();assert.equal(result.outcome,outcome);assert.equal(result.evidence,null);
 }
});
test('same-origin URL changes and document replacement discard evidence without refilling',async()=>{
 for(const change of [(w:JSDOM['window'])=>w.history.replaceState(null,'','/changed'),(w:JSDOM['window'])=>{w.document.documentElement.replaceWith(w.document.createElement('html'));}]){
  const f=fixture(input+catalog(''));f.w.document.querySelector('input')!.addEventListener('change',()=>f.w.setTimeout(()=>change(f.w),250));
  const result=await f.run();assert.equal(result.outcome,'site-changed');assert.equal(result.evidence,null);assert.equal(f.events.set,1);
 }
});
test('caps bound option labels, references, traversal and output without accepting ambiguous IDs',async()=>{
 const many=Array.from({length:20},(_,i)=>`<li role="option" id="place-${i}">Public place ${i}</li>`).join('');
 assert.equal((await fixture(input+catalog(many)).run()).evidence?.options.length,12);
 assert.equal((await fixture(input+catalog(option.replace('Miami, Florida, USA','x'.repeat(161)))).run()).outcome,'no-catalog');
 assert.equal((await fixture(input.replace('locations','x'.repeat(129))+catalog()).run()).outcome,'unsupported-relationship');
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
  assert.equal((await fixture(input+catalog(option.replace('id="miami"',`id="${brand}-miami"`))).run()).outcome,'no-catalog');
  assert.equal((await fixture(input+catalog(option.replace('Miami, Florida, USA',brand+' Miami'))).run()).outcome,'no-catalog');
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
 for(const [html,reason] of [['<main></main>','input-missing'],[input+input+catalog(),'input-ambiguous'],['<main hidden>'+input+'</main>'+catalog(),'input-hidden'],[input.replace('type="text"','disabled type="text"')+catalog(),'input-disabled']]){
  const result=await fixture(html).run();assert.deepEqual(result.diagnostic,{stage:'input-readiness',reason});
 }
 for(const stage of ['focus','fill','input-event','change-event'] as const){
  const f=fixture(),field=f.w.document.querySelector('input')!;
  const fail=()=>{throw Error('PRIVATE_EXCEPTION_VALUE');};
  if(stage==='focus')f.w.HTMLElement.prototype.focus=fail;
  else if(stage==='fill')Object.defineProperty(f.w.HTMLInputElement.prototype,'value',{set:fail});
  else {const dispatch=field.dispatchEvent;field.dispatchEvent=function(event){if(event.type===(stage==='input-event'?'input':'change'))return fail();return dispatch.call(this,event);};}
  const result=await f.run();assert.deepEqual(result.diagnostic,{stage,reason:'unexpected-exception'});assert.equal(result.evidence,null);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_EXCEPTION_VALUE/);
 }
 const missing=fixture();Object.defineProperty(missing.w.HTMLInputElement.prototype,'value',{get(){throw Error('No value reads');},set:undefined});
 assert.deepEqual((await missing.run()).diagnostic,{stage:'fill',reason:'setter-unavailable'});
});
test('post-fill document changes, input mutations and catalog bounds report their specific causes',async()=>{
 const cases:[(f:ReturnType<typeof fixture>)=>void,string][]=[
  [f=>f.w.history.replaceState(null,'','/changed'),'url-changed'],
  [f=>f.w.document.documentElement.replaceWith(f.w.document.createElement('html')),'document-changed'],
  [f=>f.w.document.querySelector('input')!.setAttribute('name','other'),'input-changed'],
  [f=>f.w.document.querySelector('input')!.setAttribute('style','display:none'),'input-hidden'],
 ];
 for(const [mutate,reason] of cases){const f=fixture(input+catalog(''));f.w.document.querySelector('input')!.addEventListener('change',()=>mutate(f));const result=await f.run();assert.deepEqual(result.diagnostic,{stage:reason==='document-changed'?'input-reacquisition':'catalog-read',reason});}
 assert.deepEqual((await fixture(input+catalog('<span></span>'.repeat(2050))).run()).diagnostic,{stage:'catalog-read',reason:'catalog-limit'});
 assert.deepEqual((await fixture(input+catalog()+'<h2></h2>'.repeat(81)).run()).diagnostic,{stage:'input-readiness',reason:'refusal-marker-limit'});
});

test('a synchronous focus remount uses fresh visibility and context before the only connected setter',async()=>{
 const f=fixture(input+'<section id="account-panel" hidden>'+input+'</section>'+catalog());
 const original=f.w.document.querySelector('input')!,container=f.w.document.querySelector('section')!,replacement=container.querySelector('input')!;
 original.addEventListener('focus',()=>{original.remove();container.removeAttribute('hidden');container.setAttribute('id','public-booking');});
 Object.defineProperty(replacement,'value',{get(){throw Error('Replacement value must not be read');},set(){throw Error('Custom setter must not run');}});
 const result=await f.run();assert.equal(result.outcome,'catalog');assert.deepEqual(f.setTargets,[replacement]);
 assert.deepEqual(f.dispatches.map(event=>[event.target,event.type,event.connected]),[[replacement,'input',true],[replacement,'change',true]]);
 assert.equal(f.events.focus,1);
});

test('pre-fill reacquisition waits for delayed, hidden and disabled replacements without a second focus',async()=>{
 for(const state of ['absent','hidden','disabled'] as const){
  const f=fixture(),original=f.w.document.querySelector('input')!;let replacement:HTMLInputElement|undefined;
  original.addEventListener('focus',()=>{
   original.remove();
   const mount=()=>{f.w.document.body.insertAdjacentHTML('afterbegin',input);replacement=f.w.document.querySelector('input')!;};
   if(state==='absent')f.w.setTimeout(mount,500);
   else{mount();if(state==='hidden')replacement!.style.display='none';else replacement!.disabled=true;
    f.w.setTimeout(()=>{replacement!.style.display='';replacement!.disabled=false;},500);}
  });
  assert.equal((await f.run()).outcome,'catalog',state);assert.deepEqual(f.setTargets,[replacement]);assert.equal(f.events.focus,1);assert.equal(f.elapsed(),500);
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

test('input and change remounts keep the sole event pair on the filled element',async()=>{
 for(const remountEvent of ['input','change']){
  const f=fixture(),original=f.w.document.querySelector('input')!;let replacement:HTMLInputElement|undefined,directChanges=0;
  original.addEventListener('change',()=>{directChanges++;});
  original.addEventListener(remountEvent,()=>{original.outerHTML=input;replacement=f.w.document.querySelector('input')!;});
  const result=await f.run();assert.equal(result.outcome,'catalog',remountEvent);assert.deepEqual(f.setTargets,[original]);
  assert.deepEqual(f.dispatches.map(event=>[event.target,event.type,event.connected]),[[original,'input',true],[original,'change',remountEvent!=='input']]);
  assert.equal(directChanges,1);assert.ok(replacement);assert.equal(f.nativeValue(replacement),'');assert.equal(f.events.focus,1);
 }
});

test('read-only reacquisition can follow repeated delayed remounts and only exports current relationships',async()=>{
 const f=fixture(input+catalog('')),original=f.w.document.querySelector('input')!;
 original.addEventListener('change',()=>{
  original.remove();
  for(const [at,id,ready] of [[250,'first',false],[500,'second',false],[750,'third',true]] as const)f.w.setTimeout(()=>{
   f.w.document.querySelector('input')?.remove();
   f.w.document.body.insertAdjacentHTML('afterbegin',input.replace('locations',id)+catalog(ready?option:'',id));
  },at);
 });
 const result=await f.run();assert.equal(result.outcome,'catalog');assert.deepEqual(result.evidence?.relationships,[{owner:'input',attribute:'aria-controls',ids:['third']}]);
 assert.deepEqual(f.setTargets,[original]);assert.deepEqual(f.dispatches.map(event=>event.target),[original,original]);assert.equal(f.elapsed(),750);
});

test('catalog replacement waits for current visibility and enabled state without reading or mutating its value',async()=>{
 for(const state of ['hidden','disabled'] as const){
  const f=fixture(input+catalog('')),original=f.w.document.querySelector('input')!;
  original.addEventListener('change',()=>{
   original.outerHTML=input;const replacement=f.w.document.querySelector('input')!;
   if(state==='hidden')replacement.style.display='none';else replacement.disabled=true;
   Object.defineProperty(replacement,'value',{get(){throw Error('Replacement value must not be read');},set(){throw Error('Replacement value must not be written');}});
   f.w.setTimeout(()=>{replacement.style.display='';replacement.disabled=false;f.w.document.querySelector('ul')!.innerHTML=option;},500);
  });
  assert.equal((await f.run()).outcome,'catalog',state);assert.equal(f.elapsed(),500);assert.deepEqual(f.setTargets,[original]);
 }
});

test('missing or ineligible replacement reports the current reason at the original catalog deadline',async()=>{
 for(const state of ['absent','hidden','disabled'] as const){
  const f=fixture(input+catalog('')),original=f.w.document.querySelector('input')!;
  original.addEventListener('change',()=>f.w.setTimeout(()=>{
   original.remove();if(state==='absent')return;
   f.w.document.body.insertAdjacentHTML('afterbegin',input);const replacement=f.w.document.querySelector('input')!;
   if(state==='hidden')replacement.hidden=true;else replacement.disabled=true;
  },9500));
  const result=await f.run();assert.deepEqual(result.diagnostic,{stage:'input-reacquisition',reason:state==='absent'?'input-missing':state==='hidden'?'input-hidden':'input-disabled'});
  assert.equal(result.evidence,null);assert.equal(f.elapsed(),10000);assert.deepEqual(f.setTargets,[original]);
 }
});

test('ambiguous, private and malformed replacements fail before any new mutation',async()=>{
 for(const remountEvent of ['focus','change'])for(const [replacement,reason] of [
  [input+input,'input-ambiguous'],['<section id="account-panel">'+input+'</section>','context-account'],
  ['<form>'+input+'<input type="password"></form>','context-auth-form'],[input.replace('type="text"','type="email"'),'input-changed'],
 ] as const){
  const f=fixture(),original=f.w.document.querySelector('input')!;
  original.addEventListener(remountEvent,()=>{original.outerHTML=replacement;});
  const result=await f.run();assert.deepEqual(result.diagnostic,{stage:remountEvent==='focus'?'pre-fill-reacquisition':'input-reacquisition',reason});
  assert.equal(result.evidence,null);assert.equal(f.elapsed(),0);assert.equal(f.events.focus,1);assert.equal(f.events.set,remountEvent==='focus'?0:1);
 }
 for(const remountEvent of ['focus','change']){
  const f=fixture('<section>'+input+'</section>'+catalog()),original=f.w.document.querySelector('input')!,container=original.parentElement!;
  original.addEventListener(remountEvent,()=>{container.setAttribute('id','account-panel');original.outerHTML=input;});
  const result=await f.run();assert.deepEqual(result.diagnostic,{stage:remountEvent==='focus'?'pre-fill-reacquisition':'input-reacquisition',reason:'context-account'});
  assert.equal(f.events.set,remountEvent==='focus'?0:1);
 }
});

test('refusals and full URL or document changes stop replacement waiting with no replay',async()=>{
 for(const remountEvent of ['focus','change'])for(const mutation of ['refusal','url','document'] as const){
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
