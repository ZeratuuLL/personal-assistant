import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {buildMarriottDirectResultsUrl,marriottManagedValues,buildMarriottRequestedUrl,matchesMarriottRequestedUrl,normalizeMarriottPlace,type MarriottPublicQuery} from '../src/hotel/marriott-public-query.js';
import {validMarriottPublicPricePage,validMarriottPublicSelection} from '../src/hotel/marriott-public-price-protocol.js';
const q:MarriottPublicQuery={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},label='MiamiFL, USA';
const href=(query=q)=>'https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({...marriottManagedValues(query),'destinationAddress.destination':'Miami, FL, USA'}).toString();
function serialize(path:string,name:string){const bundle=buildSync({entryPoints:[fileURLToPath(new URL(path,import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',globalName:'exports',logLevel:'silent'});const context=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,context);const s=vm.runInContext(`exports.${name}.toString()`,context) as string;assert.doesNotMatch(s,/__name|exports\./);return s;}
const serialized=serialize('../src/hotel/marriott-public-price-page.ts','marriottPublicPricePage'),selectSerialized=serialize('../src/hotel/marriott-destination-page.ts','marriottDestinationPage');
const destination='<label for="search-destination">Destination</label><input id="search-destination" name="destinationAddress.destination" type="text" value="Miami, FL, USA">';
const header=destination+'<button type="button">CHECK INMon, Nov 23</button><button type="button">CHECK OUTThu, Nov 26</button><button type="button" id="rooms_and_guests_section">1 Room, 2 Guests</button>';
const rate=(amount='401USD / Night',suffix='one')=>`<a href="/search/availabilityCalendar.mi?opaque=${suffix}">${amount}</a>`;
const card=(name='JW Marriott Miami',amount='401USD / Night',extra='')=>`<article><div><button>${name}</button><button>Go To Details opens in New window</button></div><div><div>${rate(amount)}</div></div>${extra}</article>`;
function fixture(body=card(),head=header,url=href()){
 const dom=new JSDOM(head+body,{url,runScripts:'outside-only',pretendToBeVisual:true});const w=dom.window;Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());return {w,run:(limit=40)=>{const v=JSON.parse(JSON.stringify(fn(w.location.href,q,label,limit)));assert.ok(validMarriottPublicPricePage(v));return v;},close:()=>w.close()};
}
test('one requested URL preserves every untouched encoded segment and changes only observed managed values',()=>{
 const old={...q,checkIn:'2026-09-16',checkOut:'2026-09-17',adults:1},raw=href(old)+'&placeId=opaque%2b%2F%3d&unknown=a+b%20c&empty=&odd%2Ename=x%26y#discard';
 const actual=buildMarriottRequestedUrl(raw,label,q)!;assert.ok(matchesMarriottRequestedUrl(actual,label,q));assert.ok(actual.endsWith('&placeId=opaque%2b%2F%3d&unknown=a+b%20c&empty=&odd%2Ename=x%26y'));assert.doesNotMatch(actual,/#/);assert.equal(new URL(actual).searchParams.get('fromToDate_submit'),'11/26/2026');
 const base=raw.split('#')[0]!;
 for(const url of [base+'&fromDate=09%2F16%2F2026',raw.replace('roomCount=1','roomCount=2'),raw.replace('fromDate=09%2F16%2F2026','fromDate=02%2F30%2F2026'),raw.replace('www.marriott.com','foreign.example'),raw.replace('/search/findHotels.mi','/account'),raw.replace('/search/findHotels.mi','/%61ccount'),raw.replace('Miami%2C+FL%2C+USA','Orlando'),raw.replace('t-end=09%2F17%2F2026','t-end=09%2F18%2F2026'),raw.replace('roomCount=1','removed=1')])assert.equal(buildMarriottRequestedUrl(url.split('#')[0]!,label,q),null,url);
 assert.equal(normalizeMarriottPlace('Miami, FL, US'),normalizeMarriottPlace(label));assert.equal(normalizeMarriottPlace('Miami FL United States'),normalizeMarriottPlace(label));assert.notEqual(normalizeMarriottPlace('US Virgin Islands'),normalizeMarriottPlace('USA Virgin Islands'));
});
test('serialized nested reader pairs actual name with rate, exports only validated bare references, and keeps nightly amounts',()=>{
 const f=fixture(card()+card('citizenM Miami Brickell','1,234.56 USD / Night'));try{const v=f.run();assert.equal(v.status,'ready');assert.deepEqual(v.properties.map((h:any)=>[h.name,h.amount]),[['JW Marriott Miami',401],['citizenM Miami Brickell',1234.56]]);assert.equal(v.properties[0]!.reference,'https://www.marriott.com/search/availabilityCalendar.mi');assert.doesNotMatch(JSON.stringify(v),/opaque|account|cookie|total/);}finally{f.close();}
});
test('accessible labels, benign empty label fallback and ordinary numeric/Bonvoy metadata do not exclude public cards',()=>{
 for(const attrs of ['aria-label="JW Marriott Miami"','aria-label=" " title="JW Marriott Miami"']){const f=fixture(`<article class="bonvoy-card 123456789 ${'x'.repeat(2100)}" id="card-123456789"><button ${attrs}></button><input type="hidden" name="booking-code"><input type="number"><input type="tel">${rate()}</article>`);try{assert.equal(f.run().status,'ready');assert.equal(f.run().properties[0]!.name,'JW Marriott Miami');}finally{f.close();}}
 for(const attrs of ['aria-label="password=unsafe"','aria-label="'+(' '.repeat(129))+'"']){const f=fixture(`<article><button ${attrs}>JW Marriott Miami</button>${rate()}</article>`);try{assert.equal(f.run().status,'pricing-unavailable');}finally{f.close();}}
});
test('duplicate responsive rates collapse only exact label/href agreement; hidden cards and foreign links are ignored',()=>{
 const f=fixture(card('JW Marriott Miami','401USD / Night',rate())+'<article hidden><button>Private hidden name</button>'+rate()+'</article>');try{assert.equal(f.run().properties.length,1);assert.equal(f.run().failures.length,0);}finally{f.close();}
 const foreign=fixture(card().replace('/search/availabilityCalendar.mi','https://foreign.example/search/availabilityCalendar.mi'));try{assert.equal(foreign.run().status,'pricing-unavailable');}finally{foreign.close();}
});
test('first semantic container refuses two names, distinct rate products and actual private controls',()=>{
 for(const body of [card('JW Marriott Miami','401USD / Night','<button>Other hotel</button>'),card('JW Marriott Miami','401USD / Night',rate('402USD / Night')),card('JW Marriott Miami','401USD / Night',rate('401USD / Night','different')),card('JW Marriott Miami','401USD / Night','<input type="password">'),'<section class="account">'+card()+'</section>']){const f=fixture(body);try{const v=f.run();assert.equal(v.status,'pricing-unavailable');assert.ok(v.failures.length||body.includes('class="account"'));}finally{f.close();}}
 const repeated=fixture(card('Repeated hotel')+card('Repeated hotel','195USD / Night'));try{assert.equal(repeated.run().status,'pricing-unavailable');}finally{repeated.close();}
});
test('unparseable/ambiguous nightly labels are finite failures, and partial capture/limit coverage remain bounded',()=>{
 for(const label of ['0USD / Night','401 402 USD / Night','401USD / Night before 50 fees','1,23USD / Night','401.5 USD / Night','EUR 401 / Night']){const f=fixture(card('JW Marriott Miami',label));try{assert.equal(f.run().status,'pricing-unavailable');}finally{f.close();}}
 const f=fixture(card()+card('citizenM Miami','195USD / Night')+card('Unknown ambiguous','401 402USD / Night'));try{const v=f.run(1);assert.equal(v.properties.length,1);assert.equal(v.truncated,true);assert.ok(v.failures.some((x:any)=>x.reason==='invalid-rate'));}finally{f.close();}
});
test('URL and rendered header both must echo all requested dates and guests',()=>{
 for(const [head,url] of [[header.replace('Nov 23','Nov 24'),href()],[header.replace('CHECK IN','ENTRADA'),href()],[header.replace('2 Guests','1 Guest'),href()],[header,href().replace('useRewardsPoints=false','useRewardsPoints=true')],[header,href().replace('t-end=11%2F26%2F2026','t-end=11%2F27%2F2026')],[header+header,href()]]){const f=fixture(card(),head,url);try{assert.equal(f.run().status,'query-unverified');assert.equal(f.run().properties.length,0);}finally{f.close();}}
});
test('refusal and document origin checks precede quote export; global DOM bound remains finite',()=>{
 for(const [prefix,status] of [['<h1>Access denied</h1>','access-denied'],['<h2>Verify you are human</h2>','challenge'],['<div role="alert">Too many requests</div>','rate-limited']]){const f=fixture(prefix+card());try{assert.equal(f.run().status,status);}finally{f.close();}}
 const f=fixture('<div></div>'.repeat(6001)+card());try{assert.equal(f.run().status,'site-changed');}finally{f.close();}
});
test('fixed public-select resolves trailing country synonyms in existing one-fill loop and returns real ambiguous choices',async()=>{
 for(const ambiguous of [false,true]){
  const dom=new JSDOM('<input name="input-text-Destination" aria-controls="places"><ul id="places" role="listbox"><li role="option" id="one">MiamiFL, USA</li>'+(ambiguous?'<li role="option" id="two">Miami FL, United States</li>':'')+'</ul>',{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=1000,events=0,clicks=0;
  Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});Object.defineProperty(w.Date,'now',{value:()=>now});Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;setImmediate(fn);return 0;}});
  w.document.addEventListener('input',()=>events++);w.document.addEventListener('click',()=>clicks++);w.document.querySelector('li')!.addEventListener('click',()=>{w.document.querySelector('input')!.value=label;w.document.querySelector('ul')!.remove();});
  try{const fn=vm.runInContext('('+selectSerialized+')',dom.getInternalVMContext()),v=JSON.parse(JSON.stringify(await fn('Miami, FL, US',w.location.href,30000,'public-select')));assert.ok(validMarriottPublicSelection(v));assert.equal(events,1);assert.equal(clicks,ambiguous?0:1);assert.equal(v.outcome,ambiguous?'selection-unverified':'selection-verified');assert.deepEqual(v.choices,ambiguous?['MiamiFL, USA','Miami FL, United States']:[label]);assert.equal(v.optionLabel,ambiguous?null:label);}finally{w.close();}
 }
});

test('bare city returns last safe actual coherent-catalog suggestions at original deadline with zero option clicks; anomalies clear them',async()=>{
 for(const kind of ['bare','transient-empty','multiple','duplicate']){
  const dom=new JSDOM('<input name="input-text-Destination" aria-controls="places"><ul id="places" role="listbox"><li role="option" id="one">MiamiFL, USA</li>'+(kind==='duplicate'?'<li role="option" id="two">MiamiFL, USA</li>':'')+'</ul>',{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=1000,events=0,clicks=0;
  Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});Object.defineProperty(w.Date,'now',{value:()=>now});Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;if(kind==='transient-empty')w.document.querySelector('ul')!.innerHTML='';if(kind==='multiple'){w.document.querySelector('input')!.setAttribute('aria-controls','places more');if(!w.document.getElementById('more'))w.document.body.insertAdjacentHTML('beforeend','<ul id="more" role="listbox"><li role="option" id="other">Miami BeachFL, USA</li></ul>');}setImmediate(fn);return 0;}});
  w.document.addEventListener('input',()=>events++);w.document.addEventListener('click',()=>clicks++);
  try{const fn=vm.runInContext('('+selectSerialized+')',dom.getInternalVMContext()),v=JSON.parse(JSON.stringify(await fn(kind==='duplicate'?'Miami, FL, USA':'Miami',w.location.href,30000,'public-select')));assert.ok(validMarriottPublicSelection(v));assert.equal(events,1);assert.equal(clicks,0);assert.equal(v.outcome,'selection-unverified');assert.deepEqual(v.choices,kind==='bare'||kind==='transient-empty'?[label]:[]);if(kind!=='duplicate')assert.equal(now,11000);}finally{w.close();}
 }
});

