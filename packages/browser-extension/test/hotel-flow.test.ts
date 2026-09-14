import test from 'node:test';
import assert from 'node:assert/strict';
import {performHotelAccount} from '../src/hotel/flow.js';
import {hiltonNativeConfig,hiltonNativeAccount} from '../src/hotel/native-account.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import type {HiltonInspection} from '../src/hotel/page.js';
import type {HotelBrowserApi,HotelMessageListener,HotelTab} from '../src/hotel/tabs.js';
import type {HotelAccountRequest,HotelProgress} from '../src/hotel/protocol.js';

async function fixture(){
 const identity='123456789',proof=await hotelAccountProof('a'.repeat(64),identity);
 const check:HotelAccountRequest={source:'hilton',profile:'synthetic',action:'check',expected:proof};
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/',windowId:1}]]);
 const created=new Set<(tab:HotelTab)=>void>(),messages=new Set<HotelMessageListener>(),updates:unknown[]=[],progress:HotelProgress[]=[];
 const controller=new AbortController();let next=2,reads=0;
 const hooks={read:(_count:number):HiltonInspection=>({state:'authenticated',identity}),notify:(_event:HotelProgress)=>{}};
 const api:HotelBrowserApi={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},
   create:async options=>{const tab={id:next++,...options};tabs.set(tab.id,tab);return {...tab};},
   update:async(id,options)=>{updates.push(options);Object.assign(tabs.get(id)!,options);return {...tabs.get(id)!};},
   get:async id=>{const tab=tabs.get(id);if(!tab)throw Error('No tab');return {...tab};},query:async()=>[...tabs.values()],remove:async id=>{tabs.delete(id);}},
  scripting:{executeScript:async<T>(options:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>[{documentId:'document-a',result:(options.func===hiltonNativeConfig?'pending':options.world==='MAIN'?hooks.read(++reads):'ready') as T}]},
  runtime:{id:'extension',getURL:file=>'chrome-extension://extension/'+file,onMessage:{addListener:fn=>{messages.add(fn);},removeListener:fn=>{messages.delete(fn);}}},
 };
 return {api,check,identity,tabs,messages,created,updates,progress,controller,hooks,reads:()=>reads,run:(request:HotelAccountRequest=check)=>performHotelAccount(request,api,controller.signal,event=>{progress.push(event);hooks.notify(event);})};
}

test('terminal account stages propagate without login actions and owned cleanup remains mandatory',async()=>{
 for(const cleanup of [true,false]){
  const f=await fixture();f.hooks.read=()=>({state:'site-changed',stage:'guest-promise-missing'});
  if(!cleanup)f.api.tabs.remove=async()=>{throw Error('Synthetic cleanup failure');};
  const result=await f.run();assert.deepEqual(result,{result:cleanup?{status:'site-changed',stage:'guest-promise-missing'}:{status:'cleanup-failed'},cleanupComplete:cleanup});
  assert.deepEqual(f.progress,[]);assert.deepEqual(f.updates,[{url:'https://www.hilton.com/en/hilton-honors/login/'}]);
  if(cleanup){assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(f.created.size,0);}
 }
});

