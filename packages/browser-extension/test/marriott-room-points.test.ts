import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { serializeHotelPage } from './fixtures/hotel-page.js';
import {JSDOM} from 'jsdom';
import {validMarriottRoomPointsPageResult,type MarriottRoomPointsMode} from '../src/hotel/providers/marriott/room-points-page.js';
import {marriottRoomPage} from '../src/hotel/providers/marriott/room-rates-page.js';
import {performMarriottRoomPoints} from '../src/hotel/providers/marriott/room-search.js';
import { HotelFlowError, MarriottDestinationFlowError, type HotelActivationPin } from '../src/hotel/runtime.js';
import {validMarriottRoomPointsPart} from '../src/hotel/providers/marriott/protocol.js';

// Synthetic regression fixtures shaped like the observed public room page controls; the
// reward rows here are invented test text, not Marriott labels.
const href='https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAJW';
const query={checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},hotel='JW Marriott Miami',cashName='Guest room, 2 Double';
const source=serializeHotelPage(new URL('../src/hotel/providers/marriott/room-rates-page.ts',import.meta.url),'marriottRoomPage');
assert.doesNotMatch(source,/__name|kernel\./);
const card=(room:string|null,label='View Rates',extra='')=>`<li><div class="room-card">${room?`<h3>${room}</h3>`:''}<div class="actions"><button type="button" data-testid="rate-button">${label}</button></div><p>${room??'Unnamed'} text</p>${extra}</div></li>`;
const update='<button type="button" data-testid="shop-FindBtn">Update Search</button>';
// The observed collapsed header (Stay Dates, guests, points box, Edit); `form` adds the
// search form's Update Search; `dates` replaces the collapsed dates with other markup.
const header=(o:{points?:boolean;guests?:string;box?:string;form?:boolean;dates?:string;edit?:string}={})=>`<h1>${hotel}</h1>
 ${o.dates??'<button type="button">Stay Dates <span>(3 NIGHTS)Mon, Nov 23Thu, Nov 26</span></button>'}<button type="button" id="guests">${o.guests??'1 Room, 2 Guests'}</button>
 ${o.box??`<input type="checkbox" role="checkbox" name="useRewardsPoints" id="points"${o.points?' checked':''}>`}${o.edit??'<button type="button" role="link" id="edit">Edit</button>'}${o.form?update:''}`;
