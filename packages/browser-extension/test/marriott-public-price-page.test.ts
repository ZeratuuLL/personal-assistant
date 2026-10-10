import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {buildMarriottDirectResultsUrl,marriottManagedValues,buildMarriottRequestedUrl,matchesMarriottRequestedUrl,normalizeMarriottPlace,type MarriottPublicQuery} from '../src/hotel/providers/marriott/query.js';
import {marriottPublicPriceUrlsEquivalent} from '../src/hotel/providers/marriott/query.js';
import {validMarriottPublicPricePage,validMarriottPublicSelection,validMarriottPriceHints} from '../src/hotel/providers/marriott/protocol.js';
const q:MarriottPublicQuery={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},label='MiamiFL, USA';
const href=(query=q)=>'https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({...marriottManagedValues(query),'destinationAddress.destination':'Miami, FL, USA'}).toString();
function serialize(path:string,name:string){const bundle=buildSync({entryPoints:[fileURLToPath(new URL(path,import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',globalName:'exports',logLevel:'silent'});const context=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,context);const s=vm.runInContext(`exports.${name}.toString()`,context) as string;assert.doesNotMatch(s,/__name|exports\./);return s;}
const serialized=serialize('../src/hotel/providers/marriott/results-page.ts','marriottPublicPricePage'),selectSerialized=serialize('../src/hotel/providers/marriott/destination-page.ts','marriottDestinationPage');
const destination='<label for="search-destination">Destination</label><input id="search-destination" name="destinationAddress.destination" type="text" value="Miami, FL, USA">';
const header=destination+'<button type="button">CHECK INMon, Nov 23</button><button type="button">CHECK OUTThu, Nov 26</button><button type="button" id="rooms_and_guests_section">1 Room, 2 Guests</button>';
const currentDestination=(value='Miami, FL, USA')=>'<label for="destination-search-:R1laj6:-input">Destination</label><input id="destination-search-:R1laj6:-input" name="input-text-Destination" role="textbox" autocomplete="off" type="text" value="'+value+'">';
const currentHeader=(query=q)=>currentDestination(query.destination)+'<input id=":R16laj6:" name="input-text-Dates" role="textbox" readonly type="text" value="Nov 23 - 26"><input id=":R4maj6:" name="input-text-Rooms &amp; Guests" role="textbox" readonly type="text" value="1 Room, '+query.adults+' Guest'+(query.adults===1?'':'s')+'">';
const rate=(amount='401USD / Night',suffix='one')=>`<a href="/search/availabilityCalendar.mi?opaque=${suffix}">${amount}</a>`;
const card=(name='JW Marriott Miami',amount='401USD / Night',extra='')=>`<article class="property-card"><div><button>${name}</button><button>Go To Details opens in New window</button></div><div><div>${rate(amount)}</div></div>${extra}</article>`;
function fixture(body=card(),head=header,url=href(),query=q){
 const dom=new JSDOM(head+body,{url,runScripts:'outside-only',pretendToBeVisual:true});const w=dom.window;Object.defineProperty(w.document,'readyState',{configurable:true,get:()=> 'complete'});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 const articles=[...w.document.querySelectorAll('article')];
 articles.forEach((article,index)=>{
  article.classList.add('property-card');
  const code='P'+String(index+1).padStart(4,'0'),button=[...article.querySelectorAll('button')].find(node=>node.textContent!=='Go To Details opens in New window'),name=button?.getAttribute('aria-label')?.trim()||button?.getAttribute('title')?.trim()||button?.textContent?.trim()||`Property ${index+1}`;
  let details=article.querySelector('.details-container.standard') as HTMLElement|null;
  if(!details){details=w.document.createElement('div');details.className='details-container standard';while(article.firstChild)details.append(article.firstChild);article.append(details);}
  const data={lat:25.76+index/1000,long:-80.19,brand:'JW',marshacode:code,hwsInLanguageMissing:false,currency:'USD',price:401,hotelName:name,propMarkerLabel:name,propMarkerBedLabel:''};
  details.setAttribute('data-marsha',code);details.setAttribute('data-property',JSON.stringify(data));
  for(const anchor of [...article.querySelectorAll('a[href]')]){const raw=anchor.getAttribute('href')||'';if(raw.startsWith('/search/availabilityCalendar.mi'))anchor.setAttribute('href',`/search/availabilityCalendar.mi?propertyCode=${code}`);}
  if(!article.querySelector('.distance-value'))details.insertAdjacentHTML('beforeend',`<div class="distance-section"><span class="distance-value">${index+1} mi from destination</span></div>`);
 });
 const publicCards=articles.filter(article=>!article.closest('[hidden],.account'));
 const count=publicCards.length,chrome=w.document.createElement('div');
 chrome.innerHTML=`<button aria-label="Sort by options: Distance dropdown" type="button">Distance</button><span>1 - ${count} of ${count} Results</span><nav class="shop-pagination"><a class="shop-pagination-item active t-label-s" aria-label="1">1</a><a aria-label="NextPage" class="disabled">Next</a></nav>`;
 w.document.body.insertBefore(chrome,w.document.body.firstChild);
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());return {w,hints:(pinnedHref=w.location.href)=>{const raw=fn(pinnedHref,query,label,40,null,null,'hints');assert.equal(typeof raw.then,'undefined');const value=JSON.parse(JSON.stringify(raw));assert.ok(validMarriottPriceHints(value));return value;},run:async(limit=40,_unused=Date.now(),pinnedHref=w.location.href,captureResponseStatus=true)=>{const raw=fn(pinnedHref,query,label,limit,null,null,'snapshot',captureResponseStatus);assert.equal(typeof raw.then,'undefined');const v=JSON.parse(JSON.stringify(raw));assert.ok(validMarriottPublicPricePage(v));return v;},close:()=>w.close()};
}
test('r10 initial navigation responseStatus is bounded optional metadata and failed metadata never invalidates prices',async()=>{
 for(const status of [100,200,403,599,99,600,200.5,'200',null,undefined,NaN,Infinity]){const f=fixture();let reads=0;Object.defineProperty(f.w.performance,'getEntriesByType',{value:(kind:string)=>{assert.equal(kind,'navigation');reads++;return [{responseStatus:status,get name(){throw Error('No URL read');}}];}});try{const value=await f.run();assert.equal(value.status,'ready');assert.equal(reads,1);assert.equal(value.initialResponseStatus,typeof status==='number'&&Number.isInteger(status)&&status>=100&&status<=599?status:null);assert.equal(value.properties[0]!.amount,401);}finally{f.close();}}
 for(const kind of ['absent','call-error','getter-error']){const f=fixture();Object.defineProperty(f.w.performance,'getEntriesByType',{value:()=>{if(kind==='call-error')throw Error('PRIVATE');if(kind==='absent')return [];return [{get responseStatus(){throw Error('PRIVATE');}}];}});try{const value=await f.run();assert.equal(value.status,'ready');assert.equal(value.initialResponseStatus,null);assert.doesNotMatch(JSON.stringify(value),/PRIVATE/);}finally{f.close();}}
});
test('r10 metadata read stays inside URL/query guards and is absent from hints and later snapshots',async()=>{
 for(const kind of ['hints','later','query','origin']){const f=fixture(card(),header,kind==='query'?href().replace('roomCount=1','roomCount=2'):kind==='origin'?href().replace('www.marriott.com','foreign.invalid'):href());let reads=0;Object.defineProperty(f.w.performance,'getEntriesByType',{value:()=>{reads++;throw Error('Should not read metadata');}});try{if(kind==='hints')f.hints();else{const value=await f.run(40,Date.now(),f.w.location.href,kind!=='later');assert.equal(value.status,kind==='later'?'ready':kind==='query'?'query-unverified':'site-changed');if(kind==='later')assert.equal(Object.hasOwn(value,'initialResponseStatus'),false);}assert.equal(reads,0);}finally{f.close();}}
});
test('four-argument listing calls retain snapshot defaults and normalize rate labels before their bound',async()=>{
 const f=fixture(card().replace('>401USD / Night</a>',` aria-label="${'401USD / Night'.padStart(257,' ')}">401USD / Night</a>`));
 Object.defineProperty(f.w.Date,'now',{value:()=>123456});Object.defineProperty(f.w.performance,'getEntriesByType',{value:()=>[{responseStatus:200}]});
 try{
  const fn=f.w.eval('('+serialized+')');assert.ok(typeof fn==='function');const value=JSON.parse(JSON.stringify(fn(href(),q,label,40)));
  assert.deepEqual(value,await f.run());assert.equal(value.status,'ready');assert.equal(value.initialResponseStatus,200);assert.equal(value.properties[0]!.amount,401);
 }finally{f.close();}
});
test('one requested URL preserves every untouched encoded segment and changes only observed managed values',async()=>{
 const old={...q,checkIn:'2026-09-16',checkOut:'2026-09-17',adults:1},raw=href(old)+'&placeId=opaque%2b%2F%3d&unknown=a+b%20c&empty=&odd%2Ename=x%26y#discard';
 const actual=buildMarriottRequestedUrl(raw,label,q)!;assert.ok(matchesMarriottRequestedUrl(actual,label,q));assert.ok(actual.endsWith('&placeId=opaque%2b%2F%3d&unknown=a+b%20c&empty=&odd%2Ename=x%26y'));assert.doesNotMatch(actual,/#/);assert.equal(new URL(actual).searchParams.get('fromToDate_submit'),'11/26/2026');
 const base=raw.split('#')[0]!;
 for(const url of [base+'&fromDate=09%2F16%2F2026',raw.replace('roomCount=1','roomCount=2'),raw.replace('fromDate=09%2F16%2F2026','fromDate=02%2F30%2F2026'),raw.replace('www.marriott.com','foreign.example'),raw.replace('/search/findHotels.mi','/account'),raw.replace('/search/findHotels.mi','/%61ccount'),raw.replace('Miami%2C+FL%2C+USA','Orlando'),raw.replace('t-end=09%2F17%2F2026','t-end=09%2F18%2F2026'),raw.replace('roomCount=1','removed=1')])assert.equal(buildMarriottRequestedUrl(url.split('#')[0]!,label,q),null,url);
 assert.equal(normalizeMarriottPlace('Miami, FL, US'),normalizeMarriottPlace(label));assert.equal(normalizeMarriottPlace('Miami FL United States'),normalizeMarriottPlace(label));assert.notEqual(normalizeMarriottPlace('US Virgin Islands'),normalizeMarriottPlace('USA Virgin Islands'));
});
test('serialized nested reader pairs actual name with rate, exports only validated bare references, and keeps nightly amounts',async()=>{
 const f=fixture(card()+card('citizenM Miami Brickell','1,234.56 USD / Night'));try{const v=(await f.run());assert.equal(v.status,'ready');assert.deepEqual(v.properties.map((h:any)=>[h.name,h.amount]),[['JW Marriott Miami',401],['citizenM Miami Brickell',1234.56]]);assert.equal(v.properties[0]!.reference,'https://www.marriott.com/search/availabilityCalendar.mi');assert.doesNotMatch(JSON.stringify(v),/opaque|account|cookie/);}finally{f.close();}
});
test('accessible labels, benign empty label fallback and ordinary numeric/Bonvoy metadata do not exclude public cards',async()=>{
 for(const attrs of ['aria-label="JW Marriott Miami"','aria-label=" " title="JW Marriott Miami"']){const f=fixture(`<article class="bonvoy-card 123456789 ${'x'.repeat(2100)}" id="card-123456789"><button ${attrs}></button><input type="hidden" name="booking-code"><input type="number"><input type="tel">${rate()}</article>`);try{assert.equal((await f.run()).status,'ready');assert.equal((await f.run()).properties[0]!.name,'JW Marriott Miami');}finally{f.close();}}
 for(const attrs of ['aria-label="password=unsafe"','aria-label="'+(' '.repeat(129))+'"']){const f=fixture(`<article><button ${attrs}>JW Marriott Miami</button>${rate()}</article>`);try{assert.equal((await f.run()).status,'site-changed');}finally{f.close();}}
});
test('duplicate responsive rates collapse only exact label/href agreement; hidden cards and foreign links are ignored',async()=>{
 const f=fixture(card('JW Marriott Miami','401USD / Night',rate())+'<article hidden><button>Private hidden name</button>'+rate()+'</article>');try{assert.equal((await f.run()).properties.length,1);assert.equal((await f.run()).failures.length,0);}finally{f.close();}
 const foreign=fixture(card().replace('/search/availabilityCalendar.mi','https://foreign.example/search/availabilityCalendar.mi'));try{assert.equal((await foreign.run()).status,'site-changed');}finally{foreign.close();}
});
test('strict property identity rejects conflicting products and private controls',async()=>{
 const benign=fixture(card('JW Marriott Miami','401USD / Night','<button>Other hotel</button>'));try{assert.equal((await benign.run()).status,'ready');}finally{benign.close();}
 for(const body of [card('JW Marriott Miami','401USD / Night',rate('402USD / Night')),card('JW Marriott Miami','401USD / Night','<input type="password">'),'<section class="account">'+card()+'</section>']){const f=fixture(body);try{assert.equal((await f.run()).status,'site-changed');}finally{f.close();}}
 const repeated=fixture(card('Repeated hotel')+card('Repeated hotel','195USD / Night'));try{assert.equal((await repeated.run()).status,'site-changed');}finally{repeated.close();}
});
test('unparseable/ambiguous nightly labels are finite failures, and partial capture/limit coverage remain bounded',async()=>{
 for(const label of ['0USD / Night','401 402 USD / Night','401USD / Night before 50 fees','1,23USD / Night','401.5 USD / Night','EUR 401 / Night']){const f=fixture(card('JW Marriott Miami',label));try{const value=await f.run();assert.equal(value.status,'ready');assert.equal(value.properties[0]!.amount,null);}finally{f.close();}}
 const f=fixture(card()+card('citizenM Miami','195USD / Night')+card('Unknown ambiguous','401 402USD / Night'));try{const v=(await f.run(1));assert.equal(v.properties.length,0);assert.equal(v.coverage.attempts.stopReason,'completed');}finally{f.close();}
});
test('URL and rendered header both must echo all requested dates and guests',async()=>{
 for(const [head,url] of [[header.replace('Nov 23','Nov 24'),href()],[header.replace('CHECK IN','ENTRADA'),href()],[header.replace('2 Guests','1 Guest'),href()],[header,href().replace('useRewardsPoints=false','useRewardsPoints=true')],[header,href().replace('t-end=11%2F26%2F2026','t-end=11%2F27%2F2026')],[header+header,href()]]){const f=fixture(card(),head,url);try{assert.equal((await f.run()).status,'query-unverified');assert.equal((await f.run()).properties.length,0);}finally{f.close();}}
});
test('refusal and document origin checks precede quote export; global DOM bound remains finite',async()=>{
 for(const [prefix,status] of [['<h1>Access denied</h1>','access-denied'],['<h2>Verify you are human</h2>','challenge'],['<div role="alert">Too many requests</div>','rate-limited']]){const f=fixture(prefix+card());try{assert.equal((await f.run()).status,status);}finally{f.close();}}
 const f=fixture('<div></div>'.repeat(6001)+card());try{assert.equal((await f.run()).status,'site-changed');}finally{f.close();}
});
test('fixed public-select resolves trailing country synonyms in existing one-fill loop and returns real ambiguous choices',async()=>{
 for(const ambiguous of [false,true]){
  const dom=new JSDOM('<input name="input-text-Destination" aria-controls="places"><ul id="places" role="listbox"><li role="option" id="one">MiamiFL, USA</li>'+(ambiguous?'<li role="option" id="two">Miami FL, United States</li>':'')+'</ul>',{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=1000,events=0,clicks=0;
  Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});Object.defineProperty(w.Date,'now',{value:()=>now});Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;setImmediate(fn);return 0;}});
  w.document.addEventListener('input',()=>events++);w.document.addEventListener('click',()=>clicks++);w.document.querySelector('li')!.addEventListener('click',async()=>{w.document.querySelector('input')!.value=label;w.document.querySelector('ul')!.remove();});
  try{const fn=vm.runInContext('('+selectSerialized+')',dom.getInternalVMContext()),v=JSON.parse(JSON.stringify(await fn('Miami, FL, US',w.location.href,30000,'public-select')));assert.ok(validMarriottPublicSelection(v));assert.equal(events,1);assert.equal(clicks,ambiguous?0:1);assert.equal(v.outcome,ambiguous?'selection-unverified':'selection-verified');assert.deepEqual(v.choices,ambiguous?['MiamiFL, USA','Miami FL, United States']:[label]);assert.equal(v.optionLabel,ambiguous?null:label);}finally{w.close();}
 }
});

test('public-select never clicks a readonly destination opener or acquires its exact chooser field',async()=>{
 const dom=new JSDOM('<input readonly type="text" name="input-text-Destination" aria-controls="places"><input type="text" name="input-text-Destination "><ul id="places" role="listbox"><li role="option" id="one">MiamiFL, USA</li></ul>',{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=1000,clicks=0;
 Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});Object.defineProperty(w.Date,'now',{value:()=>now});Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;setImmediate(fn);return 0;}});
 w.document.addEventListener('click',()=>clicks++);
 try{const fn=vm.runInContext('('+selectSerialized+')',dom.getInternalVMContext()),v=JSON.parse(JSON.stringify(await fn('Miami, FL, USA',w.location.href,31000,'public-select')));assert.ok(validMarriottPublicSelection(v));assert.equal(v.outcome,'site-changed');assert.deepEqual(v.diagnostic,{stage:'input-readiness',reason:'input-readonly'});assert.equal(clicks,0);assert.deepEqual([...w.document.querySelectorAll('input')].map(field=>field.value),['','']);}finally{w.close();}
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
  w.document.addEventListener('input',()=>events++);w.document.addEventListener('click',()=>clicks++);w.document.querySelector('li')!.addEventListener('click',async()=>{value.set!.call(field,offered);field.setAttribute('aria-controls','malformed ref?');});
  try{const fn=vm.runInContext('('+selectSerialized+')',dom.getInternalVMContext()),v=JSON.parse(JSON.stringify(await fn(destination,w.location.href,Date.now()+30000,'public-select')));assert.ok(validMarriottPublicSelection(v));assert.equal(v.outcome,'selection-verified');assert.equal(v.optionLabel,offered);assert.deepEqual(v.choices,[offered]);assert.deepEqual(fills,[searchText]);assert.equal(events,1);assert.equal(clicks,1);}finally{w.close();}
 }
});
test('r3 first-component autocomplete cannot select a Miami Beach prefix or accept a mismatched post-click field',async()=>{
 for(const kind of ['beach-only','field-mismatch']){
  const dom=new JSDOM('<input name="input-text-Destination" aria-controls="places"><ul id="places" role="listbox"><li role="option" id="choice">'+(kind==='beach-only'?'Miami BeachFL, USA':label)+'</li></ul>',{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=1000,events=0,clicks=0;const fills:string[]=[];
  Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});Object.defineProperty(w.Date,'now',{value:()=>now});Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;setImmediate(fn);return 0;}});
  const field=w.document.querySelector('input')!,value=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;Object.defineProperty(w.HTMLInputElement.prototype,'value',{...value,set:function(v:string){fills.push(v);value.set!.call(this,v);}});
  w.document.addEventListener('input',()=>events++);w.document.addEventListener('click',()=>clicks++);w.document.querySelector('li')!.addEventListener('click',async()=>{value.set!.call(field,'Miami BeachFL, USA');field.setAttribute('aria-controls','malformed ref?');});
  try{const fn=vm.runInContext('('+selectSerialized+')',dom.getInternalVMContext()),v=JSON.parse(JSON.stringify(await fn('Miami, FL, USA',w.location.href,30000,'public-select')));assert.ok(validMarriottPublicSelection(v));assert.equal(v.outcome,'selection-unverified');assert.equal(v.selectionReason,kind==='beach-only'?'no-option':'post-click');assert.deepEqual(fills,['Miami']);assert.equal(events,1);assert.equal(clicks,kind==='beach-only'?0:1);if(kind==='beach-only'){assert.deepEqual(v.choices,['Miami BeachFL, USA']);assert.equal(now,11000);}else{assert.ok(v.selectionEvidence);assert.equal(v.selectionEvidence.reason,'value-mismatch');assert.equal(v.selectionEvidence.acceptedDestination,'Miami BeachFL, USA');}}finally{w.close();}
 }
});
test('r3 degenerate first-component fallback keeps full fill text and strict same-value catalog dismissal',async()=>{
 for(const [mode,destination,malformed] of [['public-select',', Miami, FL, USA',true],['public-select',', Miami, FL, USA',false]] as const){
  const dom=new JSDOM('<input name="input-text-Destination" aria-controls="places"><ul id="places" role="listbox"><li role="option" id="choice">'+label+'</li></ul>',{url:'https://www.marriott.com/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=1000,events=0,clicks=0;const fills:string[]=[];
  Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});Object.defineProperty(w.Date,'now',{value:()=>now});Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{now+=ms;setImmediate(fn);return 0;}});
  const field=w.document.querySelector('input')!,value=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;Object.defineProperty(w.HTMLInputElement.prototype,'value',{...value,set:function(v:string){fills.push(v);value.set!.call(this,v);}});
  w.document.addEventListener('input',()=>events++);w.document.addEventListener('click',()=>clicks++);w.document.querySelector('li')!.addEventListener('click',async()=>{value.set!.call(field,label);if(malformed)field.setAttribute('aria-controls','malformed ref?');else w.document.querySelector('ul')!.remove();});
  try{const fn=vm.runInContext('('+selectSerialized+')',dom.getInternalVMContext()),v=JSON.parse(JSON.stringify(await fn(destination,w.location.href,30000,mode,label)));if(mode==='public-select')assert.ok(validMarriottPublicSelection(v));assert.equal(v.outcome,malformed?'selection-unverified':'selection-verified');if(malformed){assert.equal(v.selectionReason,'post-click');assert.equal(v.selectionEvidence.reason,'catalog-invalid');}assert.deepEqual(fills,[destination]);assert.equal(events,1);assert.equal(clicks,1);}finally{w.close();}
 }
});

