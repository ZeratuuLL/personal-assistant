import test from 'node:test';
import assert from 'node:assert/strict';
import {performHotelStaticCache} from '../src/hotel/static-cache-flow.js';
import {staticCacheAction,staticCacheUrls,marriottStaticCacheAction,staticCacheConfigurations,staticCacheMatchesRequest} from '../src/hotel/static-cache-protocol.js';
import {hotelStaticCachePage} from '../src/hotel/static-cache-page.js';
import {hotelEntryDocument,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
import {hotelDiscoveryPage,type HotelEntryPageResult} from '../src/hotel/discovery-page.js';
import {discoveryEntries} from '../src/hotel/discovery-protocol.js';
const request={source:'hyatt',profile:'synthetic',action:staticCacheAction} as const;
const files=()=>staticCacheUrls.map(url=>({url,status:'cached' as const,mime:'text/javascript',bytes:6,body:Buffer.from('void 0').toString('base64')}));
function fixture(source:'hyatt'|'marriott'='hyatt'){
 const request=source==='hyatt'?{source,profile:'synthetic',action:staticCacheAction} as const:{source,profile:'synthetic',action:marriottStaticCacheAction} as const;
 const configuration=staticCacheConfigurations[source];
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/',windowId:1}]]),created=new Set<unknown>(),calls:any[]=[];
 const controller=new AbortController();let inspections=0,cacheCalls=0;
 const hooks={allowed:true,before:()=>{},after:()=>{},entry:():HotelEntryPageResult=>({state:'ready',evidence:{readyState:'complete',controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]}}}),cache:async()=>({state:'ready' as const,files:configuration.urls.map(url=>({...files()[0]!,url}))}),remove:async(id:number)=>{tabs.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async options=>{assert.deepEqual(options.origins,[configuration.origin+'/*']);return hooks.allowed;}},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{throw Error('No focus');}},
  tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},create:async options=>{assert.deepEqual(options,{windowId:1,url:'about:blank',active:false});tabs.set(2,{...options,id:2});return tabs.get(2)!;},update:async(id,options)=>{assert.deepEqual(options,{url:discoveryEntries[source]});Object.assign(tabs.get(id)!,options);return tabs.get(id)!;},get:async id=>({...tabs.get(id)!}),query:async()=>[...tabs.values()],remove:id=>hooks.remove(id)},
  scripting:{executeScript:async options=>{
   calls.push(options);assert.equal(options.world,'ISOLATED');assert.equal(options.target.tabId,2);
   if(options.func===hotelEntryDocument)return [{documentId:'doc',result:'ready' as any}];
   assert.deepEqual(options.target.documentIds,['doc']);
   if(options.func===hotelDiscoveryPage){inspections++;return [{documentId:'doc',result:hooks.entry() as any}];}
   assert.equal(options.func,hotelStaticCachePage);assert.deepEqual(options.args,[configuration.urls,configuration.origin,configuration.pageTimeoutMs]);cacheCalls++;hooks.before();const result=await hooks.cache();hooks.after();return [{documentId:'doc',result:result as any}];
  }},runtime:{id:'synthetic',getURL:()=>{throw Error('No confirmation');},onMessage:{addListener(){},removeListener(){}}}};
 return {api,tabs,hooks,calls,controller,created,cacheCalls:()=>cacheCalls,inspections:()=>inspections,run:()=>performHotelStaticCache(request,api,controller.signal)};
}
test('fixed cached read uses only isolated pinned documents and preserves unrelated tabs',async()=>{
 const f=fixture(),{result,cleanupComplete}=await f.run();assert.equal(result.outcome,'ready');assert.ok(staticCacheMatchesRequest(result,request));assert.equal(cleanupComplete,true);assert.equal(f.cacheCalls(),1);assert.equal(f.inspections(),2);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(f.created.size,0);
});
test('missing grant and initial refusal never invoke static fetch',async()=>{
 for(const state of ['permission-required','access-denied','challenge','rate-limited'] as const){const f=fixture();if(state==='permission-required')f.hooks.allowed=false;else f.hooks.entry=()=>({state,evidence:null});const out=await f.run();assert.equal(out.result.outcome,state);assert.deepEqual(out.result.files,[]);assert.equal(f.cacheCalls(),0);assert.equal(out.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);}
});
test('post-read refusal and pending document discard bodies without retry',async()=>{
 for(const state of ['access-denied','pending'] as const){const f=fixture();f.hooks.after=()=>{f.hooks.entry=()=>({state,evidence:null});};const out=await f.run();assert.equal(out.result.outcome,state==='pending'?'site-changed':state);assert.deepEqual(out.result.files,[]);assert.equal(f.cacheCalls(),1);assert.equal(out.cleanupComplete,true);}
});
test('navigation and same-url document replacement discard bodies',async()=>{
 for(const sameUrl of [false,true]){const f=fixture();if(!sameUrl)f.hooks.after=()=>{f.tabs.get(2)!.url='https://www.hyatt.com/account';};else {const original=f.api.scripting.executeScript;f.api.scripting.executeScript=async options=>{const values=await original(options);return f.cacheCalls()&&options.func===hotelDiscoveryPage?values.map(value=>({...value,documentId:'replacement'})):values;};}const out=await f.run();assert.equal(out.result.outcome,'site-changed');assert.deepEqual(out.result.files,[]);assert.equal(f.cacheCalls(),1);assert.equal(out.cleanupComplete,true);}
});
test('cancellation and failed cleanup cannot publish already-read bodies',async()=>{
 for(const cleanup of [false,true]){const f=fixture();if(cleanup)f.hooks.remove=async()=>{throw Error('Synthetic cleanup failure');};else f.hooks.after=()=>f.controller.abort();const out=await f.run();assert.equal(out.result.outcome,cleanup?'cleanup-failed':'cancelled');assert.deepEqual(out.result.files,[]);assert.equal(out.cleanupComplete,!cleanup);assert.equal(f.cacheCalls(),1);assert.ok(f.tabs.has(1));}
});
test('malformed asset response fails closed after one read',async()=>{
 const f=fixture();f.hooks.cache=async()=>({state:'ready',files:[...files()].reverse()});const out=await f.run();assert.equal(out.result.outcome,'site-changed');assert.deepEqual(out.result.files,[]);assert.equal(f.cacheCalls(),1);
});