test('the existing initial readiness deadline reports the latest pending stage',async t=>{
 const f=await fixture();let now=1000;t.mock.method(Date,'now',()=>now);
 f.hooks.read=count=>{now+=11000;return {state:'pending',stage:count===1?'sdk-missing':'login-state-unavailable'};};
 const result=await f.run();assert.deepEqual(result,{result:{status:'site-changed',stage:'login-state-unavailable'},cleanupComplete:true});
 assert.equal(f.reads(),2);assert.deepEqual(f.progress,[]);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('pending diagnostics do not stop readiness from resolving with the original proof shape',async()=>{
 const f=await fixture();f.hooks.read=count=>count===1?{state:'pending',stage:'sdk-missing'}:{state:'authenticated',identity:f.identity};
 const result=await f.run();assert.deepEqual(result,{result:{status:'authenticated',proof:'expected' in f.check?f.check.expected:undefined,confirmation:null},cleanupComplete:true});
 assert.equal(f.reads(),2);assert.deepEqual(f.progress,[]);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('pending account diagnostics survive the existing overall human-readiness deadline',async t=>{
 const f=await fixture();let now=1000;t.mock.method(Date,'now',()=>now);
 f.hooks.read=count=>{if(count===1)return {state:'signed-out'};now+=16*60*1000;return {state:'pending',stage:'guest-promise-pending'};};
 const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 assert.deepEqual(result,{result:{status:'timeout',stage:'guest-promise-pending'},cleanupComplete:true});
 assert.deepEqual(f.progress,['login-required']);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('confirmation still requires a fresh identical account and propagates a failed recheck stage',async()=>{
 const f=await fixture(),nonce='b'.repeat(64);
 f.hooks.read=count=>count===1?{state:'authenticated',identity:f.identity}:{state:'pending',stage:'guest-promise-changed'};
 f.hooks.notify=event=>{
  assert.equal(event,'account-confirmation');
  const tab=[...f.tabs.values()].find(tab=>tab.url?.includes('connect.html'))!;
  const sender={id:'extension',tab,url:tab.url,origin:'chrome-extension://extension',frameId:0,documentId:'confirmation-a'};
  for(const listener of f.messages){
   listener({type:'hotel-confirmation-ready',nonce},sender,value=>assert.deepEqual(value,{source:'hilton',profile:'synthetic',member:'•••• 6789'}));
   listener({type:'hotel-confirmation-choice',nonce,choice:'connect'},sender,()=>{});
  }
 };
 const result=await f.run({source:'hilton',profile:'synthetic',action:'attach',salt:'a'.repeat(64),nonce});
 assert.deepEqual(result,{result:{status:'site-changed',stage:'guest-promise-changed'},cleanupComplete:true});
 assert.equal(f.reads(),2);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(f.messages.size,0);
});


test('signed-out manual entry preserves its loaded login page before requesting human action',async()=>{
 const f=await fixture();f.hooks.read=count=>count===1?{state:'signed-out'}:{state:'authenticated',identity:f.identity};
 const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 assert.equal(result.result.status,'authenticated');assert.deepEqual(f.progress,['login-required']);
 assert.deepEqual(f.updates,[{url:'https://www.hilton.com/en/hilton-honors/login/'},{active:true}]);
 assert.deepEqual([...f.tabs.keys()],[1]);
});


function missingSession(f:Awaited<ReturnType<typeof fixture>>){
 const execute=f.api.scripting.executeScript;
 f.api.scripting.executeScript=async options=>{
  if(options.func===hiltonNativeConfig)return [{documentId:'document-a',result:'ready' as any}];
  if(options.func===hiltonNativeAccount)return [{documentId:'document-a',result:{attempted:false,inspection:{state:'pending',stage:'native-session-missing'}} as any}];
  return execute(options);
 };
}

test('explicit login offers one human step after current missing-session evidence and completes normally',async t=>{
 const f=await fixture();missingSession(f);let now=1000;t.mock.method(Date,'now',()=>now);
 f.hooks.read=()=>{now+=11000;return {state:'pending',stage:'sdk-missing'};};
 f.hooks.notify=event=>{assert.equal(event,'login-required');f.hooks.read=()=>({state:'authenticated',identity:f.identity});};
 const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 assert.equal(result.result.status,'authenticated');assert.deepEqual(f.progress,['login-required']);
 assert.deepEqual(f.updates,[{url:'https://www.hilton.com/en/hilton-honors/login/'},{active:true}]);
 assert.deepEqual([...f.tabs.keys()],[1]);
});

test('ordinary check stays quiet when native session information remains absent',async t=>{
 const f=await fixture();missingSession(f);let now=1000;t.mock.method(Date,'now',()=>now);
 f.hooks.read=()=>{now+=11000;return {state:'pending',stage:'sdk-missing'};};
 const result=await f.run();
 assert.deepEqual(result,{result:{status:'site-changed',stage:'native-session-missing'},cleanupComplete:true});
 assert.deepEqual(f.progress,[]);assert.equal(f.reads(),2);
 assert.deepEqual(f.updates,[{url:'https://www.hilton.com/en/hilton-honors/login/'}]);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('earlier missing-session evidence cannot prompt after the latest account state has changed',async t=>{
 for(const stage of ['guest-promise-pending','document-changing','sdk-missing-reference-page','native-config-pending'] as const){
  const f=await fixture();missingSession(f);let now=1000;t.mock.method(Date,'now',()=>now);
  f.hooks.read=count=>{now+=11000;return {state:'pending',stage:count===1?'sdk-missing':stage};};
  const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
  assert.deepEqual(result,{result:{status:'site-changed',stage},cleanupComplete:true});
  assert.deepEqual(f.progress,[]);assert.deepEqual(f.updates,[{url:'https://www.hilton.com/en/hilton-honors/login/'}]);
  assert.deepEqual([...f.tabs.keys()],[1]);t.mock.restoreAll();
 }
});