function page(body:string){
 const dom=new JSDOM(`<main>${body}</main>`,{url:href,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 Object.defineProperty(w.document,'readyState',{get:()=>'complete'});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 const fn=vm.runInContext('('+source+')',dom.getInternalVMContext());
 const call=async(mode:MarriottRoomPointsMode,o:{preferred?:string|null;cashRows?:string[]|null;ms?:number;q?:typeof query}={})=>{const value=JSON.parse(JSON.stringify(await fn(href,o.q??query,hotel,{kind:'points',mode,preferred:o.preferred??null,cashRows:o.cashRows??null,deadline:mode==='read'?Date.now()+(o.ms??1200):0})));assert.ok(validMarriottRoomPointsPageResult(value,mode),JSON.stringify(value));return value;};
 const clicks:string[]=[];
 w.document.addEventListener('click',e=>{const t=e.target as Element;clicks.push(t.closest('.room-card')?.querySelector('h3')?.textContent??t.getAttribute('name')??t.textContent??'?');},true);
 return {w,d:w.document,call,clicks,box:()=>w.document.getElementById('points') as HTMLInputElement};
}

test('select-points clicks only the one visible public unchecked box once, and only with the search form open',async()=>{
 const p=page(header({form:true})+'<ul>'+card(cashName)+'</ul>');
 try{
  assert.deepEqual(await p.call('inspect'),{outcome:'ready',points:false,form:true});
  assert.deepEqual(await p.call('read'),{outcome:'points-mode-unverified'});assert.deepEqual(p.clicks,[]);
  assert.deepEqual(await p.call('select-points'),{outcome:'issued'});assert.equal(p.box().checked,true);assert.deepEqual(p.clicks,['useRewardsPoints']);
  assert.deepEqual(await p.call('select-points'),{outcome:'points-mode-active'});assert.deepEqual(p.clicks,['useRewardsPoints']);
  assert.deepEqual(await p.call('inspect'),{outcome:'ready',points:true,form:true});
 }finally{p.w.close();}
 // A collapsed header (no visible Update Search) never gets a box click.
 const collapsed=page(header()+'<ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await collapsed.call('inspect'),{outcome:'ready',points:false,form:false});assert.deepEqual(await collapsed.call('select-points'),{outcome:'points-control-unverified'});assert.deepEqual(collapsed.clicks,[]);}finally{collapsed.w.close();}
 for(const box of [
  '<input type="checkbox" name="useRewardsPoints" id="points" disabled>',
  '<input type="checkbox" name="useRewardsPoints" id="points" hidden>',
  '<input type="checkbox" name="useRewardsPoints" id="points"><input type="checkbox" name="useRewardsPoints">',
  '']){
  const q=page(header({box,form:true})+'<ul>'+card(cashName)+'</ul>');try{assert.deepEqual(await q.call('select-points'),{outcome:'points-control-unverified'},box);assert.deepEqual(q.clicks,[]);}finally{q.w.close();}
 }
 // A hidden responsive copy is ignored: the one visible box is the target.
 const copy=page(header({form:true,box:'<input type="checkbox" name="useRewardsPoints" id="points"><input type="checkbox" name="useRewardsPoints" style="display:none" checked>'})+'<ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await copy.call('inspect'),{outcome:'ready',points:false,form:true});assert.deepEqual(await copy.call('select-points'),{outcome:'issued'});assert.equal(copy.box().checked,true);}finally{copy.w.close();}
 const wrong=page(header({guests:'1 Room, 3 Guests',form:true})+'<ul>'+card(cashName)+'</ul>');
 try{for(const mode of ['inspect','open-search','select-points','read'] as const)assert.deepEqual(await wrong.call(mode),{outcome:'header-mismatch'});assert.deepEqual(wrong.clicks,[]);}finally{wrong.w.close();}
});
test('both known header forms verify the stay; a wrong or partial date header is refused',async()=>{
 const expanded='<button type="button">CHECK IN <span>Mon, Nov 23</span></button><button type="button">CHECK OUT <span>Thu, Nov 26</span></button>';
 const collapsed='<button type="button">Stay Dates <span>(3 NIGHTS)Mon, Nov 23Thu, Nov 26</span></button>';
 for(const [dates,outcome] of [
  [expanded,'ready'],[collapsed+expanded,'ready'],
  ['<button type="button">CHECK IN Tue, Nov 24</button><button type="button">CHECK OUT Thu, Nov 26</button>','header-mismatch'],
  ['<button type="button">CHECK IN Mon, Nov 23</button>','header-mismatch'],
  [collapsed+'<button type="button">CHECK IN Mon, Nov 23</button><button type="button">CHECK OUT Fri, Nov 27</button>','header-mismatch'],
  ['<button type="button">Stay Dates (2 NIGHTS)Mon, Nov 23Wed, Nov 25</button>','header-mismatch'],
  ['','header-mismatch']] as const){
  const p=page(header({dates,form:true})+'<ul>'+card(cashName)+'</ul>');try{assert.equal((await p.call('inspect')).outcome,outcome,dates);}finally{p.w.close();}
 }
 // The expanded form's own "1 Room, 2 Guests" control may sit beside the collapsed one; all must agree.
 const both=page(header({dates:expanded,form:true})+'<button type="button" id="rooms_and_guests_section">1 Room, 2 Guests</button><ul>'+card(cashName)+'</ul>');
 try{assert.equal((await both.call('inspect')).outcome,'ready');}finally{both.w.close();}
 const conflicting=page(header({dates:expanded,form:true})+'<button type="button" id="rooms_and_guests_section">1 Room, 3 Guests</button><ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await conflicting.call('inspect'),{outcome:'header-mismatch'});}finally{conflicting.w.close();}
});
test('open-search clicks only the header Edit outside every bounded room card, once, and never when the form is open or points are on',async()=>{
 const p=page(header()+'<ul>'+card(cashName,'View Rates','<button type="button" role="link">Room Details</button>')+card('Guest room, 1 King')+'</ul>');
 try{
  p.d.getElementById('edit')!.addEventListener('click',()=>p.d.querySelector('main')!.insertAdjacentHTML('beforeend',update));
  assert.deepEqual(await p.call('open-search'),{outcome:'issued'});assert.deepEqual(p.clicks,['Edit']);
  assert.deepEqual(await p.call('inspect'),{outcome:'ready',points:false,form:true});
  // The form is open now: nothing more is clicked.
  assert.deepEqual(await p.call('open-search'),{outcome:'not-needed'});assert.deepEqual(p.clicks,['Edit']);
 }finally{p.w.close();}
 for(const [body,label] of [
  [header({edit:''})+'<ul>'+card(cashName)+'</ul>','no Edit'],
  [header({edit:''})+'<ul>'+card(cashName,'View Rates','<button type="button" role="link">Edit</button>')+'</ul>','Edit only inside a room card'],
  [header()+'<ul>'+card(cashName,'View Rates','<button type="button" role="link">Edit</button>')+'</ul>','a second Edit inside a room card'],
  [header()+'<button type="button" role="link">Edit</button><ul>'+card(cashName)+'</ul>','two header Edits'],
  [header({edit:'<button type="button" id="edit">Edit</button>'})+'<ul>'+card(cashName)+'</ul>','Edit without role=link'],
  [header({edit:'<button type="button" role="link" id="edit" disabled>Edit</button>'})+'<ul>'+card(cashName)+'</ul>','disabled Edit'],
  // Two room buttons in one container leave no bounded card: the layout is unknown.
  [header()+'<ul><li><h3>'+cashName+'</h3><button type="button" data-testid="rate-button">View Rates</button><button type="button" data-testid="rate-button">View Rates</button></li></ul>','no bounded room card']] as const){
  const q=page(body);try{assert.deepEqual(await q.call('open-search'),{outcome:'points-control-unverified'},label);assert.deepEqual(q.clicks,[],label);}finally{q.w.close();}
 }
 const on=page(header({points:true})+'<ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await on.call('open-search'),{outcome:'points-mode-active'});assert.deepEqual(on.clicks,[]);}finally{on.w.close();}
 assert.equal(validMarriottRoomPointsPageResult({outcome:'not-needed'},'open-search'),true);assert.equal(validMarriottRoomPointsPageResult({outcome:'not-needed'},'select-points'),false);
 assert.equal(validMarriottRoomPointsPageResult({outcome:'ready',points:false},'inspect'),false);
});
test('submit-points clicks only the one public enabled Update Search button, and only after the box is checked',async()=>{
 const unchecked=page(header()+update+'<ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await unchecked.call('submit-points'),{outcome:'points-mode-unverified'});assert.deepEqual(unchecked.clicks,[]);assert.equal(unchecked.box().checked,false);}finally{unchecked.w.close();}
 const p=page(header({points:true})+update+'<ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await p.call('submit-points'),{outcome:'issued'});assert.deepEqual(p.clicks,['Update Search']);}finally{p.w.close();}
 for(const buttons of [
  '',
  '<button type="button" data-testid="shop-FindBtn" style="display:none">Update Search</button>',
  '<button type="button" data-testid="shop-FindBtn" hidden>Update Search</button>',
  update+update,
  '<button type="button" data-testid="shop-FindBtn">Find Hotels</button>',
  '<button type="button" data-testid="shop-FindBtn" disabled>Update Search</button>',
  '<button type="submit" data-testid="shop-FindBtn">Update Search</button>',
  '<button type="button" data-testid="other">Update Search</button>',
  '<form><input type="password"><button type="button" data-testid="shop-FindBtn">Update Search</button></form>']){
  const q=page(header({points:true})+buttons+'<ul>'+card(cashName)+'</ul>');
  try{assert.deepEqual(await q.call('submit-points'),{outcome:'points-control-unverified'},buttons);assert.deepEqual(q.clicks,[],buttons);}finally{q.w.close();}
 }
 // A hidden responsive copy is ignored; the one visible button is clicked.
 const copy=page(header({points:true})+update+'<button type="button" data-testid="shop-FindBtn" style="display:none">Update Search</button><ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await copy.call('submit-points'),{outcome:'issued'});assert.deepEqual(copy.clicks,['Update Search']);}finally{copy.w.close();}
 const wrong=page(header({points:true,guests:'1 Room, 3 Guests'})+update+'<ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await wrong.call('submit-points'),{outcome:'header-mismatch'});assert.deepEqual(wrong.clicks,[]);}finally{wrong.w.close();}
 assert.equal(validMarriottRoomPointsPageResult({outcome:'issued'},'submit-points'),true);assert.equal(validMarriottRoomPointsPageResult({outcome:'ready',points:true},'submit-points'),false);
});
// v30: the room page's own search form submit (observed: a visible type=button "Update" with
// no id or test id beside the useRewardsPoints box). `roomForm` wraps the header controls
// (not the hotel heading) in one search container and adds `controls` inside it.
const roomUpdate='<button type="button">Update</button>';
const roomForm=(o:{points?:boolean;wrap?:[string,string]}={},controls=roomUpdate)=>{const [open,close]=o.wrap??['<div class="search-form">','</div>'];return header({points:o.points}).replace('</h1>','</h1>'+open)+controls+close;};
test('v30 the room page search form "Update" is the one submit only when unique and structurally bound to the verified box and guests',async()=>{
 const p=page(roomForm()+'<ul>'+card(cashName)+card('Guest room, 1 King')+'</ul>');
 try{
  assert.deepEqual(await p.call('inspect'),{outcome:'ready',points:false,form:true});
  assert.deepEqual(await p.call('open-search'),{outcome:'not-needed'});
  assert.deepEqual(await p.call('submit-points'),{outcome:'points-mode-unverified'});assert.deepEqual(p.clicks,[]);
  assert.deepEqual(await p.call('select-points'),{outcome:'issued'});assert.deepEqual(await p.call('submit-points'),{outcome:'issued'});
  assert.deepEqual(p.clicks,['useRewardsPoints','Update']);
 }finally{p.w.close();}
 // Still accepted: a hidden responsive copy. An enclosing form's action is not consulted:
 // a type=button control does not submit its form, so any inert action (this room page, a
 // search path, another path or origin, none at all) leaves the identification unchanged.
 const inert=['/reservation/rateListMenu.mi','/search/findHotels.mi','/reservation/guestInfo.mi','https://example.com/reservation/rateListMenu.mi'].map(action=>roomForm({points:true,wrap:[`<form class="search-form" action="${action}">`,'</form>']}));
 for(const body of [roomForm({points:true},roomUpdate+'<button type="button" style="display:none">Update</button>'),roomForm({points:true,wrap:['<form class="search-form">','</form>']}),...inert]){
  const q=page(body+'<ul>'+card(cashName)+'</ul>');try{assert.deepEqual(await q.call('inspect'),{outcome:'ready',points:true,form:true},body);assert.deepEqual(await q.call('submit-points'),{outcome:'issued'},body);assert.deepEqual(q.clicks,['Update'],body);}finally{q.w.close();}
 }
 const refused:[string,string][]=[
  [roomForm({points:true},roomUpdate+roomUpdate)+'<ul>'+card(cashName)+'</ul>','two visible Update buttons'],
  [roomForm({points:true},'')+'<ul>'+card(cashName,'View Rates',roomUpdate)+'</ul>','Update only inside a room card'],
  [header({points:true})+roomUpdate+'<ul>'+card(cashName)+'</ul>','Update outside any search container shared with the box'],
  [`<h1>${hotel}</h1><button type="button">Stay Dates <span>(3 NIGHTS)Mon, Nov 23Thu, Nov 26</span></button><button type="button" id="guests">1 Room, 2 Guests</button><div class="search-form"><input type="checkbox" name="useRewardsPoints" id="points" checked>${roomUpdate}</div><ul>${card(cashName)}</ul>`,'container without the guests header'],
  [roomForm({points:true},roomUpdate+'<ul>'+card(cashName)+'</ul>'),'container holding a room card'],
  [roomForm({points:true},roomUpdate+'<input type="password">')+'<ul>'+card(cashName)+'</ul>','container holding a sensitive control'],
  [roomForm({points:true},'<button type="submit">Update</button>')+'<ul>'+card(cashName)+'</ul>','type=submit'],
  [roomForm({points:true,wrap:['<form class="search-form" action="/search/findHotels.mi">','</form>']},'<button type="submit">Update</button>')+'<ul>'+card(cashName)+'</ul>','type=submit inside a search form'],
  [roomForm({points:true},'<button type="button" style="display:none">Update</button>')+'<ul>'+card(cashName)+'</ul>','hidden only'],
  [roomForm({points:true},'<button type="button">Update Rates</button>')+'<ul>'+card(cashName)+'</ul>','other label'],
  [roomForm({points:true},'<button type="button">Update Search</button>')+'<ul>'+card(cashName)+'</ul>','Update Search without the test id'],
  [roomForm({points:true},'<button type="button" aria-label="Update">Update Rates</button>')+'<ul>'+card(cashName)+'</ul>','aria-label over other text'],
  [roomForm({points:true},'<button type="button" aria-label="Update">Sign in to update</button>')+'<ul>'+card(cashName)+'</ul>','aria-label over refused private text'],
  [roomForm({points:true},'<button type="button" aria-label="Update">'+'x'.repeat(300)+'</button>')+'<ul>'+card(cashName)+'</ul>','aria-label over overlong text'],
  [roomForm({points:true},'<button type="button" aria-label="Update"></button>')+'<ul>'+card(cashName)+'</ul>','aria-label without visible Update text'],
  [roomForm({points:true},roomUpdate+update)+'<ul>'+card(cashName)+'</ul>','both submit kinds'],
  [roomForm({points:true},roomUpdate+'<button type="submit" data-testid="shop-FindBtn">Update Search</button>')+'<ul>'+card(cashName)+'</ul>','disqualified second submit kind'],
  [roomForm({points:true})+'<ul><li><h3>'+cashName+'</h3><button type="button" data-testid="rate-button">View Rates</button><button type="button" data-testid="rate-button">View Rates</button></li></ul>','no bounded room card']];
 for(const [body,label] of refused){
  const q=page(body);
  try{assert.deepEqual(await q.call('inspect'),{outcome:'ready',points:true,form:false},label);assert.deepEqual(await q.call('submit-points'),{outcome:'points-control-unverified'},label);assert.deepEqual(q.clicks,[],label);}finally{q.w.close();}
 }
 // Without a qualifying submit the box is never clicked either.
 const closed=page(roomForm({},'<button type="button">Update Rates</button>')+'<ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await closed.call('select-points'),{outcome:'points-control-unverified'});assert.deepEqual(closed.clicks,[]);}finally{closed.w.close();}
});
// v31 layouts: the box and Update in one small row, the guests button a sibling elsewhere in
// the larger search header (hotel heading and room cards outside it).
const stayButton='<button type="button">Stay Dates <span>(3 NIGHTS)Mon, Nov 23Thu, Nov 26</span></button>',guestsButton='<button type="button" id="guests">1 Room, 2 Guests</button>';
const pointsBox=(points=false)=>`<input type="checkbox" role="checkbox" name="useRewardsPoints" id="points"${points?' checked':''}>`;
const splitHeader=(o:{points?:boolean;row?:string;outerHeading?:boolean}={})=>{const row=`<div class="points-row">${pointsBox(o.points)}${o.row??roomUpdate}</div>`;return o.outerHeading?`<div class="search-header"><h1>${hotel}</h1>${stayButton}${guestsButton}${row}</div>`:`<h1>${hotel}</h1><div class="search-header">${stayButton}${guestsButton}<button type="button" role="link" id="edit">Edit</button>${row}</div>`;};
test('v31 Update binds through the lowest common ancestor of it, the box and a verified guests button, with the same exclusions',async()=>{
 const p=page(splitHeader()+'<ul>'+card(cashName)+card('Guest room, 1 King')+'</ul>');
 try{
  assert.deepEqual(await p.call('inspect'),{outcome:'ready',points:false,form:true});
  assert.deepEqual(await p.call('select-points'),{outcome:'issued'});assert.deepEqual(await p.call('submit-points'),{outcome:'issued'});
  assert.deepEqual(p.clicks,['useRewardsPoints','Update']);
 }finally{p.w.close();}
 // Hidden text inside the button is ignored; the visible text is exactly "Update".
 const hiddenText=page(splitHeader({points:true,row:'<button type="button">Update<span style="display:none"> search results</span></button>'})+'<ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await hiddenText.call('submit-points'),{outcome:'issued'});assert.deepEqual(hiddenText.clicks.length,1);}finally{hiddenText.w.close();}
 // An inert enclosing form action around the whole search header is not consulted either.
 const inert=page(`<h1>${hotel}</h1><form class="search-header" action="/reservation/guestInfo.mi">${stayButton}${guestsButton}<div class="points-row">${pointsBox(true)}${roomUpdate}</div></form><ul>${card(cashName)}</ul>`);
 try{assert.deepEqual(await inert.call('inspect'),{outcome:'ready',points:true,form:true});assert.deepEqual(await inert.call('submit-points'),{outcome:'issued'});assert.deepEqual(inert.clicks,['Update']);}finally{inert.w.close();}
 const refused:[string,string][]=[
  [splitHeader({points:true,outerHeading:true})+'<ul>'+card(cashName)+'</ul>','the only shared container holds the hotel heading'],
  [`<h1>${hotel}</h1><div class="search-header">${stayButton}${guestsButton}<div class="points-row">${pointsBox(true)}${roomUpdate}</div><ul>${card(cashName)}</ul></div>`,'the shared container holds a room card'],
  [`<h1>${hotel}</h1><div class="search-header">${stayButton}${guestsButton}<input type="email"><div class="points-row">${pointsBox(true)}${roomUpdate}</div></div><ul>${card(cashName)}</ul>`,'the shared container holds a sensitive control'],
  [`<h1>${hotel}</h1>${stayButton}<div class="points-row">${pointsBox(true)}${roomUpdate}</div><ul>${card(cashName,'View Rates',guestsButton)}</ul>`,'the guests button only inside a room card'],
  [splitHeader({points:true,row:'<button type="button" aria-label="Update">Update Rates</button>'})+'<ul>'+card(cashName)+'</ul>','aria-label over other visible text']];
 for(const [body,label] of refused){
  const q=page(body);
  try{assert.deepEqual(await q.call('inspect'),{outcome:'ready',points:true,form:false},label);assert.deepEqual(await q.call('submit-points'),{outcome:'points-control-unverified'},label);assert.deepEqual(q.clicks,[],label);}finally{q.w.close();}
 }
 // Sensitive or account form contexts stay excluded by the unchanged public-context rules:
 // a form holding a sensitive field, or an account-context action, around the box and Update.
 for(const [form,label] of [['<form class="points-form"><input type="password">','a form holding a password field'],['<form class="points-form"><input type="email" autocomplete="email">','a form holding an email field'],['<form class="points-form" action="/account/profile">','an account-context form action']] as const){
  const q=page(`<h1>${hotel}</h1><div class="search-header">${stayButton}${guestsButton}${form}<div class="points-row">${pointsBox(true)}${roomUpdate}</div></form></div><ul>${card(cashName)}</ul>`);
  try{assert.deepEqual(await q.call('inspect'),{outcome:'points-control-unverified'},label);assert.deepEqual(await q.call('submit-points'),{outcome:'points-control-unverified'},label);assert.deepEqual(q.clicks,[],label);}finally{q.w.close();}
 }
});
test('v31 a disabled or aria-disabled Update identifies the form but is clicked only once enabled; the box must be enabled at its own click',async()=>{
 for(const [attr,enable] of [['disabled',(b:Element)=>b.removeAttribute('disabled')],['aria-disabled="true"',(b:Element)=>b.removeAttribute('aria-disabled')],['disabled aria-disabled="true"',(b:Element)=>{b.removeAttribute('disabled');b.setAttribute('aria-disabled','false');}]] as const){
  for(const layout of ['room-form','split'] as const){
   const control=`<button type="button" id="update" ${attr}>Update</button>`;
   const p=page((layout==='room-form'?roomForm({},control):splitHeader({row:control}))+'<ul>'+card(cashName)+'</ul>'),label=attr+' '+layout;
   try{
    assert.deepEqual(await p.call('inspect'),{outcome:'ready',points:false,form:true},label);
    assert.deepEqual(await p.call('select-points'),{outcome:'issued'},label);
    assert.deepEqual(await p.call('submit-points'),{outcome:'points-control-unverified'},label);assert.deepEqual(p.clicks,['useRewardsPoints'],label);
    // The aria-disabled attribute alone still blocks the click.
    if(attr==='disabled aria-disabled="true"'){p.d.getElementById('update')!.removeAttribute('disabled');assert.deepEqual(await p.call('submit-points'),{outcome:'points-control-unverified'},label);assert.deepEqual(p.clicks,['useRewardsPoints'],label);}
    enable(p.d.getElementById('update')!);
    assert.deepEqual(await p.call('submit-points'),{outcome:'issued'},label);assert.deepEqual(p.clicks,['useRewardsPoints','Update'],label);
   }finally{p.w.close();}
  }
 }
 // The box itself must be enabled at its click, even with a valid form.
 const box=page(roomForm({},roomUpdate).replace('id="points"','id="points" disabled')+'<ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await box.call('select-points'),{outcome:'points-control-unverified'});assert.deepEqual(box.clicks,[]);}finally{box.w.close();}
});
test('read prefers the proven cash room, otherwise the first named reward room, clicking View Rates once and never Select',async()=>{
 const p=page(header({points:true})+'<ul>'+card('Guest room, 1 King')+card(cashName)+'</ul>');
 try{
  let selects=0;p.d.addEventListener('click',e=>{if((e.target as Element).classList?.contains('select'))selects++;});
  for(const b of p.d.querySelectorAll('[data-testid=rate-button]'))b.addEventListener('click',()=>{b.textContent='Hide Rates';b.closest('.room-card')!.insertAdjacentHTML('beforeend','<p>Reward row</p><button type="button" class="select">Select</button>');});
  const out=await p.call('read',{preferred:cashName,cashRows:['Guest room, 2 Double','Hide Rates','Cash row']});
  assert.deepEqual(out,{outcome:'rows',change:'changed',room:cashName,match:'cash-room',open:'expanded',rows:[cashName,'Hide Rates','Guest room, 2 Double text','Reward row','Select'],omitted:0});
  assert.deepEqual(p.clicks,[cashName]);assert.equal(selects,0);assert.doesNotMatch(JSON.stringify(out),/1 King/);
 }finally{p.w.close();}
 // No cash room on the page: the first named reward room, never the nameless one, and never claimed as the cash room.
 const other=page(header({points:true})+'<ul>'+card(null)+card('Guest room, 1 King')+'</ul>');
 try{
  for(const b of other.d.querySelectorAll('[data-testid=rate-button]'))b.addEventListener('click',()=>{b.textContent='Hide Rates';b.closest('.room-card')!.insertAdjacentHTML('beforeend','<p>Reward row</p><button>Select</button>');});
  const out=await other.call('read',{preferred:cashName,cashRows:['x']});assert.ok(out.outcome==='rows');assert.equal(out.room,'Guest room, 1 King');assert.equal(out.match,'other-room');assert.equal(out.change,'changed');assert.deepEqual(other.clicks,['Guest room, 1 King']);
 }finally{other.w.close();}
 const none=page(header({points:true})+'<ul>'+card(null)+'</ul>');
 try{assert.deepEqual(await none.call('read',{preferred:cashName}),{outcome:'room-missing'});assert.deepEqual(none.clicks,[]);}finally{none.w.close();}
});
test('an already open card is never collapsed and its unchanged cash text is never promoted',async()=>{
 const cashRows=[cashName,'Hide Rates','Guest room, 2 Double text'];
 const stale=page(header({points:true})+'<ul>'+card(cashName,'Hide Rates')+'</ul>');
 try{const out=await stale.call('read',{preferred:cashName,cashRows,ms:700});assert.ok(out.outcome==='rows');assert.equal(out.change,'unchanged');assert.equal(out.open,'already-open');assert.deepEqual(stale.clicks,[]);}
 finally{stale.w.close();}
 // The same card hydrating into new text after a short delay is fresh points evidence.
 const hydrating=page(header({points:true})+'<ul>'+card(cashName,'Hide Rates')+'</ul>');
 try{
  hydrating.w.setTimeout(()=>{hydrating.d.querySelector('.room-card p')!.textContent='Reward row';hydrating.d.querySelector('.room-card')!.insertAdjacentHTML('beforeend','<button>Select</button>');},300);
  const out=await hydrating.call('read',{preferred:cashName,cashRows});assert.deepEqual(out,{outcome:'rows',change:'changed',room:cashName,match:'cash-room',open:'already-open',rows:[cashName,'Hide Rates','Reward row','Select'],omitted:0});assert.deepEqual(hydrating.clicks,[]);
 }finally{hydrating.w.close();}
});
test('while observing: unchecked points, header or address changes and replaced or private cards stop without output',async()=>{
 const run=async(react:(p:ReturnType<typeof page>)=>void,outcome:string)=>{
  const p=page(header({points:true})+'<ul>'+card(cashName)+card('Guest room, 1 King')+'</ul>');
  try{p.d.querySelector('[data-testid=rate-button]')!.addEventListener('click',()=>react(p));assert.deepEqual(await p.call('read',{preferred:cashName}),{outcome},outcome);}finally{p.w.close();}
 };
 await run(p=>{p.box().checked=false;},'points-mode-unverified');
 await run(p=>{p.d.getElementById('guests')!.textContent='1 Room, 1 Guest';},'header-mismatch');
 await run(p=>{p.w.history.replaceState(null,'',href+'&x=1');},'context-changed');
 await run(p=>{p.d.querySelector('li')!.replaceWith(p.d.createElement('li'));},'room-replaced');
 await run(p=>{p.d.querySelector('.room-card')!.insertAdjacentHTML('beforeend','<form><input type="password"></form>');},'room-replaced');
 await run(p=>{p.d.querySelector('.room-card')!.insertAdjacentHTML('beforeend','<h3>Guest room, 1 King</h3>');},'room-replaced');
});
test('page results are closed per mode',()=>{
 const rows={outcome:'rows',change:'changed',room:cashName,match:'cash-room',open:'expanded',rows:['a'],omitted:0};
 assert.ok(validMarriottRoomPointsPageResult(rows,'read'));
 for(const bad of [{...rows,room:null},{...rows,match:'any'},{...rows,open:'clicked'},{...rows,price:1},{...rows,rows:['a\nb']}])assert.equal(validMarriottRoomPointsPageResult(bad,'read'),false,JSON.stringify(bad));
 assert.equal(validMarriottRoomPointsPageResult({outcome:'issued'},'inspect'),false);assert.equal(validMarriottRoomPointsPageResult({outcome:'ready',points:'yes'},'inspect'),false);
});

// Scripted tabs for the flow: the cash room page, then whatever the site does after the click.
const landing:HotelActivationPin={documentId:'room-doc',href:'https://www.marriott.com/reservation/rateListMenu.mi'};
// After "Update Search" the site loads one new room page document (by default `submitted`).
const submittedDoc:HotelActivationPin={documentId:'points-doc',href:'https://www.marriott.com/reservation/rateListMenu.mi?points=1'};
type FlowState={checked:boolean;submitted:boolean;form:boolean};
// The site's default reaction: Edit opens the form, the box checks, Update Search submits,
// and the room card is read.
const sitePage=(_pin:HotelActivationPin,mode:string,s:FlowState)=>mode==='inspect'?{outcome:'ready',points:s.checked,form:s.form}:mode==='open-search'?(s.form=true,{outcome:'issued'}):mode==='select-points'?(s.checked=true,{outcome:'issued'}):mode==='submit-points'?(s.submitted=true,{outcome:'issued'}):{outcome:'rows',change:'changed',room:cashName,match:'cash-room',open:'already-open',rows:[cashName,'Reward row'],omitted:0};
function flow(o:{after?:(n:number,state:FlowState)=>HotelActivationPin|Error|null;page?:(pin:HotelActivationPin,mode:string,state:FlowState)=>unknown;editThrows?:boolean;selectThrows?:boolean;submitThrows?:boolean;inspectPinError?:Error}={}){
 const state:FlowState={checked:false,submitted:false,form:false},calls:string[]=[],captures:HotelActivationPin[]=[];let observed=0,pinErrorSent=false;
 const pageScript=o.page??sitePage;
 const api:any={scripting:{executeScript:async(x:any)=>{
  assert.equal(x.func,marriottRoomPage);const pin={documentId:x.target.documentIds[0],href:x.args[0]};calls.push(x.args[3].mode+'@'+pin.documentId);
  assert.deepEqual(x.args.slice(1,3),[query,hotel]);assert.equal(x.args[3].kind,'points');assert.deepEqual([x.args[3].preferred,x.args[3].cashRows],[cashName,[cashName,'Cash row']]);
  if(x.args[3].mode==='open-search'&&o.editThrows){state.form=true;throw Error('lost acknowledgement');}
  if(x.args[3].mode==='select-points'&&o.selectThrows){state.checked=true;throw Error('lost acknowledgement');}
  if(x.args[3].mode==='submit-points'&&o.submitThrows){state.submitted=true;throw Error('lost acknowledgement');}
  return [{documentId:pin.documentId,result:pageScript(pin,x.args[3].mode,state)}];
 }}};
 const tabs:any={marriottDestinationDocument:async(_id:number,expected?:HotelActivationPin)=>{
  if(expected){if(state.checked&&observed>0&&o.inspectPinError&&!pinErrorSent){pinErrorSent=true;throw o.inspectPinError;}return expected;}
  const next=o.after?o.after(observed++,state):(observed++,state.submitted?submittedDoc:landing);if(next instanceof Error)throw next;return next;
 },marriottFailureContext:async(_id:number,pin:HotelActivationPin)=>{
  // v30: the room points step never captures the page (the temporary probe is removed).
  calls.push('capture@'+pin.documentId);captures.push(pin);return {status:'pin-changed',page:null};
 }};
 return {api,tabs,calls,captures,run:(end=Date.now()+30000,signal=new AbortController().signal)=>performMarriottRoomPoints(tabs,api,7,landing,query,hotel,{name:cashName,rows:[cashName,'Cash row']},end,signal)};
}
const count=(calls:string[],mode:string)=>calls.filter(call=>call.startsWith(mode+'@')).length;
test('flow: box, confirm, one Update Search, then one read only on the new site-driven room page',async()=>{
 const f=flow(),out=await f.run();
 assert.equal(out.reason,'points-unparsed');assert.equal(out.room!.match,'cash-room');assert.equal(out.room!.mode,'points-checked');assert.ok(out.room!.observedAt<=Date.now());
 assert.equal(count(f.calls,'open-search'),1);assert.equal(count(f.calls,'select-points'),1);assert.equal(count(f.calls,'submit-points'),1);assert.equal(f.calls.at(-1),'read@points-doc');
 // Order: Edit, form proven, box, confirmed checked, submitted (all on the original page), read on the new page.
 const order=f.calls.map(call=>call.split('@')[0]);
 assert.ok(order.indexOf('open-search')<order.indexOf('select-points')&&order.indexOf('select-points')<order.indexOf('submit-points')&&order.indexOf('submit-points')<order.indexOf('read'));
 assert.ok(f.calls.slice(f.calls.indexOf('open-search@room-doc')+1,f.calls.indexOf('select-points@room-doc')).filter(call=>call==='inspect@room-doc').length>=2);
 assert.ok(f.calls.slice(f.calls.indexOf('select-points@room-doc')+1,f.calls.indexOf('submit-points@room-doc')).filter(call=>call==='inspect@room-doc').length>=2);
 assert.ok(f.calls.slice(0,f.calls.indexOf('read@points-doc')).every(call=>call.endsWith('@room-doc')||call==='inspect@points-doc'));
 // A pending document before the new one is only waited on.
 const pending=flow({after:(n,s)=>!s.submitted||n===0?null:submittedDoc}),out2=await pending.run();assert.equal(out2.reason,'points-unparsed');assert.equal(pending.calls.at(-1),'read@points-doc');
 // Lost Edit, click or submit acknowledgements are observed on the same pin, never repeated.
 for(const lost of [{editThrows:true},{selectThrows:true},{submitThrows:true}]){
  const f2=flow(lost),out3=await f2.run();assert.equal(out3.reason,'points-unparsed',JSON.stringify(lost));
  assert.equal(count(f2.calls,'open-search'),1);assert.equal(count(f2.calls,'select-points'),1);assert.equal(count(f2.calls,'submit-points'),1);
 }
 // An already open form needs no Edit click.
 const open=flow({page:(pin,mode,s)=>mode==='open-search'?(s.form=true,{outcome:'not-needed'}):sitePage(pin,mode,s)}),out4=await open.run();
 assert.equal(out4.reason,'points-unparsed');assert.equal(count(open.calls,'open-search'),1);
});
test('flow: no usable Edit or no form submit control after it never touches the points box',async()=>{
 // Edit is missing or ambiguous: nothing else is clicked.
 const noEdit=flow({page:(pin,mode,s)=>mode==='open-search'?{outcome:'points-control-unverified'}:mode==='select-points'||mode==='submit-points'?assert.fail('no box or submit'):sitePage(pin,mode,s)}),out=await noEdit.run();
 assert.deepEqual(out,{status:'unverified',reason:'points-control-unverified'});assert.equal(count(noEdit.calls,'open-search'),1);assert.equal(noEdit.captures.length,0);
 // Edit was clicked but the form never shows its submit control within the bounded window.
 const noForm=flow({page:(pin,mode,s)=>mode==='open-search'?{outcome:'issued'}:mode==='select-points'||mode==='submit-points'?assert.fail('no box or submit'):sitePage(pin,mode,s)}),out2=await noForm.run(Date.now()+15000);
 assert.deepEqual(out2,{status:'unverified',reason:'points-control-unverified'});assert.equal(count(noForm.calls,'open-search'),1);assert.equal(noForm.captures.length,0);
 // The header no longer verifies after Edit: the stay is not assumed.
 const changed=flow({page:(pin,mode,s)=>mode==='inspect'&&s.form?{outcome:'header-mismatch'}:mode==='select-points'||mode==='submit-points'?assert.fail('no box or submit'):sitePage(pin,mode,s)}),out3=await changed.run();
 assert.deepEqual(out3,{status:'unverified',reason:'header-mismatch'});assert.equal(count(changed.calls,'capture'),0);
});
test('flow: a form that never opens ends finitely with no box click; parts and page results stay closed',async()=>{
 const never=flow({page:(pin,mode,s)=>mode==='inspect'&&!s.form?{outcome:'ready',points:s.checked,form:false}:mode==='open-search'?{outcome:'issued'}:mode==='select-points'||mode==='submit-points'?assert.fail('no box or submit'):sitePage(pin,mode,s)}),out=await never.run(Date.now()+15000);
 assert.deepEqual(out,{status:'unverified',reason:'points-control-unverified'});assert.equal(count(never.calls,'select-points'),0);
 const ok=await flow().run();assert.equal(Object.hasOwn(ok,'trace'),false);
 // A room points part never carries a trace, and a page result never carries a gate.
 const base={status:'unverified',reason:'points-control-unverified'};
 for(const trace of [{phase:'form',gate:'form-action'},{phase:'ready',gate:null}])assert.equal(validMarriottRoomPointsPart({...base,trace}),false,JSON.stringify(trace));
 for(const [value,mode] of [[{outcome:'ready',points:false,form:false,gate:'form-action'},'inspect'],[{outcome:'points-control-unverified',gate:'update-none'},'submit-points']] as const)
  assert.equal(validMarriottRoomPointsPageResult(value,mode as MarriottRoomPointsMode),false,JSON.stringify(value));
});
test('the element limit and a common ancestor beyond sixteen levels are plain control refusals',async()=>{
 const big=page(header({form:true})+'<ul>'+card(cashName)+'</ul>'+'<i></i>'.repeat(8001));
 try{assert.deepEqual(await big.call('inspect'),{outcome:'points-control-unverified'});assert.deepEqual(big.clicks,[]);}finally{big.w.close();}
 const deep=page(roomForm({points:true},'<div>'.repeat(17)+roomUpdate+'</div>'.repeat(17))+'<ul>'+card(cashName)+'</ul>');
 try{assert.deepEqual(await deep.call('inspect'),{outcome:'ready',points:true,form:false});assert.deepEqual(await deep.call('submit-points'),{outcome:'points-control-unverified'});assert.deepEqual(deep.clicks,[]);}finally{deep.w.close();}
});
test('v30: every control failure is a plain finite part with no probe and no page capture',async()=>{
 const scripts:[string,(pin:HotelActivationPin,mode:string,s:FlowState)=>unknown][]=[
  ['open-search',(pin,mode,s)=>mode==='open-search'?{outcome:'points-control-unverified'}:sitePage(pin,mode,s)],
  ['select-points',(pin,mode,s)=>mode==='select-points'?{outcome:'points-control-unverified'}:sitePage(pin,mode,s)],
  ['submit-points',(pin,mode,s)=>mode==='submit-points'?{outcome:'points-control-unverified'}:sitePage(pin,mode,s)]];
 for(const [mode,page] of scripts){
  const f=flow({page}),out=await f.run();
  assert.deepEqual(out,{status:'unverified',reason:'points-control-unverified'},mode);assert.equal(f.captures.length,0,mode);assert.equal(count(f.calls,mode),1,mode);
 }
 const ok=flow(),success=await ok.run();assert.equal(success.reason,'points-unparsed');assert.equal(ok.captures.length,0);assert.equal(Object.hasOwn(success,'probe'),false);
 // The protocol no longer accepts a probe on any part.
 const capture={status:'pin-changed',page:null};
 assert.equal(validMarriottRoomPointsPart({status:'unverified',reason:'points-control-unverified'}),true);
 for(const bad of [{status:'unverified',reason:'points-control-unverified',probe:{phase:'form',context:capture}},{status:'unverified',reason:'points-control-unverified',probe:{phase:'edit',context:{status:'timeout',page:null}}},
  {status:'unverified',reason:'points-unparsed',room:{name:cashName,match:'cash-room',mode:'points-checked',open:'expanded',change:'changed',rows:['a'],omitted:0,observedAt:Date.now()-1},probe:{phase:'form',context:capture}}])
  assert.equal(validMarriottRoomPointsPart(bad),false,JSON.stringify(bad));
});
test('flow: a checked box on the unchanged original document is never points mode; a missing Update Search stops finitely',async()=>{
 // The site never loads a new document after the submit: no read, a finite landing reason.
 const stays=flow({after:()=>landing}),out=await stays.run(Date.now()+4000);
 assert.equal(out.reason,'landing-unverified');assert.equal(count(stays.calls,'read'),0);assert.equal(count(stays.calls,'submit-points'),1);
 // No usable Update Search button: the box was checked once, nothing else is clicked.
 const missing=flow({page:(pin,mode,s)=>mode==='submit-points'?{outcome:'points-control-unverified'}:sitePage(pin,mode,s)}),out2=await missing.run();
 assert.deepEqual(out2,{status:'unverified',reason:'points-control-unverified'});assert.equal(count(missing.calls,'select-points'),1);assert.equal(count(missing.calls,'read'),0);assert.equal(missing.captures.length,0);
 // The box never reads checked after its click: no submit at all.
 const unchecked=flow({page:(pin,mode,s)=>mode==='select-points'?{outcome:'issued'}:mode==='submit-points'?assert.fail('no submit while unchecked'):sitePage(pin,mode,s)}),out3=await unchecked.run(Date.now()+15000);
 assert.equal(out3.reason,'points-mode-unverified');assert.equal(count(unchecked.calls,'submit-points'),0);
});
test('flow: foreign, wrong path, changing documents, unexplained points and time limits give one finite reason',async()=>{
 const cases:[Parameters<typeof flow>[0],string][]=[
  [{after:()=>new MarriottDestinationFlowError({stage:'initial-pin',reason:'origin-mismatch'})},'foreign-landing'],
  [{after:()=>({documentId:'guest-doc',href:'https://www.marriott.com/reservation/guestInfo.mi'})},'landing-unverified'],
  [{after:n=>({documentId:'doc-'+n,href:'https://www.marriott.com/reservation/rateListMenu.mi'})},'landing-unverified'],
  [{page:(_pin,mode)=>mode==='inspect'?{outcome:'ready',points:true,form:false}:assert.fail('no action')},'points-mode-unverified'],
  [{page:(_pin,mode,s)=>mode==='inspect'?{outcome:'ready',points:false,form:true}:mode==='open-search'?{outcome:'not-needed'}:mode==='select-points'?(s.checked=false,{outcome:'issued'}):assert.fail('no submit or read')},'points-mode-unverified'],
  [{page:(pin,mode,s)=>mode==='read'?{outcome:'room-missing'}:sitePage(pin,mode,s)},'room-missing'],
  [{page:(pin,mode,s)=>mode==='read'?{outcome:'rows',change:'unchanged',room:cashName,match:'cash-room',open:'already-open',rows:['x'],omitted:0}:sitePage(pin,mode,s)},'expand-unverified']];
 for(const [script,reason] of cases){
  const f=flow(script),out=await f.run(Date.now()+6000);assert.equal(out.reason,reason,reason);
  assert.ok(f.calls.filter(call=>call.startsWith('select-points')).length<=1);assert.equal(f.calls.filter(call=>call.startsWith('read')).length,['room-missing','expand-unverified'].includes(reason)?1:0,reason);
 }
 // Unchanged card text stays labelled evidence on expand-unverified, never points-unparsed.
 const unchanged=flow({page:(pin,mode,s)=>mode==='read'?{outcome:'rows',change:'unstable',room:cashName,match:'cash-room',open:'already-open',rows:['x'],omitted:0}:sitePage(pin,mode,s)});
 const kept=await unchanged.run();assert.equal(kept.reason,'expand-unverified');assert.equal(kept.room!.change,'unstable');
 // Too little time never clicks; cancellation is the only thrown error.
 const late=flow(),short=await late.run(Date.now()+200);assert.equal(short.reason,'timeout');assert.equal(late.calls.some(call=>call.startsWith('select-points')),false);
 const controller=new AbortController();controller.abort();
 const cancelled=flow({page:()=>{throw new HotelFlowError('cancelled');}});await assert.rejects(cancelled.run(Date.now()+30000,controller.signal));
});

test('flow: an inspect pin racing site navigation is observed without a second click',async()=>{
 for(const reason of ['document-not-ready','document-changed','url-changed','script-failed'] as const){
  const points={documentId:'points-doc',href:'https://www.marriott.com/reservation/rateListMenu.mi?points=1'};
  const f=flow({after:()=>points,inspectPinError:new MarriottDestinationFlowError({stage:'final-pin',reason})});
  const out=await f.run();assert.equal(out.reason,'points-unparsed',reason);
  assert.equal(f.calls.filter(call=>call.startsWith('select-points')).length,1);
  assert.equal(f.calls.at(-1),'read@points-doc');
 }
 // One read-only inspection outlasting its budget during the re-render is observed again.
 const points={documentId:'points-doc',href:'https://www.marriott.com/reservation/rateListMenu.mi?points=1'};
 const slow=flow({after:()=>points,inspectPinError:new HotelFlowError('timeout')}),out=await slow.run();
 assert.equal(out.reason,'points-unparsed');assert.equal(slow.calls.filter(call=>call.startsWith('select-points')).length,1);assert.equal(slow.calls.at(-1),'read@points-doc');
});
test('flow: the page stops polling 1500ms inside the unchanged read budget; a read timeout or too little time is finite',async()=>{
 // Default 30s end: observe 8000, host budget 9500, page deadline now + 6500.
 const f=flow(),execute=f.api.scripting.executeScript,reads:{at:number;deadline:number}[]=[];
 f.api.scripting.executeScript=async(x:any)=>{if(x.args[3].mode==='read')reads.push({at:Date.now(),deadline:x.args[3].deadline});return execute(x);};
 assert.equal((await f.run()).reason,'points-unparsed');assert.equal(reads.length,1);
 const lead=reads[0]!.deadline-reads[0]!.at;assert.ok(lead<=6500&&lead>=6300,String(lead));
 // A read that outlasts its host budget is expand-unverified with no room, never a bare timeout.
 const slow=flow(),slowExecute=slow.api.scripting.executeScript;
 slow.api.scripting.executeScript=async(x:any)=>{if(x.args[3].mode==='read'){slow.calls.push('read@timeout');throw new HotelFlowError('timeout');}return slowExecute(x);};
 assert.deepEqual(await slow.run(),{status:'unverified',reason:'expand-unverified'});assert.equal(slow.calls.filter(call=>call.startsWith('select-points')).length,1);
 // Too little time left for a meaningful read (observe <= 2500ms) never starts it.
 const tight=flow(),out=await tight.run(Date.now()+4200);
 assert.equal(out.reason,'timeout');assert.equal(tight.calls.some(call=>call.startsWith('read')),false);assert.equal(tight.calls.filter(call=>call.startsWith('select-points')).length,1);
});
test('read returns its final verified evidence before the deadline even when background timers overshoot',async()=>{
 const p=page(header({points:true})+'<ul>'+card(cashName)+'</ul>');
 try{
  // Only a headline appears: no plan ends in Select, so this is never changed evidence.
  p.d.querySelector('[data-testid=rate-button]')!.addEventListener('click',e=>{(e.target as Element).textContent='Hide Rates';});
  const original=p.w.setTimeout.bind(p.w);(p.w as any).setTimeout=(fn:()=>void,ms?:number)=>original(fn,(ms??0)+900);
  const started=Date.now(),out=await p.call('read',{preferred:cashName,ms:2000}),elapsed=Date.now()-started;
  assert.ok(out.outcome==='rows');assert.equal(out.change,'unstable');assert.deepEqual(out.rows,[cashName,'Hide Rates','Guest room, 2 Double text']);assert.ok(elapsed<3500,String(elapsed));assert.deepEqual(p.clicks,[cashName]);
 }finally{p.w.close();}
});

test('read waits through headline hydration for a complete expanded plan and never selects it',async()=>{
 const p=page(header({points:true})+'<ul>'+card(cashName)+'</ul>');
 try{
  p.d.querySelector('[data-testid=rate-button]')!.addEventListener('click',e=>{
   (e.target as Element).textContent='Hide Rates';
   p.w.setTimeout(()=>p.d.querySelector('.room-card')!.insertAdjacentHTML('beforeend','<p>Reward plan</p><button>Select</button>'),600);
  });
  const out=await p.call('read',{preferred:cashName,ms:1700});assert.ok(out.outcome==='rows');assert.equal(out.change,'changed');assert.equal(out.rows.at(-1),'Select');assert.ok(out.rows.includes('Reward plan'));assert.deepEqual(p.clicks,[cashName]);
 }finally{p.w.close();}
 for(const extra of ['', '<p>Reward plan</p>', '<p>Reward plan</p><button>Select</button><p>Loading</p>']){
  const q=page(header({points:true})+'<ul>'+card(cashName)+'</ul>');
  try{
   q.d.querySelector('[data-testid=rate-button]')!.addEventListener('click',e=>{(e.target as Element).textContent='Hide Rates';q.d.querySelector('.room-card')!.insertAdjacentHTML('beforeend',extra);});
   const out=await q.call('read',{preferred:cashName,ms:700});assert.ok(out.outcome==='rows');assert.notEqual(out.change,'changed');assert.deepEqual(q.clicks,[cashName]);
  }finally{q.w.close();}
 }
});

test('flow: points waits for complete on the authorized new document without replaying clicks', async () => {
 const f = flow();
 const pin = f.tabs.marriottDestinationDocument;
 let waits = 0;
 f.tabs.marriottDestinationDocument = async (...args: any[]) => {
  if (args[1]) {
   assert.equal(args[2].readiness, 'complete');
   if (args[1].documentId === submittedDoc.documentId && waits++ < 2) return null;
  }
  return pin(...args);
 };
 const out = await f.run();
 assert.equal(out.reason, 'points-unparsed');
 assert.ok(waits >= 3);
 for (const action of ['open-search', 'select-points', 'submit-points', 'read']) assert.equal(count(f.calls, action), 1);
});

test('flow: interrupted checked-state confirmation resets before the single points submit', async () => {
 let checkedReads=0;
 const f=flow({page:(pin,mode,state)=>mode==='inspect'&&state.checked&&!state.submitted&&++checkedReads===2?{outcome:'ready',points:false,form:true}:sitePage(pin,mode,state)});
 assert.equal((await f.run()).reason,'points-unparsed');
 assert.equal(checkedReads,4);
 for(const action of ['open-search','select-points','submit-points','read'])assert.equal(count(f.calls,action),1);
});

test('flow: matching inspection payload on a changed document cannot authorize points actions', async () => {
 for(const change of ['reply','after'] as const){
  const f=flow();
  if(change==='reply'){
   const execute=f.api.scripting.executeScript;
   f.api.scripting.executeScript=async(options:any)=>(await execute(options)).map((row:any)=>({...row,documentId:'other-room'}));
  }else{
   const pin=f.tabs.marriottDestinationDocument;
   f.tabs.marriottDestinationDocument=async(...args:any[])=>{const value=await pin(...args);return args[1]&&count(f.calls,'inspect')?{...value,documentId:'other-room'}:value;};
  }
  assert.equal((await f.run()).reason,'context-changed');
  assert.deepEqual(f.calls,['inspect@room-doc']);
 }
});

// Points does not depend on a cash tax control, even with its expanded header.
test('points inspection accepts matching one/three-adult expanded headers without taxes',async()=>{
 for(const adults of [1,3]){
  const p=page(header({points:true,form:true,guests:`1 Room, ${adults} Guests`,dates:'<button type="button">CHECK IN Mon, Nov 23</button><button type="button">CHECK OUT Thu, Nov 26</button>'})+'<ul>'+card(cashName)+'</ul>');
  assert.equal(p.d.getElementById('Showwithtaxesandfees'),null);
  assert.deepEqual(await p.call('inspect',{q:{...query,adults}}),{outcome:'ready',points:true,form:true});
  assert.deepEqual(p.clicks,[]);p.w.close();
 }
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
 const expanded='<button type="button">CHECK IN Mon, Nov 02</button><button type="button">CHECK OUT Thu, Nov 05</button>';
 cases.push([expanded,q,true],[expanded+plain,q,true],[expanded.replace('Nov 02','Nov 002'),q,false],[expanded.replace('Nov 05','Nov 06'),q,false]);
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
