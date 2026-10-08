import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { serializeHotelPage } from './fixtures/hotel-page.js';
import {JSDOM} from 'jsdom';
import {validMarriottRoomRatesPageResult,type MarriottRoomRatesMode} from '../src/hotel/providers/marriott/room-rates-page.js';

// Synthetic regression fixtures shaped like the observed public room page controls;
// rate rows here are invented test text, not Marriott labels.
const href='https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAJW';
const query={checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},hotel='JW Marriott Miami';
const source=serializeHotelPage(new URL('../src/hotel/providers/marriott/room-rates-page.ts',import.meta.url),'marriottRoomPage');
assert.doesNotMatch(source,/__name|kernel\./);
const card=(room:string,extra='',button='<button type="button" data-testid="rate-button">View Rates</button>')=>`<li><div class="room-card"><h3>${room}</h3><div class="actions">${button}</div><p>${room} text</p>${extra}</div></li>`;
const header=(o:{taxId?:string;points?:boolean;taxes?:boolean}={})=>`<h1>${hotel}</h1>
 <button type="button">Stay Dates <span>(3 NIGHTS)Mon, Nov 23Thu, Nov 26</span></button><button type="button" id="guests">1 Room, 2 Guests</button>
 <input type="checkbox" role="checkbox" name="useRewardsPoints" id="50be2980"${o.points?' checked':''}>
 <input type="checkbox" id="${o.taxId??'Showwithtaxesandfees'}" data-testid="showFullPrice"${o.taxes===false?'':' checked'}><label for="${o.taxId??'Showwithtaxesandfees'}">Show with taxes and fees</label>`;
