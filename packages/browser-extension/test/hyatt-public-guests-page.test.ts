import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {validHyattGuestOperation} from '../src/hotel/hyatt-public-price-protocol.js';
const href='https://www.hyatt.com/search/hotels/en-US/Miami?checkinDate=2026-11-23&checkoutDate=2026-11-26&rooms=1&adults=2';
const bundle=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hyatt-public-guests-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'exports',logLevel:'silent'});
const compiled=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,compiled);const serialized=vm.runInContext('exports.hyattPublicGuestsPage.toString()',compiled);assert.doesNotMatch(serialized,/__name|exports\./);
function fixture(content='<button aria-haspopup="dialog">Rooms &amp; Guests 1 Room, 2 Guests</button>'){
 const dom=new JSDOM('<main>'+content+'</main><form id="sensitive"><input type="password"><input type="number" aria-label="Children" value="8"><button>Rooms &amp; Guests 1 Room, 2 Guests</button></form>',{url:href,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=10000,ticks=0,reads=0;
 Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});
 const value=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;
 Object.defineProperty(w.HTMLInputElement.prototype,'value',{get(){const e=this as HTMLInputElement;if(e.type!=='number'||e.closest('form')||e.getAttribute('form')==='sensitive')throw Error('Private input value read');reads++;return value.get!.call(this);},set(){throw Error('No counter modifications');}});
 for(const key of ['localStorage','sessionStorage','fetch','XMLHttpRequest'])Object.defineProperty(w,key,{get(){throw Error('No private state or network');}});
 w.Date.now=()=>now;const hooks={tick:()=>{},timerDelayMs:100};
 w.setTimeout=((fn:()=>void,ms:number)=>{assert.equal(ms,100);now+=hooks.timerDelayMs;ticks++;hooks.tick();queueMicrotask(fn);return ticks;}) as any;
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,hooks,run:async(adults=2,deadline=14000)=>{const r=JSON.parse(JSON.stringify(await fn(href,adults,deadline)));assert.ok(validHyattGuestOperation(r),JSON.stringify(r));return r;},ticks:()=>ticks,now:()=>now,advance:(ms:number)=>{now+=ms;},reads:()=>reads,close:()=>w.close()};
}
const numberRows=(adults=2,children=0)=>'<label>Rooms<input type="number" value="1"></label><label>Adults<input type="number" value="'+adults+'"></label><label>Children<input type="number" value="'+children+'"></label>';
function dialog(f:ReturnType<typeof fixture>,content=numberRows(),options:{shadow?:boolean;hiddenBackground?:boolean;prior?:boolean;controlled?:boolean}={}){
 const control=f.w.document.querySelector('main button')!,host=f.w.document.createElement('section');f.w.document.body.append(host);const root=options.shadow?host.attachShadow({mode:'open'}):host;
 const panel=f.w.document.createElement('div');if(options.controlled){panel.id='guest-picker';control.setAttribute('aria-controls','guest-picker');}else panel.setAttribute('role','dialog');panel.hidden=!options.prior;panel.innerHTML=content;root.appendChild(panel);let opens=0,otherClicks=0;
 control.addEventListener('click',()=>{opens++;panel.hidden=false;if(options.hiddenBackground)f.w.document.querySelector('main')!.setAttribute('aria-hidden','true');});
 panel.addEventListener('click',()=>otherClicks++);
 return {control,panel,opens:()=>opens,otherClicks:()=>otherClicks};
}
test('real native number counters prove room/adult/child state after exactly one disclosure',async()=>{
 for(const adults of [1,2,3,4]){const f=fixture(),d=dialog(f,numberRows(adults));try{const r=await f.run(adults);assert.equal(r.outcome,'verified');assert.deepEqual([r.rooms,r.adults,r.children],[1,adults,0]);assert.ok(r.rows.every((row:any)=>row.source==='number-input'));assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);assert.equal(f.reads(),3);assert.doesNotMatch(JSON.stringify(r),/password|sensitive|PRIVATE/);}finally{f.close();}}
});
test('modal aria-hidden background, portal placement and open-shadow dialog do not require visible opener',async()=>{
 for(const shadow of [false,true]){const f=fixture(),d=dialog(f,undefined,{shadow,hiddenBackground:true});try{const r=await f.run();assert.equal(r.outcome,'verified');assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);}finally{f.close();}}
});
test('fixed pre-click aria-controls can identify an otherwise plain disclosed counter panel',async()=>{
 const f=fixture(),d=dialog(f,undefined,{controlled:true});d.control.addEventListener('click',()=>d.control.setAttribute('aria-controls','unrelated'));
 try{assert.equal((await f.run()).outcome,'verified');assert.equal(d.opens(),1);}finally{f.close();}
});
test('aria-valuenow counters use exact associated public labels and never read input values',async()=>{
 const f=fixture(),d=dialog(f,'<span id="room-label">Rooms</span><div role="spinbutton" aria-labelledby="room-label" aria-valuenow="1"></div><div role="spinbutton" aria-label="Adults" aria-valuenow="2"></div><div role="spinbutton" aria-label="Children" aria-valuenow="0"></div>');
 try{const r=await f.run();assert.equal(r.outcome,'verified');assert.ok(r.rows.every((row:any)=>row.source==='aria-value'));assert.equal(f.reads(),0);assert.equal(d.otherClicks(),0);}finally{f.close();}
});
test('visible counter proof requires a single number grouped with increase/decrease controls and its label',async()=>{
 const row=(label:string,value:number)=>'<section><span>'+label+'</span><div><button aria-label="Decrease '+label+'">−</button><span>'+value+'</span><button aria-label="Increase '+label+'">+</button></div></section>';
 const f=fixture(),d=dialog(f,row('Rooms',1)+row('Adults',2)+row('Children',0));try{const r=await f.run();assert.equal(r.outcome,'verified');assert.ok(r.rows.every((row:any)=>row.source==='visible-counter'));assert.equal(d.otherClicks(),0);assert.equal(f.reads(),0);}finally{f.close();}
});
test('age limits, guest header totals and unassociated digits cannot prove occupancy counters',async()=>{
 for(const content of ['<p>1 Room, 2 Guests</p><p>Children aged 0–17</p>','<section><span>Rooms</span><span>1</span></section><section><span>Adults</span><span>2</span></section><section><span>Children</span><span>0</span></section>','<section><span>Adults</span><div><button>−</button><span>Age 2</span><button>+</button></div></section>']){
  const f=fixture(),d=dialog(f,content);try{const r=await f.run();assert.notEqual(r.outcome,'verified');assert.equal(r.rooms,null);assert.equal(r.adults,null);assert.equal(r.children,null);assert.ok(r.rows.length<=8);assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);}finally{f.close();}
 }
});
test('nonzero children or mismatching adults remain explicit mismatches without editing counters',async()=>{
 for(const [adults,children] of [[1,0],[2,1]]){const f=fixture(),d=dialog(f,numberRows(adults,children));try{const r=await f.run();assert.equal(r.outcome,'unverified');assert.equal(r.reason,'mismatch');assert.equal(r.adults,adults);assert.equal(r.children,children);assert.equal(d.otherClicks(),0);}finally{f.close();}}
});
test('duplicate or conflicting counter values are unverified and bounded',async()=>{
 for(const extra of ['<input type="number" aria-label="Children" value="0">','<div role="spinbutton" aria-label="Adults" aria-valuenow="2"></div>']){const f=fixture(),d=dialog(f,numberRows()+extra);try{const r=await f.run();assert.equal(r.reason,'counters-ambiguous');assert.equal(r.rows.length,3);assert.equal(d.otherClicks(),0);}finally{f.close();}}
 const f=fixture(),d=dialog(f,numberRows().replace('value="2"','value="2" aria-valuenow="3"'));try{const r=await f.run();assert.notEqual(r.outcome,'verified');assert.equal(r.adults,null);assert.equal(d.otherClicks(),0);}finally{f.close();}
});
test('sensitive forms, externally associated sensitive inputs and hidden counters never leak values',async()=>{
 for(const content of ['<form><input type="password">'+numberRows()+'</form>',numberRows().replace('type="number"','type="number" form="sensitive"'),'<div hidden>'+numberRows()+'</div>']){const f=fixture(),d=dialog(f,content);try{const r=await f.run();assert.notEqual(r.outcome,'verified');assert.equal(d.otherClicks(),0);assert.doesNotMatch(JSON.stringify(r),/sensitive|password|PRIVATE/);}finally{f.close();}}
});
test('async disclosure and counter hydration fit one stage and never repeat the opener',async()=>{
 const f=fixture(),d=dialog(f,'');d.control.addEventListener('click',()=>{d.panel.hidden=true;});f.hooks.tick=()=>{if(f.ticks()===2)d.panel.hidden=false;if(f.ticks()===4)d.panel.innerHTML=numberRows();};
 try{const r=await f.run();assert.equal(r.outcome,'verified');assert.equal(f.ticks(),4);assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);}finally{f.close();}
});
test('multiple new contexts, pre-existing context and unknown shapes do not pick an arbitrary panel',async()=>{
 const f=fixture(),d=dialog(f);d.control.addEventListener('click',()=>f.w.document.body.insertAdjacentHTML('beforeend','<div role="dialog">'+numberRows()+'</div>'));
 try{const r=await f.run();assert.equal(r.reason,'context-ambiguous');assert.equal(f.reads(),0);}finally{f.close();}
 const prior=fixture(),p=dialog(prior,undefined,{prior:true});try{assert.equal((await prior.run()).outcome,'timeout');assert.equal(p.opens(),1);assert.equal(prior.reads(),0);}finally{prior.close();}
});
test('document URL change and refusal after disclosure clear counter evidence',async()=>{
 for(const mode of ['url','refusal']){const f=fixture(),d=dialog(f);d.control.addEventListener('click',()=>{if(mode==='url')f.w.history.pushState({},'',href+'&currency=USD');else f.w.document.body.insertAdjacentHTML('beforeend','<h1>Verify you are human</h1>');});try{const r=await f.run();assert.equal(r.outcome,mode==='url'?'site-changed':'challenge');assert.deepEqual(r.rows,[]);assert.equal(f.reads(),0);assert.equal(d.opens(),1);}finally{f.close();}}
});
test('invalid adult count, duplicate opener and deadline exhaustion never open or edit',async()=>{
 for(const adults of [0,5,1.5]){const f=fixture(),d=dialog(f);try{assert.equal((await f.run(adults)).outcome,'site-changed');assert.equal(d.opens(),0);}finally{f.close();}}
 const f=fixture('<button>Rooms &amp; Guests 1 Room, 2 Guests</button>'.repeat(2));let clicks=0;f.w.document.addEventListener('click',()=>clicks++);try{assert.equal((await f.run()).reason,'control-ambiguous');assert.equal(clicks,0);}finally{f.close();}
 const timeout=fixture(),d=dialog(timeout);try{assert.equal((await timeout.run(2,10400)).outcome,'timeout');assert.equal(d.opens(),0);}finally{timeout.close();}
});

