import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelStaticCachePage} from '../../packages/browser-extension/src/hotel/static-cache-page.js';
import {publicAssetsCacheUrls} from './public-assets-cache-protocol.js';
import {performPublicAssetsCache,validPublicAssetsCacheRequest,validPublicAssetsCacheResult,type PublicAssetsCacheRequest} from './public-assets-cache-flow.js';
import {hyattPublicResultsUrl} from '../../packages/browser-extension/src/hotel/hyatt-public-query.js';
import {hyattNativeResultDocument} from '../../packages/browser-extension/src/hotel/hyatt-native-result-document.js';
import type {HotelBrowserApi,HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';
const request:PublicAssetsCacheRequest={source:'hyatt',profile:'probe_test',query:{destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2},nonce:'a'.repeat(32)};
const href=hyattPublicResultsUrl(request.query)!;
const capture=()=>({state:'ready' as const,files:publicAssetsCacheUrls.map(url=>({url,status:'unavailable',mime:null,bytes:0,body:null}))});
function flowFixture(){
 const calls:string[]=[],measurements:{action:string;at:number;target:any}[]=[],targets:any[]=[],owned=new Map<number,HotelTab>();const user={id:91,url:'https://example.invalid/private'};let doc='original',listener:((tab:HotelTab)=>void)|undefined;
 const hooks={
  permission:async()=>true,windows:async()=>[{id:3,type:'normal'}],
  create:async()=>{const value={id:37,url:'about:blank'};owned.set(37,value);return value;},
  update:async()=>{const value={id:37,url:href+'&kids=0',status:'complete'};owned.set(37,value);return value;},
  get:async(id:number)=>({...owned.get(id)!}),
  pin:async()=>[{documentId:doc,result:'ready'}],
  page:async():Promise<any[]>=>[{documentId:doc,result:capture()}],
  query:async()=>[user,...owned.values()],remove:async(id:number)=>{assert.notEqual(id,user.id);owned.delete(id);},
 };
 const api:HotelBrowserApi={
  permissions:{contains:async options=>{calls.push('permission');assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.hyatt.com/*']});return hooks.permission();}},
  windows:{getAll:async()=>{calls.push('windows');return hooks.windows();},update:async()=>{throw Error('No window focus');}},
  tabs:{onCreated:{addListener:fn=>{calls.push('listen');listener=fn;},removeListener:fn=>{assert.equal(fn,listener);calls.push('unlisten');}},create:async options=>{assert.deepEqual(options,{windowId:3,url:'about:blank',active:false});calls.push('create');return hooks.create();},update:async(id,options)=>{assert.equal(id,37);assert.deepEqual(options,{url:href});calls.push('navigate');return hooks.update();},get:async id=>{assert.equal(id,37);calls.push('get');return hooks.get(id);},query:async()=>{calls.push('query');return hooks.query();},remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);}},
  scripting:{executeScript:async(options:any)=>{assert.equal(options.world,'ISOLATED');assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);targets.push(options.target);if(options.func===hyattNativeResultDocument){calls.push('pin');return hooks.pin() as any;}assert.equal(options.func,hotelStaticCachePage);assert.deepEqual(options.target.documentIds,['original']);assert.deepEqual(options.args.slice(0,2),[publicAssetsCacheUrls,'https://www.hyatt.com']);assert.ok(options.args[2]>=10000&&options.args[2]<=25000);calls.push('cache');measurements.push({action:'cache',at:Date.now(),target:options.target});return hooks.page() as any;}},
  runtime:{id:'extension',getURL:()=>{throw Error('No UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,hooks,calls,measurements,targets,owned,replace:(next='replacement')=>{doc=next;},changeURL:()=>{owned.set(37,{id:37,url:href+'&changed=1'});},child:()=>{owned.set(38,{id:38,openerTabId:37});listener?.({id:38,openerTabId:37});},run:(signal=new AbortController().signal)=>performPublicAssetsCache(request,api,signal)};
}
async function flush(){for(let i=0;i<180;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof flowFixture>,signal?:AbortSignal){let done=false;const pending=f.run(signal).finally(()=>{done=true;});for(let i=0;i<245&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'bounded flow must settle');const result=await pending;assert.ok(validPublicAssetsCacheResult(result,request),JSON.stringify(result));return result;}


test('catalog uses ordinary-owned inactive lifecycle, exact original pins, no focus and only owned cleanup',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=flowFixture(),page=f.hooks.page;f.hooks.page=async()=>{f.child();return page();};const result=await drive(t,f);
 assert.equal(result.outcome,'captured');assert.equal(result.stage,'complete');assert.equal(result.cleanupComplete,true);assert.deepEqual(result.files,capture().files);assert.equal(f.measurements.length,1);assert.equal(f.calls.filter(v=>v==='pin').length,4);assert.equal(f.calls.includes('remove-37'),true);assert.equal(f.calls.includes('remove-38'),true);assert.equal(f.calls.includes('remove-91'),false);assert.equal(f.calls.at(-1),'unlisten');assert.doesNotMatch(JSON.stringify(result),/private|Miami|original/);
});
test('changed document, query drift, malformed or rejected catalog never produce success or retry',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['document','url','malformed','rejected','context']){const f=flowFixture(),page=f.hooks.page;f.hooks.page=async()=>{if(mode==='rejected')throw Error('PRIVATE exception');const rows=await page();if(mode==='document')f.replace();if(mode==='url')f.changeURL();if(mode==='malformed')rows[0]!.result.secret='PRIVATE';if(mode==='context')rows[0]!.result={state:'site-changed',files:[]};return rows;};const result=await drive(t,f);assert.equal(result.outcome,mode==='malformed'?'invalid-response':mode==='rejected'?'network-error':'context-changed');assert.deepEqual(result.files,[]);assert.equal(result.cleanupComplete,true);assert.equal(f.measurements.length,1);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);}
});
test('initial missing URL/loading waits inside the settle budget and never-ready state terminates',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['missing','loading','forever']){const f=flowFixture(),get=f.hooks.get,pin=f.hooks.pin;let reads=0;if(mode==='loading')f.hooks.pin=async()=>reads++<2?[{documentId:'original',result:'loading'}]:pin();else f.hooks.get=async id=>mode==='forever'||reads++<2?{id,status:'loading'}:get(id);const result=await drive(t,f);assert.equal(result.outcome,mode==='forever'?'timeout':'captured');assert.equal(f.measurements.length,mode==='forever'?0:1);assert.equal(result.cleanupComplete,true);if(mode==='forever')assert.equal(result.elapsedMs,12000);}
});
test('hung page read, cancellation and late settlement preserve cleanup and immutable failure',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const cancel of [false,true]){const f=flowFixture(),controller=new AbortController();let resolve!:(rows:any[])=>void;f.hooks.page=()=>new Promise(yes=>{resolve=yes;});const pending=f.run(controller.signal);await flush();t.mock.timers.tick(250);await flush();assert.equal(f.measurements.length,1);if(cancel)controller.abort();else t.mock.timers.tick(26000);await flush();const result=await pending;assert.equal(result.outcome,cancel?'cancelled':'timeout');assert.deepEqual(result.files,[]);assert.equal(result.cleanupComplete,true);assert.ok(validPublicAssetsCacheResult(result,request));const saved=JSON.stringify(result),count=f.calls.length;resolve([{documentId:'original',result:capture()}]);await flush();assert.equal(JSON.stringify(result),saved);assert.equal(f.calls.length,count);}
});
test('missing permission/browser and invalid inputs do not create provider tabs',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});for(const mode of ['permission','browser']){const f=flowFixture();if(mode==='permission')f.hooks.permission=async()=>false;else f.hooks.windows=async()=>[];const result=await drive(t,f);assert.equal(result.outcome,mode==='permission'?'permission-required':'browser-required');assert.equal(f.calls.includes('create'),false);}
 const f=flowFixture();for(const invalid of [{...request,url:href},{...request,query:{...request.query,adults:0}},{...request,nonce:'bad'}]){assert.equal(validPublicAssetsCacheRequest(invalid),false);await assert.rejects(performPublicAssetsCache(invalid as any,f.api,new AbortController().signal));}assert.deepEqual(f.calls,[]);
});
test('cleanup failure and closed result corruption cannot pass as a successful catalog',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=flowFixture();f.hooks.remove=async()=>{throw Error('PRIVATE failure');};const failure=await drive(t,f);assert.equal(failure.outcome,'cleanup-failed');assert.equal(failure.cleanupComplete,false);assert.equal(validPublicAssetsCacheResult({...failure,outcome:'captured',stage:'complete'},request),false);
 const good=await drive(t,flowFixture());for(const patch of [{secret:'PRIVATE'},{elapsedMs:Infinity},{elapsedMs:-1},{elapsedMs:60001},{files:[]},{stage:'cache'},{cleanupComplete:false},{profile:'other'},{files:[{unexpected:1}]}])assert.equal(validPublicAssetsCacheResult({...good,...patch},request),false);
});

test('a small remaining global budget refuses cache dispatch; a usable remainder clips the entire list budget',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const delay of [20000,35000]){const f=flowFixture(),pin=f.hooks.pin;let pins=0;f.hooks.pin=async()=>{if(++pins===3)t.mock.timers.tick(delay);return pin();};const result=await drive(t,f);assert.equal(result.outcome,delay===35000?'timeout':'captured');assert.equal(f.measurements.length,delay===35000?0:1);assert.equal(result.cleanupComplete,true);}
});
