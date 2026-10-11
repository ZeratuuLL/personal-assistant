import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {performMarriottRateLanding} from '../src/hotel/providers/marriott/room-search.js';
import {marriottRateLinkHref,validMarriottRateLinkPageResult} from '../src/hotel/providers/marriott/rate-link-page.js';
import {marriottPublicPricePage} from '../src/hotel/providers/marriott/results-page.js';
import {marriottRoomPage} from '../src/hotel/providers/marriott/room-rates-page.js';
import {buildMarriottDirectResultsUrl} from '../src/hotel/providers/marriott/query.js';
import {marriottPublicPriceUrlsEquivalent} from '../src/hotel/providers/marriott/query.js';
import {emptyMarriottPublicPrices,marriottPublicPricesMatch,marriottRateLandingPath,marriottRoomObservedWindowMs,validMarriottPublicPriceRequest,validMarriottRatesPart,type MarriottPublicPriceRequest,type MarriottPublicPricePage} from '../src/hotel/providers/marriott/protocol.js';
import { HotelFlowError, MarriottDestinationFlowError, type HotelActivationPin } from '../src/hotel/runtime.js';

const query={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2};
const cashHref=buildMarriottDirectResultsUrl(query)!,cash:HotelActivationPin={documentId:'cash-doc',href:cashHref};
const rateHref='https://www.marriott.com/search/availabilityCalendar.mi?propertyCode=MIAJW&fromDate=11%2F23%2F2026&isRateCalendar=true';
const landingHref='https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAJW',otherLandingHref='https://www.marriott.com/reservation/availabilitySearch.mi?propertyCode=MIAJW';
const contextPage={state:'ready',evidence:{readyState:'complete',controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout:{totalElements:900,nativeControls:20,visibleNativeControls:12,authExcludedControls:0,openShadowHosts:0,frames:0}}};
const plain=(value:unknown)=>JSON.parse(JSON.stringify(value));
function serialize(path:string,name:string){
 const bundle=buildSync({entryPoints:[fileURLToPath(new URL(path,import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',keepNames:false,globalName:'kernel',logLevel:'silent'}),outer=vm.createContext({});
 vm.runInContext(bundle.outputFiles[0]!.text,outer);const source=vm.runInContext(`kernel.${name}.toString()`,outer) as string;assert.doesNotMatch(source,/__name|kernel\./);return source;
}
const linkSource=serialize('../src/hotel/providers/marriott/results-page.ts','marriottPublicPricePage');
const card=(name:string,links=`<a href="${rateHref.replace('MIAJW',name.replace(/\W/g,''))}">237 USD / Night</a><a href="${rateHref.replace('MIAJW',name.replace(/\W/g,''))}">View Rates</a>`,extra='')=>`<article ${extra}><div><button>${name}</button></div><div>${links}</div></article>`;
function linkPage(body:string,url=cashHref){
 const dom=new JSDOM(body,{url,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 Object.defineProperty(w.document,'readyState',{get:()=>'complete'});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});
 const fn=vm.runInContext('('+linkSource+')',dom.getInternalVMContext());
 return {w,read:(pinned=cashHref,name='JW Marriott Miami',amount=237)=>plain(fn(pinned,{mode:'rate-link',name,amount}))};
}

test('the serialized reader returns only the exact verified hotel card own View Rates link',()=>{
 const p=linkPage(card('JW Marriott Miami')+card('Miami Marriott'));
 try{
  const found:unknown=p.read();assert.ok(validMarriottRateLinkPageResult(found));if(found.outcome!=='found')throw new Error('expected verified hotel link');assert.ok(marriottRateLinkHref(found.href));assert.match(found.href,/propertyCode=JWMarriottMiami/);
  const other=p.read(cashHref,'Miami Marriott');if(other.outcome!=='found')throw new Error('expected other hotel link');assert.notEqual(other.href,found.href);
  assert.deepEqual(p.read(cashHref,'Unverified Hotel'),{outcome:'not-found'});
  // The cash comparator's presentation pairs are tolerated; any other address change is not.
  p.w.history.replaceState(null,'',cashHref+'&deviceType=desktop-web&view=list#/0/');assert.equal(p.read().outcome,'found');
  p.w.history.replaceState(null,'',cashHref.replace('numAdultsPerRoom=2','numAdultsPerRoom=1'));assert.deepEqual(p.read(),{outcome:'context-changed'});
 }finally{p.w.close();}
});
test('doubled, hidden, private, foreign or unpaired links are never followed',()=>{
 const twice=`<a href="${rateHref}">View Rates</a><a href="${rateHref}&x=2">View Rates</a>`;
 const cases:[string,string][]=[
  [card('JW Marriott Miami',twice),'ambiguous'],
  [card('JW Marriott Miami',`<a href="${rateHref}" hidden>View Rates</a>`),'not-found'],
  [card('JW Marriott Miami',undefined,'class="member-offer"'),'not-found'],
  [card('JW Marriott Miami',`<a href="https://evil.example/search/availabilityCalendar.mi">View Rates</a>`),'not-found'],
  [card('JW Marriott Miami',`<a href="/reservation/rateListMenu.mi">View Rates</a>`),'not-found'],
  [card('JW Marriott Miami')+card('JW Marriott Miami'),'not-found'],
  [`<div><button>JW Marriott Miami</button><button>Miami Marriott</button><a href="${rateHref}">View Rates</a></div>`,'not-found']];
 for(const [body,outcome] of cases){const p=linkPage(body);try{assert.deepEqual(p.read(),{outcome},body);}finally{p.w.close();}}
 const p=linkPage(card('JW Marriott Miami'));try{for(const amount of [0,-1,NaN,Infinity,100001,'237' as any])assert.deepEqual(p.read(cashHref,'JW Marriott Miami',amount),{outcome:'context-changed'},String(amount));}finally{p.w.close();}
 for(const value of [{outcome:'found',href:'https://www.marriott.com/reservation/x'},{outcome:'found',href:'https://user:pw@www.marriott.com/search/availabilityCalendar.mi'},{outcome:'not-found',href:rateHref},{outcome:'found'},{outcome:'other'}])assert.equal(validMarriottRateLinkPageResult(value),false,JSON.stringify(value));
});
test('the verified nightly price anchor is the card rate link when View Rates is missing or unusable',()=>{
 const jw=rateHref.replace('MIAJW','JWMarriottMiami'),price=(label='237 USD / Night',target=jw,attrs='')=>`<a href="${target}" ${attrs}>${label}</a>`;
 const cases:[string,{outcome:string;href?:string}][]=[
  // No View Rates anchor, an unlabeled one, or one with a non-exact label: the verified price anchor alone.
  [card('JW Marriott Miami',price()),{outcome:'found',href:jw}],
  [card('JW Marriott Miami',price()+`<a href="${jw}" aria-label=" "></a>`),{outcome:'found',href:jw}],
  [card('JW Marriott Miami',price()+`<a href="${jw}">View Rates for JW Marriott Miami</a>`),{outcome:'found',href:jw}],
  [card('JW Marriott Miami',price('237.00 USD / Night')),{outcome:'found',href:jw}],
  // Identical hrefs on one card are one destination.
  [card('JW Marriott Miami',price()+price()+`<a href="${jw}">View Rates</a>`),{outcome:'found',href:jw}],
  // Only the requested card, never a neighboring hotel's anchor of the same price.
  [card('Miami Marriott',price('237 USD / Night',rateHref.replace('MIAJW','MiamiMarriott')))+card('JW Marriott Miami',price()),{outcome:'found',href:jw}],
  [card('Miami Marriott',price('237 USD / Night',rateHref.replace('MIAJW','MiamiMarriott')))+card('JW Marriott Miami',''),{outcome:'not-found'}],
  // A price that is not the verified amount, currency or nightly basis is not a rate link.
  [card('JW Marriott Miami',price('238 USD / Night')),{outcome:'not-found'}],
  [card('JW Marriott Miami',price('237 EUR / Night')),{outcome:'not-found'}],
  [card('JW Marriott Miami',price('237 USD')),{outcome:'not-found'}],
  [card('JW Marriott Miami',price('from 237 USD / Night')),{outcome:'not-found'}],
  // Distinct price destinations without View Rates stay ambiguous; View Rates takes precedence.
  [card('JW Marriott Miami',price()+price('237 USD / Night',jw+'&x=2')),{outcome:'ambiguous'}],
  [card('JW Marriott Miami',price()+`<a href="${jw}&x=2">View Rates</a>`),{outcome:'found',href:jw+'&x=2'}],
  [card('JW Marriott Miami',price()+`<a href="${jw}&x=2">View Rates</a><a href="${jw}&x=3">View Rates</a>`),{outcome:'ambiguous'}],
  [card('Miami Marriott',`<a href="${rateHref}&other=1">View Rates</a>`)+card('JW Marriott Miami',price()),{outcome:'found',href:jw}],
  [card('JW Marriott Miami',price()+`<a href="${jw}&x=2" hidden>View Rates</a>`),{outcome:'found',href:jw}],
  [card('JW Marriott Miami',price()+`<span class="account"><a href="${jw}&x=2">View Rates</a></span>`),{outcome:'found',href:jw}],
  // Hidden, private, foreign or non-calendar price anchors are never followed.
  [card('JW Marriott Miami',price('237 USD / Night',jw,'hidden')),{outcome:'not-found'}],
  [card('JW Marriott Miami',price('237 USD / Night',jw,'aria-hidden="true"')),{outcome:'not-found'}],
  [card('JW Marriott Miami',price(),'class="member-offer"'),{outcome:'not-found'}],
  [card('JW Marriott Miami',price('237 USD / Night',jw,'data-testid="recent-stays"')),{outcome:'not-found'}],
  [card('JW Marriott Miami',price('237 USD / Night','https://evil.example/search/availabilityCalendar.mi')),{outcome:'not-found'}],
  [card('JW Marriott Miami',price('237 USD / Night','/reservation/rateListMenu.mi')),{outcome:'not-found'}],
  [`<div><button>JW Marriott Miami</button><button>Miami Marriott</button>${price()}</div>`,{outcome:'not-found'}]];
 for(const [body,expected] of cases){const p=linkPage(body);try{assert.deepEqual(p.read(),expected,body);}finally{p.w.close();}}
 const cents=linkPage(card('JW Marriott Miami',price('1,237.50 USD / Night')));
 try{assert.deepEqual(cents.read(cashHref,'JW Marriott Miami',1237.5),{outcome:'found',href:jw});assert.deepEqual(cents.read(cashHref,'JW Marriott Miami',1237),{outcome:'not-found'});}finally{cents.w.close();}
});

// Scripted tabs: the cash document until the one navigation, then the queued landing documents.
// The default landing is a reservation page other than the room page, so no room step runs.
function step(options:{read?:any;navigate?:Error;landing?:(HotelActivationPin|null|Error)[];room?:(mode:string,deadline:number)=>unknown}={}){
 const calls:string[]=[],navigations:string[]=[],captures:{pin:HotelActivationPin;rateLanding:unknown}[]=[];let navigated=false;const landing=[...(options.landing??[{documentId:'landing-doc',href:otherLandingHref}])];
 const api:any={scripting:{executeScript:async(o:any)=>{
  if(o.func===marriottRoomPage){
   const pin=landing[0] as HotelActivationPin;assert.deepEqual(o.target.documentIds,[pin.documentId]);assert.deepEqual(o.args.slice(0,3),[pin.href,{checkIn:query.checkIn,checkOut:query.checkOut,adults:2},'JW Marriott Miami']);
   calls.push('room:'+o.args[3].mode);return [{documentId:pin.documentId,result:options.room?options.room(o.args[3].mode,o.args[3].deadline):{outcome:'header-mismatch'}}];
  }
  assert.equal(o.func,marriottPublicPricePage);assert.deepEqual(o.target.documentIds,[cash.documentId]);assert.deepEqual(o.args,[cash.href,{mode:'rate-link',name:'JW Marriott Miami',amount:237}]);calls.push('link');
  return [{documentId:cash.documentId,result:options.read??{outcome:'found',href:rateHref}}];
 }}};
 const tabs:any={
  marriottDestinationDocument:async(_id:number,expected?:HotelActivationPin,{sameUrl=(a:string,b:string)=>a===b}={})=>{
   if(!navigated){if(expected&&(expected.documentId!==cash.documentId||!sameUrl(expected.href,cash.href)))throw new HotelFlowError('site-changed');return cash;}
   const next=landing.length>1?landing.shift()!:landing[0]!;if(next instanceof Error)throw next;return next;
  },
  marriottRateNavigation:async(_id:number,pin:HotelActivationPin,href:string)=>{calls.push('navigate');navigations.push(href);assert.equal(pin,cash);if(options.navigate)throw options.navigate;navigated=true;},
  marriottFailureContext:async(_id:number,pin:HotelActivationPin,_deadline:number,_sameUrl:unknown,rateLanding:unknown)=>{calls.push('capture');captures.push({pin,rateLanding});return {status:'captured',page:contextPage};}};
 return {api,tabs,calls,navigations,captures};
}
const run=(s:ReturnType<typeof step>,end=Date.now()+30000,signal=new AbortController().signal)=>performMarriottRateLanding(s.tabs,s.api,7,cash,'JW Marriott Miami',237,query,end,signal);

test('rate-link reader recognizes a cash hotel name supplied by title',()=>{
 const p=linkPage(card('JW Marriott Miami'));
 try{const name=p.w.document.querySelector('button')!;name.setAttribute('aria-label',' ');name.setAttribute('title','JW Marriott Miami');name.textContent='';assert.equal(p.read().outcome,'found');}
 finally{p.w.close();}
});
test('rate-link accessible labels retain their raw 256-character bound',()=>{
 for(const length of [160,256,257]){
  const label='237 USD / Night'.padStart(length,' '),p=linkPage(card('JW Marriott Miami',`<a href="${rateHref}" aria-label="${label}">237 USD / Night</a>`));
  try{assert.deepEqual(p.read(),length<=256?{outcome:'found',href:rateHref}:{outcome:'not-found'});}finally{p.w.close();}
 }
});
test('one exact site-link navigation reaches a settled landing that is captured read-only, never exposing the link',async()=>{
 const s=step(),part=await run(s);
 assert.deepEqual(part,{status:'unverified',reason:'reader-pending',landing:{pathClass:'reservation'}});
 assert.deepEqual(s.calls,['link','navigate']);assert.deepEqual(s.navigations,[rateHref]);
 assert.deepEqual(s.captures,[]);
 assert.ok(validMarriottRatesPart(part));assert.doesNotMatch(JSON.stringify(part),/propertyCode|MIAJW|https?:/);
});
test('downstream guest and payment pages are never captured',async()=>{
 for(const path of ['/reservation/guestInfo.mi','/reservation/payment.mi','/checkout/rooms.mi','/reservation/review.mi']){
  const s=step({landing:[{documentId:'downstream-doc',href:'https://www.marriott.com'+path}]});
  assert.equal((await run(s)).reason,'landing-unverified');assert.deepEqual(s.calls,['link','navigate']);
 }
});
test('a missing, doubled or changed link never navigates; navigation failure is finite and never repeated',async()=>{
 for(const [read,reason] of [[{outcome:'not-found'},'link-not-found'],[{outcome:'ambiguous'},'link-ambiguous'],[{outcome:'context-changed'},'context-changed'],[{outcome:'found',href:'https://www.marriott.com/reservation/x'},'context-changed']] as const){
  const s=step({read});assert.deepEqual(await run(s),{status:'unverified',reason,landing:null},reason);assert.deepEqual(s.calls,['link'],reason);
 }
 const failed=step({navigate:Error('PRIVATE tab error')});assert.deepEqual(await run(failed),{status:'unverified',reason:'navigation-unverified',landing:null});assert.deepEqual(failed.calls,['link','navigate']);
});
test('a foreign, sign-in, unsettled or absent landing is finite, uncaptured, and the budget is never extended',async()=>{
 const foreign=step({landing:[new MarriottDestinationFlowError({stage:'initial-pin',reason:'origin-mismatch'})]});
 assert.deepEqual(await run(foreign),{status:'unverified',reason:'foreign-landing',landing:null});assert.deepEqual(foreign.calls,['link','navigate']);
 const signIn=step({landing:[{documentId:'login-doc',href:'https://www.marriott.com/sign-in.mi'}]});
 assert.deepEqual(await run(signIn),{status:'unverified',reason:'sign-in-landing',landing:{pathClass:'sign-in'}});assert.equal(signIn.calls.includes('capture'),false);
 // A landing that keeps changing never settles; the tab staying on cash is no navigation.
 let n=0;const moving=step({landing:Array.from({length:40},()=>({documentId:'doc-'+n++,href:landingHref}))});
 const started=Date.now(),end=started+1200;assert.deepEqual(await run(moving,end),{status:'unverified',reason:'landing-unverified',landing:null});assert.ok(Date.now()-started<2500);
 const stays=step({landing:[cash]});assert.deepEqual(await run(stays,Date.now()+1200),{status:'unverified',reason:'no-navigation',landing:null});
 assert.equal(moving.calls.filter(call=>call==='navigate').length,1);assert.equal(stays.calls.filter(call=>call==='navigate').length,1);
});
// The public room page: scripted room-page results per mode.
const roomPin={documentId:'room-doc',href:landingHref},rows=['Deluxe King','Hide Rates','Rate A','USD 100 total'];
function roomScript(o:{taxes?:boolean;sticky?:boolean;expand?:unknown;inspect?:unknown}={}){
 let taxes=o.taxes??false;
 return (mode:string,deadline:number)=>{
  if(mode==='inspect')return o.inspect??{outcome:'ready',taxes};
  if(mode==='show-taxes'){if(!o.sticky)taxes=true;return {outcome:'issued'};}
  assert.equal(mode,'expand');assert.ok(Number.isSafeInteger(deadline)&&deadline>Date.now()&&deadline<=Date.now()+8000);
  return o.expand??{outcome:'rows',change:'changed',room:'Deluxe King',rows,omitted:1};
 };
}
test('room step waits for document completion without repeating tax or expand actions',async()=>{
 let pending=2;const ready=roomScript(),s=step({landing:[roomPin],room:(mode,deadline)=>mode==='inspect'&&pending-->0?{outcome:'document-loading'}:ready(mode,deadline)});
 const out=await run(s);assert.equal(out.reason,'rates-unparsed');
 assert.equal(s.calls.filter(c=>c==='room:show-taxes').length,1);
 assert.equal(s.calls.filter(c=>c==='room:expand').length,1);
 assert.equal(s.calls.filter(c=>c==='room:inspect').length,6);
});
test('a persistently loading room stays bounded and performs no actions',async()=>{
 const s=step({landing:[roomPin],room:()=>({outcome:'document-loading'})}),started=Date.now();
 const out=await run(s,started+1200);assert.equal(out.reason,'reader-pending');
 assert.ok(Date.now()-started<2500);assert.ok(s.calls.includes('room:inspect'));
 assert.ok(!s.calls.some(c=>c==='room:show-taxes'||c==='room:expand'));
});
test('a changed room context while loading stops instead of retrying it',async()=>{
 let reads=0;const s=step({landing:[roomPin],room:()=>({outcome:++reads===1?'document-loading':'context-changed'})});
 const out=await run(s);assert.equal(out.reason,'context-changed');assert.equal(reads,2);
 assert.ok(!s.calls.some(c=>c==='room:show-taxes'||c==='room:expand'));
});
test('cancellation during room loading does not issue an action',async()=>{
 const controller=new AbortController(),s=step({landing:[roomPin],room:()=>{controller.abort();return {outcome:'document-loading'};}});
 await assert.rejects(run(s,Date.now()+5000,controller.signal));
 assert.ok(!s.calls.some(c=>c==='room:show-taxes'||c==='room:expand'));
});
test('room step: verified header, one tax click, then one expand injection returns the selected card as unparsed evidence',async()=>{
 const before=Date.now(),s=step({landing:[roomPin],room:roomScript()}),part=await run(s);
 const stamp=part.room?.observedAt;assert.ok(Number.isSafeInteger(stamp)&&stamp!>=before&&stamp!<=Date.now(),'room read stamped after the expand injection, never in the future');
 assert.deepEqual(part,{status:'unverified',reason:'rates-unparsed',landing:{pathClass:'reservation'},room:{name:'Deluxe King',taxes:'shown',year:'cash-search',change:'changed',rows,omitted:1,observedAt:stamp}});
 assert.deepEqual(s.calls,['link','navigate','room:inspect','room:inspect','room:show-taxes','room:inspect','room:inspect','room:expand']);
 assert.ok(validMarriottRatesPart(part));assert.deepEqual(s.navigations,[rateHref]);
 // Already shown taxes are never clicked; a nameless card claims no room name.
 const shown=step({landing:[roomPin],room:roomScript({taxes:true,expand:{outcome:'rows',change:'changed',room:null,rows,omitted:1}})}),nameless=await run(shown);
 assert.equal(shown.calls.includes('room:show-taxes'),false);assert.deepEqual(nameless.room,{name:null,taxes:'shown',year:'cash-search',change:'changed',rows,omitted:1,observedAt:nameless.room!.observedAt});assert.ok(validMarriottRatesPart(nameless));
 // Unchanged or unstable card text stays evidence on expand-unverified, never rates-unparsed.
 for(const change of ['unchanged','unstable'] as const){
  const quiet=step({landing:[roomPin],room:roomScript({taxes:true,expand:{outcome:'rows',change,room:null,rows,omitted:0}})}),out=await run(quiet);
  assert.equal(out.reason,'expand-unverified');assert.equal(out.room?.change,change);assert.ok(validMarriottRatesPart(out));
 }
});
test('room step stops with a finite reason and never repeats an action',async()=>{
 const cases:[Parameters<typeof roomScript>[0],string][]=[
  [{inspect:{outcome:'header-mismatch'}},'header-mismatch'],
  [{inspect:{outcome:'points-mode-active'}},'points-mode-active'],
  [{inspect:{outcome:'controls-unverified'}},'controls-unverified'],
  [{sticky:true},'tax-toggle-unverified'],
  [{taxes:true,expand:{outcome:'room-missing'}},'room-missing'],
  [{taxes:true,expand:{outcome:'room-replaced'}},'room-replaced'],
  [{taxes:true,expand:{outcome:'taxes-hidden'}},'tax-toggle-unverified'],
  [{taxes:true,expand:{outcome:'header-mismatch'}},'header-mismatch'],
  [{taxes:true,expand:{outcome:'rows',change:'changed',room:'Deluxe King',rows,omitted:0,cashTotal:100}},'context-changed']];
 for(const [script,reason] of cases){
  const s=step({landing:[roomPin],room:roomScript(script)}),part=await run(s,Date.now()+6000);
  assert.equal(part.reason,reason,JSON.stringify(script));assert.equal(Object.hasOwn(part,'room'),false);assert.ok(validMarriottRatesPart(part));assert.ok(s.calls.filter(c=>c==='room:expand').length===(script?.expand?1:0));
  assert.ok(s.calls.filter(c=>c==='room:show-taxes').length<=1);assert.ok(s.calls.filter(c=>c==='room:expand').length<=1);
  if(script?.inspect&&['header-mismatch','points-mode-active','controls-unverified'].includes(reason))assert.ok(!s.calls.some(c=>c==='room:show-taxes'||c==='room:expand'));
 }
 // A changed room document stops at once.
 const changed=step({landing:[roomPin],room:roomScript({inspect:{outcome:'context-changed'}})});
 const changedPart=await run(changed);assert.equal(changedPart.reason,'context-changed');assert.ok(validMarriottRatesPart(changedPart));assert.equal(changedPart.landing,null);assert.deepEqual(changed.calls.filter(c=>c.startsWith('room:')),['room:inspect']);
 // A room pin that no longer matches the settled landing stops before any page read.
 const moved=step({landing:[roomPin],room:roomScript({taxes:true})});
 const pinned=moved.tabs.marriottDestinationDocument;let pins=0;
 moved.tabs.marriottDestinationDocument=async(...args:any[])=>{const pin=await pinned(...args);return args[2]?.stage==='final-pin'&&args[1]?.documentId==='room-doc'&&++pins>2?{...pin,href:landingHref+'&changed=1'}:pin;};
 const movedPart=await run(moved);assert.equal(movedPart.reason,'context-changed');assert.ok(validMarriottRatesPart(movedPart));assert.equal(moved.calls.includes('room:expand'),false);
 // The pin is checked again after the awaited expand injection: a moved page discards the card text.
 const after=step({landing:[roomPin],room:roomScript({taxes:true})});
 const original=after.tabs.marriottDestinationDocument;
 after.tabs.marriottDestinationDocument=async(...args:any[])=>{const pin=await original(...args);return args[2]?.stage==='final-pin'&&args[1]?.documentId==='room-doc'&&after.calls.includes('room:expand')?{...pin,documentId:'other-doc'}:pin;};
 const afterPart=await run(after);assert.equal(afterPart.reason,'context-changed');assert.equal(Object.hasOwn(afterPart,'room'),false);assert.equal(after.calls.filter(c=>c==='room:expand').length,1);
});
test('protocol: room evidence rides on rates-unparsed (changed) or expand-unverified (unchanged/unstable) only and is closed',()=>{
 const base={status:'unverified',reason:'rates-unparsed',landing:{pathClass:'reservation'}},room={name:'Deluxe King',taxes:'shown',year:'cash-search',change:'changed',rows:['a'],omitted:0,observedAt:Date.now()-1000};
 assert.equal(validMarriottRatesPart({...base,room}),true);
 // The v25 stamp is required, a safe positive integer, and never in the future.
 const {observedAt:_stamp,...unstamped}=room;
 for(const observedAt of [undefined,0,-1,1.5,'1',Date.now()+60000])assert.equal(validMarriottRatesPart({...base,room:observedAt===undefined?unstamped:{...room,observedAt}}),false,String(observedAt));assert.equal(validMarriottRatesPart({...base,room:{...room,name:null}}),true);
 assert.equal(validMarriottRatesPart({...base,reason:'expand-unverified',room:{...room,change:'unchanged'}}),true);assert.equal(validMarriottRatesPart({...base,reason:'expand-unverified'}),true);
 for(const bad of [base,{...base,reason:'reader-pending',room},{...base,reason:'room-replaced',room},{...base,room:{...room,change:'unchanged'}},{...base,reason:'expand-unverified',room},{...base,room:{...room,name:''}},{...base,room:{...room,selection:'paired'}},{...base,room:{...room,taxes:'hidden'}},{...base,room:{...room,year:'page'}},{...base,room:{...room,cashTotal:1}},{...base,landing:null,room}])
  assert.equal(validMarriottRatesPart(bad),false,JSON.stringify(bad));
});
test('cancellation is the only error the rate landing step throws',async()=>{
 const controller=new AbortController();controller.abort();await assert.rejects(run(step({navigate:new HotelFlowError('cancelled')}),Date.now()+30000,controller.signal));
});
test('protocol: rates ride on either action without points, need ready cash, and expose only finite landing classes',()=>{
 const direct:MarriottPublicPriceRequest={source:'marriott',profile:'personal',action:'search-public-prices-direct-v1',query,maxDistanceKm:48.28032,name:null,brand:null,rates:true};
 assert.equal(validMarriottPublicPriceRequest(direct),true);
 // v29: the home-form action also carries rates (and room points with them).
 const home={...direct,action:'search-public-prices-v1' as const};
 assert.equal(validMarriottPublicPriceRequest(home),true);assert.equal(validMarriottPublicPriceRequest({...home,roomPoints:true}),true);
 for(const bad of [{...direct,rates:false},{...direct,points:true},{...home,points:true},{...home,rates:false}])assert.equal(validMarriottPublicPriceRequest(bad),false,JSON.stringify(bad));
 // Card points stay direct-only.
 const {rates:_homeRates,...homeNoRates}=home;assert.equal(validMarriottPublicPriceRequest({...homeNoRates,points:true}),false);
 // v26 room points: only with rates, never with old card points, never false.
 const {rates:_rates,...noRates}=direct;
 assert.equal(validMarriottPublicPriceRequest({...direct,roomPoints:true}),true);
 for(const bad of [{...noRates,roomPoints:true},{...direct,roomPoints:true,points:true},{...direct,roomPoints:false},{...noRates,action:'search-public-prices-v1',roomPoints:true},{...noRates,points:true,roomPoints:true},{...home,roomPoints:true,points:true}])assert.equal(validMarriottPublicPriceRequest(bad),false,JSON.stringify(bad));
 // A home-form result is a v1 kind: rates and room points need its ready cash too.
 const homeEmpty=emptyMarriottPublicPrices({...home,roomPoints:true},'timeout');
 assert.equal(homeEmpty.kind,'marriott-public-prices-v1');assert.deepEqual(homeEmpty.details,[]);
 assert.equal(marriottPublicPricesMatch(homeEmpty,{...home,roomPoints:true}),true);assert.equal(marriottPublicPricesMatch(homeEmpty,{...direct,roomPoints:true}),false);
 const pointsEmpty=emptyMarriottPublicPrices({...direct,roomPoints:true},'timeout');assert.deepEqual(pointsEmpty.details,[]);
 assert.equal(marriottPublicPricesMatch(pointsEmpty,{...direct,roomPoints:true}),true);assert.equal(marriottPublicPricesMatch(pointsEmpty,direct),false);assert.equal(marriottPublicPricesMatch(emptyMarriottPublicPrices(direct,'timeout'),{...direct,roomPoints:true}),false);
 const empty=emptyMarriottPublicPrices(direct,'timeout');assert.equal(marriottPublicPricesMatch(empty,direct),true);
 assert.equal(marriottPublicPricesMatch({...empty,rates:{status:'unverified',reason:'link-not-found',landing:null}},direct),false);
 const page:MarriottPublicPricePage={status:'ready',destinationProof:'verified',ratesParsed:true,readiness:{destination:'visible',destinationHint:null,rateHint:null,wait:'not-needed',waitMs:0,passes:1},properties:[{name:'JW Marriott Miami',amount:237,reference:'https://www.marriott.com/search/availabilityCalendar.mi',propertyCode:'MIAMJ',distanceKm:1.609344,sourcePage:1}],failures:[],candidateCount:1,propertyCount:1,pagination:{from:1,to:1,total:1,page:1,terminal:true,firstDistanceKm:1.609344,lastDistanceKm:1.609344},coverage:{catalog:{hotels:1,matching:1,withinDistance:1,distanceUnknown:0,extent:'provider-pagination',stopReason:'completed'},catalogPrices:{priced:1},maxDistanceKm:48.28032},observedAt:Date.now()};
 const ready={...emptyMarriottPublicPrices(direct,'ready'),page,attempts:{attempted:1,noVerifiedPrice:1,failed:0,stopReason:'completed' as const},details:[{propertyCode:'MIAMJ',rates:{status:'unverified' as const,reason:'reader-pending' as const,landing:{pathClass:'reservation' as const}}}]};
 assert.equal(marriottPublicPricesMatch(ready,direct),true);assert.equal(marriottPublicPricesMatch({...ready,details:[{propertyCode:'MIAMJ',rates:{...ready.details[0]!.rates,reason:'cash-not-ready'}}]},direct),false);
 const missingPage={...page,properties:[{...page.properties[0]!,amount:null,reference:null}],coverage:{...page.coverage,catalogPrices:{priced:0}}};
 const missing={...ready,page:missingPage,details:[{propertyCode:'MIAMJ',rates:{status:'unverified' as const,reason:'catalog-price-missing' as const,landing:null}}]};
 assert.equal(marriottPublicPricesMatch(missing,direct),true);
 assert.equal(marriottPublicPricesMatch({...ready,details:missing.details},direct),false);
 assert.equal(marriottPublicPricesMatch({...missing,details:ready.details},direct),false);
 // The same rates part on a ready home-form result (its resolved destination is required).
 const homeReady={...ready,kind:'marriott-public-prices-v1' as const,resolvedDestination:'Miami, FL, USA'};
 assert.equal(marriottPublicPricesMatch(homeReady,home),true);assert.equal(marriottPublicPricesMatch({...homeReady,resolvedDestination:null},home),false);
 // The room stamp falls after the cash page read and within one request window.
 const baseRates=ready.details[0]!.rates,cashAt=Date.now()-60000,stamped=(observedAt:number)=>({...ready,page:{...page,observedAt:cashAt},details:[{propertyCode:'MIAMJ',rates:{...baseRates,reason:'rates-unparsed' as const,room:{name:'Guest room, 2 Double',taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:['a'],omitted:0,observedAt}}}]});
 assert.equal(marriottPublicPricesMatch(stamped(cashAt+30000),direct),true);
 for(const observedAt of [cashAt-1,cashAt-60000])assert.equal(marriottPublicPricesMatch(stamped(observedAt),direct),false,String(observedAt));
 assert.equal(marriottPublicPricesMatch({...stamped(cashAt+30000),page:{...page,observedAt:cashAt-marriottRoomObservedWindowMs-1}},direct),false);
 for(const rates of [{...baseRates,landing:null},{...baseRates,landing:{pathClass:'sign-in'}},{...baseRates,reason:'link-not-found'},{...baseRates,landing:{pathClass:'reservation',href:landingHref}},{...baseRates,status:'captured'}])
  assert.equal(validMarriottRatesPart(rates),false,JSON.stringify(rates));
 assert.equal(validMarriottRatesPart({status:'unverified',reason:'reader-pending',landing:{pathClass:'availability-calendar'}}),true);
 assert.deepEqual([rateHref,landingHref,'https://www.marriott.com/en-us/hotels/miajw-jw-marriott-miami/overview/',cashHref,'https://www.marriott.com/search/default.mi','https://www.marriott.com/sign-in.mi','https://www.marriott.com/x','not a url'].map(marriottRateLandingPath),['availability-calendar','reservation','property','search-results','search','sign-in','other','other']);
 assert.ok(marriottPublicPriceUrlsEquivalent(cashHref,cashHref));
});

test('room stability resets after a loading read and never combines matching payloads across documents', async () => {
 const ready=roomScript({taxes:true});let inspections=0;
 const s=step({landing:[roomPin],room:(mode,deadline)=>mode==='inspect'&&++inspections===2?{outcome:'document-loading'}:ready(mode,deadline)});
 assert.equal((await run(s)).reason,'rates-unparsed');
 assert.equal(inspections,4);assert.equal(s.calls.filter(call=>call==='room:expand').length,1);
 for(const change of ['reply','after'] as const){
  const changed=step({landing:[roomPin],room:roomScript({taxes:true})});
  if(change==='reply'){
   const execute=changed.api.scripting.executeScript;
   changed.api.scripting.executeScript=async(options:any)=>{const rows=await execute(options);return options.func===marriottRoomPage?rows.map((row:any)=>({...row,documentId:'other-room'})):rows;};
  }else{
   const pin=changed.tabs.marriottDestinationDocument;
   changed.tabs.marriottDestinationDocument=async(...args:any[])=>{const value=await pin(...args);return args[1]?.documentId===roomPin.documentId&&changed.calls.includes('room:inspect')?{...value,documentId:'other-room'}:value;};
  }
  assert.equal((await run(changed)).reason,'context-changed');
  assert.deepEqual(changed.calls.filter(call=>call.startsWith('room:')),['room:inspect']);
 }
});
