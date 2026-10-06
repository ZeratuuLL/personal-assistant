import test from 'node:test';
import assert from 'node:assert/strict';
import {hiltonDocument,type HiltonInspection} from '../src/hotel/page.js';
import {hiltonSignOutPage,type HiltonSignOutPageMode,type HiltonSignOutPageResult} from '../src/hotel/hilton-prepare-page.js';
import {performHiltonPrepareRecovery} from '../src/hotel/hilton-prepare-flow.js';
import {validHiltonPrepareRequest,validHiltonPrepareResult,hiltonPrepareVersion,type HiltonPrepareRequest} from '../src/hotel/hilton-prepare-protocol.js';
import {validIhgPrepareRequest} from '../src/hotel/ihg-prepare-protocol.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import {HotelTabs,hiltonHomeURL,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';

// Synthetic browser only: one unrelated user tab and the owned tab this flow
// opens. The existing Hilton reader (`HotelTabs.inspect`) is replaced by the
// fixture's `read`, so these tests cover the flow's own ordering and guards; the
// reader itself has its own tests. No provider, credential or Keychain is used.
const signedOutURL='https://www.hilton.com/en/';
const page=(state:HiltonSignOutPageResult['state'],control:HiltonSignOutPageResult['control'],menu:HiltonSignOutPageResult['menu']='none'):HiltonSignOutPageResult=>({state,control,menu});
const visibleOne=(mode:HiltonSignOutPageMode)=>mode==='click'?page('clicked','one'):page('classified','one');
type State={clicked:boolean;home:boolean};
async function fixture(options:{read?:(count:number,state:State)=>HiltonInspection;respond?:(mode:HiltonSignOutPageMode)=>HiltonSignOutPageResult;afterPage?:(mode:HiltonSignOutPageMode,set:(document:string)=>void)=>void;click?:'reject';pendingGets?:number;identity?:string}={}){
 const identity='synthetic-hilton-guest',expected=await hotelAccountProof('a'.repeat(64),identity);
 const tabs=new Map<number,HotelTab>([[1,{id:1,windowId:1,url:'https://unrelated.example/',status:'complete'}]]);
 const removed:number[]=[],pageCalls:{mode:string;documentId:string}[]=[],events:string[]=[],state:State={clicked:false,home:false};
 let next=20,reads=0,document='document-a',pending=0;
 const read=options.read??((_count:number,current:State):HiltonInspection=>current.home?{state:'signed-out',stage:'sdk-false-stable-signin-control'}:{state:'authenticated',identity:options.identity??identity});
 const respond=options.respond??visibleOne;
 const api:HotelBrowserApi={
  storage:{local:{get:async()=>({}),set:async()=>{}},session:{get:async()=>({}),set:async()=>{}}} as any,
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{onCreated:{addListener(){},removeListener(){}},create:async tabOptions=>{assert.equal(tabOptions.active,false);const tab={...tabOptions,id:next++,status:'complete'};tabs.set(tab.id,tab);return {...tab};},
   update:async(id,update)=>{assert.notEqual(id,1,'never touch the user tab');events.push(pending?'update-while-pending':'update:'+update.url);if(state.clicked&&update.url===hiltonHomeURL){state.home=true;document='document-home';}Object.assign(tabs.get(id)!,update,{status:'complete'});return {...tabs.get(id)!};},
   get:async id=>{const tab=tabs.get(id);if(!tab)throw Error(`No tab with id: ${id}.`);
    if(pending){events.push('get-pending');if(--pending===0){delete tab.pendingUrl;tab.url=signedOutURL;tab.status='complete';document='document-out';}}
    return {...tab};},
   query:async()=>[...tabs.values()].map(tab=>({...tab})),
   remove:async id=>{assert.notEqual(id,1,'never close a user tab');removed.push(id);tabs.delete(id);}},
  scripting:{executeScript:async<T>(injection:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{
   assert.notEqual(injection.target.tabId,1);
   const executedDocument=document;
   if(injection.func===hiltonDocument)return [{documentId:document,result:'ready' as T}];
   assert.equal(injection.func,hiltonSignOutPage);assert.equal(injection.world,'ISOLATED');assert.deepEqual(injection.target.documentIds,[document]);assert.equal(injection.args[0],tabs.get(injection.target.tabId)!.url);
   const mode=injection.args[1] as HiltonSignOutPageMode;pageCalls.push({mode,documentId:document});
   if(mode==='click'&&options.click==='reject')throw Error('synthetic lost reply');
   const result=respond(mode);
   if(result.state==='clicked'){
    state.clicked=true;events.push('clicked');
    // The site's own logout navigation: pending for a few reads, then a new document.
    const tab=tabs.get(injection.target.tabId)!;pending=options.pendingGets??3;tab.pendingUrl=signedOutURL;tab.status='loading';
   }
   options.afterPage?.(mode,value=>{document=value;});
   return [{documentId:executedDocument,result:result as T}];
  }},
  runtime:{id:'extension',getURL:path=>'chrome-extension://extension/'+path,onMessage:{addListener(){},removeListener(){}}},
 };
 const request=(mode:'inspect'|'sign-out'):HiltonPrepareRequest=>({source:'hilton',profile:'synthetic',action:'hilton-prepare-recovery-v1',expected,mode});
 const original=HotelTabs.prototype.inspect;
 const run=async(mode:'inspect'|'sign-out',timing:{verifyMs?:number;settleMs?:number;confirmMs?:number}={})=>{
  HotelTabs.prototype.inspect=async function(id:number){const tab=tabs.get(id);assert.ok(tab&&id>=20,'reads only the owned tab');reads++;return read(reads,{...state});};
  try{return await performHiltonPrepareRecovery(request(mode),api,new AbortController().signal,{settleMinimumMs:0,...timing});}
  finally{HotelTabs.prototype.inspect=original;}
 };
 return {request,run,removed,pageCalls,events,modes:()=>pageCalls.map(call=>call.mode),reads:()=>reads,state};
}
const empty=(status:string,action='none',stage:string|null=null)=>({status,control:null,menu:null,action,stage});

test('the Hilton request is distinct from IHG and results are finite',async()=>{
 assert.equal(hiltonPrepareVersion,1);
 const f=await fixture(),request=f.request('sign-out');
 assert.equal(validHiltonPrepareRequest(request),true);assert.equal(validIhgPrepareRequest({...request,source:'ihg'}),false,'its action is never an IHG prepare request');
 assert.equal(validHiltonPrepareRequest({...request,action:'prepare-recovery-v1'}),false);assert.equal(validHiltonPrepareRequest({...request,structure:true}),false);
 assert.equal(validHiltonPrepareResult(empty('signed-out','clicked'),request),true);
 for(const bad of [empty('signed-out','possible'),empty('control-unavailable'),empty('signed-out-before','clicked'),{...empty('site-changed'),label:'Sign out'},empty('inspected')])assert.equal(validHiltonPrepareResult(bad,request),false,JSON.stringify(bad));
 assert.equal(validHiltonPrepareResult({status:'inspected',control:'one',menu:'none',action:'none',stage:null},f.request('inspect')),true);
 assert.equal(validHiltonPrepareResult({status:'control-unavailable',control:'one',menu:'none',action:'none',stage:null},request),false,'one visible control is clicked, never unavailable');
});

test('inspect proves the bound account and classifies with zero clicks',async()=>{
 const f=await fixture({respond:mode=>mode==='inspect'?page('classified','hidden-only','one'):visibleOne(mode)}),answer=await f.run('inspect');
 assert.deepEqual(answer,{result:{status:'inspected',control:'hidden-only',menu:'one',action:'none',stage:null},cleanupComplete:true});
 assert.deepEqual(f.modes(),['inspect']);assert.deepEqual(f.removed,[20],'only the owned tab is closed');
});

test('a different account or an already signed-out session stops before any page injection',async()=>{
 const wrong=await fixture({identity:'other-hilton-guest'});assert.deepEqual((await wrong.run('sign-out')).result,empty('identity-mismatch'));assert.deepEqual(wrong.modes(),[]);
 const out=await fixture({read:()=>({state:'signed-out',stage:'sdk-false-stable-signin-control'})});assert.deepEqual((await out.run('sign-out')).result,empty('signed-out-before'));assert.deepEqual(out.modes(),[]);
});

test('sign-out clicks once, waits out the pending logout navigation, then confirms on one fresh home read',async()=>{
 const f=await fixture({pendingGets:4}),answer=await f.run('sign-out');
 assert.deepEqual(answer,{result:empty('signed-out','clicked'),cleanupComplete:true});
 assert.deepEqual(f.modes(),['expand','click']);
 assert.ok(!f.events.includes('update-while-pending'),'a pending navigation is never replaced');
 const clicked=f.events.indexOf('clicked'),home=f.events.lastIndexOf('update:'+hiltonHomeURL);
 assert.ok(home>clicked&&home>f.events.lastIndexOf('get-pending'),'home opens only after the logout navigation settled');
 assert.equal(f.events.filter(event=>event==='update:'+hiltonHomeURL).length,2,'the initial home and exactly one confirmation home');
});

test('a never-settling logout navigation is left alone and reported unconfirmed',async()=>{
 const f=await fixture({pendingGets:1e6}),answer=await f.run('sign-out',{settleMs:1500});
 assert.deepEqual(answer.result,empty('sign-out-unconfirmed','clicked','document-changing'));
 assert.equal(f.events.filter(event=>event.startsWith('update')).length,1,'no navigation after the click');
});

test('a session that stays authenticated after the home read is unconfirmed, never retried',async()=>{
 const f=await fixture({read:()=>({state:'authenticated',identity:'synthetic-hilton-guest'})}),answer=await f.run('sign-out',{confirmMs:1200});
 assert.deepEqual(answer.result,empty('sign-out-unconfirmed','clicked'));assert.deepEqual(f.modes(),['expand','click']);
});

test('a replaced document between expand and click stops without clicking',async()=>{
 const f=await fixture({afterPage:(mode,set)=>{if(mode==='expand')set('document-b');}}),answer=await f.run('sign-out');
 assert.deepEqual(answer.result,empty('site-changed','none','document-changing'));assert.deepEqual(f.modes(),['expand']);
});

test('a lost click reply stays possible and is never retried or followed by navigation',async()=>{
 const f=await fixture({click:'reject'}),answer=await f.run('sign-out');
 assert.equal(answer.result.action,'possible');assert.equal(answer.result.status,'site-changed');
 assert.deepEqual(f.modes(),['expand','click']);assert.equal(f.events.filter(event=>event.startsWith('update')).length,1);assert.deepEqual(f.removed,[20]);
});

test('only a linked menu is opened; a missing or unexposed control is a fixed failure without a click',async()=>{
 const menu=await fixture({respond:mode=>mode==='expand'?page('expanded','one','one'):visibleOne(mode)});
 assert.deepEqual((await menu.run('sign-out')).result,empty('signed-out','clicked'));assert.deepEqual(menu.modes(),['expand','click']);
 for(const [respond,status] of [[()=>page('expanded','hidden-only','one'),'expanded-control-unavailable'],[()=>page('classified','none','none'),'control-unavailable'],[()=>page('classified','unsafe','none'),'control-unavailable']] as const){
  const f=await fixture({respond}),answer=await f.run('sign-out');
  assert.equal(answer.result.status,status);assert.equal(answer.result.action,'none');assert.deepEqual(f.modes(),['expand']);
 }
});