test('a settled same-origin entry redirect is pinned without navigating another target',async()=>{
 const f=fixture(),original=f.api.tabs.update;f.api.tabs.update=async(id,options)=>{await original(id,options);f.tabs.get(id)!.url='https://www.hyatt.com/loyalty/en-US?searchLang=en';return f.tabs.get(id)!;};const out=await f.run();assert.equal(out.result.outcome,'ready');assert.equal(f.cacheCalls(),1);assert.equal(out.cleanupComplete,true);
});

test('Marriott source owns entry permission, serialized constants and cleanup while initial refusals skip fetch',async()=>{
 for(const state of ['ready','permission-required','access-denied','challenge','rate-limited'] as const){
  const f=fixture('marriott');if(state==='permission-required')f.hooks.allowed=false;else if(state!=='ready')f.hooks.entry=()=>({state,evidence:null});
  const out=await f.run();assert.equal(out.result.source,'marriott');assert.equal(out.result.outcome,state);assert.equal(out.cleanupComplete,true);assert.equal(f.cacheCalls(),state==='ready'?1:0);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});
test('Marriott post-read refusal, cancellation and cleanup failure discard code',async()=>{
 for(const scenario of ['refusal','cancel','cleanup'] as const){
  const f=fixture('marriott');if(scenario==='refusal')f.hooks.after=()=>{f.hooks.entry=()=>({state:'access-denied',evidence:null});};else if(scenario==='cancel')f.hooks.after=()=>f.controller.abort();else f.hooks.remove=async()=>{throw Error('Synthetic cleanup failure');};
  const out=await f.run();assert.equal(out.result.outcome,scenario==='refusal'?'access-denied':scenario==='cancel'?'cancelled':'cleanup-failed');assert.deepEqual(out.result.files,[]);assert.equal(f.cacheCalls(),1);assert.equal(out.cleanupComplete,scenario!=='cleanup');
 }
});
test('source/action mismatch and caller URL fail before any permission or tab access',async()=>{
 const f=fixture('marriott');let accessed=false;f.api.permissions.contains=async()=>{accessed=true;return false;};
 for(const malformed of [{...request,source:'marriott'},{...request,url:'https://www.hyatt.com/other.js'}])await assert.rejects(performHotelStaticCache(malformed as never,f.api,f.controller.signal));
 assert.equal(accessed,false);assert.equal(f.calls.length,0);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('Marriott changed URL or same-URL document replacement discards retained bodies and cleans its tab',async()=>{
 for(const replace of [false,true]){
  const f=fixture('marriott');if(!replace)f.hooks.after=()=>{f.tabs.get(2)!.url='https://www.marriott.com/account';};else{const execute=f.api.scripting.executeScript;f.api.scripting.executeScript=async options=>{const values=await execute(options);return f.cacheCalls()&&options.func===hotelDiscoveryPage?values.map(value=>({...value,documentId:'replacement'})):values;};}
  const out=await f.run();assert.equal(out.result.outcome,'site-changed');assert.deepEqual(out.result.files,[]);assert.equal(f.cacheCalls(),1);assert.equal(out.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});