test('direct URL contains only the observed explicit query fields and encodes full public place text',async()=>{
 const url=buildMarriottDirectResultsUrl({...q,destination:'New York, NY, USA'})!,u=new URL(url);
 assert.equal(u.origin+u.pathname,'https://www.marriott.com/search/findHotels.mi');assert.equal(u.searchParams.get('destinationAddress.destination'),'New York, NY, USA');assert.deepEqual(Object.fromEntries(u.searchParams),{'destinationAddress.destination':'New York, NY, USA',...marriottManagedValues(q)});assert.equal([...u.searchParams].length,13);assert.doesNotMatch(url,/placeId|cluster|opaque|searchType/);
 for(const query of [{...q,adults:0},{...q,checkOut:q.checkIn},{...q,checkIn:'2026-02-30'}])assert.equal(buildMarriottDirectResultsUrl(query),null);
});
test('serialized results destination proof is independent of a correct URL and no value escapes',async()=>{
 const dates=header.slice(destination.length);
 for(const [field,proof] of [
  [destination,'verified'],[destination.replace('Miami, FL, USA','Miami FL United States'),'verified'],
  ['', 'missing'],[destination+destination,'ambiguous'],[destination.replace('<input','<input hidden'),'missing'],
  ['<section class="account">'+destination+'</section>','missing'],['<form>'+destination+'<input type="password"></form>','missing'],
  [destination.replace('Miami, FL, USA','Miami Beach, FL, USA'),'mismatch'],[destination.replace('Miami, FL, USA',''),'missing'],
  [destination.replace('Miami, FL, USA','person@example.com'),'unsafe'],[destination.replace('Destination</label>','Password</label>'),'unsafe'],
  [destination.replaceAll('search-destination','homepage-field'),'missing']
 ]){
  const f=fixture(card(),String(field)+dates);try{const result=(await f.run());assert.equal(result.destinationProof,proof);assert.equal(result.status,proof==='verified'?'ready':'query-unverified');if(proof!=='verified')assert.deepEqual(result.properties,[]);assert.doesNotMatch(JSON.stringify(result),/Beach|example.com|acceptedDestination|fieldValue/);}finally{f.close();}
 }
});
test('current public result controls preserve exact destination, date and guest echoes for one and two adults',async()=>{
 for(const adults of [1,2]){
  const query={...q,adults},f=fixture(card(),currentHeader(query),href(query),query);try{const result=await f.run();assert.equal(result.status,'ready');assert.equal(result.destinationProof,'verified');assert.deepEqual(f.hints(),{state:'sampled',destinationHint:true,rateHint:true});}finally{f.close();}
 }
});
test('current result controls fail closed on changed shape, ambiguity, private context and echo mismatch',async()=>{
 const variants=[
  currentHeader().replace('autocomplete="off"','autocomplete="on"'),
  currentHeader()+currentDestination(),
  '<section class="account">'+currentHeader()+'</section>',
  currentHeader().replace('Nov 23 - 26','Nov 24 - 26'),
  currentHeader().replace('1 Room, 2 Guests','1 Room, 1 Guest')
 ];
 for(const head of variants){const f=fixture(card(),head);try{const result=await f.run();assert.equal(result.status,'query-unverified');assert.deepEqual(result.properties,[]);}finally{f.close();}}
});
test('private, hidden, ambiguous and unsafe-label results fields never invoke the native value getter',async()=>{
 for(const field of ['<section class="account">'+destination+'</section>',destination.replace('<input','<input hidden'),destination+destination,destination.replace('Destination</label>','Password</label>')]){
  const f=fixture(card(),field+header.slice(destination.length));const prototype=f.w.HTMLInputElement.prototype,descriptor=Object.getOwnPropertyDescriptor(prototype,'value')!;let reads=0;
  Object.defineProperty(prototype,'value',{...descriptor,get(){reads++;return descriptor.get!.call(this);}});
  try{assert.equal((await f.run()).status,'query-unverified');assert.equal(reads,0);}finally{f.close();}
 }
});