function searchEditor(f:ReturnType<typeof fixture>,options:{shadow?:boolean;hideOriginal?:boolean;id?:string;role?:boolean;content?:string}={}){
 const original=f.w.document.querySelector('main button')!,host=f.w.document.createElement('section');f.w.document.body.append(host);
 const root=options.shadow?host.attachShadow({mode:'open'}):host;
 const scope=f.w.document.createElement('section');scope.hidden=true;if(options.role!==false)scope.setAttribute('role','dialog');
 scope.innerHTML='<input type="text" id="search-term" role="combobox" placeholder="City, Address, Landmark, Airport, Hotel"><button type="button" aria-label="Check-in Date Monday, November 23, 2026">Check-in</button><button type="button" aria-label="Checkout Date Thursday, November 26, 2026">Check out</button><button type="button" id="'+(options.id??'room-guests-dropdown-toggle')+'">Rooms &amp; Guests 1 Room, 2 Guests</button><label><input type="checkbox">Accessible Room</label><label><input type="checkbox">Use Points</label><button type="button">Update Search</button><button type="button">Close</button>';
 root.appendChild(scope);const nested=[...scope.querySelectorAll('button')].find(e=>e.textContent?.startsWith('Rooms & Guests'))!;
 const panel=f.w.document.createElement('div');panel.id='disclosed-counters';panel.setAttribute('aria-hidden','true');panel.innerHTML=options.content??numberRows();nested.setAttribute('aria-controls',panel.id);scope.append(panel);
 let first=0,second=0,other=0;original.addEventListener('click',()=>{first++;scope.hidden=false;if(options.hideOriginal)f.w.document.querySelector('main')!.setAttribute('aria-hidden','true');});
 // aria-hidden avoids jsdom's stale computed display cache after a shadow-only hidden-attribute mutation.
 nested.addEventListener('click',()=>{second++;panel.removeAttribute('aria-hidden');});
 const observe=(event:Event)=>{const target=event.composedPath()[0];if(target!==original&&target!==nested)other++;};f.w.document.addEventListener('click',observe);
 return {original,scope,nested,panel,first:()=>first,second:()=>second,other:()=>other};
}
test('observed two-step editor reveals real counters only after its second semantic Rooms & Guests control',async()=>{
 for(const shadow of [false,true])for(const id of ['room-guests-dropdown-toggle','unrelated-public-id']){
  const f=fixture('<button type="button" aria-label="Rooms &amp; Guests1 Room, 2 Guests">Rooms &amp; Guests</button>'),d=searchEditor(f,{shadow,id,hideOriginal:true});
  try{const r=await f.run();assert.equal(r.outcome,'verified',JSON.stringify({shadow,id,r,first:d.first(),second:d.second()}));assert.deepEqual([r.rooms,r.adults,r.children],[1,2,0]);assert.equal(d.first(),1);assert.equal(d.second(),1);assert.equal(d.other(),0);assert.equal(f.reads(),3);assert.equal(r.opened,true);}finally{f.close();}
 }
});
test('two-step public control association supports a label-associated destination without reading its value',async()=>{
 const f=fixture(),d=searchEditor(f,{role:false}),input=d.scope.querySelector('input')!;input.removeAttribute('placeholder');input.insertAdjacentHTML('beforebegin','<label for="search-term">City, Address, Landmark, Airport, Hotel</label>');
 try{assert.equal((await f.run()).outcome,'verified');assert.equal(d.second(),1);assert.equal(f.reads(),3);}finally{f.close();}
});
test('partial search editor never clicks a second control without complete bounded co-location',async()=>{
 for(const remove of ['input','button[aria-label^="Check-in"]','button[aria-label^="Checkout"]','update']){
  const f=fixture(),d=searchEditor(f);if(remove==='update')[...d.scope.querySelectorAll('button')].find(e=>e.textContent==='Update Search')!.remove();else d.scope.querySelector(remove)!.remove();
  try{const r=await f.run();assert.equal(r.outcome,'timeout');assert.equal(r.opened,true);assert.deepEqual(r.rows,[]);assert.equal(d.first(),1);assert.equal(d.second(),0);assert.equal(f.reads(),0);}finally{f.close();}
 }
 const f=fixture(),d=searchEditor(f,{role:false});d.original.addEventListener('click',()=>{while(d.scope.firstChild)f.w.document.body.append(d.scope.firstChild);});
 try{const r=await f.run();assert.equal(r.outcome,'timeout');assert.deepEqual(r.rows,[]);assert.equal(d.second(),0);}finally{f.close();}
});
test('duplicated nested controls or editor anchors return finite unverified ambiguity after one click',async()=>{
 for(const mode of ['nested','checkout','destination']){const f=fixture(),d=searchEditor(f);const source=mode==='nested'?d.nested:mode==='checkout'?d.scope.querySelector('button[aria-label^="Checkout"]')!:d.scope.querySelector('input')!;d.scope.append(source.cloneNode(true));
  try{const r=await f.run();assert.equal(r.outcome,'unverified');assert.equal(r.reason,mode==='nested'?'control-ambiguous':'context-ambiguous');assert.equal(r.opened,true);assert.deepEqual(r.rows,[]);assert.equal(d.first(),1);assert.equal(d.second(),0);}finally{f.close();}
 }
});
test('original or nested replacement never replays control selection or creates a third click',async()=>{
 for(const mode of ['original','nested','third']){const f=fixture(),d=searchEditor(f);
  if(mode==='original')d.original.addEventListener('click',()=>d.original.replaceWith(d.original.cloneNode(true)));
  else d.nested.addEventListener('click',()=>{if(mode==='nested')d.nested.replaceWith(d.nested.cloneNode(true));else d.scope.insertAdjacentHTML('beforeend','<button>Rooms &amp; Guests 1 Room, 2 Guests</button>');});
  try{const r=await f.run();assert.equal(r.outcome,'unverified');assert.equal(r.reason,'control-ambiguous');assert.deepEqual(r.rows,[]);assert.equal(d.first(),1);assert.equal(d.second(),mode==='original'?0:1);assert.equal(d.other(),0);assert.equal(f.reads(),0);}finally{f.close();}
 }
});
test('disabled nested disclosure is a finite failure and cannot submit or change any values',async()=>{
 const f=fixture(),d=searchEditor(f);d.nested.setAttribute('disabled','');
 try{const r=await f.run();assert.equal(r.outcome,'unverified');assert.equal(r.opened,true);assert.equal(r.reason,'control-missing');assert.equal(d.second(),0);assert.equal(d.other(),0);assert.equal(f.reads(),0);}finally{f.close();}
});
test('the public Checkout Date exception never admits checkout forms or private remainder labels',async()=>{
 for(const mode of ['form','remainder']){const f=fixture(),d=searchEditor(f);
  if(mode==='form'){const form=f.w.document.createElement('form');form.id='checkout';d.scope.replaceWith(form);form.append(d.scope);}
  else d.scope.querySelector('button[aria-label^="Checkout"]')!.setAttribute('aria-label','Checkout Date account secret');
  try{const r=await f.run();assert.notEqual(r.outcome,'verified');assert.equal(d.second(),0);assert.equal(f.reads(),0);assert.deepEqual(r.rows,[]);assert.doesNotMatch(JSON.stringify(r),/account|secret|checkout/i);}finally{f.close();}
 }
});
test('two-step counter portal uses the captured controlled scope, never summary totals',async()=>{
 const f=fixture(),d=searchEditor(f);f.w.document.body.append(d.panel);d.nested.addEventListener('click',()=>{d.scope.hidden=true;d.nested.setAttribute('aria-controls','replacement');});
 try{const r=await f.run();assert.equal(r.outcome,'verified');assert.equal(d.second(),1);assert.equal(d.other(),0);}finally{f.close();}
 const unknown=fixture(),u=searchEditor(unknown,{content:'<p>1 Room, 2 Guests</p><p>Children aged 0–17</p>'});
 try{const r=await unknown.run();assert.equal(r.outcome,'timeout');assert.equal(r.rows.length,3);assert.ok(r.rows.every((row:any)=>row.source==='missing'));assert.equal(u.second(),1);assert.equal(unknown.reads(),0);}finally{unknown.close();}
});
test('safe partial counter evidence survives expected later ambiguity and timeout',async()=>{
 for(const mode of ['control','context','replacement','timeout']){const f=fixture(),d=searchEditor(f,{content:numberRows().replace('<label>Children<input type="number" value="0"></label>','')});
  f.hooks.tick=()=>{if(f.ticks()!==1)return;if(mode==='control')f.w.document.body.insertAdjacentHTML('beforeend','<button>Rooms &amp; Guests 1 Room, 2 Guests</button>');if(mode==='context')f.w.document.body.insertAdjacentHTML('beforeend','<div role="dialog"></div>');if(mode==='replacement'){const replacement=f.w.document.createElement('div');replacement.id=d.panel.id;replacement.innerHTML=numberRows();d.panel.replaceWith(replacement);}};
  try{const r=await f.run();assert.equal(r.outcome,mode==='timeout'?'timeout':'unverified');assert.equal(r.rooms,1);assert.equal(r.adults,2);assert.equal(r.children,null);assert.equal(r.rows.length,3);assert.equal(r.rows[2]!.source,'missing');assert.equal(d.second(),1);}finally{f.close();}
 }
});
test('document, private boundary, refusal and unexpected failures clear previously collected safe rows',async()=>{
 for(const mode of ['url','document','private','refusal','exception']){const f=fixture(),d=searchEditor(f,{content:numberRows().replace('<label>Children<input type="number" value="0"></label>','')});
  f.hooks.tick=()=>{if(f.ticks()!==1)return;if(mode==='url')f.w.history.pushState({},'',href+'&changed=1');if(mode==='document'){const other=f.w.document.implementation.createHTMLDocument();other.body.append(other.adoptNode(d.original));}if(mode==='private')d.panel.className='account';if(mode==='refusal')f.w.document.body.insertAdjacentHTML('beforeend','<h1>Access Denied</h1>');if(mode==='exception')Object.defineProperty(d.original,'isConnected',{get(){throw Error('unexpected boundary failure');}});};
  try{const r=await f.run();assert.equal(r.outcome,mode==='refusal'?'access-denied':'site-changed');assert.deepEqual(r.rows,[]);assert.deepEqual([r.rooms,r.adults,r.children],[null,null,null]);assert.equal(r.opened,true);assert.equal(d.second(),1);}finally{f.close();}
 }
});
test('twelve-second stage permits second-disclosure readiness after six seconds with one 1500ms reserve',async()=>{
 const f=fixture(),d=searchEditor(f);d.original.addEventListener('click',()=>{d.scope.hidden=true;});d.nested.addEventListener('click',()=>{d.panel.hidden=true;});f.hooks.tick=()=>{if(f.ticks()===30)d.scope.hidden=false;if(f.ticks()===75)d.panel.hidden=false;};
 try{assert.equal((await f.run(2,22000)).outcome,'verified');assert.equal(f.ticks(),75);assert.equal(f.now(),17500);assert.equal(d.first(),1);assert.equal(d.second(),1);}finally{f.close();}
 const beyond=fixture(),b=searchEditor(beyond);try{assert.equal((await beyond.run(2,22001)).outcome,'site-changed');assert.equal(b.first(),0);}finally{beyond.close();}
 const timeout=fixture(),t=searchEditor(timeout,{content:''});try{assert.equal((await timeout.run(2,22000)).outcome,'timeout');assert.equal(timeout.ticks(),104);assert.equal(timeout.now(),20400);assert.equal(t.second(),1);}finally{timeout.close();}
});
test('100ms pauses delivered every second preserve bounded clicks and return honest rows before the outer deadline',async()=>{
 for(const ready of [false,true]){
  const f=fixture(),d=searchEditor(f,{content:'<input type="number" name="num-rooms" value="1"><input type="number" name="num-adults" value="2">'});f.hooks.timerDelayMs=1000;
  if(ready){d.original.addEventListener('click',()=>{d.scope.hidden=true;});f.hooks.tick=()=>{if(f.ticks()===2)d.scope.hidden=false;if(f.ticks()===8)d.panel.insertAdjacentHTML('beforeend','<input type="number" name="num-children" value="0">');};}
  try{const r=await f.run(2,22000);assert.equal(r.outcome,ready?'verified':'timeout');assert.equal(r.opened,true);assert.deepEqual([r.rooms,r.adults,r.children],[1,2,ready?0:null]);assert.deepEqual(r.rows[2],{label:'Children',value:ready?0:null,source:ready?'number-input':'missing'});assert.equal(f.ticks(),ready?8:11);assert.equal(f.now(),ready?18000:21000);assert.ok(f.now()<22000);assert.equal(d.first(),1);assert.equal(d.second(),1);assert.equal(d.other(),0);}finally{f.close();}
 }
});
test('a short supplied remaining deadline keeps its reserve and does not start a disclosure',async()=>{
 const f=fixture(),d=searchEditor(f);try{const r=await f.run(2,11400);assert.equal(r.outcome,'timeout');assert.equal(r.opened,false);assert.deepEqual(r.rows,[]);assert.equal(f.ticks(),0);assert.equal(d.first(),0);assert.equal(d.second(),0);}finally{f.close();}
});