test('r3 public-select fills the first full city phrase once, exact-matches the full request, and verifies exact changed field despite irrelevant malformed relation',async()=>{
 for(const [destination,offered,searchText] of [['Miami, FL, USA','MiamiFL, USA','Miami'],['  New York  , NY, United States','New YorkNY, USA','New York']]){
  const dom=new JSDOM('<input name="input-text-Destination" aria-controls="places"><ul id="places" role="listbox"><li role="option" id="actual-choice">'+offered+'</li></ul>',{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let events=0,clicks=0;const fills:string[]=[];
  Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
  const field=w.document.querySelector('input')!,value=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;Object.defineProperty(w.HTMLInputElement.prototype,'value',{...value,set:function(v:string){fills.push(v);value.set!.call(this,v);}});
  w.document.addEventListener('input',()=>events++);w.document.addEventListener('click',()=>clicks++);w.document.querySelector('li')!.addEventListener('click',()=>{value.set!.call(field,offered);field.setAttribute('aria-controls','malformed ref?');});
  try{const fn=vm.runInContext('('+selectSerialized+')',dom.getInternalVMContext()),v=JSON.parse(JSON.stringify(await fn(destination,w.location.href,Date.now()+30000,'public-select')));assert.ok(validMarriottPublicSelection(v));assert.equal(v.outcome,'selection-verified');assert.equal(v.optionLabel,offered);assert.deepEqual(v.choices,[offered]);assert.deepEqual(fills,[searchText]);assert.equal(events,1);assert.equal(clicks,1);}finally{w.close();}
 }
});
test('r3 first-component autocomplete cannot select a Miami Beach prefix or accept a mismatched post-click field',async()=>{
 for(const kind of ['beach-only','field-mismatch']){
  const dom=new JSDOM('<input name="input-text-Destination" aria-controls="places"><ul id="places" role="listbox"><li role="option" id="choice">'+(kind==='beach-only'?'Miami BeachFL, USA':label)+'</li></ul>',{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=1000,events=0,clicks=0;const fills:string[]=[];
  Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});Object.defineProperty(w.Date,'now',{value:()=>now});Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;setImmediate(fn);return 0;}});
  const field=w.document.querySelector('input')!,value=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;Object.defineProperty(w.HTMLInputElement.prototype,'value',{...value,set:function(v:string){fills.push(v);value.set!.call(this,v);}});
  w.document.addEventListener('input',()=>events++);w.document.addEventListener('click',()=>clicks++);w.document.querySelector('li')!.addEventListener('click',()=>{value.set!.call(field,'Miami BeachFL, USA');field.setAttribute('aria-controls','malformed ref?');});
  try{const fn=vm.runInContext('('+selectSerialized+')',dom.getInternalVMContext()),v=JSON.parse(JSON.stringify(await fn('Miami, FL, USA',w.location.href,30000,'public-select')));assert.ok(validMarriottPublicSelection(v));assert.equal(v.outcome,'selection-unverified');assert.equal(v.selectionReason,kind==='beach-only'?'no-option':'post-click');assert.deepEqual(fills,['Miami']);assert.equal(events,1);assert.equal(clicks,kind==='beach-only'?0:1);if(kind==='beach-only'){assert.deepEqual(v.choices,['Miami BeachFL, USA']);assert.equal(now,11000);}else{assert.ok(v.selectionEvidence);assert.equal(v.selectionEvidence.reason,'value-mismatch');assert.equal(v.selectionEvidence.acceptedDestination,'Miami BeachFL, USA');}}finally{w.close();}
 }
});
test('r3 degenerate first-component fallback and native-select keep full fill text and strict same-value catalog dismissal',async()=>{
 for(const [mode,destination,malformed] of [['public-select',', Miami, FL, USA',true],['public-select',', Miami, FL, USA',false],['select','Miami, FL, USA',true],['select','Miami, FL, USA',false]] as const){
  const dom=new JSDOM('<input name="input-text-Destination" aria-controls="places"><ul id="places" role="listbox"><li role="option" id="choice">'+label+'</li></ul>',{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=1000,events=0,clicks=0;const fills:string[]=[];
  Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});Object.defineProperty(w.Date,'now',{value:()=>now});Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;setImmediate(fn);return 0;}});
  const field=w.document.querySelector('input')!,value=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;Object.defineProperty(w.HTMLInputElement.prototype,'value',{...value,set:function(v:string){fills.push(v);value.set!.call(this,v);}});
  w.document.addEventListener('input',()=>events++);w.document.addEventListener('click',()=>clicks++);w.document.querySelector('li')!.addEventListener('click',()=>{value.set!.call(field,label);if(malformed)field.setAttribute('aria-controls','malformed ref?');else w.document.querySelector('ul')!.remove();});
  try{const fn=vm.runInContext('('+selectSerialized+')',dom.getInternalVMContext()),v=JSON.parse(JSON.stringify(await fn(destination,w.location.href,30000,mode,label)));if(mode==='public-select')assert.ok(validMarriottPublicSelection(v));assert.equal(v.outcome,malformed?'selection-unverified':'selection-verified');if(malformed){assert.equal(v.selectionReason,'post-click');assert.equal(v.selectionEvidence.reason,'catalog-invalid');}assert.deepEqual(fills,[destination]);assert.equal(events,1);assert.equal(clicks,1);}finally{w.close();}
 }
});