test('direct-r4 closed readiness and parsed-count contract rejects stale or contradictory pages',async()=>{
 const f=fixture();try{
  const ready=await f.run(),{ratesParsed,...stale}=ready;assert.equal(validMarriottPublicPricePage(stale),false);
  for(const patch of [{ratesParsed:false},{readiness:{...ready.readiness,raw:'private'}},{readiness:{...ready.readiness,passes:3}},{readiness:{...ready.readiness,waitMs:1}},{readiness:{...ready.readiness,destination:'absent'}},{readiness:{...ready.readiness,destinationHint:true}},{readiness:{...ready.readiness,wait:'hints-ready'}}])assert.equal(validMarriottPublicPricePage({...ready,...patch}),false);
  const invalid=fixture(card(),header.slice(destination.length));try{const unparsed=await invalid.run();assert.ok(validMarriottPublicPricePage(unparsed));for(const patch of [{candidateCount:1},{propertyCount:1},{failures:[{reason:'name-missing',count:1}]},{pagination:{...unparsed.pagination,total:1}},{coverage:{...unparsed.coverage,selectedHotels:1}},{ratesParsed:true},{status:'ready'}])assert.equal(validMarriottPublicPricePage({...unparsed,...patch}),false);}finally{invalid.close();}
 }finally{f.close();}
});