const observedNamedRows=(rooms='1',adults='2',children='0')=>'<input type="number" name="num-rooms" id="be-stepper-:1:" value="'+rooms+'"><input type="number" name="num-adults" id="be-stepper-:2:" value="'+adults+'"><input type="number" name="num-children" id="be-stepper-:3:" value="'+children+'">';
test('observed native number-input names prove counters inside the disclosed scope without ID inference',async()=>{
 for(const twoStep of [false,true]){const f=fixture();const d=twoStep?searchEditor(f,{content:observedNamedRows().replaceAll('be-stepper-','different-id-')}):dialog(f,observedNamedRows());
  try{const r=await f.run();assert.equal(r.outcome,'verified');assert.deepEqual([r.rooms,r.adults,r.children],[1,2,0]);assert.ok(r.rows.every((row:any)=>row.source==='number-input'));assert.equal(f.reads(),3);}finally{f.close();}
 }
});
test('exact Adults Per Room alias is supported through every existing safe label association',async()=>{
 const adultInputs=['<input type="number" aria-label="Adults Per Room" value="2">','<input type="number" title="Adults Per Room" value="2">','<label>Adults Per Room<input type="number" value="2"></label>','<span id="adults-label">Adults Per Room</span><input type="number" aria-labelledby="adults-label" value="2">'];
 for(const input of adultInputs){const f=fixture(),d=dialog(f,'<input type="number" name="num-rooms" value="1">'+input+'<input type="number" name="num-children" value="0">');
  try{assert.equal((await f.run()).outcome,'verified');assert.equal(f.reads(),3);assert.equal(d.otherClicks(),0);}finally{f.close();}
 }
});
test('all recognized safe labels participate in conflict rejection before a named counter value is read',async()=>{
 const conflicts=['<input type="number" name="num-rooms" aria-label="Adults Per Room" value="1">','<input type="number" name="num-rooms" aria-label="Rooms" title="Children" value="1">','<label>Children<input type="number" name="num-rooms" aria-label="Rooms" value="1"></label>','<span id="different-kind">Children</span><input type="number" name="num-rooms" aria-label="Rooms" aria-labelledby="different-kind" value="1">','<span id="same-kind">Rooms</span><span id="different-kind">Children</span><input type="number" name="num-rooms" aria-labelledby="same-kind different-kind" value="1">'];
 for(const input of conflicts){const f=fixture(),d=dialog(f,input+'<input type="number" name="num-adults" value="2"><input type="number" name="num-children" value="0">');const conflict=d.panel.querySelector('input')!;Object.defineProperty(conflict,'value',{get(){throw Error('Conflicting counter value must not be read');}});
  try{const r=await f.run();assert.equal(r.outcome,'unverified');assert.equal(r.reason,'counters-ambiguous');assert.equal(r.rooms,null);assert.equal(r.rows[0]!.source,'ambiguous');assert.equal(f.reads(),2);assert.equal(d.otherClicks(),0);}finally{f.close();}
 }
});
test('agreeing name and multiple public label identities represent one counter, while duplicate counters remain ambiguous',async()=>{
 const f=fixture(),d=dialog(f,'<label for="room-number">Rooms</label><label for="room-number">Room</label><input id="room-number" type="number" name="num-rooms" aria-label="Rooms" title="Room" value="1"><input type="number" name="num-adults" value="2"><input type="number" name="num-children" value="0">');
 try{assert.equal((await f.run()).outcome,'verified');assert.equal(f.reads(),3);}finally{f.close();}
 for(const duplicate of ['<input type="number" name="num-adults" value="2">','<input type="number" aria-label="Adults Per Room" value="2">']){const f=fixture(),d=dialog(f,observedNamedRows()+duplicate);try{const r=await f.run();assert.equal(r.reason,'counters-ambiguous');assert.equal(r.adults,null);assert.equal(r.rows[1]!.source,'ambiguous');assert.equal(d.otherClicks(),0);}finally{f.close();}}
});
test('counter-name recognition never admits private, hidden, out-of-scope, non-number or near-match fields',async()=>{
 const f=fixture(),d=dialog(f,observedNamedRows());f.w.document.body.insertAdjacentHTML('beforeend','<input type="number" name="num-rooms" value="9">');const outside=f.w.document.body.lastElementChild!;Object.defineProperty(outside,'value',{get(){throw Error('Out-of-scope field read');}});
 d.panel.insertAdjacentHTML('beforeend','<form><input type="password">'+observedNamedRows('9','9','9')+'</form><div hidden>'+observedNamedRows('8','8','8')+'</div><input type="number" name="num-adults" form="sensitive" value="9"><input type="text" name="num-adults" value="must not read"><input type="number" name="num-adult" value="9"><input type="number" name=" num-adults " value="9">');
 try{assert.equal((await f.run()).outcome,'verified');assert.equal(f.reads(),3);}finally{f.close();}
 const excluded=fixture(),e=dialog(excluded,'<input type="number" name="num-room" placeholder="Rooms" value="1"><input type="text" name="num-adults" value="2"><input type="number" name="num-child" value="0">');
 try{const r=await excluded.run();assert.equal(r.outcome,'timeout');assert.ok(r.rows.every((row:any)=>row.source==='missing'));assert.equal(excluded.reads(),0);assert.equal(e.otherClicks(),0);}finally{excluded.close();}
});
test('recognized but unreadable native values retain number-input source, including inconsistent aria values',async()=>{
 for(const invalid of ['', '-1','17','2.5','NaN']){const f=fixture(),d=dialog(f,observedNamedRows('1',invalid,'0'));try{const r=await f.run();assert.equal(r.outcome,'timeout');assert.deepEqual(r.rows[1],{label:'Adults',source:'number-input',value:null});assert.equal(r.rooms,1);assert.equal(r.children,0);assert.equal(d.otherClicks(),0);}finally{f.close();}}
 for(const aria of ['3','invalid','']){const f=fixture(),d=dialog(f,observedNamedRows().replace('name="num-adults"','name="num-adults" aria-valuenow="'+aria+'"'));try{const r=await f.run();assert.equal(r.outcome,'timeout');assert.deepEqual(r.rows[1],{label:'Adults',source:'number-input',value:null});assert.equal(d.otherClicks(),0);}finally{f.close();}}
});
test('recognized but unreadable aria counters retain aria-value source and absent identity remains missing',async()=>{
 const f=fixture(),d=dialog(f,'<div role="spinbutton" aria-label="Rooms" aria-valuenow="invalid"></div><div role="spinbutton" aria-label="Adults Per Room" aria-valuenow="17"></div><div role="spinbutton" aria-valuenow="0"></div>');
 try{const r=await f.run();assert.equal(r.outcome,'timeout');assert.deepEqual(r.rows,[{label:'Rooms',value:null,source:'aria-value'},{label:'Adults',value:null,source:'aria-value'},{label:'Children',value:null,source:'missing'}]);assert.equal(f.reads(),0);assert.equal(d.otherClicks(),0);}finally{f.close();}
});
test('per-room adults never prove requested total unless the actual room counter is exactly one',async()=>{
 for(const rooms of [null,'','0','2']){const f=fixture();let content=observedNamedRows(rooms??'1').replace('name="num-adults"','name="num-adults" aria-label="Adults Per Room"');if(rooms===null)content=content.replace(/<input[^>]*name="num-rooms"[^>]*>/,'');const d=dialog(f,content);
  try{const r=await f.run();assert.notEqual(r.outcome,'verified');assert.equal(r.adults,2);assert.equal(r.children,0);assert.equal(r.reason,rooms===null||rooms===''?'deadline':'mismatch');assert.equal(r.rooms,rooms===null||rooms===''?null:Number(rooms));assert.equal(d.otherClicks(),0);}finally{f.close();}
 }
});