test('direct URL contains only the observed explicit query fields and encodes full public place text',()=>{
 const url=buildMarriottDirectResultsUrl({...q,destination:'New York, NY, USA'})!,u=new URL(url);
 assert.equal(u.origin+u.pathname,'https://www.marriott.com/search/findHotels.mi');assert.equal(u.searchParams.get('destinationAddress.destination'),'New York, NY, USA');assert.deepEqual(Object.fromEntries(u.searchParams),{'destinationAddress.destination':'New York, NY, USA',...marriottManagedValues(q)});assert.equal([...u.searchParams].length,13);assert.doesNotMatch(url,/placeId|cluster|opaque|searchType/);
 for(const query of [{...q,adults:0},{...q,checkOut:q.checkIn},{...q,checkIn:'2026-02-30'}])assert.equal(buildMarriottDirectResultsUrl(query),null);
});
test('serialized results destination proof is independent of a correct URL and no value escapes',()=>{
 const dates=header.slice(destination.length);
 for(const [field,proof] of [
  [destination,'verified'],[destination.replace('Miami, FL, USA','Miami FL United States'),'verified'],
  ['', 'missing'],[destination+destination,'ambiguous'],[destination.replace('<input','<input hidden'),'missing'],
  ['<section class="account">'+destination+'</section>','missing'],['<form>'+destination+'<input type="password"></form>','missing'],
  [destination.replace('Miami, FL, USA','Miami Beach, FL, USA'),'mismatch'],[destination.replace('Miami, FL, USA',''),'missing'],
  [destination.replace('Miami, FL, USA','person@example.com'),'unsafe'],[destination.replace('Destination</label>','Password</label>'),'unsafe'],
  [destination.replaceAll('search-destination','homepage-field'),'missing']
 ]){
  const f=fixture(card(),String(field)+dates);try{const result=f.run();assert.equal(result.destinationProof,proof);assert.equal(result.status,proof==='verified'?'ready':'query-unverified');if(proof!=='verified')assert.deepEqual(result.properties,[]);assert.doesNotMatch(JSON.stringify(result),/Beach|example.com|acceptedDestination|fieldValue/);}finally{f.close();}
 }
});
test('private, hidden, ambiguous and unsafe-label results fields never invoke the native value getter',()=>{
 for(const field of ['<section class="account">'+destination+'</section>',destination.replace('<input','<input hidden'),destination+destination,destination.replace('Destination</label>','Password</label>')]){
  const f=fixture(card(),field+header.slice(destination.length));const prototype=f.w.HTMLInputElement.prototype,descriptor=Object.getOwnPropertyDescriptor(prototype,'value')!;let reads=0;
  Object.defineProperty(prototype,'value',{...descriptor,get(){reads++;return descriptor.get!.call(this);}});
  try{assert.equal(f.run().status,'query-unverified');assert.equal(reads,0);}finally{f.close();}
 }
});