test('direct-r10 helper and serialized opening checks share the same presentation and fragment corpus',async()=>{
 const base=href()+'&opaque=a&opaque=b&encoded=hello+there';
 const variants=[base,base+'&deviceType=desktop-web',base+'&view=list',base+'&deviceType=desktop-web&view=list',base.replace('opaque=a&opaque=b&encoded=hello+there','encoded=hello%20there&opaque=a&opaque=b')+'&view=list'].flatMap(value=>[value,value+'#/0/']);
 for(const before of variants)for(const after of variants){
  assert.equal(marriottPublicPriceUrlsEquivalent(before,after),true);
  const f=fixture(card(),header,after);try{const result=await f.run(40,Date.now(),before);assert.equal(result.status,'ready');assert.equal(result.readiness.passes,1);assert.equal(result.properties.length,1);}finally{f.close();}
 }
 const invalid=[base+'&view=map',base+'&deviceType=mobile',base+'&view=list&view=list',base+'&deviceType=desktop-web&deviceType=desktop-web',...['#','#fragment','#/1/','#/0','#%2F0%2F','#/%30/','#/0%2F','#/0/#','#/0/?view=list','#/0/%20'].map(fragment=>base+fragment),base.replace('https:','http:'),base.replace('www.marriott.com','foreign.example'),base.replace('www.marriott.com','user:password@www.marriott.com'),base.replace('/search/findHotels.mi','/account'),base+'&x=%ZZ',base+'x'.repeat(8192),base+'&'+Array.from({length:129},(_,i)=>'k'+i+'=x').join('&')];
 const changed=[base+'&unknown=x',base.replace('numAdultsPerRoom=2','numAdultsPerRoom=1'),base.replace('roomCount=1','roomCount=1&roomCount=1'),base.replace('&opaque=b',''),base.replace('opaque=a&opaque=b','opaque=b&opaque=a'),base.replace('opaque=a','opaque=c')].flatMap(value=>[value,value+'&deviceType=desktop-web&view=list#/0/']);
 for(const current of [...invalid,...changed])for(const [before,after] of [[base,current],[current,base]]){
  const equivalent=marriottPublicPriceUrlsEquivalent(before,after);
  const f=fixture(card(),header,after);try{const result=await f.run(40,Date.now(),before);assert.equal(result.status,equivalent?'ready':'site-changed');if(!equivalent){assert.equal(result.ratesParsed,false);assert.deepEqual(result.properties,[]);}}finally{f.close();}
 }
 for(const current of invalid){const equivalent=marriottPublicPriceUrlsEquivalent(current,current);const f=fixture(card(),header,current);try{assert.equal((await f.run()).status,equivalent?'ready':'site-changed');}finally{f.close();}}
});

