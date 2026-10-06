import test from 'node:test';
import assert from 'node:assert/strict';
import {performHyattAccountCheck,hyattAccountUrl} from '../src/hotel/hyatt-account-flow.js';
import {hyattAccountSignInUrl} from '../src/hotel/hyatt-account-protocol.js';
import {hyattNativeResultDocument} from '../src/hotel/hyatt-native-result-document.js';
import {hyattAccountPage,hyattAccountPageReasons,hyattAccountReasonRetry} from '../src/hotel/hyatt-account-page.js';
import type {HotelBrowserApi,HotelTab} from '../src/hotel/tabs.js';

// Synthetic owned Hyatt tab with scripted v8 member-profile results; no provider,
// credential or account state is reached. Only the pin and reader functions run.
const expected={salt:'a'.repeat(64),identityDigest:'c'.repeat(64)},request={source:'hyatt' as const,profile:'personal',action:'check' as const,expected};
function fixture(accountRequest:typeof request|{source:'hyatt';profile:string;action:'attach';salt:string}=request,landing:string=hyattAccountUrl){
 const calls:string[]=[],injections:string[]=[],owned=new Map<number,HotelTab>(),user={id:91,url:'https://example.invalid/private'};let documentId='original',candidates=[expected.identityDigest],state='ready',reads=0;
 const salt=accountRequest.action==='attach'?accountRequest.salt:accountRequest.expected.salt;
 const hooks={permission:async()=>true,windows:async()=>[{id:3,type:'normal'}],create:async()=>{const tab={id:37,url:'about:blank'};owned.set(37,tab);return tab;},update:async()=>{const tab={id:37,url:landing,status:'complete'};owned.set(37,tab);return tab;},get:async(id:number)=>({...owned.get(id)!}),pin:async():Promise<any[]>=>[{documentId,result:'ready'}],identity:async():Promise<any[]>=>{reads++;return [{documentId,result:{state,candidates}}];},query:async()=>[user,...owned.values()],remove:async(id:number)=>{assert.notEqual(id,user.id);owned.delete(id);}};
 const api:HotelBrowserApi={
  permissions:{contains:async options=>{assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.hyatt.com/*']});calls.push('permission');return hooks.permission();}},
  windows:{getAll:async()=>{calls.push('windows');return hooks.windows();},update:async()=>{throw Error('must stay inactive');}},
  tabs:{onCreated:{addListener:()=>calls.push('listen'),removeListener:()=>calls.push('unlisten')},create:async options=>{assert.deepEqual(options,{windowId:3,url:'about:blank',active:false});calls.push('create');return hooks.create();},update:async(id,options)=>{assert.equal(id,37);assert.deepEqual(options,{url:hyattAccountUrl});calls.push('navigate');return hooks.update();},get:async id=>{assert.equal(id,37);return hooks.get(id);},query:async()=>hooks.query(),remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);}},
  scripting:{executeScript:async(options:any)=>{
   assert.equal(options.target.tabId,37);const url=owned.get(37)!.url;
   // Document pins stay ISOLATED; only the member-profile reader runs in MAIN.
   if(options.func===hyattNativeResultDocument){assert.equal(options.world,'ISOLATED');assert.deepEqual(options.args,[url]);injections.push(`pin:ISOLATED:${options.target.documentIds?.join(',')??'any'}`);return hooks.pin() as any;}
   // Only the member-profile reader runs; there is no menu or other page action.
   assert.equal(options.func,hyattAccountPage);assert.equal(options.world,'MAIN');injections.push(`read:MAIN:${options.target.documentIds.join(',')}`);const route=url===hyattAccountUrl?'account':'sign-in';
   assert.deepEqual(options.args,[url,salt,route]);assert.deepEqual(options.target.documentIds,[documentId]);calls.push('identity:'+route);return hooks.identity() as any;
  }},
  runtime:{id:'extension',getURL:()=>{throw Error('no UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,hooks,calls,owned,setState:(value:string)=>{state=value;if(value!=='ready')candidates=[];},setCandidates:(value:string[])=>{candidates=value;},setDocument:(value:string)=>{documentId=value;},
  moveTo:(url:string,document:string)=>{owned.set(37,{id:37,url,status:'complete'} as HotelTab);documentId=document;},run:(signal=new AbortController().signal)=>performHyattAccountCheck(accountRequest,api,signal),reads:()=>reads,injections};
}
async function flush(){for(let i=0;i<200;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof fixture>,signal?:AbortSignal){let done=false;const pending=f.run(signal).finally(()=>{done=true;});for(let i=0;i<285&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'flow is bounded');return pending;}
const now=()=>Date.parse('2026-10-04T00:00:00Z');
const routeReads=(f:ReturnType<typeof fixture>,route:string)=>f.calls.filter(call=>call==='identity:'+route).length;

test('Hyatt check needs two matching member-profile reads in one new inactive owned overview document',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});const f=fixture(),answer=await drive(t,f);
 assert.deepEqual(answer,{result:{status:'authenticated',proof:expected},cleanupComplete:true});assert.equal(f.reads(),2);assert.equal(routeReads(f,'account'),2);
 assert.ok(f.calls.includes('remove-37'));assert.equal(f.owned.has(91),false);assert.equal(f.calls.filter(v=>v==='navigate').length,1);
});
test('Hyatt MAIN-world profile reads are each bracketed by independent ISOLATED pins of the same exact document',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});const f=fixture();await drive(t,f);
 const reads=f.injections.flatMap((entry,index)=>entry.startsWith('read:')?[index]:[]);assert.equal(reads.length,2);
 for(const index of reads){assert.equal(f.injections[index],'read:MAIN:original');assert.equal(f.injections[index-1],'pin:ISOLATED:original');assert.equal(f.injections[index+1],'pin:ISOLATED:original');}
 // A MAIN reader row naming the pinned document never stands in for the ISOLATED
 // re-pin: a replacement seen only by the re-pin fails closed after one read.
 const moved=fixture();moved.hooks.identity=async()=>{const rows=[{documentId:'original',result:{state:'ready',candidates:[expected.identityDigest]}}];moved.setDocument('replacement');return rows;};
 const answer=await drive(t,moved);assert.equal(answer.result.status,'site-changed');assert.equal(answer.cleanupComplete,true);
 assert.deepEqual(moved.injections.filter(entry=>entry.startsWith('read:')),['read:MAIN:original']);assert.equal(moved.injections.at(-1),'pin:ISOLATED:original');
});
test('Hyatt attach returns only a salted proof after two stable reads and cleanup',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});const attach={source:'hyatt' as const,profile:'personal',action:'attach' as const,salt:'e'.repeat(64)},f=fixture(attach);f.setCandidates(['f'.repeat(64)]);const answer=await drive(t,f);
 assert.deepEqual(answer,{result:{status:'authenticated',proof:{salt:attach.salt,identityDigest:'f'.repeat(64)}},cleanupComplete:true});assert.equal(f.reads(),2);assert.doesNotMatch(JSON.stringify(answer),/member|username|accountNumber/i);
});
test('Hyatt check reports a wrong digest as identity mismatch',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});const f=fixture();f.setCandidates(['d'.repeat(64)]);assert.deepEqual(await drive(t,f),{result:{status:'identity-mismatch'},cleanupComplete:true});
});
test('Hyatt check rejects an identity race and ambiguity between the two reads',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});const f=fixture(),identity=f.hooks.identity;let first=true;f.hooks.identity=async()=>{const rows=await identity();if(!first)rows[0].result={state:'ready',candidates:['d'.repeat(64)]};first=false;return rows;};
 assert.deepEqual(await drive(t,f),{result:{status:'site-changed',stage:'identity-unstable'},cleanupComplete:true});
 const ambiguous=fixture();ambiguous.setCandidates([expected.identityDigest,'d'.repeat(64)]);assert.deepEqual(await drive(t,ambiguous),{result:{status:'site-changed',stage:'identity-ambiguous'},cleanupComplete:true});
});
test('Hyatt explicit profile null twice is signed-out; challenge and denial are immediate',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 for(const status of ['signed-out','challenge','access-denied'] as const){const f=fixture();f.setState(status);assert.deepEqual(await drive(t,f),{result:{status},cleanupComplete:true});assert.equal(f.reads(),status==='signed-out'?2:1);}
});
test('Hyatt check discards observed proof when owned-tab cleanup is unconfirmed',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});const f=fixture();f.hooks.remove=async()=>{throw Error('PRIVATE cleanup error');};const answer=await drive(t,f);
 assert.deepEqual(answer,{result:{status:'cleanup-failed'},cleanupComplete:false});assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
});

test('Hyatt member-profile refusals report fixed stages and never become signed-out',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 for(const reason of ['profile-shape-invalid','profile-identity-missing','profile-identity-invalid','profile-identity-conflict','profile-http-4xx','profile-http-5xx','profile-redirected','profile-not-json','profile-too-large','profile-timeout','profile-request-failed',
  'profile-mime-missing','profile-mime-html','profile-mime-other','profile-body-missing','profile-body-empty','profile-utf8-invalid','profile-json-invalid','profile-html-challenge','profile-html-denied','profile-mime-missing-null','profile-http-429'] as const){
  const f=fixture(),identity=f.hooks.identity,at:number[]=[];f.hooks.identity=async()=>{at.push(Date.now());const rows=await identity();rows[0].result={state:'context-changed',candidates:[],reason};return rows;};
  assert.deepEqual(await drive(t,f),{result:{status:'site-changed',stage:'account-'+reason},cleanupComplete:true},reason);
  // v12 request discipline: an explicit stop is one GET; an anomaly gets one more, at least 3 s later.
  const retry=hyattAccountReasonRetry(reason);assert.equal(f.reads(),retry==='stop'?1:2,reason);
  if(retry==='once'){const [first,second]=at;assert.ok(first!==undefined&&second!==undefined&&second-first>=3000,reason+' waits at least 3 s');}
 }
 const bad=fixture(),identity=bad.hooks.identity;bad.hooks.identity=async()=>{const rows=await identity();rows[0].result={state:'context-changed',candidates:[],reason:'PRIVATE free text'};return rows;};
 const answer=await drive(t,bad);assert.deepEqual(answer,{result:{status:'site-changed',stage:'identity-invalid'},cleanupComplete:true});assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
});
test('Hyatt signed-out followed by a changed read is not signed-out',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 const f=fixture(),identity=f.hooks.identity;let first=true;
 f.hooks.identity=async()=>{const rows=await identity();rows[0].result=first?{state:'signed-out',candidates:[]}:{state:'context-changed',candidates:[],reason:'profile-http-5xx'};first=false;return rows;};
 assert.deepEqual(await drive(t,f),{result:{status:'site-changed',stage:'account-profile-http-5xx'},cleanupComplete:true});
});
test('Hyatt transient null can settle into the existing session without credentials',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 const f=fixture(),identity=f.hooks.identity;let first=true;
 f.hooks.identity=async()=>{const rows=await identity();if(first)rows[0].result={state:'signed-out',candidates:[]};first=false;return rows;};
 assert.deepEqual(await drive(t,f),{result:{status:'authenticated',proof:expected},cleanupComplete:true});assert.equal(f.reads(),3);
});
test('Hyatt one response anomaly can still settle into two stable reads; stops are classified for every reason',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 const f=fixture(),identity=f.hooks.identity;let first=true;
 f.hooks.identity=async()=>{const rows=await identity();if(first)rows[0].result={state:'context-changed',candidates:[],reason:'profile-body-empty'};first=false;return rows;};
 assert.deepEqual(await drive(t,f),{result:{status:'authenticated',proof:expected},cleanupComplete:true});assert.equal(f.reads(),3);
 // Losing a recognized identity stops before the anomaly retry classifier.
 const twice=fixture(),identity2=twice.hooks.identity;let count=0;
 twice.hooks.identity=async()=>{const rows=await identity2();count++;if(count!==2)rows[0].result={state:'context-changed',candidates:[],reason:'profile-timeout'};return rows;};
 assert.deepEqual(await drive(t,twice),{result:{status:'site-changed',stage:'identity-unstable'},cleanupComplete:true});assert.equal(twice.reads(),3);
 for(const reason of hyattAccountPageReasons)assert.ok(['stop','once','retry'].includes(hyattAccountReasonRetry(reason)),reason);
 assert.equal(hyattAccountReasonRetry('profile-http-429'),'stop');assert.equal(hyattAccountReasonRetry('profile-body-empty'),'once');assert.equal(hyattAccountReasonRetry('pin-invalid'),'retry');
});
test('Hyatt slow unrecognized observations exhaust readiness as unknown, not login timeout',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 const f=fixture(),identity=f.hooks.identity;f.setState('context-changed');
 f.hooks.identity=async()=>{await new Promise<void>(resolve=>setTimeout(resolve,600));return identity();};
 assert.deepEqual(await drive(t,f),{result:{status:'site-changed',stage:'account-document-unrecognized'},cleanupComplete:true});
});

// The exact sign-in route is pinned and read in place; the route alone is never signed-out.
test('Hyatt stable sign-in redirect with two explicit null reads is signed-out',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 const f=fixture(request,hyattAccountSignInUrl);f.setState('signed-out');
 assert.deepEqual(await drive(t,f),{result:{status:'signed-out'},cleanupComplete:true});assert.equal(routeReads(f,'sign-in'),2);assert.equal(routeReads(f,'account'),0);assert.equal(f.calls.filter(v=>v==='navigate').length,1);
});
test('Hyatt sign-in redirect without explicit null is never signed-out',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 for(const reason of ['profile-route-conflict','profile-shape-invalid','profile-http-4xx'] as const){
  const f=fixture(request,hyattAccountSignInUrl),identity=f.hooks.identity;f.hooks.identity=async()=>{const rows=await identity();rows[0].result={state:'context-changed',candidates:[],reason};return rows;};
  assert.deepEqual(await drive(t,f),{result:{status:'site-changed',stage:'account-'+reason},cleanupComplete:true},reason);
 }
});
test('Hyatt overview layout moving to the exact sign-in route is re-settled once and needs two nulls there',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 const f=fixture(),identity=f.hooks.identity;f.setState('signed-out');let first=true;
 f.hooks.identity=async()=>{const rows=await identity();if(first){first=false;f.moveTo(hyattAccountSignInUrl,'signin');}return rows;};
 assert.deepEqual(await drive(t,f),{result:{status:'signed-out'},cleanupComplete:true});
 assert.equal(routeReads(f,'account'),1);assert.equal(routeReads(f,'sign-in'),2);assert.equal(f.calls.filter(v=>v==='navigate').length,1);
 // A second move after the re-settle is not followed again.
 const twice=fixture(),identity2=twice.hooks.identity;twice.setState('signed-out');let count=0;
 twice.hooks.identity=async()=>{const rows=await identity2();count++;if(count===1)twice.moveTo(hyattAccountSignInUrl,'signin');if(count===2)twice.moveTo('https://www.hyatt.com/en-US/home','home');return rows;};
 assert.deepEqual(await drive(t,twice),{result:{status:'site-changed',stage:'route-changed'},cleanupComplete:true});
});
test('Hyatt ready account leaving the overview fails closed and is never re-settled into signed-out',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 // First read ready, then the tab moves to the exact sign-in route (null there).
 for(const moveAfter of [1,2]){
  const f=fixture(),identity=f.hooks.identity;let count=0;
  f.hooks.identity=async()=>{const rows=await identity();if(++count===moveAfter){f.setState('signed-out');f.moveTo(hyattAccountSignInUrl,'signin');}return rows;};
  const answer=await drive(t,f);assert.equal(answer.result.status,'site-changed',String(moveAfter));assert.equal(routeReads(f,'sign-in'),0,'no sign-in read after a ready identity');
 }
});
test('Hyatt unknown redirect keeps the existing route-changed failure without another navigation or read',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 for(const landing of ['https://www.hyatt.com/en-US/home','https://www.hyatt.com/en-US/member/sign-in?returnUrl=PRIVATE','https://www.hyatt.com/loyalty/en-US']){
  const f=fixture(request,landing),answer=await drive(t,f);
  assert.deepEqual(answer,{result:{status:'site-changed',stage:'route-changed'},cleanupComplete:true},landing);assert.equal(f.reads(),0);assert.equal(f.calls.filter(v=>v==='navigate').length,1);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
 }
});
test('Hyatt document replacement after the pin fails without another read',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:now()});
 const f=fixture(),identity=f.hooks.identity;f.hooks.identity=async()=>{const rows=await identity();f.setDocument('replacement');return rows;};
 const answer=await drive(t,f);assert.equal(answer.result.status,'site-changed');assert.equal(f.reads(),1);
});