test('synchronous visibility work checks its deadline before exhausting the whole public page',async()=>{
 const f=fixture(),d=dialog(f);f.w.document.querySelector('main')!.insertAdjacentHTML('beforeend','<section><span>Hotel information</span></section>'.repeat(300));
 const computed=f.w.getComputedStyle.bind(f.w);let styles=0;
 f.w.getComputedStyle=((element:Element)=>{styles++;f.advance(20);return computed(element);}) as typeof f.w.getComputedStyle;
 try{const r=await f.run();assert.equal(r.outcome,'timeout');assert.equal(r.reason,'deadline');assert.equal(r.opened,false);assert.deepEqual(r.rows,[]);assert.equal(d.opens(),0);assert.equal(f.ticks(),0);assert.ok(f.now()>=12500&&f.now()<14000);assert.ok(styles<f.w.document.querySelectorAll('*').length);}finally{f.close();}
});

test('synchronous counter descendant work stops with a valid finite operation',async()=>{
 const f=fixture(),d=dialog(f,numberRows()+'<section><span>Rooms</span><span>Extra details</span></section>'.repeat(300));
 const assigned=Object.getOwnPropertyDescriptor(f.w.Element.prototype,'assignedSlot')!;let counterParents=0;
 Object.defineProperty(f.w.Element.prototype,'assignedSlot',{get(){if(f.reads()>=3){counterParents++;f.advance(1);}return assigned.get!.call(this);}});
 try{const r=await f.run();assert.equal(r.outcome,'timeout');assert.equal(r.reason,'deadline');assert.equal(r.opened,true);assert.ok(validHyattGuestOperation(r));assert.equal(f.reads(),3);assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);assert.equal(f.ticks(),0);assert.ok(counterParents>0);assert.ok(f.now()>=12500&&f.now()<14000);assert.deepEqual([r.rooms,r.adults,r.children],[null,null,null]);assert.deepEqual(r.rows,[]);}finally{f.close();}
});