test('r7 synchronous snapshot returns each initial state with inert timers and one full collection',async()=>{
 for(const [body,head,status] of [[card(),header,'ready'],['',header,'site-changed'],[card(),header.slice(destination.length),'query-unverified'],['<h1>Access denied</h1>',header,'access-denied']]){
  const f=fixture(body,head);let scans=0,timers=0;const query=f.w.document.querySelectorAll.bind(f.w.document);
  f.w.document.querySelectorAll=((selector:string)=>{if(selector==='*')scans++;return query(selector);}) as typeof query;
  Object.defineProperty(f.w,'setTimeout',{value:()=>{timers++;return 0;}});
  try{const result=await f.run();assert.equal(result.status,status);assert.equal(result.readiness.wait,'not-needed');assert.equal(result.readiness.passes,1);assert.equal(scans,1);assert.equal(timers,0);}finally{f.close();}
 }
});
test('r7 hint snapshots never read input values, price text or property names and retain visibility/privacy guards',()=>{
 for(const kind of ['public','rate-hidden','rate-private','rate-form','field-hidden','field-unlaid','field-private','absent','wrong-shape']){
  const body=kind==='rate-form'?'<form>'+card()+'<input type="password"></form>':kind==='rate-hidden'?'<section hidden>'+card()+'</section>':kind==='rate-private'?'<section class="account">'+card()+'</section>':card();
  const field=kind==='absent'?'':kind==='wrong-shape'?destination.replace('destinationAddress.destination','other'):kind==='field-hidden'?'<section hidden>'+destination+'</section>':kind==='field-private'?'<section class="account">'+destination+'</section>':destination;
  const f=fixture(body,field);let valueReads=0,textReads=0,scans=0;
  Object.defineProperty(f.w.HTMLInputElement.prototype,'value',{get(){valueReads++;throw Error('No values');}});
  Object.defineProperty(f.w.Node.prototype,'textContent',{get(){textReads++;throw Error('No text');}});
  const query=f.w.document.querySelectorAll.bind(f.w.document);f.w.document.querySelectorAll=((selector:string)=>{if(selector==='*')scans++;return query(selector);}) as typeof query;
  if(kind==='field-unlaid')Object.defineProperty(f.w.document.getElementById('search-destination')!,'getClientRects',{value:()=>[]});
  try{assert.deepEqual(f.hints(),{state:'sampled',destinationHint:!['field-hidden','field-unlaid','field-private','absent','wrong-shape'].includes(kind),rateHint:!kind.startsWith('rate-')});assert.equal(valueReads,0);assert.equal(textReads,0);assert.equal(scans,0);}finally{f.close();}
 }
});
test('r7 both modes enforce readyState, document and URL before and after synchronous work',async()=>{
 for(const mode of ['snapshot','hints'])for(const mutation of ['loading-before','loading-after','document-after','url-after','presentation-after']){
  const f=fixture();let state=mutation==='loading-before'?'loading':'complete',changed=false;
  Object.defineProperty(f.w.document,'readyState',{get:()=>state});const query=f.w.document.querySelectorAll.bind(f.w.document);
  f.w.document.querySelectorAll=((selector:string)=>{if(!changed){changed=true;if(mutation==='loading-after')state='loading';if(mutation==='document-after')f.w.document.documentElement.replaceWith(f.w.document.createElement('html'));if(mutation==='url-after')f.w.history.replaceState(null,'','/account');if(mutation==='presentation-after')f.w.history.replaceState(null,'',f.w.location.href+'&view=list#/0/');}return query(selector);}) as typeof query;
  try{
   if(mode==='hints')assert.equal(f.hints().state,mutation==='presentation-after'?'sampled':'context-changed');
   else{const value=await f.run();assert.equal(value.status,mutation==='presentation-after'?'ready':'site-changed');if(mutation!=='presentation-after')assert.deepEqual(value.properties,[]);}
  }finally{f.close();}
 }
});
test('r7 hints protocol is closed and context-changed cannot claim structural readiness',()=>{
 for(const v of [{state:'sampled',destinationHint:true,rateHint:false},{state:'context-changed',destinationHint:false,rateHint:false}])assert.ok(validMarriottPriceHints(v));
 for(const v of [{state:'sampled',destinationHint:true},{state:'sampled',destinationHint:null,rateHint:false},{state:'context-changed',destinationHint:true,rateHint:false},{state:'ready',destinationHint:true,rateHint:true},{state:'sampled',destinationHint:true,rateHint:true,raw:'PRIVATE'}])assert.equal(validMarriottPriceHints(v),false);
});