const rooms=(first=card('Deluxe King'),second=card('Two Queens','<p>USD 999 total</p>'))=>`<h2>Select a Room and Rate</h2><ul>${first}${second}</ul>`;
function page(body:string){
 const dom=new JSDOM(`<main>${body}</main>`,{url:href,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 Object.defineProperty(w.document,'readyState',{get:()=>'complete',configurable:true});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 const fn=vm.runInContext('('+source+')',dom.getInternalVMContext());
 const call=async(mode:MarriottRoomRatesMode,o:{q?:typeof query;ms?:number}={})=>{const value=JSON.parse(JSON.stringify(await fn(href,o.q??query,hotel,{kind:'cash',mode,deadline:mode==='expand'?Date.now()+(o.ms??1200):0})));assert.ok(validMarriottRoomRatesPageResult(value,mode),JSON.stringify(value));return value;};
 const clicks:string[]=[];
 // Each room button records its click and then runs the fixture's page reaction.
 const onExpand=(react:(button:Element)=>void)=>{for(const b of w.document.querySelectorAll('[data-testid=rate-button]'))b.addEventListener('click',()=>{clicks.push(b.closest('.room-card')?.querySelector('h3')?.textContent??'?');react(b);});};
 return {w,d:w.document,call,clicks,onExpand};
}
const cardOf=(b:Element)=>b.closest('.room-card')!;

test('loading is retryable only for a read-only inspection of the same room URL',async()=>{
 const p=page(header({taxes:false})+rooms());let state='interactive';
 try{
  Object.defineProperty(p.d,'readyState',{get:()=>state});p.onExpand(()=>{});
  assert.deepEqual(await p.call('inspect'),{outcome:'document-loading'});
  for(const mode of ['show-taxes','expand'] as const)assert.deepEqual(await p.call(mode),{outcome:'context-changed'});
  assert.equal((p.d.getElementById('Showwithtaxesandfees') as HTMLInputElement).checked,false);assert.deepEqual(p.clicks,[]);
  state='complete';assert.deepEqual(await p.call('inspect'),{outcome:'ready',taxes:false});
  state='interactive';p.w.history.replaceState(null,'',href+'&changed=1');
  assert.deepEqual(await p.call('inspect'),{outcome:'context-changed'});
  assert.equal(validMarriottRoomRatesPageResult({outcome:'document-loading'},'expand'),false);
  assert.equal(validMarriottRoomRatesPageResult({outcome:'document-loading',extra:true},'inspect'),false);
 }finally{p.w.close();}
});

test('taxes are shown with one click only when unchecked; expand needs shown taxes and never clicks first',async()=>{
 const p=page(header({taxes:false})+rooms());
 try{
  p.onExpand(()=>{});
  assert.deepEqual(await p.call('inspect'),{outcome:'ready',taxes:false});
  assert.deepEqual(await p.call('expand'),{outcome:'taxes-hidden'});assert.deepEqual(p.clicks,[]);
  assert.deepEqual(await p.call('show-taxes'),{outcome:'issued'});assert.equal((p.d.getElementById('Showwithtaxesandfees') as HTMLInputElement).checked,true);
  assert.deepEqual(await p.call('show-taxes'),{outcome:'not-needed'});assert.deepEqual(await p.call('inspect'),{outcome:'ready',taxes:true});
 }finally{p.w.close();}
});
test('in-place expansion with the same row count but changed text is read from the selected card only',async()=>{
 const p=page(header()+rooms());
 try{
  let selects=0;p.d.addEventListener('click',e=>{if((e.target as Element).classList?.contains('select'))selects++;});
  // Before: heading, button, room text (3 rows); after: heading and two new rows (3 rows).
  p.onExpand(b=>{const room=cardOf(b);b.remove();room.querySelector('p')!.innerHTML='<span>USD 100 total</span><button type="button" class="select">Select</button>';});
  const out=await p.call('expand');assert.ok(out.outcome==='rows');
  assert.deepEqual(out,{outcome:'rows',change:'changed',room:'Deluxe King',rows:['Deluxe King','USD 100 total','Select'],omitted:0});
  assert.deepEqual(p.clicks,['Deluxe King']);assert.equal(selects,0);assert.doesNotMatch(JSON.stringify(out),/Two Queens|999/);
 }finally{p.w.close();}
});
test('a relabel-only button change is changed card text, never a price, and a static card times out unchanged',async()=>{
 const p=page(header()+rooms());
 try{
  p.onExpand(b=>{b.textContent='Hide Rates';});
  const out=await p.call('expand');assert.ok(out.outcome==='rows');assert.deepEqual(out,{outcome:'rows',change:'changed',room:'Deluxe King',rows:['Deluxe King','Hide Rates','Deluxe King text'],omitted:0});
  assert.deepEqual(Object.keys(out).sort(),['change','omitted','outcome','room','rows']);
 }finally{p.w.close();}
 const still=page(header()+rooms());
 try{still.onExpand(()=>{});const out=await still.call('expand',{ms:700});assert.ok(out.outcome==='rows');assert.equal(out.change,'unchanged');assert.deepEqual(out.rows,['Deluxe King','View Rates','Deluxe King text']);assert.deepEqual(still.clicks,['Deluxe King']);}
 finally{still.w.close();}
});
test('a hidden mobile copy of the room buttons does not shrink the visible card',async()=>{
 const p=page(header()+rooms()+'<div class="mobile" style="display:none"><button type="button" data-testid="rate-button">View Rates</button><button type="button" data-testid="rate-button">View Rates</button></div>');
 try{p.onExpand(b=>{cardOf(b).insertAdjacentHTML('beforeend','<p>Rate A</p>');});const out=await p.call('expand');assert.ok(out.outcome==='rows');assert.equal(out.room,'Deluxe King');assert.ok(out.rows.includes('Rate A'));assert.ok(!out.rows.includes('Two Queens'));}
 finally{p.w.close();}
});
test('a replaced card is found again only by its unique heading; otherwise room-replaced',async()=>{
 const p=page(header()+rooms());
 try{
  p.onExpand(b=>{const li=b.closest('li')!,next=p.d.createElement('li');next.innerHTML='<div class="room-card"><h3>Deluxe King</h3><p>Rate A</p><p>USD 100 total</p></div>';li.replaceWith(next);});
  const out=await p.call('expand');assert.ok(out.outcome==='rows');assert.deepEqual(out,{outcome:'rows',change:'changed',room:'Deluxe King',rows:['Deluxe King','Rate A','USD 100 total'],omitted:0});
 }finally{p.w.close();}
 // Without a room heading the replaced card is not provable; it never grows to all rooms.
 const nameless=page(header()+rooms('<li><div class="room-card"><div class="actions"><button type="button" data-testid="rate-button">View Rates</button></div><p>Room text</p></div></li>'));
 try{nameless.onExpand(b=>{b.closest('li')!.replaceWith(nameless.d.createElement('li'));});assert.deepEqual(await nameless.call('expand'),{outcome:'room-replaced'});}
 finally{nameless.w.close();}
});
test('newly hidden or newly private card content is never read',async()=>{
 const hidden=page(header()+rooms());
 try{hidden.onExpand(b=>{b.closest('li')!.setAttribute('hidden','');});assert.deepEqual(await hidden.call('expand'),{outcome:'room-replaced'});}
 finally{hidden.w.close();}
 const part=page(header()+rooms());
 try{part.onExpand(b=>{cardOf(b).insertAdjacentHTML('beforeend','<p hidden>Hidden rate</p><p style="display:none">Hidden total</p><p>Rate A</p>');});const out=await part.call('expand');assert.ok(out.outcome==='rows');assert.ok(out.rows.includes('Rate A'));assert.doesNotMatch(JSON.stringify(out),/Hidden/);}
 finally{part.w.close();}
 const priv=page(header()+rooms());
 try{priv.onExpand(b=>{cardOf(b).insertAdjacentHTML('beforeend','<form><input type="password"><p>Secret text</p></form>');});assert.deepEqual(await priv.call('expand'),{outcome:'room-replaced'});}
 finally{priv.w.close();}
 const text=page(header()+rooms());
 try{text.onExpand(b=>{cardOf(b).insertAdjacentHTML('beforeend','<p>Rate B</p><p>Member Rate</p><p>Marriott Bonvoy</p><p>Write guest@example.com</p><p>Sign in to see more</p>');});const out=await text.call('expand');assert.ok(out.outcome==='rows');assert.ok(out.rows.includes('Rate B'));assert.ok(out.rows.includes('Member Rate'));assert.ok(out.rows.includes('Marriott Bonvoy'));assert.equal(out.omitted,2);assert.doesNotMatch(JSON.stringify(out),/example\.com|Sign in/);}
 finally{text.w.close();}
});
test('a query, header or address change while awaiting returns no card output',async()=>{
 const guests=page(header()+rooms());
 try{guests.onExpand(b=>{guests.d.getElementById('guests')!.textContent='1 Room, 3 Guests';cardOf(b).insertAdjacentHTML('beforeend','<p>Rate A</p>');});assert.deepEqual(await guests.call('expand'),{outcome:'header-mismatch'});}
 finally{guests.w.close();}
 const taxes=page(header()+rooms());
 try{taxes.onExpand(()=>{(taxes.d.getElementById('Showwithtaxesandfees') as HTMLInputElement).checked=false;});assert.deepEqual(await taxes.call('expand'),{outcome:'taxes-hidden'});}
 finally{taxes.w.close();}
 const moved=page(header()+rooms());
 try{moved.onExpand(()=>{moved.w.history.replaceState(null,'',href+'&x=1');});assert.deepEqual(await moved.call('expand'),{outcome:'context-changed'});}
 finally{moved.w.close();}
});
test('room boundaries: disabled visible buttons still separate rooms, wrappers and gated headers never click',async()=>{
 // Two rooms sharing one list item: the disabled second button still bounds the first card.
 const shared=page(header()+'<ul><li><h3>Deluxe King</h3><button type="button" data-testid="rate-button">View Rates</button><h3>Two Queens</h3><button type="button" data-testid="rate-button" disabled>View Rates</button></li></ul>');
 try{shared.onExpand(()=>{});assert.deepEqual(await shared.call('expand'),{outcome:'room-missing'});assert.deepEqual(shared.clicks,[]);}
 finally{shared.w.close();}
 const wrapper=page(header()+'<ul><li><div><button type="button" data-testid="rate-button">View Rates</button></div><div><button type="button" data-testid="rate-button">View Rates</button></div></li></ul>');
 try{wrapper.onExpand(()=>{});assert.deepEqual(await wrapper.call('expand'),{outcome:'room-missing'});assert.deepEqual(wrapper.clicks,[]);}
 finally{wrapper.w.close();}
 for(const [body,outcome,q] of [[header({taxId:'showwithtaxesandfees'}),'controls-unverified',query],[header({points:true}),'points-mode-active',query],[header(),'header-mismatch',{...query,checkIn:'2026-11-24'}],[header(),'header-mismatch',{...query,adults:3}]] as const){
  const p=page(body+rooms());try{p.onExpand(()=>{});for(const mode of ['inspect','show-taxes','expand'] as const)assert.deepEqual(await p.call(mode,{q}),{outcome},body+mode);assert.deepEqual(p.clicks,[]);}finally{p.w.close();}
 }
});
test('a long selected card is read whole up to 120 rows and the byte cap; beyond either it is counted as omitted',async()=>{
 // The heading plus 85 rows is the size of the 86-row card observed live; rows are invented text.
 const fill=(n:number,width=3)=>Array.from({length:n},(_,i)=>`<p>Row ${String(i).padStart(width,'0')}</p>`).join('');
 for(const [n,width,check] of [
  [85,3,(out:{rows:string[];omitted:number})=>{assert.equal(out.rows.length,86);assert.equal(out.omitted,0);}],
  [130,3,(out:{rows:string[];omitted:number})=>{assert.equal(out.rows.length,120);assert.equal(out.omitted,11);}],
  // 64-character rows reach the 6144-byte cap before 120 rows.
  [100,60,(out:{rows:string[];omitted:number})=>{assert.ok(out.rows.length<100);assert.equal(out.rows.length+out.omitted,101);}]] as const){
  const p=page(header()+rooms());
  try{p.onExpand(b=>{const room=cardOf(b);b.remove();room.querySelector('p')!.outerHTML=fill(n,width);});const out=await p.call('expand');assert.ok(out.outcome==='rows');check(out);}
  finally{p.w.close();}
 }
});
test('page results are closed per mode',()=>{
 assert.equal(validMarriottRoomRatesPageResult({outcome:'ready',taxes:true,extra:1},'inspect'),false);
 assert.equal(validMarriottRoomRatesPageResult({outcome:'issued'},'expand'),false);
 assert.equal(validMarriottRoomRatesPageResult({outcome:'rows',change:'changed',room:'',rows:[],omitted:0},'expand'),false);
 assert.equal(validMarriottRoomRatesPageResult({outcome:'rows',change:'opened',room:null,rows:[],omitted:0},'expand'),false);
 assert.equal(validMarriottRoomRatesPageResult({outcome:'rows',change:'changed',room:null,rows:['a\nb'],omitted:0},'expand'),false);
 assert.equal(validMarriottRoomRatesPageResult({outcome:'rows',change:'changed',room:null,rows:Array(121).fill('a'),omitted:0},'expand'),false);
 assert.equal(validMarriottRoomRatesPageResult({outcome:'rows',change:'changed',room:null,rows:Array(120).fill('a'),omitted:0},'expand'),true);
 assert.equal(validMarriottRoomRatesPageResult({outcome:'rows',change:'changed',room:null,rows:Array(120).fill('a'.repeat(50)),omitted:0},'expand'),false);
 assert.equal(validMarriottRoomRatesPageResult({outcome:'rows',change:'changed',room:null,rows:['a'],omitted:0,cashTotal:1},'expand'),false);
 assert.equal(validMarriottRoomRatesPageResult({outcome:'room-replaced'},'expand'),true);
});

// The shared kernel must retain cash's narrower header and control policy.
test('cash inspection accepts matching one/three-adult headers and rejects points-only headers',async()=>{
 for(const adults of [1,3]){
  const p=page(header().replace('1 Room, 2 Guests',`1 Room, ${adults} Guests`)+rooms());
  assert.deepEqual(await p.call('inspect',{q:{...query,adults}}),{outcome:'ready',taxes:true});
  p.w.close();
 }
 const expanded=page(header().replace('Stay Dates <span>(3 NIGHTS)Mon, Nov 23Thu, Nov 26</span>','CHECK IN Mon, Nov 23</button><button type="button">CHECK OUT Thu, Nov 26')+rooms());
 assert.deepEqual(await expanded.call('inspect'),{outcome:'header-mismatch'});
 expanded.w.close();
 const points=page(header({points:true})+rooms());
 assert.deepEqual(await points.call('inspect'),{outcome:'points-mode-active'});
 points.w.close();
});

test('single-digit stay dates accept one leading zero while exact stay checks remain enforced',async()=>{
 const q={checkIn:'2026-11-02',checkOut:'2026-11-05',adults:2};
 const dates=(a:string,b:string)=>`<button type="button">Stay Dates (3 NIGHTS)Mon, Nov ${a}Thu, Nov ${b}</button>`;
 const padded=dates('02','05'),plain=dates('2','5');
 const cases:[string,typeof q,boolean][]=[
  [plain,q,true],[padded,q,true],[dates('2','05'),q,true],
  [dates('03','05'),q,false],[padded.replace('Nov','Dec'),q,false],
  [padded.replace('3 NIGHTS','4 NIGHTS'),q,false],[padded,{...q,adults:3},false],
  [dates('002','05'),q,false],[dates('02','005'),q,false],
  [dates('09','012'),{...q,checkIn:'2026-11-09',checkOut:'2026-11-12'},false],
 ];
 for(const [markup,request,accepted] of cases){
  const body=header().replace(/<button type="button">Stay Dates[\s\S]*?<\/button>/,markup);
  const p=page(body);
  try{
   const result=await p.call('inspect',{q:request});
   assert.equal(result.outcome,accepted?'ready':'header-mismatch',markup);
   assert.deepEqual(p.clicks,[]);
  }finally{p.w.close();}
 }
});