test('expiry during refreshed counters preserves an atomic prior partial snapshot',async()=>{
 const f=fixture(),d=dialog(f,'<label>Rooms<input type="number" value="1"></label><label>Adults<input type="number" value="2"></label>');
 const room=d.panel.querySelector('input')!,adult=d.panel.querySelectorAll('input')[1]!,value=Object.getOwnPropertyDescriptor(f.w.HTMLInputElement.prototype,'value')!;
 Object.defineProperty(adult,'value',{get(){const result=value.get!.call(this);if(f.ticks()>0)f.advance(3000);return result;}});
 f.hooks.tick=()=>{if(f.ticks()===1){room.setAttribute('value','2');d.panel.insertAdjacentHTML('beforeend','<label>Children<input type="number" value="0"></label>');}};
 try{const r=await f.run();assert.equal(r.outcome,'timeout');assert.equal(r.reason,'deadline');assert.ok(validHyattGuestOperation(r));assert.deepEqual([r.rooms,r.adults,r.children],[1,2,null]);assert.deepEqual(r.rows,[{label:'Rooms',value:1,source:'number-input'},{label:'Adults',value:2,source:'number-input'},{label:'Children',value:null,source:'missing'}]);assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);assert.equal(f.ticks(),1);assert.ok(f.now()<14000);}finally{f.close();}
});