test('ancestor visibility changes are reflected between reads',async()=>{
 const f=fixture('<section id="shared">'+Array.from({length:20},(_,i)=>card('Hotel '+i,String(100+i)+'USD / Night')).join('')+'</section>');
 try{
  const result=await f.run();assert.equal(result.status,'ready');assert.equal(result.properties.length,20);
  const ancestor=f.w.document.getElementById('shared')!;
  ancestor.className='account';assert.equal((await f.run()).properties.length,0);
  ancestor.className='';ancestor.setAttribute('hidden','');assert.equal((await f.run()).properties.length,0);
  ancestor.removeAttribute('hidden');assert.equal((await f.run()).properties.length,20);
  assert.deepEqual(f.hints(),{state:'sampled',destinationHint:true,rateHint:true});
 }finally{f.close();}
});
test('warmed ancestors never replace each descendant rectangle check',async()=>{
 const f=fixture(card('Visible hotel')+card('Zero rectangle hotel'));
 const hidden=f.w.document.querySelectorAll('article')[1]!.querySelector('a')!;
 Object.defineProperty(hidden,'getClientRects',{value:()=>[]});
 try{const rows=(await f.run()).properties;assert.deepEqual(rows.map((row:any)=>[row.name,row.amount]),[['Visible hotel',401],['Zero rectangle hotel',null]]);}finally{f.close();}
});
test('warmed ancestor predicates retain the full 64-level depth boundary',async()=>{
 for(const count of [58,59]){
  const f=fixture('<h2>Available hotels</h2>'+'<section>'.repeat(count)+card()+'</section>'.repeat(count));
  try{const result=await f.run();assert.equal(result.status,count===58?'ready':'site-changed');assert.equal(result.properties.length,count===58?1:0);}finally{f.close();}
 }
});