test('each scan reads shared ancestor style and public attributes once without changing counter proof',async()=>{
 const f=fixture(),d=dialog(f);f.w.document.querySelector('main')!.insertAdjacentHTML('beforeend','<section><span>Hotel information</span></section>'.repeat(80));
 const computed=f.w.getComputedStyle.bind(f.w),styleCounts=new Map<Element,number>(),body=f.w.document.body,attribute=body.getAttribute.bind(body);let bodyClasses=0;
 f.w.getComputedStyle=((element:Element)=>{styleCounts.set(element,(styleCounts.get(element)??0)+1);return computed(element);}) as typeof f.w.getComputedStyle;
 body.getAttribute=(name:string)=>{if(name==='class')bodyClasses++;return attribute(name);};
 try{const r=await f.run();assert.equal(r.outcome,'verified');assert.deepEqual([r.rooms,r.adults,r.children],[1,2,0]);assert.equal(styleCounts.get(body),3);assert.equal(bodyClasses,3);assert.ok([...styleCounts.values()].every(count=>count<=3));assert.equal(d.opens(),1);assert.equal(f.reads(),3);}finally{f.close();}
});

test('a rectless display-contents ancestor does not hide its rendered descendants',async()=>{
 for(const rectlessCounter of [false,true]){
  const f=fixture(),d=dialog(f,'<div style="display:contents">'+numberRows()+'</div>'),wrapper=d.panel.firstElementChild!;
  Object.defineProperty(wrapper,'getClientRects',{value:()=>[]});
  if(rectlessCounter)Object.defineProperty(wrapper.querySelector('input')!,'getClientRects',{value:()=>[]});
  try{const r=await f.run();assert.equal(r.outcome,rectlessCounter?'timeout':'verified');assert.equal(r.rooms,rectlessCounter?null:1);assert.equal(r.adults,2);assert.equal(r.children,0);assert.equal(d.opens(),1);}finally{f.close();}
 }
});

test('cached ancestors still enforce the full query-relative sixty-four-level bound',async()=>{
 for(const depth of [61,62]){
  const f=fixture(),d=dialog(f);let parent:Element=f.w.document.body;
  for(let i=0;i<depth;i++){const child=f.w.document.createElement('div');parent.appendChild(child);parent=child;}
  parent.appendChild(d.control);
  try{const r=await f.run();assert.equal(r.outcome,depth===61?'verified':'site-changed');assert.equal(d.opens(),depth===61?1:0);if(depth===62){assert.equal(r.reason,'context');assert.deepEqual(r.rows,[]);assert.equal(f.reads(),0);}}finally{f.close();}
 }
});

test('slot-assigned controls inherit local shadow ancestor privacy and visibility predicates',async()=>{
 for(const boundary of ['public','private','hidden']){
  const f=fixture(),d=dialog(f),host=f.w.document.createElement('section');f.w.document.body.appendChild(host);const shadow=host.attachShadow({mode:'open'});
  shadow.innerHTML='<div'+(boundary==='private'?' class="account"':boundary==='hidden'?' aria-hidden="true"':'')+'><slot></slot></div>';host.appendChild(d.control);
  try{const r=await f.run();assert.equal(r.outcome,boundary==='public'?'verified':'unverified');assert.equal(d.opens(),boundary==='public'?1:0);if(boundary!=='public'){assert.equal(r.reason,'control-missing');assert.equal(f.reads(),0);assert.deepEqual(r.rows,[]);}}finally{f.close();}
 }
});

test('local style and public-context caches are renewed after disclosure clicks and waits',async()=>{
 for(const boundary of ['class','style']){
  const f=fixture(),d=dialog(f,'<div>'+numberRows()+'</div>'),wrapper=d.panel.firstElementChild!;
  d.control.addEventListener('click',()=>{if(boundary==='class')wrapper.setAttribute('class','account');else wrapper.setAttribute('aria-hidden','true');});
  f.hooks.tick=()=>{if(f.ticks()===1)wrapper.removeAttribute(boundary==='class'?'class':'aria-hidden');};
  try{const r=await f.run();assert.equal(r.outcome,'verified');assert.deepEqual([r.rooms,r.adults,r.children],[1,2,0]);assert.equal(f.ticks(),1);assert.equal(f.reads(),3);assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);}finally{f.close();}
 }
});

// Use the real DOM observer around the actual serialized operation, while holding
// all page timers. Synthetic deliveries are used only to force registration races.
function readiness(f:ReturnType<typeof fixture>){
 const NativeObserver=f.w.MutationObserver,registrations:{target:Node;options:MutationObserverInit}[]=[],active=new Set<Node>(),timers=new Map<number,()=>void>();
 let callbacks=0,disconnects=0,scheduled=0,fired=0,cleared=0,signal=()=>{};
 const hooks={observe:(_target:Node)=>{},arm:()=>{}};
 const records=new Proxy([],{get(){throw Error('Mutation records must not be inspected');}});
 class Observer {
  native:MutationObserver;
  constructor(callback:MutationCallback){
   signal=()=>{callbacks++;callback(records,this as unknown as MutationObserver);};
   this.native=new NativeObserver(()=>signal());
  }
  observe(target:Node,options:MutationObserverInit){registrations.push({target,options:structuredClone(options)});active.add(target);this.native.observe(target,options);hooks.observe(target);}
  disconnect(){disconnects++;active.clear();this.native.disconnect();}
 }
 f.w.MutationObserver=Observer as unknown as typeof NativeObserver;
 f.w.setTimeout=((callback:()=>void,ms:number)=>{assert.equal(ms,100);const id=++scheduled;timers.set(id,callback);hooks.arm();return id;}) as typeof f.w.setTimeout;
 f.w.clearTimeout=((id:number)=>{cleared++;timers.delete(id);}) as typeof f.w.clearTimeout;
 const fire=(advance=100)=>{const next=timers.entries().next().value;assert.ok(next,'one fallback timer must be armed');timers.delete(next[0]);fired++;f.advance(advance);next[1]();};
 return {hooks,registrations,active,timers,signal:()=>signal(),fire,callbacks:()=>callbacks,disconnects:()=>disconnects,scheduled:()=>scheduled,fired:()=>fired,cleared:()=>cleared};
}
async function microtasks(){for(let i=0;i<12;i++)await Promise.resolve();}
async function settled(operation:Promise<any>){let result:any;let failure:unknown;operation.then(value=>{result=value;},error=>{failure=error;});await microtasks();if(failure)throw failure;assert.ok(result,'operation must settle without a page timer');return result;}
const cleanReadiness=(r:ReturnType<typeof readiness>)=>{assert.equal(r.active.size,0);assert.equal(r.timers.size,0);assert.equal(r.disconnects(),1);};

test('microtask first and second disclosures complete with all page timers withheld',async()=>{
 for(const twoStep of [false,true]){
  const f=fixture(),r=readiness(f);
  if(twoStep){const d=searchEditor(f);d.original.addEventListener('click',()=>{d.scope.hidden=true;queueMicrotask(()=>{d.scope.hidden=false;});});d.nested.addEventListener('click',()=>{d.panel.setAttribute('aria-hidden','true');queueMicrotask(()=>d.panel.removeAttribute('aria-hidden'));});
   try{const out=await settled(f.run());assert.equal(out.outcome,'verified');assert.deepEqual([out.rooms,out.adults,out.children],[1,2,0]);assert.equal(d.first(),1);assert.equal(d.second(),1);assert.equal(d.other(),0);assert.equal(r.fired(),0);assert.ok(r.callbacks()>=2);cleanReadiness(r);}finally{f.close();}
  }else {const d=dialog(f);d.control.addEventListener('click',()=>{d.panel.hidden=true;queueMicrotask(()=>{d.panel.hidden=false;});});
   try{const out=await settled(f.run());assert.equal(out.outcome,'verified');assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);assert.equal(r.fired(),0);assert.ok(r.cleared()>0);cleanReadiness(r);}finally{f.close();}
  }
 }
});

test('document observation precedes scanning and hidden public shadow hosts are registered without private roots',async()=>{
 const f=fixture(),r=readiness(f),d=dialog(f,undefined,{shadow:true});
 const outer=d.panel.getRootNode() as ShadowRoot,hidden=f.w.document.createElement('section');hidden.setAttribute('aria-hidden','true');outer.append(hidden);const nested=hidden.attachShadow({mode:'open'});nested.append(d.panel);
 // jsdom does not invalidate computed display caches for nested shadow changes.
 d.panel.hidden=false;d.panel.setAttribute('aria-hidden','true');
 const privateRoots:ShadowRoot[]=[];
 for(const mode of ['class','form']){const host=f.w.document.createElement('section');f.w.document.body.append(host);if(mode==='class')host.className='account';const root=host.attachShadow({mode:'open'});root.innerHTML=mode==='form'?'<form><input type="password"></form>':'<span>PRIVATE</span>';privateRoots.push(root);}
 const element=Object.getOwnPropertyDescriptor(f.w.Document.prototype,'documentElement')!;
 Object.defineProperty(f.w.document,'documentElement',{get(){assert.equal(r.registrations[0]?.target,f.w.document,'document observation must precede the first scan');return element.get!.call(this);}});
 let observedBeforeClick=false;d.control.addEventListener('click',()=>{observedBeforeClick=r.registrations.some(entry=>entry.target===nested);queueMicrotask(()=>{hidden.removeAttribute('aria-hidden');d.panel.removeAttribute('aria-hidden');});});
 try{const out=await settled(f.run());assert.equal(out.outcome,'verified');assert.equal(observedBeforeClick,true);assert.equal(r.registrations[0]!.target,f.w.document);assert.ok(r.registrations.some(entry=>entry.target===outer));assert.ok(privateRoots.every(root=>!r.registrations.some(entry=>entry.target===root)));assert.equal(new Set(r.registrations.map(entry=>entry.target)).size,r.registrations.length);
  for(const entry of r.registrations)assert.deepEqual(entry.options,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','aria-hidden','class','style','role']});
  assert.equal(r.fired(),0);assert.equal(d.otherClicks(),0);assert.doesNotMatch(JSON.stringify(out),/PRIVATE|account|password/);cleanReadiness(r);
 }finally{f.close();}
});

test('new open-shadow roots are discovered after parent mutation and their later hydration wakes the same scope',async()=>{
 const f=fixture(),r=readiness(f),d=dialog(f,''),operation=f.run();
 try{await microtasks();const host=f.w.document.createElement('section'),root=host.attachShadow({mode:'open'});d.panel.append(host);await microtasks();assert.ok(r.registrations.some(entry=>entry.target===root));root.innerHTML=numberRows();const out=await settled(operation);assert.equal(out.outcome,'verified');assert.equal(d.opens(),1);assert.equal(r.fired(),0);cleanReadiness(r);}finally{f.close();}
});

test('a role-only disclosure mutation wakes without child or timer delivery',async()=>{
 const f=fixture(),r=readiness(f),d=dialog(f);d.panel.removeAttribute('role');const operation=f.run();
 try{await microtasks();assert.equal(r.timers.size,1);const calls=r.callbacks();d.panel.setAttribute('role','dialog');const out=await settled(operation);assert.equal(out.outcome,'verified');assert.ok(r.callbacks()>calls);assert.equal(r.fired(),0);assert.equal(d.opens(),1);cleanReadiness(r);}finally{f.close();}
});

test('already-dirty and timer-registration races neither lose a wake nor retain the losing timer',async()=>{
 for(const early of [false,true]){
  const f=fixture(),r=readiness(f),d=dialog(f,'');let scans=0,firstArmScans=0;
  const element=Object.getOwnPropertyDescriptor(f.w.Document.prototype,'documentElement')!;
  Object.defineProperty(f.w.document,'documentElement',{get(){scans++;return element.get!.call(this);}});
  if(early)r.hooks.observe=target=>{if(target===f.w.document)r.signal();};
  r.hooks.arm=()=>{if(firstArmScans)return;firstArmScans=scans;d.panel.innerHTML=numberRows();r.signal();};
  try{const out=await settled(f.run());assert.equal(out.outcome,'verified');assert.ok(firstArmScans>=(early?4:3));assert.equal(r.scheduled(),1);assert.equal(r.fired(),0);assert.ok(r.cleared()>=1);assert.equal(d.opens(),1);cleanReadiness(r);}finally{f.close();}
 }
});

test('sixty-four consumed mutation wakes disconnect a detached-root storm and retain timer-only progress',async()=>{
 const f=fixture(),r=readiness(f),d=dialog(f,'');const host=f.w.document.createElement('section');f.w.document.body.append(host);const root=host.attachShadow({mode:'open'});const operation=f.run();let done=false;void operation.then(()=>{done=true;});
 try{await microtasks();assert.ok(r.registrations.some(entry=>entry.target===root));host.remove();await microtasks();for(let i=0;r.disconnects()===0&&i<70;i++){root.append(f.w.document.createElement('span'));await microtasks();}
  assert.equal(r.callbacks(),64);assert.equal(r.disconnects(),1);assert.equal(r.active.size,0);assert.equal(r.timers.size,1);assert.equal(r.fired(),0);d.panel.innerHTML=numberRows();await microtasks();assert.equal(done,false);assert.equal(r.callbacks(),64);r.fire();const out=await settled(operation);assert.equal(out.outcome,'verified');assert.equal(r.fired(),1);assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);cleanReadiness(r);
 }finally{f.close();}
});

test('one thousand twenty-four shadow registrations disconnect and fall back without registering more roots',async()=>{
 const f=fixture(),r=readiness(f),d=dialog(f,'');for(let i=0;i<1025;i++){const host=f.w.document.createElement('section');host.hidden=true;host.attachShadow({mode:'open'});f.w.document.body.append(host);}
 const operation=f.run();let done=false;void operation.then(()=>{done=true;});
 try{await microtasks();assert.equal(r.registrations.length,1025);assert.equal(r.registrations.filter(entry=>entry.target instanceof f.w.ShadowRoot).length,1024);assert.equal(r.disconnects(),1);assert.equal(r.callbacks(),0);d.panel.innerHTML=numberRows();await microtasks();assert.equal(done,false);r.fire();assert.equal((await settled(operation)).outcome,'verified');assert.equal(r.registrations.length,1025);assert.equal(d.opens(),1);cleanReadiness(r);}finally{f.close();}
});

test('value-property updates and an unobservable new shadow root still use the existing fallback timer',async()=>{
 for(const mode of ['value','shadow']){
  const f=fixture(),r=readiness(f),d=dialog(f,mode==='value'?numberRows():'');let adult='';const host=f.w.document.createElement('section');
  if(mode==='value')Object.defineProperty(d.panel.querySelectorAll('input')[1]!,'value',{get:()=>adult});else d.panel.append(host);
  const operation=f.run();let done=false;void operation.then(()=>{done=true;});
  try{await microtasks();const calls=r.callbacks();if(mode==='value')adult='2';else host.attachShadow({mode:'open'}).innerHTML=numberRows();await microtasks();assert.equal(done,false);assert.equal(r.callbacks(),calls);r.fire();assert.equal((await settled(operation)).outcome,'verified');assert.equal(r.fired(),1);assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);cleanReadiness(r);}finally{f.close();}
 }
});

test('every success, ambiguity, refusal, unexpected failure and timeout exit releases observers and timers',async()=>{
 for(const mode of ['success','replacement','refusal','exception','timeout']){
  const f=fixture(),r=readiness(f),d=dialog(f,mode==='timeout'?'':numberRows());
  d.control.addEventListener('click',()=>{if(mode==='replacement')d.control.replaceWith(d.control.cloneNode(true));if(mode==='refusal')f.w.document.body.insertAdjacentHTML('beforeend','<h1>Access Denied</h1>');if(mode==='exception')Object.defineProperty(d.control,'isConnected',{get(){throw Error('Unexpected detached control');}});});
  const operation=f.run();
  try{if(mode==='timeout'){await microtasks();r.fire(2600);}const out=await settled(operation);assert.equal(out.outcome,{success:'verified',replacement:'unverified',refusal:'access-denied',exception:'site-changed',timeout:'timeout'}[mode]);assert.equal(d.opens(),1);assert.equal(d.otherClicks(),0);cleanReadiness(r);const scheduled=r.scheduled();r.signal();await microtasks();assert.equal(r.scheduled(),scheduled);assert.equal(r.timers.size,0);}finally{f.close();}
 }
 const invalid=fixture(),r=readiness(invalid);try{assert.equal((await settled(invalid.run(5))).outcome,'site-changed');assert.equal(r.registrations.length,0);assert.equal(r.disconnects(),0);assert.equal(r.timers.size,0);}finally{invalid.close();}
});
